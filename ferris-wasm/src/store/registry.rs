//! The store itself: the app registry, its atomic swap and the shared runtime.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, mpsc};

use anyhow::Result;
use parking_lot::RwLock;
use tracing::{info, warn};

use crate::Plugin;
use crate::host_impl::{HostServices, RealHostState};
use crate::metrics::AppMetrics;
use crate::plugin::PluginPool;
use crate::runtime::SharedRuntime;
use ferris_auth::User;
use ferris_db::Db;
use ferris_document::naming::NamingSeriesStore;

/// The app plugins the host serves, keyed by name and atomically swappable.
///
/// A multi-app install registers every loaded component: `/plugins/{name}`,
/// method dispatch and UI assets resolve the app that declared them instead of
/// only the most recently loaded one (SRV17). The single-app accessors
/// ([`Self::loaded`], [`Self::describe`], [`Self::methods`]) keep addressing
/// the most recent swap for backwards compatibility.
pub struct PluginStore {
    pub(super) runtime: Arc<SharedRuntime>,
    pub(super) pool: Db,
    /// Name → the live instances of that app.
    ///
    /// One pool per app, holding one or more instances (`RuntimeConfig::
    /// instances_per_app` plus any per-app override). The default size is one,
    /// which is the historical behaviour: every call is serialized on the app's
    /// single store.
    pub(super) plugins: RwLock<HashMap<String, Arc<PluginPool>>>,
    /// Apps that are only registered for metadata/UI here: their component is
    /// loaded in the host store so themes/workspaces/widgets/config/assets are
    /// applied, but the request path runs in the app's own process. The router
    /// must not dispatch in-process methods/routes/events for them.
    pub(super) process_only: RwLock<std::collections::HashSet<String>>,
    /// Per-app pool sizes, overriding `RuntimeConfig::instances_per_app`.
    ///
    /// Cleared by nothing on purpose: a reload keeps the operator's choice for
    /// the app, and an app that disappears keeps a harmless entry.
    pub(super) app_instances: RwLock<HashMap<String, usize>>,
    /// The `describe()` projection of every app, kept after [`Self::unload`].
    ///
    /// A metadata-only app has no live instance after boot, but `/plugins/{name}`
    /// and the Desk still need its descriptor. Execution apps keep the same
    /// cache so a descriptor read never re-enters the guest.
    pub(super) descriptors:
        RwLock<HashMap<String, crate::ferris::framework::descriptor::Descriptor>>,
    /// Runtime routes and methods loaded from each app world's fixture rows.
    pub(super) host_definitions: RwLock<HashMap<String, Arc<crate::descriptor::HostDefinitions>>>,
    /// Name of the most recently swapped app; the default for the name-less
    /// accessors (doctype events, jobs, `describe`).
    pub(super) current: RwLock<Option<String>>,
    /// `DocTypes` already persisted and hooked into the engine, keyed by
    /// `(app, doctype)` and mapped to the fingerprint of the meta they were
    /// registered from (so a `DocType` edited while the dev server runs
    /// re-registers on the next reload). The app is part of the key: two apps
    /// declaring the same name must not silently skip one another.
    pub(super) synced: Mutex<HashMap<(String, String), String>>,
    /// `doctype_event`s that hit the instance while busy are written to the
    /// durable outbox (`app_event_outbox`) instead of an in-memory queue; this
    /// flag says the table and its indexes were already ensured.
    pub(super) outbox_ready: AtomicBool,
    /// Whether `tab_series` was already prepared ([`Self::new`] does it once).
    ///
    /// Registration must not run its `ensure_table` while the event drainer is
    /// querying: SQLite has a single effective connection, so two setup DDLs
    /// racing for it surface as `pool exhausted`. Preparing it before any
    /// drainer can start removes the race from the request path; this flag is
    /// what lets the registration skip the round-trip, and a store whose
    /// construction failed keeps it `false` so the first registration retries
    /// and still fails closed.
    pub(super) naming_ready: AtomicBool,
    /// Whether a registration pass already completed.
    ///
    /// The load paths start the event drainer as soon as the component is
    /// swapped, but the caller registers the app's `DocTypes` right after that.
    /// A drainer started while this is `false` waits for the caller instead of
    /// competing for the database connection (bounded by a short grace period).
    pub(super) registration_complete: AtomicBool,
    /// Wakes the drainer once the post-swap registration finished.
    pub(super) drainer_gate: OnceLock<mpsc::Sender<()>>,
    /// Wakes the drainer the moment an event is enqueued (set once).
    pub(super) wake: OnceLock<mpsc::Sender<()>>,
    /// Process-local delivery counters, exposed by
    /// [`super::outbox::EventOutboxSnapshot`]. They are diagnostics only: the
    /// durable truth is the `app_event_outbox` table.
    pub(super) events_enqueued: AtomicU64,
    pub(super) events_delivered: AtomicU64,
    pub(super) events_retried: AtomicU64,
    pub(super) events_dead: AtomicU64,
    pub(super) events_enqueue_failed: AtomicU64,
    /// Component bytes per app, so a trapped instance can be replaced by a
    /// fresh one ([`Self::recover_after_trap`]). Shared as an `Arc<[u8]>`: the
    /// CLI hands over the buffer it just read (`*_owned` loaders) and recovery
    /// clones the `Arc`, never the bytes. Absent for a component that arrived
    /// through a path that did not go through the store.
    pub(super) sources: Mutex<HashMap<String, Arc<[u8]>>>,
    /// Name → component compiled and link-checked once for that app.
    ///
    /// An unchanged reload and a trap recovery instantiate from this entry
    /// instead of recompiling and re-typechecking the component; different
    /// bytes (or a different linker shape) replace it, so it holds at most one
    /// component per app. Removed by [`Self::unload`].
    pub(super) prepared: Mutex<HashMap<String, Arc<super::prepared::PreparedApp>>>,
    /// Component compilations performed for this store (cache misses).
    ///
    /// Only the unit tests read it: a reload or recovery that reuses a prepared
    /// entry must leave it unchanged.
    pub(super) compilations: AtomicU64,
    /// Directory that holds every app world (`plugins/`); `None` for a store
    /// that hosts no apps (tools, tests).
    pub(super) worlds: Option<std::path::PathBuf>,
    /// The service principal of each app, resolved from its world's
    /// `plugin.toml` request and `grants.toml` approval at boot.
    pub(super) service_users: RwLock<HashMap<String, User>>,
    /// Surface keys (`doctype:<name>`, `job:<type>`) already reported as
    /// unowned or ambiguous, so the event path logs once per name instead of
    /// once per document. Cleared on a swap: a reload can give the surface an
    /// owner, and the new situation deserves its own line.
    pub(super) noticed: parking_lot::Mutex<HashSet<String>>,
    /// Process-wide host services (job queue, database engine, config DDL and
    /// HTTP policy) opened lazily once and shared by every instance of every
    /// app, and by trap recovery. `None` until the first instance needs it, so
    /// a store that hosts no app never opens Redis or migrates a table.
    pub(super) host_services: OnceLock<Arc<HostServices>>,
    /// The job queue the composition root installed, if any.
    ///
    /// `None` keeps the historical fallback (open one from `REDIS_URL` or the
    /// `jobs` table); a server passes its one queue so the host does not open a
    /// second connection pool over the same backend. Installed through
    /// [`Self::with_job_queue`], which also reaches services that were opened
    /// before the server built its queue.
    pub(super) job_queue: parking_lot::Mutex<Option<Arc<ferris_jobs::JobQueue>>>,
    /// `ferris dev` only: a rebuilt instance must keep trusting the manifest
    /// after a trap, because the dev approval lives in memory and has no
    /// `grants.toml` to re-read.
    pub(super) dev_trust_declared: AtomicBool,
}

impl PluginStore {
    /// Create an empty store over a fresh manager bound to the shared runtime.
    ///
    /// Starting the epoch clock here (rather than only in `Server::run`) is
    /// what covers the boot path: the CLI compiles, instantiates and describes
    /// every app before the server exists, and without a live clock the epoch
    /// deadline those calls arm never fires. The call is idempotent, so the
    /// server's boot seam is a no-op for a store that already started one.
    ///
    /// The naming-series table is prepared here too, **before any event drainer
    /// can start**. SQLite only affords one connection
    /// (`ferris_db::pool::SQLITE_SINGLE_WRITER_CONNECTIONS`), so letting the
    /// first `register_app_doctypes` create the table while the drainer is
    /// already querying the outbox exhausted the pool deterministically. A
    /// failure is not fatal here: the flag stays `false`, so the first
    /// registration retries the DDL and still fails closed.
    ///
    /// A **current-thread** tokio runtime cannot drive this: the pool's
    /// connection-return tasks live on that runtime and are parked while this
    /// synchronous constructor blocks on the setup runtime, so the acquire
    /// would only time out. There the flag stays `false` and the first
    /// registration (which runs after an await) prepares the table instead,
    /// still before the drainer gate opens.
    #[must_use]
    pub fn new(runtime: Arc<SharedRuntime>, pool: Db) -> Self {
        if runtime.config().enable_epoch_interrupts && runtime.ensure_epoch_clock().is_none() {
            // `ensure_epoch_clock` returns `None` when there is no tokio
            // context to spawn on (the caller can retry later) or when a clock
            // is already running for this runtime. Either way this store did not
            // start the clock: without one, a guest that loops forever is never
            // interrupted and every call deadline is inert.
            tracing::warn!(
                "the wasm epoch clock is not running for this store (no tokio \
                 context or an existing clock); guest call deadlines will not \
                 fire unless another boot path starts it"
            );
        }
        let on_current_thread = tokio::runtime::Handle::try_current().is_ok_and(|handle| {
            handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::CurrentThread
        });
        let naming_ready = if on_current_thread {
            false
        } else {
            match crate::setup::block_on(NamingSeriesStore::ensure_table(&pool)) {
                Ok(()) => true,
                Err(error) => {
                    warn!(
                        error = %error,
                        "naming series table not prepared; the first registration retries it"
                    );
                    false
                }
            }
        };
        Self {
            runtime,
            pool,
            plugins: RwLock::new(HashMap::new()),
            process_only: RwLock::new(std::collections::HashSet::new()),
            app_instances: RwLock::new(HashMap::new()),
            descriptors: RwLock::new(HashMap::new()),
            host_definitions: RwLock::new(HashMap::new()),
            current: RwLock::new(None),
            synced: Mutex::new(HashMap::new()),
            outbox_ready: AtomicBool::new(false),
            naming_ready: AtomicBool::new(naming_ready),
            registration_complete: AtomicBool::new(false),
            drainer_gate: OnceLock::new(),
            wake: OnceLock::new(),
            events_enqueued: AtomicU64::new(0),
            events_delivered: AtomicU64::new(0),
            events_retried: AtomicU64::new(0),
            events_dead: AtomicU64::new(0),
            events_enqueue_failed: AtomicU64::new(0),
            sources: Mutex::new(HashMap::new()),
            prepared: Mutex::new(HashMap::new()),
            compilations: AtomicU64::new(0),
            worlds: None,
            service_users: RwLock::new(HashMap::new()),
            noticed: parking_lot::Mutex::new(HashSet::new()),
            host_services: OnceLock::new(),
            job_queue: parking_lot::Mutex::new(None),
            dev_trust_declared: AtomicBool::new(false),
        }
    }

    /// Make this store trust each app's declared capabilities, for
    /// `ferris dev` only.
    ///
    /// A real deployment writes `grants.toml`; development has no install step,
    /// so the dev loop sets this flag and approves the current instances. A
    /// trap recovery re-applies the same dev approval to the rebuilt instance.
    /// Mark `name` as a process-only app (metadata/UI here, execution there).
    pub fn mark_process_only(&self, name: &str) {
        self.process_only.write().insert(name.to_string());
    }

    /// Whether `name` executes in its own process.
    #[must_use]
    pub fn is_process_only(&self, name: &str) -> bool {
        self.process_only.read().contains(name)
    }

    /// Keep an app's `describe()` result available after its instance is gone.
    pub fn cache_descriptor(
        &self,
        name: &str,
        descriptor: crate::ferris::framework::descriptor::Descriptor,
    ) {
        self.descriptors
            .write()
            .insert(name.to_string(), descriptor);
    }

    /// Store the fixture-defined routes and methods of `name`, replacing any
    /// previous set from an earlier load of the same app.
    pub fn set_host_definitions(
        &self,
        name: &str,
        definitions: crate::descriptor::HostDefinitions,
    ) {
        self.host_definitions
            .write()
            .insert(name.to_string(), Arc::new(definitions));
    }

    /// The fixture-defined runtime surface of `name`, when loaded.
    #[must_use]
    pub fn host_definitions_of(
        &self,
        name: &str,
    ) -> Option<Arc<crate::descriptor::HostDefinitions>> {
        self.host_definitions.read().get(name).cloned()
    }

    pub fn set_dev_trust_declared(&self, trusted: bool) {
        self.dev_trust_declared.store(trusted, Ordering::Release);
    }

    /// Whether this store trusts declared capabilities (dev only).
    #[must_use]
    pub fn dev_trust_declared(&self) -> bool {
        self.dev_trust_declared.load(Ordering::Acquire)
    }

    /// The process-wide host services, opened on first use.
    ///
    /// One instance per store: every app pool and every trap recovery calls
    /// this, so the Redis handshake, `plugin_config` DDL and reqwest client
    /// happen once for the whole install rather than once per live instance.
    pub(super) fn host_services(&self) -> Arc<HostServices> {
        Arc::clone(self.host_services.get_or_init(|| {
            let installed = self.job_queue.lock().clone();
            HostServices::new_with(self.pool.clone(), installed)
        }))
    }

    /// Install the process's scheduler runtime for every host instance this
    /// store creates, present and future.
    ///
    /// The composition root calls this once, after it started the one
    /// scheduler. First installation wins, so a hot reload cannot swap the
    /// engine behind the schedules it already owns. Returns whether this call
    /// filled the slot.
    pub fn with_scheduler_runtime(
        &self,
        runtime: Arc<dyn ferris_core::ports::SchedulerRuntime>,
    ) -> bool {
        self.host_services().with_scheduler_runtime(runtime)
    }

    /// Install the process's job queue for every host instance this store
    /// creates, present and future.
    ///
    /// The composition root calls this once, with the queue it already built,
    /// so the wasm host does not open a second connection pool over the same
    /// backend. Services opened before this call (a boot-time compile does that)
    /// are reached too: their standalone fallback is replaced by the installed
    /// queue. First installation wins, so a second call is refused. Returns
    /// whether this call installed the queue.
    pub fn with_job_queue(&self, queue: Arc<ferris_jobs::JobQueue>) -> bool {
        let mut slot = self.job_queue.lock();
        if slot.is_some() {
            return false;
        }
        *slot = Some(queue.clone());
        drop(slot);
        // A store whose apps already booted materialized `host_services` with
        // the fallback; hand the installed queue to that live slot as well.
        match self.host_services.get() {
            Some(services) => services.with_job_queue(queue),
            None => true,
        }
    }

    /// Point the store at the directory that holds every app world
    /// (`plugins/`), so each instance is mounted on its own sub-directory.
    ///
    /// Without it no world is mounted: a unit test or a tool that builds a
    /// store has no project directory, and inventing one under the process's
    /// cwd would scatter `plugins/<name>/` behind the caller's back.
    #[must_use]
    pub fn with_worlds(mut self, worlds: impl Into<std::path::PathBuf>) -> Self {
        self.worlds = Some(worlds.into());
        self
    }

    /// The shared runtime backing this store.
    pub fn runtime(&self) -> &SharedRuntime {
        &self.runtime
    }

    /// The world directory of `name`, when the store was given a worlds root
    /// and the name is a safe path segment.
    ///
    /// This is the host's side of the same directory the guest sees at
    /// `/world`; the server uses it for host-resolved material (TLS PEM) and
    /// for nothing the guest could reach directly.
    #[must_use]
    pub fn world_of(&self, name: &str) -> Option<std::path::PathBuf> {
        let root = self.worlds.as_ref()?;
        ferris_core::plugins::world_root_at(root, name).ok()
    }

    /// Resolve and publish `app`'s service principal from its world.
    ///
    /// A world that requests a role the operator did not approve is an error
    /// naming the app and the role, before any job can run as that identity.
    /// A store without a worlds root has nothing to read and binds nothing.
    ///
    /// # Errors
    ///
    /// [`crate::trust::TrustError`] from
    /// [`crate::service_identity::ServiceIdentity::from_world`].
    pub fn bind_service_user(&self, app: &str) -> Result<Option<User>> {
        let Some(world) = self.world_of(app) else {
            return Ok(None);
        };
        let identity = crate::service_identity::ServiceIdentity::from_world(app, &world)?;
        self.service_users
            .write()
            .insert(app.to_string(), identity.user.clone());
        Ok(Some(identity.user))
    }

    /// The service principal of `app`, once its world was bound.
    #[must_use]
    pub fn service_user(&self, app: &str) -> Option<User> {
        self.service_users.read().get(app).cloned()
    }

    /// The database the host shares with the API, for host-side lookups that
    /// belong to the same tenant (the `Widget` `DocType` row's stored code).
    #[must_use]
    pub fn pool(&self) -> &Db {
        &self.pool
    }

    /// Start the shared runtime's epoch clock, if epoch interrupts are enabled.
    ///
    /// Deprecated in behaviour, not in name: [`Self::new`] already calls the
    /// same idempotent seam, so a call here returns `None` once the store's
    /// clock is live. It stays public for callers that build a store without a
    /// tokio context and start the clock later (the server's boot seam).
    pub fn start_epoch_clock(&self) -> Option<tokio::task::JoinHandle<()>> {
        self.runtime.ensure_epoch_clock()
    }

    /// Swap in an already-instantiated app pool (e.g. pre-warmed before the
    /// router was built). Other apps already registered keep serving; an app
    /// with the same name replaces its whole pool.
    pub fn swap(&self, plugin: Arc<PluginPool>) {
        let name = plugin.name().to_string();
        info!(
            plugin = %name,
            instances = plugin.instance_count(),
            "hot-reloaded plugin swapped in"
        );
        self.plugins.write().insert(name.clone(), plugin);
        *self.current.write() = Some(name);
        // A reload can change which surfaces have an owner, so the warn-once
        // bookkeeping for the previous one no longer describes the install.
        self.noticed.lock().clear();
    }

    /// The app registered under `name`, if any (SRV17).
    #[must_use]
    pub fn get(&self, name: &str) -> Option<Arc<PluginPool>> {
        self.plugins.read().get(name).cloned()
    }

    /// Override the number of live instances for one app.
    ///
    /// Applied at the app's next load: the pool is built when the component is
    /// compiled, so a running app keeps its current size until it reloads. A
    /// value outside `1..=RuntimeConfig::max_instances_per_app` is a typed
    /// configuration error, never a silent clamp.
    ///
    /// # Errors
    ///
    /// [`crate::WasmError::InvalidConfig`] when `instances` is zero or above the
    /// runtime's operator ceiling.
    pub fn set_instances_for_app(&self, app: &str, instances: usize) -> Result<()> {
        self.runtime
            .config()
            .validate_instances_per_app(instances)
            .map_err(anyhow::Error::from)?;
        self.app_instances
            .write()
            .insert(app.to_string(), instances);
        Ok(())
    }

    /// The pool size a load of `app` uses: its override, else the runtime
    /// default.
    #[must_use]
    pub fn instances_of(&self, app: &str) -> usize {
        self.app_instances
            .read()
            .get(app)
            .copied()
            .unwrap_or(self.runtime.config().instances_per_app)
    }

    /// Raise the pool floor for `app` without lowering an operator override.
    ///
    /// An app whose `hooks.json` declares `doc_events`/`patch` re-enters the app
    /// from inside a guest call (a document write triggers a published method).
    /// With one instance that nested call would wait on the store the outer
    /// frame holds; the host refuses it with `plugin-busy` instead of
    /// deadlocking, but the app loses the hook. Two instances are the minimum
    /// for a working hook, so the boot raises the floor to 2 and leaves a larger
    /// `[wasm.app_instances]`/`site_config` override untouched.
    ///
    /// Applied at the app's **next** load, exactly like
    /// [`Self::set_instances_for_app`]. A ceiling below `minimum` is a typed
    /// configuration error, never a silent clamp.
    ///
    /// # Errors
    ///
    /// A configuration error when `minimum` is zero or above the runtime's
    /// operator ceiling.
    pub fn ensure_min_instances_for_app(&self, app: &str, minimum: usize) -> Result<()> {
        if minimum == 0 {
            anyhow::bail!("the pool floor for app `{app}` must be at least one instance");
        }
        if self.instances_of(app) >= minimum {
            return Ok(());
        }
        self.set_instances_for_app(app, minimum)
    }

    /// Drop an app from the store: its live instance, the bytes trap recovery
    /// would rebuild from, and the prepared component that made reloads cheap.
    ///
    /// Returns whether the app was registered. This is the one operation that
    /// evicts a prepared entry; a reload keeps it on purpose. If the app was the
    /// current one, the store is left without a current app instead of pointing
    /// at an instance that no longer exists.
    pub fn unload(&self, name: &str) -> bool {
        let removed = self.plugins.write().remove(name).is_some();
        self.sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(name);
        // The declaration record is per app too: a name that no longer runs
        // must not keep owning a `DocType` or a job surface.
        self.synced
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|(app, _), _| app != name);
        self.forget_prepared(name);
        // Keep the service principal: a process app whose host instance is
        // released still runs jobs and scheduler hooks, and they resolve the
        // same identity. The map is tiny and keyed by app name.
        let mut current = self.current.write();
        if current.as_deref() == Some(name) {
            *current = None;
        }
        removed
    }

    /// Every registered app, **stable-ordered by name**.
    ///
    /// Registration walks this list (methods, doctype wiring, plugins), and a
    /// `HashMap` iteration order is not stable across processes. Sorting makes
    /// the order deterministic: two boot runs of the same install register the
    /// same app first, so a name collision is reproducible instead of a
    /// race with whichever `HashMap` order the process happened to build.
    #[must_use]
    pub fn plugins(&self) -> Vec<Arc<PluginPool>> {
        let mut plugins: Vec<Arc<PluginPool>> = self.plugins.read().values().cloned().collect();
        plugins.sort_by(|a, b| a.name().cmp(b.name()));
        plugins
    }

    /// The most recently swapped app pool, if any.
    pub fn loaded(&self) -> Option<Arc<PluginPool>> {
        let name = self.current.read().clone()?;
        self.get(&name)
    }

    /// Name of the loaded plugin, if any.
    pub fn name(&self) -> Option<String> {
        self.loaded().map(|p| p.name().to_string())
    }

    /// Compile a component into an app pool without publishing it.
    ///
    /// The component is compiled and its imports resolved at most once per app
    /// ([`Self::prepared`]); a reload with the same bytes only builds the host
    /// state, the stores and the instances. The number of instances is
    /// [`Self::instances_of`] (one by default).
    ///
    /// The artifact is scanned **before** compilation, so the engine and the
    /// shared-memory cap come from the bytes, never from the descriptor:
    ///
    /// * threads off + a shared memory or atomics → [`crate::WasmError::ThreadsDisabled`];
    /// * declared shared memory above `max_shared_memory_bytes` (or without a
    ///   maximum) → a typed rejection, before any guest code runs;
    /// * otherwise a normal component stays on the base engine and a threaded
    ///   one is compiled on the threaded engine.
    ///
    /// A component that declared shared memory is then described immediately;
    /// [`Plugin::describe`] refuses it unless the descriptor declares `threads`
    /// and `grants.toml` approved the capability. Doing it here, not only in
    /// the wiring path, is what makes `swap_load_bytes`, `preload_component`
    /// and trap recovery go through the same gate.
    pub(super) async fn compile(&self, bytes: &[u8], name: &str) -> Result<Arc<PluginPool>> {
        self.compile_with(bytes, name, false).await
    }

    /// [`Self::compile`], with the engine override used by unit tests.
    ///
    /// Forcing the threaded engine on an ordinary fixture is the only way to
    /// exercise the descriptor gate without a real threaded Rust component
    /// (see [`crate::sandbox::shared_memory`]: no pinned target emits a
    /// component with an unshared canonical memory plus a shared memory). The
    /// scan still runs; the override makes the gate behave as if it had found
    /// a shared memory.
    #[cfg(test)]
    pub(super) async fn compile_forced_threaded(
        &self,
        bytes: &[u8],
        name: &str,
    ) -> Result<Arc<PluginPool>> {
        self.compile_with(bytes, name, true).await
    }

    async fn compile_with(
        &self,
        bytes: &[u8],
        name: &str,
        force_threaded: bool,
    ) -> Result<Arc<PluginPool>> {
        let scanned = self.scan_artifact(bytes, name)?;
        let threaded =
            crate::plugin::threads::select_engine(self.runtime.config(), &scanned.threads, name)?;
        let threaded = threaded || force_threaded;
        // Atomics alone need the engine but not the `threads` capability; the
        // descriptor gate is about sharable memory. A forced test artifact
        // behaves as if it had declared shared memory.
        let requires_threads = scanned.threads.requires_threads_grant() || force_threaded;

        let count = self.instances_of(name);
        let metrics = AppMetrics::new(name.to_string());
        let services = self.host_services();
        let mut instances = Vec::with_capacity(count);
        let mut prepared_cache: Option<Arc<super::prepared::PreparedApp>> = None;
        for _ in 0..count {
            let mut state = RealHostState::for_services(Arc::clone(&services));
            state.set_worlds_root(self.worlds.clone());
            let (store, mounted_world) =
                crate::plugin::prepare_store(&self.runtime, state, name, threaded)?;
            let prepared = match &prepared_cache {
                Some(prepared) => Arc::clone(prepared),
                None => {
                    let fresh = self.prepared(
                        bytes,
                        name,
                        mounted_world,
                        threaded,
                        scanned.sha256,
                        scanned.threads.clone(),
                    )?;
                    prepared_cache = Some(Arc::clone(&fresh));
                    fresh
                }
            };
            let plugin = Plugin::from_instance_pre(
                store,
                name.to_string(),
                prepared.instance_pre(),
                requires_threads,
                self.runtime.config().call_budgets(),
                self.runtime.config().stream_limits(),
                Arc::clone(&metrics),
            )
            .await?;
            instances.push(Arc::new(plugin));
        }
        let pool = Arc::new(PluginPool::new(name.to_string(), instances));
        if threaded {
            // The engine gate has passed; the capability gate runs against the
            // descriptor now, before this pool can be published by any caller
            // of `compile`. `describe()` runs once and applies the declaration
            // to every instance.
            pool.describe().await?;
        }
        Ok(pool)
    }

    /// Compile one fresh instance of `name`, for trap recovery.
    ///
    /// Recovery replaces exactly the poisoned slot instead of rebuilding the
    /// whole pool. The prepared component is reused, so the rebuild does not
    /// recompile.
    pub(super) async fn compile_one(
        &self,
        bytes: &[u8],
        name: &str,
        metrics: Arc<AppMetrics>,
    ) -> Result<Arc<Plugin>> {
        let scanned = self.scan_artifact(bytes, name)?;
        let threaded =
            crate::plugin::threads::select_engine(self.runtime.config(), &scanned.threads, name)?;
        let requires_threads = scanned.threads.requires_threads_grant();
        let mut state = RealHostState::for_services(self.host_services());
        state.set_worlds_root(self.worlds.clone());
        let (store, mounted_world) =
            crate::plugin::prepare_store(&self.runtime, state, name, threaded)?;
        let prepared = self.prepared(
            bytes,
            name,
            mounted_world,
            threaded,
            scanned.sha256,
            scanned.threads,
        )?;
        let plugin = Plugin::from_instance_pre(
            store,
            name.to_string(),
            prepared.instance_pre(),
            requires_threads,
            self.runtime.config().call_budgets(),
            self.runtime.config().stream_limits(),
            metrics,
        )
        .await?;
        Ok(Arc::new(plugin))
    }

    /// Keep the bytes of the app registered under `name`, so a trapped instance
    /// can be rebuilt by [`Self::recover_after_trap`] (SRV17: one source per
    /// app, not just the last one loaded).
    ///
    /// The source is retained rather than re-read on recovery on purpose:
    /// rebuilding from whatever is on disk *then* would publish a component
    /// that may have changed or been deleted while the server runs. Holding it
    /// as an `Arc<[u8]>` lets the CLI hand its read buffer over without a copy.
    pub(super) fn remember_arc(&self, bytes: Arc<[u8]>, name: &str) {
        let mut sources = self
            .sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        sources.insert(name.to_string(), bytes);
    }

    /// [`Self::remember_arc`] for a borrowed buffer; copies once.
    pub(super) fn remember(&self, bytes: &[u8], name: &str) {
        self.remember_arc(Arc::from(bytes), name);
    }

    /// The retained source of `name`, if any (unit-test introspection).
    #[cfg(test)]
    pub(super) fn source_of(&self, name: &str) -> Option<Arc<[u8]>> {
        self.sources
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(name)
            .cloned()
    }
}

/// Ownership: which loaded app declared a surface.
///
/// Lifecycle events and background jobs used to address [`PluginStore::loaded`]
/// (the app swapped in last). With N apps that sent one app the JSON of another
/// app's document, left the owner unable to validate its own writes, and let
/// the last-loaded app veto writes it does not own (P0-6/WASM-003/SEC-05), while
/// `enqueue-job` accepted any `job_type` at all (WASM-007/SEC-11). Dispatch now
/// resolves the owner first and addresses that app only; an unowned surface is
/// not delivered to anybody.
impl PluginStore {
    /// The app that declared `doctype`, or `None` when no loaded app did.
    ///
    /// The declaration record is `synced`: [`PluginStore::register_app_doctypes`]
    /// writes one `(app, doctype)` entry per DocType it actually registered
    /// from the app's files, so ownership is the wiring the engine's
    /// hooks were built from — no extra guest call, and therefore safe to
    /// resolve from inside a document write.
    ///
    /// The schema registry already refuses the same name to a second app, so a
    /// collision only reaches this point from a stale record; when it does, the
    /// **first app by name** wins and the event is delivered once, deterministically,
    /// instead of to whichever app the map iterated last.
    ///
    /// An install with a **single** loaded app keeps the historical addressing:
    /// with one app there is no second app to leak a document to, so an
    /// undeclared `DocType` (a framework one, say) is still that app's. With two
    /// or more apps an undeclared name has no owner and reaches nobody — the
    /// cross-app leak this lookup exists to close.
    #[must_use]
    pub fn owner_of_doctype(&self, doctype: &str) -> Option<String> {
        let synced = self
            .synced
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut owner: Option<&str> = None;
        for (app, declared) in synced.keys() {
            if declared != doctype {
                continue;
            }
            match owner {
                Some(current) if current <= app.as_str() => {
                    if current != app.as_str()
                        && self.notice_once(format!("doctype-conflict:{doctype}"))
                    {
                        warn!(
                            doctype,
                            kept = current,
                            ignored = app.as_str(),
                            "two loaded apps declare the same DocType; events address the first by name"
                        );
                    }
                }
                _ => owner = Some(app.as_str()),
            }
        }
        let owner = owner.map(str::to_string);
        drop(synced);
        owner.or_else(|| match self.plugins().as_slice() {
            [only] => Some(only.name().to_string()),
            _ => None,
        })
    }

    /// The plugin instance that owns `doctype`, when it is still registered.
    ///
    /// A name in the declaration record whose instance has gone away is an
    /// unowned surface, not a reason to fall back to another app.
    #[must_use]
    pub fn owner_plugin(&self, doctype: &str) -> Option<Arc<PluginPool>> {
        self.owner_of_doctype(doctype)
            .and_then(|owner| self.get(&owner))
    }

    /// The app that owns `job_type`, or `None` when the type is ambiguous.
    ///
    /// The WIT contract documents the app spelling `<app>.<job>`
    /// (`app.monthly`), and that prefix is the only name shape that survives
    /// more than one loaded app, so it is checked first. The descriptor has no
    /// job list to consult, so with a **single** loaded app every job type is
    /// unambiguously that app's (the pre-existing behaviour, now explicit
    /// instead of "whichever app loaded last"). With two or more apps an
    /// unprefixed or foreign-prefixed type has no owner and is refused.
    #[must_use]
    pub fn owner_of_job(&self, job_type: &str) -> Option<String> {
        let job_type = job_type.trim();
        if job_type.is_empty() {
            return None;
        }
        if let Some((prefix, rest)) = job_type.split_once('.')
            && !prefix.is_empty()
            && !rest.is_empty()
            && self.get(prefix).is_some()
        {
            return Some(prefix.to_string());
        }
        let plugins = self.plugins();
        match plugins.as_slice() {
            [only] => Some(only.name().to_string()),
            _ => None,
        }
    }

    /// Record a surface as reported and tell the caller whether this is the
    /// first report *for that key*, so an event storm cannot flood the log.
    pub(super) fn notice_once(&self, key: String) -> bool {
        self.noticed.lock().insert(key)
    }
}

impl std::fmt::Debug for PluginStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PluginStore")
            .field("current", &self.name())
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::PluginStore;
    use crate::runtime::{RuntimeConfig, SharedRuntime};

    async fn store() -> PluginStore {
        let runtime = Arc::new(
            SharedRuntime::new(RuntimeConfig {
                enable_epoch_interrupts: false,
                ..Default::default()
            })
            .expect("SharedRuntime"),
        );
        PluginStore::new(runtime, ferris_db::memory_db().await.expect("memory db"))
    }

    /// Record an app `DocType` the way the wiring path does, without a guest:
    /// `register_app_doctypes` writes exactly this `(app, doctype)` entry.
    fn declare(store: &PluginStore, app: &str, doctype: &str) {
        store
            .synced
            .lock()
            .expect("synced")
            .insert((app.to_string(), doctype.to_string()), "fp".to_string());
    }

    /// P0-6/SEC-05: the owner is the app that registered the `DocType`, so a
    /// lifecycle event can address it instead of `loaded()`.
    #[tokio::test]
    async fn owner_of_doctype_resolves_the_declaring_app() {
        let store = store().await;
        declare(&store, "b-app", "Order");
        declare(&store, "a-app", "Invoice");
        assert_eq!(store.owner_of_doctype("Order").as_deref(), Some("b-app"));
        assert_eq!(store.owner_of_doctype("Invoice").as_deref(), Some("a-app"));
        assert_eq!(store.owner_of_doctype("Unrelated"), None);
    }

    /// A collision is resolved the same way on every boot: first app by name.
    /// The schema registry already refuses a name to a second app, so this only
    /// fires from a stale record — determinism still matters.
    #[tokio::test]
    async fn owner_of_doctype_prefers_the_first_app_by_name_on_a_collision() {
        let store = store().await;
        declare(&store, "z-app", "Order");
        declare(&store, "a-app", "Order");
        assert_eq!(store.owner_of_doctype("Order").as_deref(), Some("a-app"));
    }

    /// A record whose instance is gone is unowned; it must not fall back to
    /// another app's instance.
    #[tokio::test]
    async fn owner_plugin_is_none_when_the_owning_app_is_not_registered() {
        let store = store().await;
        declare(&store, "a-app", "Invoice");
        assert_eq!(store.owner_of_doctype("Invoice").as_deref(), Some("a-app"));
        assert!(store.owner_plugin("Invoice").is_none());
    }

    /// The process-wide backends are opened once per store: every app pool and
    /// every trap recovery receives the same `Arc`, so a reload does not create
    /// another Redis queue, DDL pass or reqwest client.
    #[tokio::test]
    async fn perf_host_services_are_opened_once_per_store() {
        let store = store().await;
        let first = store.host_services();
        let second = store.host_services();
        assert!(Arc::ptr_eq(&first, &second));
    }

    /// A store with no app owns nothing: dispatch must not invent an owner.
    #[tokio::test]
    async fn an_empty_install_owns_no_surface() {
        let store = store().await;
        assert_eq!(store.owner_of_doctype("Invoice"), None);
        assert_eq!(store.owner_of_job("a.nightly"), None);
        assert_eq!(store.owner_of_job("task_nightly"), None);
    }

    /// The server installs its queue after the store exists — and after a
    /// boot-time compile already materialized the services and their fallback.
    /// The installation replaces that fallback, and a second one is refused.
    #[tokio::test]
    async fn with_job_queue_installs_once_and_replaces_the_fallback() {
        let store = store().await;
        // What a boot-time compile does: open the services, and with them the
        // standalone fallback over the store's pool.
        let services = store.host_services();
        assert!(
            services.job_queue().is_some(),
            "a standalone host opens its env/DB fallback"
        );

        let queue = Arc::new(ferris_jobs::JobQueue::new_db(
            ferris_jobs::QueueConfig::default(),
            ferris_db::memory_db().await.expect("queue db"),
        ));
        queue.init().await.expect("jobs schema");

        assert!(store.with_job_queue(queue.clone()));
        assert!(
            Arc::ptr_eq(&services.job_queue().expect("queue"), &queue),
            "the installed queue replaces the fallback"
        );
        assert!(
            !store.with_job_queue(queue.clone()),
            "first installation wins"
        );
    }

    /// A9/SQLite: construction prepares the naming-series table *before* any
    /// drainer can start, so the first `register_app_doctypes` has no setup DDL
    /// to run while the outbox drainer queries the same single connection.
    #[tokio::test(flavor = "multi_thread")]
    async fn new_prepares_the_naming_series_table() {
        let store = store().await;
        assert!(
            store
                .naming_ready
                .load(std::sync::atomic::Ordering::Acquire),
            "construction prepared `tab_series`"
        );
        let row = store
            .pool
            .fetch_one(&ferris_db::Stmt::new(
                "SELECT COUNT(*) AS series_rows FROM tab_series",
                vec![],
            ))
            .await
            .expect("tab_series exists");
        assert_eq!(row.i64("series_rows").expect("count"), 0);
    }
}
