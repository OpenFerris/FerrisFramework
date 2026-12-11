//! The unified server: boot sequence, listener lifecycle and shutdown.
//!
//! # Boot order and the feature matrix
//!
//! 1. Publish what this binary compiled ([`crate::host_features`]) so the WIT
//!    layer and the doctor see it.
//! 2. Refuse a configuration that asks for a subsystem the binary lacks
//!    ([`validate_compiled_features`]) — before any pool, listener or task is
//!    created.
//! 3. Reduce the requested roles by `[features]` and by what was compiled
//!    ([`gate_roles`]).
//! 4. Boot the rest in dependency order: PKI → auth → authz → keyring → schema →
//!    seeds → native modules (the email hub boots there) → integrations → router
//!    → plugin network → background roles.
//!
//! Steps that belong to an optional vertical are behind its `#[cfg(feature)]`
//! and are simply absent from a build without it; the sequence above stays
//! readable because each absence has one obvious reason.

use std::future::IntoFuture;
use std::sync::Arc;

use anyhow::Result;
use ferris_api::SessionHandlers;
use ferris_auth::login::{Backend, DbSessionStore, SessionConfig};
use ferris_auth::{ApiKeyManager, AuthState, InvitationStore, UserStore};
#[cfg(feature = "jobs")]
use ferris_jobs::WorkerPool;
use tracing::{info, warn};

#[cfg(feature = "wasm")]
use crate::plugin_net::PluginNetwork;
use crate::roles::ServerRole;
use crate::router::build_router;
use crate::shutdown::{serve_with_drain, shutdown_signal};
use crate::tls::{
    CertificateRevocation, CombinedRevocation, TlsClientInfo, TlsListener, build_server_config,
};

#[cfg(feature = "wasm")]
use super::boot::start_plugin_clock;
use super::boot::{bootstrap_authz, install_secret_keyring};
use super::gating::{gate_roles, validate_compiled_features};
use super::settings::ServerSettings;

/// The unified server.
#[derive(Debug)]
pub struct Server {
    settings: ServerSettings,
}

impl Server {
    pub fn new(settings: ServerSettings) -> Self {
        Self { settings }
    }

    pub fn settings(&self) -> &ServerSettings {
        &self.settings
    }

    /// Start serving. Blocks until shutdown.
    pub async fn run(self) -> Result<()> {
        let mut settings = self.settings;

        // What this binary can serve, published before anything asks. A second
        // install in the same process is a programming error, not a reason to
        // panic: report it and keep the first set.
        if !crate::host_features::install_compiled() {
            warn!(
                "host features were already installed; keeping the first set \
                 (compiled features: `{}`)",
                crate::host_features::installed()
            );
        }

        // Register the `sms` notification provider before any guest can call
        // `io::notify`. A missing `FERRIS_SMS_WEBHOOK_URL` leaves the channel
        // fail-closed; the host logs the disabled state once.
        #[cfg(feature = "wasm")]
        let _ = ferris_wasm::install_sms_from_env();

        // A config that asks for a subsystem this binary lacks is a boot error,
        // never a silent no-op: the process would otherwise report itself
        // healthy while serving less than its configuration declares.
        validate_compiled_features(&settings.config)?;

        // `[features]` is authoritative over `--all`/`server.roles`: a disabled
        // subsystem must not start just because the role was requested. A role
        // whose Cargo feature is missing is removed the same way, with the
        // rebuild hint instead of the feature flag.
        settings.roles = gate_roles(&settings.roles, &settings.config.features)?;
        if settings.roles.is_empty() {
            anyhow::bail!(
                "every requested role was disabled by [features] or was not compiled into this \
                 binary; enable realtime/jobs/scheduler in the config, request the api/web \
                 role, or rebuild with the matching `--features`"
            );
        }
        settings.validate()?;
        let settings = &settings;

        for role in settings.roles.iter() {
            info!("role enabled: {}", role.as_str());
        }

        let pool = match &settings.pool {
            Some(pool) => pool.clone(),
            None => ferris_db::create_pool(&settings.database).await?,
        };

        // §C4: the WASM CPU cap for app plugins only exists while a clock keeps
        // bumping the engine's epoch. The host arms an epoch deadline around
        // every plugin call, and `start_plugin_clock` is what fires it.
        //
        // Idempotent by design: a store built by `ferris serve`/`ferris dev`
        // already started the clock during its preload, so this is a no-op
        // there and only a safety net for a store built elsewhere. It runs
        // *before* `build_router`, which calls each app's `describe()` to
        // register its methods and routes, so that boot-time guest work is
        // capped in both cases.
        #[cfg(feature = "wasm")]
        let epoch_clock = start_plugin_clock(settings.plugins.as_ref());

        // Phase 3 / H2: load the internal CA when configured and register it as
        // the process-wide `pki` provider *before* anything can call the plugin
        // imports. The same handle doubles as the TLS revocation store (below),
        // so a certificate revoked through the plugin is refused at the next
        // handshake rather than merely by a later permission check.
        //
        // Without the `wasm` feature the CA still loads: it is the revocation
        // store for mTLS, which an API-only deployment can use on its own. Only
        // the guest-facing provider registration is compiled out.
        let pki = match settings.config.server.pki.as_ref() {
            Some(cfg) => {
                let pki = crate::pki::HostPki::load(cfg, pool.clone()).await?;
                #[cfg(feature = "wasm")]
                if !ferris_wasm::set_pki_provider(pki.clone()) {
                    anyhow::bail!("a pki provider was already registered");
                }
                info!(
                    "pki: internal CA loaded from {:?} (default TTL {}s)",
                    cfg.ca_cert_path, cfg.default_ttl_seconds
                );
                Some(pki)
            }
            None => None,
        };

        // The single session stack: `tower-sessions` over `tab_session_store`
        // plus the `axum-login` backend. There is no JWT and no second store.
        // The cookie is `__Host-ferris_session` whenever TLS is configured, or
        // whenever the public origin is `https://` (a proxy that terminates TLS
        // forwards plain HTTP to this process). Only the plain-HTTP/plain-dev
        // profile gets the plain name, because a `Secure` cookie is dropped
        // there. `detect_secure` keeps that decision in one testable place.
        let session_config = SessionConfig::default()
            .with_secure(SessionConfig::detect_secure(
                settings.config.server.tls.is_some(),
                settings.config.server.external_url.as_deref(),
            ))
            .with_timeout_minutes(settings.config.auth.session_timeout_minutes)
            .with_idle_timeout_minutes(settings.config.auth.session_idle_timeout_minutes)
            .with_max_sessions_per_user(settings.config.auth.max_sessions_per_user);
        let session_store = DbSessionStore::new(pool.clone());
        session_store.ensure_table().await?;
        // AUTH-03: expired rows used to accumulate until the concurrent-session
        // cap counted them as live. The first tick also sweeps at boot.
        let _ = session_store.spawn_cleanup_task(std::time::Duration::from_secs(600));
        // The `[auth]` password policy is installed *before* `Backend::init`
        // (which calls `UserStore::init`): that call also tries to install the
        // default hasher, but `set_password_hasher` keeps the first function
        // pointer, so the configured policy wins. The backend gets the same
        // `PasswordConfig`, or its rehash check would disagree with the hasher
        // and every login would rehash forever.
        let password_config = ferris_auth::PasswordConfig::from_auth_config(&settings.config.auth);
        if !ferris_auth::password::install_password_policy(password_config.clone()) {
            warn!("a password policy was already installed; keeping the first one");
        }
        if !ferris_core::password::set_password_hasher(
            ferris_auth::password::hash_password_configured,
        ) {
            warn!(
                "a password hasher was already installed; the configured policy will not be \
                 used for `Password` document fields"
            );
        }
        let backend = Backend::new(pool.clone()).with_password_config(password_config);
        // Creates the user table and keeps the hasher installed above.
        backend.init().await?;
        let api_key_manager = ApiKeyManager::with_db(pool.clone());
        api_key_manager.init().await?;
        // Invitations are documents too; `init` registers the declaration and
        // refreshes the table so a release that added a column is picked up.
        InvitationStore::new(pool.clone()).init().await?;
        let auth_state = AuthState::new(session_config.clone())
            .with_session_store(session_store.clone())
            // Resolve API-key owners (roles included) from the users table so a
            // key authenticates as the real caller; the cookie path resolves
            // through the backend instead.
            .with_user_validator(Arc::new(UserStore::new(pool.clone())))
            // Accept the Frappe `Authorization: token <key>:<secret>` scheme
            // (AUTH2). Keys are documents, so the same table backs issue and
            // verify.
            .with_api_keys(Arc::new(api_key_manager));
        let session_handlers =
            SessionHandlers::new(session_config, session_store.clone(), pool.clone())
                // Wire the login gate + MFA self-service to the operator's policy
                // (`max_login_attempts`, `lockout_duration_minutes`,
                // `mfa_issuer`).
                .with_auth_config(&settings.config.auth);

        // Native modules: the registry is built before the authz bootstrap so
        // the DocTypes declared by optional verticals are part of the same
        // policy install. Boot happens after the shared services exist.
        let modules = crate::router::modules::native_modules(&settings.config.features);

        // Permission policies, before anything can serve a request.
        //
        // Order matters and is the reason this is not inside `build_router`:
        // only DocTypes already in the registry are translated, and the framework
        // ones are registered eagerly by `register_doctypes`, so registration
        // has to happen first. `build_router` calls it too — it is idempotent —
        // but by then the engine would already exist with the core DocTypes
        // missing from it. The pool makes the persisted Role Permissions rows
        // part of the same rebuild.
        let policies = bootstrap_authz(&pool, settings.policy_path.as_deref(), &modules)
            .await
            .map_err(|e| anyhow::anyhow!("authz bootstrap failed: {e}"))?;
        info!(
            "authz: {} DocTypes registered, {} with declared rules, {} statements installed, {} rules skipped",
            policies.doctypes,
            policies.doctypes_with_rules,
            policies.statements,
            policies.skipped.len()
        );
        for line in policies.skipped_lines() {
            warn!("authz: skipped a declared rule — {line}");
        }

        // `Secret` fields (H3) need their AEAD keyring installed before any
        // connector can load a credential. The catalogue is registered by now,
        // which is what lets the warning name the real situation instead of
        // guessing.
        install_secret_keyring(&settings.config)?;

        // Mirror the schema registry into `tabDocType` — the DocType DocType —
        // so the schema is queryable through the ordinary engine, next to the
        // Singles. Never fatal: a bad declaration is logged, like a failed seed.
        let synced = ferris_document::DoctypeStore::new(&pool)
            .sync_registry()
            .await;
        info!(
            "schema: {} DocTypes stored in the DocType table",
            synced.synced.len()
        );
        for line in &synced.warnings {
            warn!("schema: could not store a DocType — {line}");
        }

        // Materialise the Single DocTypes (the install-wide settings) with their
        // declared defaults, before any host logic reads them. This is what lets
        // the global search, the scheduler and the web shell read real values
        // instead of an empty row, and what the Desk opens on.
        let seeds = ferris_api::seed_singletons(&pool).await;
        info!(
            "settings: {} Single DocTypes materialised",
            seeds.seeded.len()
        );
        for line in &seeds.warnings {
            warn!("settings: could not seed a Single — {line}");
        }

        // The reference rows every `Link` points at: one `Module Def` per
        // declared module and one `Language` per advertised locale. Without
        // them the workspace module links dangle and the language pickers open
        // empty on a fresh install.
        let languages: Vec<String> = settings
            .i18n
            .supported()
            .iter()
            .map(|locale| locale.as_str().to_string())
            .collect();
        let reference = ferris_api::seed_reference_data(&pool, &languages).await;
        info!(
            "reference: {} module(s), {} language(s) seeded",
            reference.modules, reference.languages
        );
        for line in &reference.warnings {
            warn!("reference: could not seed a row — {line}");
        }

        // LDAP login: read and validate `LDAP Settings` once, after the Singles
        // are materialised and the secret keyring is installed (the service
        // bind password is a recoverable `Secret`). A missing/disabled row
        // installs no provider, so `/api/auth/login` never touches LDAP. An
        // enabled but invalid row fails boot: starting with the directory
        // silently disabled would leave the local password as an unintended
        // fallback.
        #[cfg(feature = "integrations")]
        let session_handlers = {
            let context = ferris_integrations::runtime::IntegrationsContext::new(pool.clone())
                .with_features(settings.config.features.clone());
            match ferris_integrations::runtime::ldap::provider::LdapLoginProvider::from_context(
                &context,
            )
            .await
            {
                Ok(Some(provider)) => {
                    info!("LDAP login enabled from LDAP Settings");
                    session_handlers.with_external_login(Arc::new(provider))
                }
                Ok(None) => session_handlers,
                Err(error) => {
                    anyhow::bail!("LDAP Settings is enabled but invalid: {error}");
                }
            }
        };

        // Audit sink: the events are emitted by `ferris-api` (login/logout),
        // `ferris-files` (file reads) and the CLI (app lifecycle), which cannot
        // depend on the host. The sink spawns the write so a slow insert never
        // delays the operation it describes; without it, `record` is a no-op.
        // The document-write observer is a second, synchronous producer: it
        // must run inside the write's task to read the ambient user/app/job.
        crate::observability::install_document_audit(&pool);
        crate::form_tour_hooks::install(&pool);
        let audit_pool = pool.clone();
        let installed = ferris_core::audit::set_sink(std::sync::Arc::new(move |event| {
            let pool = audit_pool.clone();
            let event = event.clone();
            tokio::spawn(async move {
                match event {
                    ferris_core::audit::AuditEvent::Login { user, ip } => {
                        crate::observability::record_activity(
                            &pool,
                            "login",
                            &user,
                            &ip,
                            "Signed in",
                        )
                        .await;
                    }
                    ferris_core::audit::AuditEvent::Logout { user, ip } => {
                        crate::observability::record_activity(
                            &pool,
                            "logout",
                            &user,
                            &ip,
                            "Signed out",
                        )
                        .await;
                    }
                    ferris_core::audit::AuditEvent::LoginFailed { user, ip } => {
                        crate::observability::record_activity(
                            &pool,
                            "login_failed",
                            &user,
                            &ip,
                            "Login refused",
                        )
                        .await;
                    }
                    ferris_core::audit::AuditEvent::FileAccess {
                        user,
                        file_type,
                        reference,
                    } => {
                        crate::observability::record_access(&pool, &user, &file_type, &reference)
                            .await;
                    }
                    ferris_core::audit::AuditEvent::AppLifecycle {
                        app,
                        action,
                        principal,
                    } => {
                        crate::observability::record_activity(
                            &pool,
                            &format!("app_{action}"),
                            &principal,
                            "",
                            &format!("App `{app}`: {action}"),
                        )
                        .await;
                    }
                    // The document observer writes synchronously (it needs the
                    // write's task scopes); this branch exists for an embedder
                    // that records the same event through the sink.
                    ferris_core::audit::AuditEvent::DocumentWrite {
                        actor,
                        app,
                        doctype,
                        name,
                        action,
                    } => {
                        let event = ferris_core::audit::AuditEvent::DocumentWrite {
                            actor,
                            app,
                            doctype,
                            name,
                            action,
                        };
                        if let Err(error) =
                            crate::observability::record_document_write(&pool, &event, None, None)
                                .await
                        {
                            tracing::warn!(%error, "document audit write failed");
                        }
                    }
                }
            });
        }));
        if !installed {
            warn!("audit: a sink is already installed; activity rows go to that one");
        }

        // `System Settings` is the install-wide switchboard. Read after the seed,
        // so the row (with its `enable_scheduler` default of `1`) is guaranteed
        // to exist and the host never has to treat "not yet materialised" as a
        // third state. Only the scheduler role reads it.
        #[cfg(feature = "scheduler")]
        let scheduler_enabled = ferris_api::DocStore::get_single_system(&pool, "System Settings")
            .await
            .ok()
            .and_then(|settings| {
                settings
                    .get("enable_scheduler")
                    .and_then(ferris_core::Value::as_bool)
            })
            .unwrap_or(true);

        // The default job queue is built before the modules boot, so the
        // `QueuePort` handle is available to a module's `boot` and not only to
        // the worker/scheduler started later. A process that can *produce* a
        // job needs the handle too: the API node enqueues prepared reports
        // even when the worker runs in another process.
        #[cfg(feature = "jobs")]
        let app_queue = if settings.roles.has(ServerRole::Worker)
            || settings.roles.has(ServerRole::Scheduler)
            || settings.roles.has(ServerRole::Api)
        {
            Some(crate::background::build_default_queue(settings, &pool).await?)
        } else {
            None
        };

        // The installed runtime port is the seam the email hub enqueues and
        // reads counters through; the vertical never names `ferris-jobs`.
        #[cfg(feature = "jobs")]
        let job_port = app_queue
            .as_ref()
            .map(|queue| std::sync::Arc::new(ferris_jobs::ports::JobQueuePort::new(queue.clone())));

        // The wasm host reuses this process's one queue instead of opening its
        // own over the same backend: a guest `jobs.*` call and the worker below
        // must share one pool. The store's services may already exist (the CLI
        // boots the apps before `Server::run`), so the installation replaces
        // their standalone fallback. Done before `build_router` mounts the
        // plugin methods, so no request can reach a host with the old queue.
        #[cfg(all(feature = "jobs", feature = "wasm"))]
        if let (Some(queue), Some(plugins)) = (app_queue.as_ref(), settings.plugins.as_ref()) {
            plugins.with_job_queue(queue.clone());
        }

        // Email transport: the `email` module builds the hub in its `boot`
        // from this configuration, database and the installed job runtime.
        // `build_router` then publishes it as the `EmailTransport`, and the
        // worker below drains the same `email` queue. A disabled `email`
        // feature leaves the hub, the pollers and the worker absent.

        // `print`, `report` and `search` are enforced by the API router (the
        // routes are not mounted) and `webhooks` by the integrations runtime's
        // document hooks; no separate boot warning is needed here.

        // Tags: mount the document-event hooks that keep the `Tag` catalogue
        // and the `Tag Link` associations in step with every saved document's
        // standard `tags` field. Registered here, after the catalog above, and
        // idempotent like the integrations install so a hot reload or a plugin
        // that adds DocTypes can re-run it.
        ferris_api::tags::install(pool.clone());
        // Report filters: refuse a `Report` row whose declarative `filters`
        // JSON the runner could not use. Same idempotent install point as the
        // tag hooks above, after the catalog is registered.
        ferris_api::report_filters::install();

        let handles = ferris_core::ports::ServiceHandles::new();
        // The dispatcher the worker will claim from is built here and handed to
        // the modules at boot: each vertical registers the job types it owns
        // (`ServiceHandles::job_registry`), and the worker starts from the
        // snapshot once every module has booted.
        let job_registry = std::sync::Arc::new(ferris_jobs::ports::DispatcherRegistry::new(
            ferris_jobs::JobDispatcher::new(),
        ));
        handles.install_job_registry(job_registry.clone());
        // The runtime ports a module consumes instead of naming a vertical. The
        // clock and the egress policy are host-wide; the egress defaults are the
        // strict ones (no unrestricted calls, no private targets), and a caller
        // that holds a grant builds its own policy for that call.
        handles.install_clock(std::sync::Arc::new(ferris_core::ports::SystemClock));
        handles.install_egress(std::sync::Arc::new(
            crate::plugin_net::egress::EgressPolicy::from_env(false, false),
        ));
        handles.install_notifier(crate::router::notifier::realtime_notifier());
        #[cfg(feature = "jobs")]
        if let Some(port) = &job_port {
            handles.install_queue(port.clone());
            handles.install_jobs(port.clone());
        }

        // The scheduler starts after the modules boot (wave 2 moves that earlier);
        // the clone reaches the same `OnceLock`s, so a later installation is
        // visible to everything that kept the bag.
        let late_handles = handles.clone();
        let service_ctx = ferris_api::ServiceContext {
            db: pool.clone(),
            auth: auth_state.clone(),
            config: std::sync::Arc::new(settings.config.clone()),
            features: settings.config.features.clone(),
            roles: ferris_api::ServiceRoles {
                api: settings.roles.has(ServerRole::Api),
                web: settings.roles.has(ServerRole::Web),
                realtime: settings.roles.has(ServerRole::Realtime),
                worker: settings.roles.has(ServerRole::Worker),
                scheduler: settings.roles.has(ServerRole::Scheduler),
            },
            handles,
        };
        // The scheduler starts before the modules boot so a vertical can see
        // the runtime handle in `Module::boot` (wave 2). It is gated by
        // `System Settings.enable_scheduler`, so an operator can stop cron jobs
        // from the Desk without relaunching the process under a new role set.
        #[cfg(feature = "scheduler")]
        let scheduler_started: Option<std::sync::Arc<ferris_scheduler::Scheduler>> = {
            let scheduler_role = settings.roles.has(ServerRole::Scheduler);
            if scheduler_role && !scheduler_enabled {
                warn!(
                    "scheduler role enabled but System Settings.enable_scheduler is off — \
                     no scheduled jobs will run"
                );
            }
            if scheduler_role && scheduler_enabled {
                let job_runtime: std::sync::Arc<dyn ferris_core::ports::JobRuntime> = job_port
                    .clone()
                    .expect("the background role built the default queue above");
                let started =
                    crate::background::start_scheduler(settings, &pool, job_runtime).await?;
                late_handles.install_scheduler(started.clone());
                Some(started)
            } else {
                None
            }
        };

        #[cfg(any(feature = "jobs", feature = "scheduler"))]
        let observability_sources = crate::observability::Sources {
            #[cfg(feature = "jobs")]
            queue: app_queue.clone(),
            #[cfg(feature = "scheduler")]
            scheduler: scheduler_started.clone(),
        };
        #[cfg(any(feature = "jobs", feature = "scheduler"))]
        crate::observability::install_sources(observability_sources);

        modules
            .boot(&service_ctx)
            .await
            .map_err(|error| anyhow::anyhow!("native module boot failed: {error}"))?;

        // The email module installed its hub during boot. Publish the mailer
        // bridge the host's recovery/invitation links and the integrations
        // runtime consume; a disabled `email` feature leaves no hub.
        #[cfg(feature = "email")]
        let email_hub = ferris_email::hub();
        #[cfg(feature = "email")]
        if let Some(mailer) = email_hub
            .as_deref()
            .and_then(ferris_email::email_hub_mailer)
        {
            late_handles.install_mailer(Arc::new(mailer));
        }
        // Recovery and invitation links leave through the host mailer. It only
        // exists once the email hub registered it, so attach it to the owned
        // session handlers here, before `build_router` consumes them.
        let session_handlers = match late_handles.mailer() {
            Some(mailer) => session_handlers.with_mailer(mailer),
            None => session_handlers,
        };

        // Integrations runtime: mount the document-event hooks (webhooks,
        // automation, assignment, milestones). `bootstrap_authz` above has
        // registered the integration DocTypes, so every hook target resolves;
        // `install` is idempotent and re-running it later covers DocTypes that
        // appear after boot. This runs after module boot so the email hub (and
        // its queue) exists before the mailer bridge is built.
        #[cfg(all(feature = "integrations", not(feature = "email")))]
        let integrations_state =
            ferris_integrations::runtime::IntegrationsContext::new(pool.clone())
                // `webhooks = false` skips only webhook dispatch; automation,
                // assignment, milestones and push keep running (the hook layer
                // reads the flag).
                .with_features(settings.config.features.clone());
        // The mailer bridge needs both halves: an email queue to enqueue on and
        // the integrations runtime to call it.
        #[cfg(all(feature = "integrations", feature = "email"))]
        let integrations_state =
            ferris_integrations::runtime::IntegrationsContext::new(pool.clone())
                .with_features(settings.config.features.clone())
                .with_mailer(crate::background::integrations_mailer(email_hub.as_deref()));
        // The dispatcher takes its own copy of the context: `install` consumes
        // one, the worker registers handlers from the other. Both exist only when
        // both features do, so a build without a background role consumes the
        // single copy instead of cloning into a value it then drops.
        #[cfg(all(feature = "integrations", feature = "jobs"))]
        let integrations_worker = integrations_state.clone();
        #[cfg(feature = "integrations")]
        ferris_integrations::runtime::install(integrations_state);

        let bg_pool = pool.clone();
        // The plugin network needs the same `AuthState` the router gates sessions
        // with; `build_router` consumes its copy below.
        #[cfg(feature = "wasm")]
        let auth_state_for_network = auth_state.clone();
        let app = build_router(
            settings,
            pool,
            service_ctx.handles.clone(),
            auth_state,
            session_handlers,
            backend,
            session_store,
            &modules,
        )
        .await;

        // The sockets an app declared. Registered before the listener
        // accepts, so an `io::connect-stream` from a request never finds the
        // service missing. The transport owns outbound TCP/TLS streams, the
        // listeners declared as `%stream` routes, and the dedicated TLS listener
        // that serves `tls-server` routes with the app's own certificate.
        #[cfg(feature = "wasm")]
        let _plugin_network = match settings.plugins.clone() {
            Some(plugins) => {
                PluginNetwork::start(settings, &plugins, &auth_state_for_network).await
            }
            None => PluginNetwork::default(),
        };

        // Mirror the compiled workspace registry into `tabWorkspace` — the
        // Workspace DocType — so the desk is backed by documents the Desk can
        // list and inspect, not by the in-memory registry alone. Must run after
        // `build_router` registered the workspace catalog. Never fatal: a bad
        // declaration is logged, like a failed schema sync.
        let seeded_workspaces = ferris_api::seed_workspaces(&bg_pool).await;
        info!(
            "workspaces: {} stored in the Workspace table",
            seeded_workspaces.seeded.len()
        );
        for line in &seeded_workspaces.warnings {
            warn!("workspaces: could not store a Workspace — {line}");
        }

        // Background roles own their tasks for the whole server lifetime; they
        // are shut down after the listener stops.
        #[cfg(feature = "jobs")]
        let mut worker_pool: Option<WorkerPool> = None;

        // SRV7: the observability snapshot needs the same queue and scheduler
        // the background roles built, but only for reading.
        #[cfg(feature = "jobs")]
        let mut observability_queue = None;
        #[cfg(feature = "scheduler")]
        let scheduler: Option<Arc<ferris_scheduler::Scheduler>> = scheduler_started;

        #[cfg(feature = "jobs")]
        if settings.roles.has(ServerRole::Worker) || settings.roles.has(ServerRole::Scheduler) {
            // SRV4: the email hub is built for **either** background role, so
            // its consumer must run for either role too. Before this, a
            // scheduler-only process accepted integrations mail into a queue
            // nothing drained, and reported success.
            let mut combined = WorkerPool::new();
            // SRV10: one default queue shared by the app worker and the
            // scheduler, instead of each building its own client and `init()`.
            let app_queue = app_queue
                .clone()
                .expect("the background role built the default queue above");
            #[cfg(feature = "email")]
            if let Some(hub) = email_hub.as_ref() {
                let email_queue = crate::background::build_email_queue(settings, &bg_pool).await?;
                combined = crate::background::start_email_worker(settings, hub, email_queue);
            }
            observability_queue = Some(app_queue.clone());
            // A14: any process that can *produce* jobs (worker or scheduler)
            // also *consumes* the default queue, or scheduled jobs accumulate
            // forever. The plain worker role gets it alongside the email one;
            // the scheduler role becomes self-contained like Frappe's.
            let app_worker = crate::background::start_app_worker(
                settings,
                &bg_pool,
                app_queue.clone(),
                &job_registry,
                #[cfg(feature = "integrations")]
                integrations_worker,
                #[cfg(feature = "wasm")]
                settings.plugins.clone(),
            )
            .await?;
            combined.add_worker(app_worker);
            worker_pool = Some(combined);
        }

        // SRV7: the mirrors are `ObservabilityModule`'s lifecycle now. The
        // composition root only installs the stores they read, before boot.
        let _ = bg_pool;

        let listener = tokio::net::TcpListener::bind((settings.host.as_str(), settings.port))
            .await
            .map_err(|e| {
                anyhow::anyhow!("failed to bind {}:{}: {}", settings.host, settings.port, e)
            })?;
        let addr = listener.local_addr()?;
        let (shutdown_started_tx, mut shutdown_started_rx) = tokio::sync::watch::channel(false);

        // Terminate TLS in-process when configured. The client identity travels
        // as `ConnectInfo<TlsClientInfo>`, so the identity is attached to the
        // connection the moment the handshake completes — before any route runs.
        match settings.config.server.tls.as_ref() {
            Some(tls) => {
                // Combine the internal CA's ledger with any operator-supplied
                // store: both must be able to refuse a handshake, and neither
                // should silently override the other.
                let mut revocation_stores: Vec<Arc<dyn CertificateRevocation>> = Vec::new();
                if let Some(pki) = &pki {
                    revocation_stores.push(pki.clone());
                }
                if let Some(operator) = &settings.revocation {
                    revocation_stores.push(operator.clone());
                }
                let revocation: Option<Arc<dyn CertificateRevocation>> =
                    if revocation_stores.is_empty() {
                        None
                    } else {
                        Some(Arc::new(CombinedRevocation::new(revocation_stores)))
                    };
                let tls_config = build_server_config(tls, revocation)?;
                let listener = TlsListener::new(listener, tls_config);
                info!("ferris server listening on {addr} (https)");
                let serve = axum::serve(
                    listener,
                    app.into_make_service_with_connect_info::<TlsClientInfo>(),
                )
                .with_graceful_shutdown(shutdown_signal(shutdown_started_tx.clone()))
                .into_future();
                serve_with_drain(
                    serve,
                    &mut shutdown_started_rx,
                    crate::shutdown::DRAIN_TIMEOUT,
                )
                .await?;
            }
            None => {
                info!("ferris server listening on {addr}");
                // SEC-08: without `ConnectInfo` the audit row has no peer and
                // every forwarding header is (correctly) ignored. Plain HTTP
                // still needs the real peer so a trusted proxy can be
                // distinguished from a direct client.
                let serve = axum::serve(
                    listener,
                    app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
                )
                .with_graceful_shutdown(shutdown_signal(shutdown_started_tx.clone()))
                .into_future();
                serve_with_drain(
                    serve,
                    &mut shutdown_started_rx,
                    crate::shutdown::DRAIN_TIMEOUT,
                )
                .await?;
            }
        }

        // Stop the WASM epoch clock with the listener. The observability
        // mirrors are `ObservabilityModule`'s task and stop in its `shutdown`,
        // which the registry runs below.
        #[cfg(feature = "wasm")]
        if let Some(clock) = epoch_clock {
            clock.abort();
        }

        // Shut the background roles down once the listener stops.
        #[cfg(feature = "jobs")]
        if let Some(mut worker_pool) = worker_pool {
            worker_pool.shutdown().await;
        }
        #[cfg(feature = "scheduler")]
        if let Some(scheduler) = scheduler {
            scheduler.shutdown().await?;
        }
        modules.shutdown(&service_ctx).await;

        Ok(())
    }
}
