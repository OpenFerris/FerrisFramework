//! The real host type and its construction: backends are opened once here and
//! degrade gracefully when a service is unreachable.
//!
//! Construction is split in two so a pool of N instances, and a trap recovery,
//! do not pay for the process-wide services N times:
//!
//! * [`HostServices`] is built once per [`PluginStore`](crate::PluginStore) and
//!   holds the database engine, the job queue (Redis or the durable table), the
//!   one-time `plugin_config` DDL and the outbound-HTTP policy/client;
//! * [`RealHostApi`] keeps only the per-instance state (ambient user, request
//!   context, certificate mode, stream registry and carry-over buffers) and a
//!   cheap handle to the shared services.
//!
//! `REDIS_URL`, when set, is still read here — once per store instead of once
//! per instance — and a reachable Redis is preferred over the durable `jobs`
//! table, exactly as before.

use super::config::{CONFIG_TABLE, config_table_columns};
use super::http::HttpPolicy;
use crate::host::{ExecutionContext, RequestContext, StreamInfo};
use ferris_auth::user::User;
use ferris_db::Db;
use ferris_document::engine::DocumentEngine;
use ferris_jobs::JobQueue;
use parking_lot::Mutex;
use redis::Client as RedisClient;
use std::collections::HashMap;
use std::sync::Arc;

/// The process-wide backends one app's instances share.
///
/// Built once per [`PluginStore`](crate::PluginStore) (and therefore reused by a
/// reload or a trap recovery) so the Redis handshake, the `plugin_config` DDL,
/// the `jobs` schema and the reqwest client construction happen once instead of
/// once per live instance.
pub(crate) struct HostServices {
    pub(super) engine: DocumentEngine,
    pub(super) pool: Db,
    pub(super) job_queue: Option<Arc<JobQueue>>,
    /// The process's one cron runtime, installed by the composition root.
    ///
    /// Shared with every host instance (and a trap recovery) so a guest's
    /// `schedule` never builds a second engine over the same lease. `None`
    /// means this process runs no scheduler; `schedule` then refuses instead
    /// of silently persisting a row nothing will fire.
    pub(super) scheduler_runtime: Arc<Mutex<Option<Arc<dyn ferris_core::ports::SchedulerRuntime>>>>,
    pub(super) http: HttpPolicy,
}

impl HostServices {
    /// Open the process-wide services over `pool`.
    ///
    /// Optional infra still degrades gracefully: an unreachable Redis falls
    /// back to the durable `jobs` table, and a failed schema step only disables
    /// the imports that need it — the rest of the host keeps serving.
    pub(crate) fn new(pool: Db) -> Arc<Self> {
        let job_queue = Self::create_job_queue(&pool);

        // The per-app config table is host-owned storage; create it on first
        // use (idempotent, dialect-aware). A failure here only disables the
        // `config` imports — the rest of the host keeps serving.
        if let Err(e) =
            crate::setup::block_on(pool.ensure_table(CONFIG_TABLE, &config_table_columns()))
        {
            tracing::warn!(error = %e, "app config table not created; `config` imports are disabled");
        }

        Arc::new(Self {
            engine: DocumentEngine::new(pool.clone()),
            pool,
            job_queue,
            scheduler_runtime: Arc::new(Mutex::new(None)),
            http: HttpPolicy::from_env(),
        })
    }

    /// Install the process's scheduler runtime, once.
    ///
    /// First installation wins: a second call is refused, so a reload cannot
    /// swap the live engine behind the schedules it already owns. Returns
    /// whether this call filled the slot.
    pub(crate) fn with_scheduler_runtime(
        &self,
        runtime: Arc<dyn ferris_core::ports::SchedulerRuntime>,
    ) -> bool {
        let mut slot = self.scheduler_runtime.lock();
        if slot.is_some() {
            return false;
        }
        *slot = Some(runtime);
        true
    }

    fn create_job_queue(pool: &Db) -> Option<Arc<JobQueue>> {
        let config = ferris_jobs::QueueConfig::default();
        // Prefer Redis when `REDIS_URL` points at a reachable server; otherwise
        // fall back to the durable `jobs` table so the `scheduler` imports work
        // on SQLite-only installs (R-FW-1a).
        let queue = std::env::var("REDIS_URL")
            .ok()
            .and_then(|url| RedisClient::open(url).ok())
            .and_then(|client| crate::setup::block_on(JobQueue::new(config.clone(), client)).ok())
            .map_or_else(
                || JobQueue::new_db(config, pool.clone()),
                |queue| queue.with_db(pool.clone()),
            );

        // `scheduler::schedule`/`scheduler::enqueue` write to the `jobs` table,
        // so create it before the imports are reachable.
        if let Err(e) = crate::setup::block_on(queue.init()) {
            tracing::warn!(error = %e, "job queue schema init failed; `scheduler` imports disabled");
            return None;
        }
        Some(Arc::new(queue))
    }
}

/// Real implementation of `HostApi` connecting to framework services.
///
/// Optional infra degrades gracefully: the job queue, cron scheduler and
/// notification backends exist only when their services are reachable (Redis,
/// an SMTP/push/webhook installation). When a service is absent the call is
/// **accepted and logged**, never fabricated — the plugin keeps working, and
/// the host is honest that delivery was not possible.
pub struct RealHostApi {
    /// Clone of the store's shared database engine (cheap: it carries the
    /// process-wide ensured-table cache).
    pub(super) engine: DocumentEngine,
    /// The same pool the shared services were opened over.
    pub(super) pool: Db,
    /// The store's one job queue; cloned as an `Arc`, never rebuilt per
    /// instance.
    pub(super) job_queue: Option<Arc<JobQueue>>,
    /// The process's scheduler runtime, shared through [`HostServices`].
    ///
    /// Read on every scheduler call (not copied by value) so an installation
    /// that happens after an instance was created — the server starts the
    /// scheduler before `build_router`, but app instances may be booted
    /// earlier — is visible to every existing guest host.
    pub(super) scheduler_runtime: Arc<Mutex<Option<Arc<dyn ferris_core::ports::SchedulerRuntime>>>>,
    /// Live streams the host is forwarding into `handle-stream` (transport
    /// registry behind the `streams::info` import).
    pub(super) streams: Mutex<HashMap<String, StreamInfo>>,
    /// Per-stream carry-over buffers behind the `streams::state` /
    /// `streams::set-state` imports: the bytes a guest left unconsumed between
    /// two chunks, keyed by `stream-id` and dropped when the stream closes.
    pub(super) stream_buffers: Mutex<HashMap<String, Vec<u8>>>,
    pub(super) current_user: Mutex<Option<User>>,
    /// The deployment defaults `platform.context` reports: site, locale and
    /// timezone. `request-id` in this value is always `None`; the per-operation
    /// id lives in [`Self::request_context`].
    pub(super) context: Mutex<ExecutionContext>,
    /// The facts the inbound HTTP request contributed to the current operation.
    /// Cleared when the call ends, so a job or a stream event reports no
    /// request id.
    pub(super) request_context: Mutex<RequestContext>,
    /// Whether the current plugin operation arrived over a verified client
    /// certificate with no session (mTLS service mode). When set, `ctx()` runs
    /// the engine in the framework's anonymous-but-allowed service context so a
    /// device-authenticated request's plugin docstore calls are not default-
    /// denied (H7 / plan Fase 5). Scoped to one operation by
    /// [`Plugin::handle_request_as`](crate::plugin::Plugin::handle_request_as).
    pub(super) certificate_service: Mutex<bool>,
    /// Outbound-HTTP policy behind the `http::request` import (allow-list,
    /// size caps, timeout, credential-header hygiene). The reqwest client is a
    /// cheap `Arc` clone of the store's one policy.
    pub(super) http: HttpPolicy,
}

impl RealHostApi {
    /// A host with freshly opened process-wide services.
    ///
    /// Kept public for tests and tools that own exactly one host. A pool of
    /// instances must use [`Self::with_shared`] via the store, so the backends
    /// are opened once for the whole app.
    #[must_use]
    pub fn new(pool: Db) -> Self {
        Self::with_shared(HostServices::new(pool))
    }

    /// A host over services another caller already opened (the store's one
    /// [`HostServices`] per plugin install).
    pub(crate) fn with_shared(services: Arc<HostServices>) -> Self {
        Self {
            engine: services.engine.clone(),
            pool: services.pool.clone(),
            job_queue: services.job_queue.clone(),
            scheduler_runtime: Arc::clone(&services.scheduler_runtime),
            streams: Mutex::new(HashMap::new()),
            stream_buffers: Mutex::new(HashMap::new()),
            current_user: Mutex::new(None),
            context: Mutex::new(ExecutionContext::from_environment()),
            request_context: Mutex::new(RequestContext::default()),
            certificate_service: Mutex::new(false),
            http: services.http.clone(),
        }
    }

    /// Install the process's scheduler runtime on this host.
    ///
    /// The slot is shared with the store's `HostServices` (the clones point at
    /// the same `Mutex`), so a host built by a supervisor and a store built by
    /// the server see one runtime. First installation wins; a host without a
    /// runtime answers `scheduler.schedule` with `Unsupported` instead of
    /// building a second engine over the same database.
    #[must_use]
    pub fn with_scheduler_runtime(
        self,
        runtime: std::sync::Arc<dyn ferris_core::ports::SchedulerRuntime>,
    ) -> Self {
        {
            let mut slot = self.scheduler_runtime.lock();
            if slot.is_none() {
                *slot = Some(runtime);
            }
        }
        self
    }

    /// Replace the deployment defaults `platform.context` reports.
    ///
    /// A host that knows its site at boot (a multi-site runner, a test) uses
    /// this instead of the environment fallback; `request_id` is ignored here
    /// because it is per operation.
    pub fn set_execution_context(&self, context: ExecutionContext) {
        let mut stored = self.context.lock();
        stored.site = context.site;
        stored.locale = context.locale;
        stored.timezone = context.timezone;
        stored.request_id = None;
        stored.job_id = None;
    }
}
