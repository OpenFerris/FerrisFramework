//! The plugin instance: compile, instantiate and the per-instance state.

use crate::budget::CallBudgets;
use crate::error::{Result as FResult, WasmError};
use crate::host_impl::RealHostState;
use crate::metrics::AppMetrics;
use crate::runtime::{SharedRuntime, StreamLimits};
use crate::{FerrisApp, FerrisAppPre, StreamInfo};
use ferris_auth::User;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use tokio::sync::Mutex;
use wasmtime::component::{self, Component};

/// Epoch ticks budgeted for one component **instantiation** (≈10 s at the
/// default 10 ms tick, 1 s at the 1 ms tick tests use). The canonical-ABI
/// `_start` runs guest code, so a fresh store needs a real deadline — not the
/// wasmtime default of 0, which is "already elapsed" and traps immediately.
const INSTANTIATE_EPOCH_BUDGET: u64 = 1_000;

/// What one successful `describe()` published for this instance.
///
/// The host consumed the guest's `describe` export several times per boot and
/// once per `/api/method` call. Holding the answer here makes `describe` the one
/// refresh primitive: it projects the methods once, and later readers
/// (`Plugin::descriptor`, `Plugin::methods_cached`, the store's
/// `describe_of`/`methods_for`) read the cache instead of re-entering the guest.
pub struct Description {
    /// The typed descriptor the guest answered.
    pub(crate) descriptor: Arc<crate::ferris::framework::descriptor::Descriptor>,
    /// The declared API methods, already projected to [`MethodSpec`].
    ///
    /// [`MethodSpec`]: crate::descriptor::MethodSpec
    pub(crate) methods: Arc<[crate::descriptor::MethodSpec]>,
}

/// One live instance of a loaded app, pinned to the engine its artifact
/// selected (the base engine, or the threaded one for a component the scanner
/// classified as needing threads).
///
/// An app is served by a [`PluginPool`](super::PluginPool) of one or more of
/// these. Each instance owns exactly one live `wasmtime::Store`. Calls go
/// through a single [`tokio::sync::Mutex`] per instance, so concurrent requests
/// to *different* instances run in parallel on the shared engine, while two
/// calls that land on the same instance are serialized — no per-plugin runtime,
/// no process hops, minimal latency. With the default pool size of one this is
/// exactly the historical single-instance behaviour.
///
/// The lock is `tokio`'s, not `parking_lot`'s: a guest call is an `.await`ed
/// future now, and its guard has to survive suspension. A re-entrant call (a
/// host import that reads a Virtual `DocType` of the same app) is refused by the
/// task-scoped flag in [`super::call`], never by trying to take this lock twice.
pub struct Plugin {
    pub(super) name: String,
    pub(super) instance: FerrisApp,
    pub(super) store: Mutex<wasmtime::Store<RealHostState>>,
    /// The per-export epoch budgets resolved from the runtime config at load.
    /// Immutable for the instance's lifetime: changing a budget requires a new
    /// runtime, hence a new instance.
    pub(super) budgets: CallBudgets,
    /// The bounded response-drain policy resolved from the same config.
    pub(super) stream_limits: StreamLimits,
    /// The artifact declared shared memory, so `describe()` must declare
    /// `threads` and the operator must approve it. Decided by the scan, never
    /// by the descriptor ([`crate::sandbox::scan_component`]).
    pub(super) requires_threads: bool,
    /// The network surface the app declared, kept host-side so the router can
    /// mount routes without calling back into the guest. `None` until
    /// `describe()` has run.
    pub(super) network: parking_lot::RwLock<Option<crate::descriptor::NetworkSpec>>,
    /// The last successful `describe()`, cached so an API call, a
    /// `/plugins/{name}` read or a second boot consumer does not re-enter the
    /// guest. Replaced whole on every successful describe; `None` until then.
    ///
    /// The pool owns the authoritative copy; this per-instance copy lets the
    /// uncached [`Plugin`] API (`from_bytes`, tests) answer without a second
    /// guest call.
    pub(super) described: parking_lot::RwLock<Option<Arc<Description>>>,
    /// Calls currently running on this instance. The pool reads it to pick the
    /// least-busy instance (and an idle instance when several are free).
    pub(super) in_flight: AtomicUsize,
    /// A trap or an expired deadline poisoned the store: wasmtime refuses to
    /// re-enter it, so the pool must replace it before serving from it again.
    pub(super) poisoned: AtomicBool,
    /// Process-unique identity of this instantiation. A cold load gets a fresh
    /// serial per instance; trap recovery changes exactly one serial, which is
    /// what the isolation tests observe.
    pub(super) serial: u64,
    /// The app's counter registry, shared by every instance of the same pool.
    pub(super) metrics: Arc<AppMetrics>,
    /// The instance's live linear-memory gauge, shared with its store limits so
    /// the metrics snapshot reads it without taking the store lock.
    pub(super) memory_gauge: Arc<AtomicUsize>,
}

/// Unique serial for every instantiation in the process.
fn next_serial() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

impl std::fmt::Debug for Plugin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Plugin")
            .field("name", &self.name)
            .finish_non_exhaustive()
    }
}

/// Prepare the host state and the store that will hold one instance.
///
/// This is everything the load path does that depends on the *instance* rather
/// than on the component: the per-instance resource ceiling, the app identity,
/// the operator's approval (`grants.toml`), the engine's thread support, and
/// the world mount. It also arms the one-time instantiation budget on the store.
///
/// `threaded` is the engine the artifact's scan selected
/// ([`SharedRuntime::engine_for`]). Returns whether a world was mounted: the
/// caller uses it to pick the matching linker shape
/// ([`SharedRuntime::linker_for`]) and to validate a prepared component.
///
/// # Errors
///
/// The engine the artifact needs is unavailable, the operator's grants cannot be
/// read, or the world cannot be mounted (unsafe app name, symlinked root,
/// unwritable directory).
pub fn prepare_store(
    runtime: &SharedRuntime,
    mut state: RealHostState,
    name: &str,
    threaded: bool,
) -> FResult<(wasmtime::Store<RealHostState>, bool)> {
    // Resolve the engine first: a request for the threaded engine while the
    // operator has threads off fails here, before any per-instance side effect.
    let engine = runtime.engine_for(threaded)?.clone();
    // Per-instance resource ceiling so one plugin cannot eat the host.
    //
    // `memory_size` sees local memory growth (and the initial minimum of a
    // shared memory) but **not** shared-memory growth: wasmtime drops the
    // limiter on the shared grow path. For a shared memory the declared
    // maximum is the real ceiling, which is why the load path caps it before
    // compilation (`max_shared_memory_bytes`). `tables`/`table_elements` are a
    // separate hardening item: a module with many function tables (or a huge
    // `table.grow`) is otherwise bounded only by memory. The values match the
    // instance/memory counts and leave room for a normal Rust component's
    // `call_indirect` dispatch table.
    // Unbounded policy: no StoreLimits at all. The guest owns the machine's
    // memory; the OS cgroup is the real ceiling and the process is the unit of
    // failure. The sandbox profile (tests/embedders) keeps the historical caps.
    if runtime.config().sandboxed {
        state.set_limits(
            wasmtime::StoreLimitsBuilder::new()
                .memory_size(runtime.config().max_memory_bytes)
                .instances(8)
                .memories(8)
                .tables(8)
                .table_elements(10_000)
                .build(),
        );
    }
    // Namespace host-owned per-app settings (`config` keys) under this
    // plugin's identity before the component can call any import.
    state.set_plugin_name(name.to_string());
    // The operator's approval (`grants.toml`) is the second gate on every
    // non-primordial capability. Load it before the component can reach an
    // import; a missing file is "nothing approved", a broken one fails the
    // load instead of running the app half-approved.
    state
        .load_approved_grants()
        .map_err(|source| WasmError::Instantiate {
            name: name.to_string(),
            source,
        })?;
    // The `threads` capability has no import to gate: the guest starts its
    // own threads, and the engine is what decides whether it can instantiate
    // at all. Report the capability for the engine this **instance** actually
    // runs on, not for the runtime as a whole: a base-engine app must not
    // advertise `threads` just because the operator enabled the threaded
    // engine for some other app.
    state.set_threads_supported(threaded);
    // The world is mounted per instance, after the grant is known and
    // before the component can reach an import; a world the host refuses
    // (symlinked root, unsafe name) fails the load instead of running the
    // app half-sandboxed.
    state
        .mount_world()
        .map_err(|source| WasmError::Instantiate {
            name: name.to_string(),
            source,
        })?;
    let mounted_world = state.has_world();
    let mut store = wasmtime::Store::new(&engine, state);
    // Unbounded policy: no limiter at all. `StoreLimits` has its own default
    // caps (instances/tables), so installing an empty one would still be a
    // quota; only the sandbox profile gets a limiter.
    if runtime.config().sandboxed {
        store.limiter(|host| host.limits_mut());
    }

    // The instantiation deadline is armed by `from_instance_pre`, immediately
    // before `instantiate_async`, not here. A store may be created before a
    // compile or a long boot job; an armed deadline would expire while no guest
    // code is running. wasmtime 49's default of 0 is "already elapsed", so the
    // arm right before instantiate is mandatory.
    Ok((store, mounted_world))
}

impl Plugin {
    /// Compile + instantiate a `*.wasm` component for the `ferris-app` world.
    ///
    /// This is the uncached path: it resolves the component against the
    /// runtime's shared linker and instantiates it directly.
    /// [`PluginStore`](crate::PluginStore) uses the same two steps but
    /// keeps the compiled component and its resolved imports between reloads.
    ///
    /// # Errors
    ///
    /// Returns an error when the component does not parse, compile, or
    /// instantiate against the framework world.
    pub async fn from_bytes(
        runtime: &SharedRuntime,
        state: RealHostState,
        name: String,
        bytes: &[u8],
    ) -> FResult<Self> {
        // The engine is chosen from the artifact, before compilation. Scanning
        // here keeps this uncached path under the same policy as the store:
        // threads-off is a typed rejection, not an untyped validator error from
        // the base engine.
        let scan = crate::sandbox::scan_component(bytes).map_err(|source| {
            WasmError::SharedMemoryScan {
                name: name.clone(),
                source,
            }
        })?;
        let threaded = super::threads::select_engine(runtime.config(), &scan, &name)?;
        let is_threaded = scan.requires_threads_grant();
        let engine = runtime.engine_for(threaded)?;
        let component = Component::from_binary(engine, bytes).map_err(|e| {
            tracing::warn!(plugin = %name, error = %e, "component parse/compile failed");
            WasmError::Instantiate {
                name: name.clone(),
                source: e,
            }
        })?;
        let (store, mounted_world) = prepare_store(runtime, state, &name, threaded)?;
        let linker = if threaded {
            runtime.linker_for(true, mounted_world)?
        } else {
            runtime.linker(mounted_world)
        };
        let instance_pre =
            linker
                .instantiate_pre(&component)
                .map_err(|e| WasmError::Instantiate {
                    name: name.clone(),
                    source: e,
                })?;
        let metrics = AppMetrics::new(name.clone());
        let plugin = Self::from_instance_pre(
            store,
            name,
            &instance_pre,
            is_threaded,
            runtime.config().call_budgets(),
            runtime.config().stream_limits(),
            metrics,
        )
        .await?;
        // A shared-memory app is described immediately so the declaration and
        // approval gate runs before this plugin can be handed to a caller.
        if is_threaded {
            plugin.describe().await?;
        }
        Ok(plugin)
    }

    /// Instantiate a plugin from a component whose imports the linker already
    /// resolved (an `InstancePre`).
    ///
    /// [`PluginStore`](crate::PluginStore) caches that prepared form per app, so
    /// an unchanged reload and a trap recovery only create a fresh store and
    /// instance instead of recompiling and re-typechecking the component. The
    /// generated bindings front-load the export lookup in `FerrisAppPre`, so
    /// this step is the instantiation itself plus the `_start` run.
    ///
    /// # Errors
    ///
    /// The prepared component does not export the `ferris-app` world, or
    /// instantiation (including the guest's `_start`) traps.
    pub(crate) async fn from_instance_pre(
        mut store: wasmtime::Store<RealHostState>,
        name: String,
        instance_pre: &component::InstancePre<RealHostState>,
        requires_threads: bool,
        budgets: CallBudgets,
        stream_limits: StreamLimits,
        metrics: Arc<AppMetrics>,
    ) -> FResult<Self> {
        let pre = FerrisAppPre::new(instance_pre.clone()).map_err(|e| WasmError::Instantiate {
            name: name.clone(),
            source: e,
        })?;
        // wasmtime 49 arms a new store with a deadline of 0 — "already elapsed" —
        // and instantiation runs the canonical-ABI `_start`. Arm the one-time
        // budget here, after any compile/preload wait, so a slow boot job cannot
        // expire a deadline that was set when the store was created.
        store.set_epoch_deadline(INSTANTIATE_EPOCH_BUDGET);
        // The world has async imports (host-side only), so a store can only be
        // instantiated through `instantiate_async`; the caller is async all the
        // way up now, so this is a plain `.await` with no bridge.
        let instance =
            pre.instantiate_async(&mut store)
                .await
                .map_err(|e| WasmError::Instantiate {
                    name: name.clone(),
                    source: e,
                })?;
        // Read the gauge before the store moves behind the mutex: the snapshot
        // must never wait for a running call just to report memory.
        let memory_gauge = store.data().memory_gauge();

        Ok(Self {
            name,
            instance,
            store: Mutex::new(store),
            budgets,
            stream_limits,
            requires_threads,
            network: parking_lot::RwLock::new(None),
            described: parking_lot::RwLock::new(None),
            in_flight: AtomicUsize::new(0),
            poisoned: AtomicBool::new(false),
            serial: next_serial(),
            metrics,
            memory_gauge,
        })
    }

    /// Calls currently in flight on this instance.
    #[must_use]
    pub fn in_flight(&self) -> usize {
        self.in_flight.load(Ordering::Relaxed)
    }

    /// Live linear memory this instance holds, in bytes.
    ///
    /// A gauge: the engine updates it on creation and every growth through the
    /// store's [`MeasuredLimits`](crate::host::MeasuredLimits). It is read from
    /// the gauge, never from the store lock, so a snapshot cannot block on a
    /// running call.
    #[must_use]
    pub fn memory_bytes(&self) -> usize {
        self.memory_gauge.load(Ordering::Relaxed)
    }

    /// Account one call about to run on this instance.
    pub(super) fn enter(&self) {
        self.in_flight.fetch_add(1, Ordering::Relaxed);
    }

    /// Account one call that finished (or failed) on this instance.
    pub(super) fn leave(&self) {
        // A `fetch_sub` against a wrongly-zero counter is a host bug; keep the
        // counter monotone-down instead of wrapping to `usize::MAX` and making
        // the instance look infinitely busy.
        let _ = self
            .in_flight
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                current.checked_sub(1)
            });
    }

    /// Whether a trap (or an expired deadline) left this store poisoned.
    #[must_use]
    pub fn is_poisoned(&self) -> bool {
        self.poisoned.load(Ordering::Acquire)
    }

    pub(super) fn mark_poisoned(&self) {
        self.poisoned.store(true, Ordering::Release);
    }

    /// Process-unique identity of this instantiation (diagnostics and tests).
    #[must_use]
    pub const fn serial(&self) -> u64 {
        self.serial
    }

    /// Load a component from a file path.
    ///
    /// # Errors
    ///
    /// Returns an error when the file cannot be read or the component fails to
    /// compile/instantiate.
    pub async fn from_file(
        runtime: &SharedRuntime,
        state: RealHostState,
        name: String,
        path: impl AsRef<std::path::Path>,
    ) -> FResult<Self> {
        let bytes = std::fs::read(path)?;
        Self::from_bytes(runtime, state, name, &bytes).await
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// The network surface the app declared in `describe()`, or `None` while it
    /// has not described itself.
    ///
    /// The declaration is stored once per success and replaced on every
    /// reload, so the router reads the surface of the component that is
    /// actually running. Binding it — sockets, TLS, listeners — is the
    /// server's job; nothing here is executed.
    #[must_use]
    pub fn network(&self) -> Option<crate::descriptor::NetworkSpec> {
        self.network.read().clone()
    }

    /// Attach the ambient user of the operation to the host backing this
    /// plugin, so `session` imports and host docstore calls are authorized as
    /// the real caller. `None` resets to anonymous (fail-closed).
    pub async fn set_current_user(&self, user: Option<User>) {
        self.store.lock().await.data().api().set_current_user(user);
    }

    /// The effective capability grant of this app, as `platform.grants`
    /// reports it.
    pub async fn grants(&self) -> crate::host::GrantSet {
        self.store.lock().await.data().grant_set().clone()
    }

    /// The grant actually in force: the manifest request intersected with the
    /// operator approval for every specific capability.
    pub async fn effective_grants(&self) -> crate::host::GrantSet {
        self.store.lock().await.data().effective_grants()
    }

    /// Whether `capability` passes the same gate every host import uses:
    /// declared in the manifest **and**, when specific, approved by the
    /// operator in `grants.toml`.
    pub async fn allows_capability(&self, capability: crate::host::Capability) -> bool {
        self.store.lock().await.data().require(capability).is_ok()
    }

    /// Trust every capability the app declared, for `ferris dev` only.
    ///
    /// Development has no `grants.toml`, so the operator approval is replaced
    /// with the manifest request. This must never be called by `serve`/`run`:
    /// it deliberately collapses the two halves of a grant. The caller logs the
    /// warning that makes the widening visible.
    pub async fn approve_declared_grants(&self) {
        self.approve_declared_grants_with_hosts(Vec::new()).await;
    }

    /// [`Self::approve_declared_grants`] with the outbound hosts the app
    /// declared, so `ferris dev` can reach them without a `grants.toml` too.
    pub async fn approve_declared_grants_with_hosts(&self, http_hosts: Vec<String>) {
        let mut store = self.store.lock().await;
        let capabilities = store
            .data()
            .grant_set()
            .iter()
            .map(|capability| capability.name().to_string())
            .collect();
        store
            .data_mut()
            .set_approved_grants(Some(crate::trust::GrantSet::new(
                capabilities,
                http_hosts,
                Vec::new(),
                Vec::new(),
            )));
    }

    /// Announce a live stream to the plugin's host so the `streams::info`
    /// import can answer for its `stream-id` (transport + peer).
    pub async fn register_stream(&self, stream_id: &str, info: StreamInfo) {
        self.store
            .lock()
            .await
            .data()
            .api()
            .register_stream(stream_id, info);
    }

    /// Forget a closed stream: `streams::info` for its id now raises.
    pub async fn unregister_stream(&self, stream_id: &str) {
        self.store
            .lock()
            .await
            .data()
            .api()
            .unregister_stream(stream_id);
    }

    /// Carry the live per-instance state of a trapped instance into this one.
    ///
    /// Trap recovery replaces the whole `wasmtime::Store`, so the stream
    /// registry (with the mTLS client identity of every accepted connection)
    /// and the per-stream carry-over buffers would otherwise be lost while the
    /// transport keeps forwarding frames to the recovered app. The grants,
    /// subscriptions and secret-key set are copied as well, as a fail-closed
    /// backstop to the candidate's own `describe()`: a rebuilt instance must
    /// never run with the pre-describe defaults.
    ///
    /// Best effort: the poisoned instance can still be locked (a caller that
    /// has not unwound yet); in that case only its stream state is lost and the
    /// recovery still publishes the freshly described instance.
    ///
    /// Remaining gap: only host-side state travels. State the guest kept in its
    /// own linear memory is inherently lost with the trap — recovery replaces
    /// the component instance, it does not preserve it.
    pub(crate) async fn adopt_host_state_from(&self, previous: &Self) {
        let Ok(old) = previous.store.try_lock() else {
            tracing::warn!(
                plugin = %self.name,
                "previous instance is still locked; live stream state is not carried across recovery"
            );
            return;
        };
        let streams = old.data().api().take_stream_state();
        let mut store = self.store.lock().await;
        store.data_mut().inherit_enforcement_from(old.data());
        store.data().api().restore_stream_state(streams);
    }
}
