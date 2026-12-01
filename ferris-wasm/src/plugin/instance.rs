//! The plugin instance: compile, instantiate and the per-instance state.

use crate::error::{Result as FResult, WasmError};
use crate::host_impl::RealHostState;
use crate::runtime::SharedRuntime;
use crate::{FerrisApp, FerrisAppPre, StreamInfo};
use ferris_auth::User;
use parking_lot::Mutex;
use std::sync::Arc;
use wasmtime::component::{self, Component};

/// Epoch ticks budgeted for one component **instantiation** (≈10 s at the
/// default 10 ms tick, 1 s at the 1 ms tick tests use). The canonical-ABI
/// `_start` runs guest code, so a fresh store needs a real deadline — not the
/// wasmtime default of 0, which is "already elapsed" and traps immediately.
const INSTANTIATE_EPOCH_BUDGET: u64 = 1_000;

/// What one successful `describe()` published for this instance.
///
/// The host consumed the guest's `describe` export several times per boot and
/// once per `/api/method` call, and every call restaged the `DocType`s declared
/// through `schema.declare-doctype` into a vector nothing drained. Holding the
/// answer here makes `describe` the one refresh primitive: it drains the
/// declarations in the same guest call, projects the methods once, and later
/// readers (`Plugin::descriptor`, `Plugin::methods_cached`, the store's
/// `describe_of`/`methods_for`) read the cache instead of re-entering the guest.
pub struct Description {
    /// The typed descriptor the guest answered.
    pub(crate) descriptor: Arc<crate::ferris::framework::descriptor::Descriptor>,
    /// The declared API methods, already projected to [`MethodSpec`].
    ///
    /// [`MethodSpec`]: crate::descriptor::MethodSpec
    pub(crate) methods: Arc<[crate::descriptor::MethodSpec]>,
    /// The `DocType` JSON staged by `schema.declare-doctype` during that same
    /// `describe` call. Drained once by the wiring pass; a second take is empty.
    pub(crate) declared: Mutex<Vec<String>>,
}

/// A loaded app plugin, pinned to the shared runtime's engine.
///
/// The plugin owns exactly one live instance (its `wasmtime::Store`). Calls go
/// through a single lock, so concurrent requests to the *same* plugin are
/// serialized while requests to *different* plugins run in parallel on the
/// shared engine — no per-plugin runtime, no process hops, minimal latency.
pub struct Plugin {
    pub(super) name: String,
    pub(super) instance: FerrisApp,
    pub(super) store: Mutex<wasmtime::Store<RealHostState>>,
    /// The network surface the app declared, kept host-side so the router can
    /// mount routes without calling back into the guest. `None` until
    /// `describe()` has run.
    pub(super) network: parking_lot::RwLock<Option<crate::descriptor::NetworkSpec>>,
    /// The thread currently executing a guest export on this instance, if any.
    ///
    /// A host-side provider (`virtual-call`) is called from inside an engine
    /// operation that a guest may itself have started through a `data` import.
    /// Re-entering the same instance on the same thread would deadlock on
    /// [`Plugin::store`]; this marker turns that into a typed error while
    /// leaving calls from *other* threads to serialize normally.
    pub(super) owner: parking_lot::Mutex<Option<std::thread::ThreadId>>,
    /// The last successful `describe()`, cached so an API call, a
    /// `/plugins/{name}` read or a second boot consumer does not re-enter the
    /// guest. Replaced whole on every successful describe; `None` until then.
    pub(super) described: parking_lot::RwLock<Option<Arc<Description>>>,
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
/// Returns whether a world was mounted: the caller uses it to pick the linker
/// shape ([`SharedRuntime::linker`]) and to validate a prepared component.
///
/// # Errors
///
/// The operator's grants cannot be read, or the world cannot be mounted (unsafe
/// app name, symlinked root, unwritable directory).
pub fn prepare_store(
    runtime: &SharedRuntime,
    mut state: RealHostState,
    name: &str,
) -> FResult<(wasmtime::Store<RealHostState>, bool)> {
    // Per-instance resource ceiling so one plugin cannot eat the host.
    state.set_limits(
        wasmtime::StoreLimitsBuilder::new()
            .memory_size(runtime.config().max_memory_bytes)
            .instances(8)
            .memories(8)
            .build(),
    );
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
    // own threads, and the engine switch is what decides whether it can
    // instantiate at all. Record it so `platform.grants`/`features` answer
    // for this instance's engine; the per-instance memory ceiling above
    // still bounds shared memories, so a thread pool cannot escape it.
    state.set_threads_supported(runtime.config().wasm_threads);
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
    let mut store = wasmtime::Store::new(runtime.engine(), state);
    store.limiter(|host| host.limits_mut());

    // wasmtime 49 arms new stores with a deadline of 0 — "already elapsed" —
    // when epoch interruption is on, and component instantiation runs the
    // canonical-ABI `_start`, so without this the first checkpoint traps on
    // every load. Give the load a generous one-time budget; `invoke` re-arms
    // the per-call deadline before every guest call.
    store.set_epoch_deadline(INSTANTIATE_EPOCH_BUDGET);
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
    pub fn from_bytes(
        runtime: &SharedRuntime,
        state: RealHostState,
        name: String,
        bytes: &[u8],
    ) -> FResult<Self> {
        let component = Component::from_binary(runtime.engine(), bytes).map_err(|e| {
            tracing::warn!(plugin = %name, error = %e, "component parse/compile failed");
            WasmError::Instantiate {
                name: name.clone(),
                source: e,
            }
        })?;
        let (store, mounted_world) = prepare_store(runtime, state, &name)?;
        let instance_pre = runtime
            .linker(mounted_world)
            .instantiate_pre(&component)
            .map_err(|e| WasmError::Instantiate {
                name: name.clone(),
                source: e,
            })?;
        Self::from_instance_pre(store, name, &instance_pre)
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
    pub(crate) fn from_instance_pre(
        mut store: wasmtime::Store<RealHostState>,
        name: String,
        instance_pre: &component::InstancePre<RealHostState>,
    ) -> FResult<Self> {
        let pre = FerrisAppPre::new(instance_pre.clone()).map_err(|e| WasmError::Instantiate {
            name: name.clone(),
            source: e,
        })?;
        // The world has async imports (host-side only), so a store can only be
        // instantiated through `instantiate_async`. This constructor is
        // synchronous by contract (the CLI and the watcher call it), so the one
        // permitted sync -> async bridge drives the instantiation future.
        let instance = crate::setup::block_on(pre.instantiate_async(&mut store)).map_err(|e| {
            WasmError::Instantiate {
                name: name.clone(),
                source: e,
            }
        })?;

        Ok(Self {
            name,
            instance,
            store: Mutex::new(store),
            network: parking_lot::RwLock::new(None),
            owner: parking_lot::Mutex::new(None),
            described: parking_lot::RwLock::new(None),
        })
    }

    /// Load a component from a file path.
    ///
    /// # Errors
    ///
    /// Returns an error when the file cannot be read or the component fails to
    /// compile/instantiate.
    pub fn from_file(
        runtime: &SharedRuntime,
        state: RealHostState,
        name: String,
        path: impl AsRef<std::path::Path>,
    ) -> FResult<Self> {
        let bytes = std::fs::read(path)?;
        Self::from_bytes(runtime, state, name, &bytes)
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
    pub fn set_current_user(&self, user: Option<User>) {
        self.store.lock().data().api().set_current_user(user);
    }

    /// The effective capability grant of this app, as `platform.grants`
    /// reports it.
    #[must_use]
    pub fn grants(&self) -> crate::host::GrantSet {
        self.store.lock().data().grant_set().clone()
    }

    /// Announce a live stream to the plugin's host so the `streams::info`
    /// import can answer for its `stream-id` (transport + peer).
    pub fn register_stream(&self, stream_id: &str, info: StreamInfo) {
        self.store
            .lock()
            .data()
            .api()
            .register_stream(stream_id, info);
    }

    /// Forget a closed stream: `streams::info` for its id now raises.
    pub fn unregister_stream(&self, stream_id: &str) {
        self.store.lock().data().api().unregister_stream(stream_id);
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
    pub(crate) fn adopt_host_state_from(&self, previous: &Self) {
        let Some(old) = previous.store.try_lock() else {
            tracing::warn!(
                plugin = %self.name,
                "previous instance is still locked; live stream state is not carried across recovery"
            );
            return;
        };
        let streams = old.data().api().take_stream_state();
        let mut store = self.store.lock();
        store.data_mut().inherit_enforcement_from(old.data());
        store.data().api().restore_stream_state(streams);
    }
}
