//! A pool of live instances for one app.
//!
//! One `wasmtime::Store` serializes every call that lands on it, so an app with
//! a single instance is a single-lane server. A [`PluginPool`] keeps N
//! independent instances of the same component and dispatches each call to the
//! least-busy one, with a round-robin tie-break so simultaneous calls spread
//! across the pool instead of all racing to instance zero.
//!
//! The default pool size is **one**, which reproduces the historical
//! single-instance behaviour exactly. An app whose `hooks.json` declares
//! `doc_events` or `patch` needs at least **two**: the hook re-enters the app
//! from inside a document write, and with one instance that nested call is
//! refused as `plugin-busy` (HTTP 503) instead of hanging on the store it
//! already holds. The boot raises such an app's floor to two automatically.
//!
//! # What is shared and what is not
//!
//! * Shared per app: the component bytes, the compiled `InstancePre`, the
//!   `describe()` answer (run once, then applied to every instance without a
//!   guest call), the declared network surface and the stream → instance pin.
//! * Per instance: the store, its host state (user, request context, grants,
//!   secrets), its guest linear memory and its carry-over stream buffers.
//!
//! # Per-app backpressure
//!
//! Each pool owns a [`CallGate`] with one permit per instance. A top-level call
//! to the app must hold one before it selects an instance, so a slow app can
//! only queue behind **its own** calls; another app's pool has its own gate and
//! keeps serving. The gate is a bounded `tokio` semaphore, not a queue: a
//! waiting caller parks on the permit, and the in-flight total for the whole
//! process is bounded by the sum of the pools' permits.
//!
//! A re-entrant call (a hook or virtual read raised from inside this same
//! app's guest frame) does **not** take a second permit. It is already bounded
//! by instance selection, which excludes every store the task is executing and
//! refuses the call with [`WasmError::Reentrant`] when no other instance is
//! free; charging it again would let N outer calls deadlock N nested ones.
//!
//! A trap poisons one instance only. [`PluginStore::recover_after_trap`] sees
//! the pool's poisoned slots, rebuilds exactly those and leaves every other
//! instance serving. The failing call still returns its typed error.
//!
//! # Ordering
//!
//! Calls to one app may run on different instances, so the relative order of
//! two concurrent operations is not guaranteed by the pool. Events and jobs
//! stay exactly-once because the outbox claim is atomic and the job queue is
//! claimed before dispatch; only their *ordering* per app can differ. A stream
//! (byte stream or datagram socket) is pinned to one instance at registration,
//! so its frames and per-connection guest state stay on the same store.
//!
//! [`PluginStore::recover_after_trap`]: crate::PluginStore::recover_after_trap

use std::collections::HashMap;
use std::ops::Deref;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

use parking_lot::{Mutex, RwLock};

use ferris_auth::User;

use super::instance::{Description, Plugin};
use super::lifecycle::LifecycleHook;
use crate::descriptor::{MethodSpec, NetworkSpec};
use crate::error::{Result as FResult, WasmError};
use crate::host::GrantSet;
use crate::metrics::{AppMetrics, AppMetricsSnapshot};
use crate::{Request, Response, StreamEvent, StreamInfo};

/// The app's own admission control: one permit per instance, held for the
/// duration of a top-level guest call.
///
/// Keeping the bound here, instead of in one process-static semaphore shared by
/// every app, is what stops one slow app from consuming another app's slots.
/// The total number of in-flight guest calls remains bounded by the sum of the
/// installed pools' instance counts.
#[derive(Debug)]
struct CallGate {
    /// `None` for a one-instance pool: the store lock is already the admission
    /// bound, so a second queue in front of it would only hide the lock wait
    /// from the metrics and add latency. A gate is meaningful only when the
    /// app has more than one instance to choose from.
    permits: Option<tokio::sync::Semaphore>,
}

impl CallGate {
    fn new(instances: usize) -> Self {
        Self {
            permits: (instances > 1).then(|| tokio::sync::Semaphore::new(instances)),
        }
    }

    /// Wait for a permit; `None` means this call is re-entrant or the pool has a
    /// single instance, and the pool's instance selection/store lock is already
    /// its bound.
    async fn admit(&self, reentrant: bool) -> Option<tokio::sync::SemaphorePermit<'_>> {
        let Some(permits) = &self.permits else {
            return None;
        };
        if reentrant {
            return None;
        }
        // The semaphore is owned by the pool and never closed, so `acquire`
        // cannot fail; if it ever did, the call still runs rather than
        // panicking the request path.
        permits.acquire().await.ok()
    }

    /// Non-blocking admission for the outbox: `Err(())` means every permit is
    /// in use, which the caller treats as "not due yet".
    fn try_admit(&self, reentrant: bool) -> Result<Option<tokio::sync::SemaphorePermit<'_>>, ()> {
        let Some(permits) = &self.permits else {
            return Ok(None);
        };
        if reentrant {
            return Ok(None);
        }
        permits.try_acquire().map(Some).map_err(|_| ())
    }

    #[cfg(test)]
    fn available(&self) -> usize {
        self.permits
            .as_ref()
            .map_or(usize::MAX, tokio::sync::Semaphore::available_permits)
    }
}

/// One connection's lease on a pooled instance.
///
/// Holds an `Arc<Plugin>` for the duration of the call and decrements the
/// instance's in-flight counter on drop — including when the guest traps, so a
/// poisoned instance never keeps looking busy forever.
pub struct InstanceLease {
    plugin: Arc<Plugin>,
}

impl InstanceLease {
    /// The instance this lease reserved.
    #[must_use]
    pub fn plugin(&self) -> &Plugin {
        &self.plugin
    }
}

impl Deref for InstanceLease {
    type Target = Plugin;

    fn deref(&self) -> &Self::Target {
        &self.plugin
    }
}

impl Drop for InstanceLease {
    fn drop(&mut self) {
        self.plugin.leave();
    }
}

/// The runtime instances of one app: N stores sharing one component and one
/// `describe()` answer.
pub struct PluginPool {
    name: String,
    /// The live instances, in stable order. Never empty: a load either builds a
    /// valid pool or fails.
    instances: Mutex<Vec<Arc<Plugin>>>,
    /// Round-robin cursor used as the tie-break among equally idle instances.
    cursor: AtomicUsize,
    /// The app's description, projected once from the guest. Replaced whole.
    described: RwLock<Option<Arc<Description>>>,
    /// The network surface the app declared, cached at the pool so the router
    /// reads one value regardless of which instance answered `describe()`.
    network: RwLock<Option<NetworkSpec>>,
    /// Serializes `describe()` so N concurrent readers still enter the guest
    /// exactly once.
    describe_lock: tokio::sync::Mutex<()>,
    /// Serializes trap recovery, so two calls that trap the same instance do
    /// not rebuild it twice.
    recovery_lock: tokio::sync::Mutex<()>,
    /// Which instance a live stream (a byte stream or a datagram socket) is
    /// pinned to, so guest-side per-connection state stays on one store.
    streams: Mutex<HashMap<String, usize>>,
    /// Per-app admission control: one permit per instance for top-level calls.
    /// Acquired before instance selection so a waiting call belongs to this
    /// app's pool only.
    calls: CallGate,
    /// How many times a guest `describe()` was actually run for this app.
    describe_entries: AtomicU64,
    /// The app's counter registry; every instance of the pool records into it.
    metrics: Arc<AppMetrics>,
}

impl std::fmt::Debug for PluginPool {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PluginPool")
            .field("name", &self.name)
            .field("instances", &self.instance_count())
            .finish_non_exhaustive()
    }
}

impl PluginPool {
    /// Build a pool from already-instantiated instances of one app.
    ///
    /// # Panics
    ///
    /// The caller always builds at least one instance; an empty pool is a load
    /// bug, not a runtime state, and serving from it would be a silent 404.
    pub(crate) fn new(name: String, instances: Vec<Arc<Plugin>>) -> Self {
        assert!(
            !instances.is_empty(),
            "an app pool must hold at least one instance"
        );
        // Every instance records into one registry, so a call that lands on any
        // slot still lands in the app's counters. The first instance already
        // carries it when the store built the pool; `metrics_of` keeps the
        // uncached constructor honest.
        let metrics = instances
            .first()
            .map_or_else(|| AppMetrics::new(name.clone()), |p| Arc::clone(&p.metrics));
        let calls = CallGate::new(instances.len());
        Self {
            name,
            instances: Mutex::new(instances),
            cursor: AtomicUsize::new(0),
            described: RwLock::new(None),
            network: RwLock::new(None),
            describe_lock: tokio::sync::Mutex::new(()),
            recovery_lock: tokio::sync::Mutex::new(()),
            streams: Mutex::new(HashMap::new()),
            calls,
            describe_entries: AtomicU64::new(0),
            metrics,
        }
    }

    /// Wait for one of this app's permits, unless the call is re-entrant.
    async fn admit(&self) -> Option<tokio::sync::SemaphorePermit<'_>> {
        self.calls.admit(self.is_executing_this_app()).await
    }

    /// Non-blocking version for the outbox: `Err(())` means this app is at its
    /// own ceiling, so the event is not due yet.
    fn try_admit(&self) -> Result<Option<tokio::sync::SemaphorePermit<'_>>, ()> {
        self.calls.try_admit(self.is_executing_this_app())
    }

    /// Whether the current task is already executing one of this app's
    /// instances (a hook or virtual read raised from inside a guest call).
    fn is_executing_this_app(&self) -> bool {
        let stack = super::call::call_stack();
        if stack.is_empty() {
            return false;
        }
        let instances = self.instances.lock();
        stack
            .iter()
            .any(|serial| instances.iter().any(|plugin| plugin.serial() == *serial))
    }

    /// The app these instances serve.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// How many instances the pool holds.
    #[must_use]
    pub fn instance_count(&self) -> usize {
        self.instances.lock().len()
    }

    /// A snapshot of the live instances, in stable order.
    ///
    /// Diagnostics and tests only: a product caller uses a pool method, which
    /// reserves an instance for the duration of the call.
    #[must_use]
    pub fn instances(&self) -> Vec<Arc<Plugin>> {
        self.instances.lock().clone()
    }

    /// Instantiation serials, one per instance. Trap recovery changes exactly
    /// the serial of the instance it replaced.
    #[must_use]
    pub fn instance_serials(&self) -> Vec<u64> {
        self.instances
            .lock()
            .iter()
            .map(|plugin| plugin.serial())
            .collect()
    }

    /// How many guest `describe()` calls this app performed.
    ///
    /// Observability: a pool of N instances still describes once.
    #[must_use]
    pub fn describe_entries(&self) -> u64 {
        self.describe_entries.load(Ordering::Relaxed)
    }

    /// The app's counter registry.
    #[must_use]
    pub fn metrics(&self) -> &Arc<AppMetrics> {
        &self.metrics
    }

    /// This app's slice of the metrics snapshot: counters plus the live gauges
    /// (pool size, in-flight calls and linear memory).
    ///
    /// `max_memory_bytes` is the configured per-instance ceiling, reported so an
    /// operator can compare the gauge against it.
    pub fn metrics_snapshot(&self, max_memory_bytes: u64) -> AppMetricsSnapshot {
        let instances = self.instances();
        let pool_size = instances.len() as u64;
        let mut in_flight = 0_u64;
        let mut memory_bytes = 0_u64;
        for instance in &instances {
            in_flight += instance.in_flight() as u64;
            memory_bytes += instance.memory_bytes() as u64;
        }
        let exports = self.metrics.exports();
        AppMetricsSnapshot {
            app: self.name.clone(),
            pool_size,
            in_flight,
            memory_bytes,
            max_memory_bytes,
            traps: exports.iter().map(|row| row.traps).sum(),
            exports,
        }
    }

    /// Instances a trap left poisoned and that still need replacing.
    ///
    /// Recovery rebuilds exactly these slots; the healthy ones keep serving.
    pub(crate) fn poisoned_instances(&self) -> Vec<(usize, Arc<Plugin>)> {
        self.instances
            .lock()
            .iter()
            .enumerate()
            .filter(|(_, plugin)| plugin.is_poisoned())
            .map(|(index, plugin)| (index, Arc::clone(plugin)))
            .collect()
    }

    /// The lock that serializes recovery passes for this app.
    pub(crate) async fn lock_recovery(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.recovery_lock.lock().await
    }

    /// Replace the instance at `index` with `fresh`, but only if it is still the
    /// exact instance recovery inspected.
    ///
    /// Returns whether the swap happened; a concurrent recovery that already
    /// replaced the slot makes this a no-op instead of discarding a healthy
    /// candidate.
    pub(crate) fn replace_instance(
        &self,
        index: usize,
        expected: &Arc<Plugin>,
        fresh: Arc<Plugin>,
    ) -> bool {
        let mut instances = self.instances.lock();
        let Some(slot) = instances.get(index) else {
            return false;
        };
        if !Arc::ptr_eq(slot, expected) {
            return false;
        }
        instances[index] = fresh;
        true
    }

    /// Pick the least-busy instance and reserve it for one call.
    ///
    /// Every instance this task is already running is excluded (see
    /// [`call_stack`](super::call::call_stack)): a hook or virtual read raised
    /// from inside a guest call must never wait on the store its own outer frame
    /// holds. When the pool has no other usable instance the call fails with the
    /// typed [`WasmError::Reentrant`] instead of blocking.
    ///
    /// A free instance always wins; among free instances the round-robin cursor
    /// decides, so N simultaneous calls reach N distinct stores. Poisoned
    /// instances are skipped — recovery is about to replace them — unless every
    /// eligible instance is poisoned, in which case one is returned so the
    /// caller gets a typed trap instead of a panic.
    ///
    /// # Errors
    ///
    /// [`WasmError::Reentrant`] when the only instance(s) left are the ones this
    /// task is already executing (mapped to HTTP 503).
    pub fn select(&self) -> FResult<InstanceLease> {
        self.select_indexed()
            .map(|(_, lease)| lease)
            .ok_or_else(|| WasmError::Reentrant {
                name: self.name.clone(),
                call: "pool-select",
            })
    }

    /// [`Self::select`] that also reports the slot index (stream pinning).
    fn select_indexed(&self) -> Option<(usize, InstanceLease)> {
        let stack = super::call::call_stack();
        let instances = self.instances.lock();
        // Is this task already executing *this app*? Then it must only reuse an
        // idle instance: picking a busy one would wait on another frame's lock
        // (or on a sibling call of this same app in a cycle) instead of
        // answering the typed busy error.
        let reentrant_app = stack
            .iter()
            .any(|serial| instances.iter().any(|plugin| plugin.serial() == *serial));
        let count = instances.len();
        let start = self.cursor.fetch_add(1, Ordering::Relaxed) % count;
        let mut index = None;
        let mut best_load = usize::MAX;
        let mut poisoned = None;
        for offset in 0..count {
            let candidate = (start + offset) % count;
            let plugin = &instances[candidate];
            // A frame of this same task still owns the store lock. Waiting for
            // it is a deadlock, so the instance is not a candidate at all.
            if stack.contains(&plugin.serial()) {
                continue;
            }
            if plugin.is_poisoned() {
                poisoned.get_or_insert(candidate);
                continue;
            }
            let load = plugin.in_flight();
            if load == 0 {
                index = Some(candidate);
                break;
            }
            if reentrant_app {
                // A re-entrant call that finds every other instance busy cannot
                // wait: the cycle would never unwind.
                continue;
            }
            if load < best_load {
                best_load = load;
                index = Some(candidate);
            }
        }
        // If every remaining slot is poisoned, hand one back so the caller gets
        // the typed trap; recovery replaces it. The old behaviour used to do
        // this and the isolation tests depend on it.
        let index = index.or(poisoned)?;
        let plugin = Arc::clone(&instances[index]);
        // Reserve while the list lock is still held: two callers that read the
        // same counter must not both believe the instance was idle.
        plugin.enter();
        drop(instances);
        Some((index, InstanceLease { plugin }))
    }

    /// Pick an instance for a host-internal operation (`describe`, grants, a
    /// stream registration).
    ///
    /// These never run inside a guest call, so the re-entry exclusion does not
    /// apply; the least-busy instance is always usable. The caller still waits
    /// on the store lock if that instance is busy, which is the historical
    /// behaviour for these control-plane reads.
    fn select_internal(&self) -> InstanceLease {
        let (_, lease) = self.select_internal_indexed();
        lease
    }

    /// [`Self::select_internal`] with the slot index (stream pinning).
    fn select_internal_indexed(&self) -> (usize, InstanceLease) {
        let instances = self.instances.lock();
        let count = instances.len();
        let start = self.cursor.fetch_add(1, Ordering::Relaxed) % count;
        let mut index = start;
        let mut best_load = usize::MAX;
        for offset in 0..count {
            let candidate = (start + offset) % count;
            let plugin = &instances[candidate];
            if plugin.is_poisoned() {
                continue;
            }
            let load = plugin.in_flight();
            if load == 0 {
                index = candidate;
                break;
            }
            if load < best_load {
                best_load = load;
                index = candidate;
            }
        }
        let plugin = Arc::clone(&instances[index]);
        plugin.enter();
        drop(instances);
        (index, InstanceLease { plugin })
    }

    /// The lease a live stream is pinned to, creating the pin if needed.
    fn lease_for_stream(&self, stream_id: &str) -> FResult<InstanceLease> {
        let reentrant = || WasmError::Reentrant {
            name: self.name.clone(),
            call: "handle-stream",
        };
        let streams = self.streams.lock();
        let pinned = streams.get(stream_id).copied();
        drop(streams);
        if let Some(index) = pinned
            && index < self.instance_count()
        {
            let instances = self.instances.lock();
            let plugin = Arc::clone(&instances[index]);
            drop(instances);
            // A pinned stream cannot move to another store without losing its
            // guest-side state; a frame raised from a frame of the same instance
            // is therefore refused, not re-routed.
            if super::call::call_stack().contains(&plugin.serial()) {
                return Err(reentrant());
            }
            plugin.enter();
            return Ok(InstanceLease { plugin });
        }
        let (index, lease) = self.select_indexed().ok_or_else(reentrant)?;
        self.streams.lock().insert(stream_id.to_string(), index);
        Ok(lease)
    }

    // ---------------------------------------------------------------------
    // Description, grants and network surface (app-level, shared by instances)
    // ---------------------------------------------------------------------

    /// What the app advertises, reading the guest's `describe()` only when the
    /// pool has not described itself yet.
    ///
    /// Exactly one instance runs the guest call; every other instance gets the
    /// same declaration applied host-side.
    ///
    /// # Errors
    ///
    /// The guest's `describe` fails or traps, or another instance refuses the
    /// declaration (a `threads` artifact the operator did not approve).
    pub async fn describe(&self) -> FResult<crate::ferris::framework::descriptor::Descriptor> {
        if let Some(cached) = self.described.read().as_ref() {
            return Ok((*cached.descriptor).clone());
        }
        let _guard = self.describe_lock.lock().await;
        if let Some(cached) = self.described.read().as_ref() {
            return Ok((*cached.descriptor).clone());
        }
        let described = self.select_internal().describe().await?;
        self.describe_entries.fetch_add(1, Ordering::Relaxed);
        let instances = self.instances();
        for instance in instances {
            instance.apply_descriptor(&described).await?;
        }
        self.publish_description(&described);
        Ok(described)
    }

    /// The cached declaration, when the app has already described itself.
    #[must_use]
    pub(crate) fn cached_descriptor(
        &self,
    ) -> Option<Arc<crate::ferris::framework::descriptor::Descriptor>> {
        self.described
            .read()
            .as_ref()
            .map(|cached| Arc::clone(&cached.descriptor))
    }

    /// Publish a declaration a recovery candidate read itself.
    pub(crate) fn remember_description(
        &self,
        described: &crate::ferris::framework::descriptor::Descriptor,
    ) {
        self.describe_entries.fetch_add(1, Ordering::Relaxed);
        self.publish_description(described);
    }

    fn publish_description(&self, described: &crate::ferris::framework::descriptor::Descriptor) {
        *self.described.write() = Some(Arc::new(Description {
            descriptor: Arc::new(described.clone()),
            methods: Vec::new().into(),
        }));
        *self.network.write() = Some(NetworkSpec::from(described));
    }

    /// The typed descriptor, from the pool cache (describing first if needed).
    ///
    /// # Errors
    ///
    /// Same as [`Self::describe`].
    pub async fn descriptor(
        &self,
    ) -> FResult<Arc<crate::ferris::framework::descriptor::Descriptor>> {
        if let Some(cached) = self.described.read().as_ref() {
            return Ok(Arc::clone(&cached.descriptor));
        }
        self.describe().await?;
        self.described
            .read()
            .as_ref()
            .map(|cached| Arc::clone(&cached.descriptor))
            .ok_or_else(|| WasmError::Instantiate {
                name: self.name.clone(),
                source: wasmtime::Error::msg(
                    "describe() returned without publishing a description",
                ),
            })
    }

    /// The API methods the app declared, from the same cache.
    ///
    /// # Errors
    ///
    /// Same as [`Self::describe`].
    pub async fn methods_cached(&self) -> FResult<Arc<[MethodSpec]>> {
        if let Some(cached) = self.described.read().as_ref() {
            return Ok(Arc::clone(&cached.methods));
        }
        self.describe().await?;
        self.described
            .read()
            .as_ref()
            .map(|cached| Arc::clone(&cached.methods))
            .ok_or_else(|| WasmError::Instantiate {
                name: self.name.clone(),
                source: wasmtime::Error::msg(
                    "describe() returned without publishing a description",
                ),
            })
    }

    /// The network surface the app declared, once it described itself.
    #[must_use]
    pub fn network(&self) -> Option<NetworkSpec> {
        self.network.read().clone()
    }

    /// Replace the host-side routes and API methods with the definitions
    /// loaded from the app world's fixtures. The WIT descriptor still owns
    /// capabilities, network policy and auth defaults.
    pub(crate) fn apply_host_definitions(
        &self,
        definitions: &crate::descriptor::HostDefinitions,
    ) -> FResult<()> {
        let described = self.described.read().clone();
        let Some(described) = described else {
            return Err(WasmError::Instantiate {
                name: self.name.clone(),
                source: wasmtime::Error::msg(
                    "host definitions arrived before describe() published a description",
                ),
            });
        };
        *self.described.write() = Some(Arc::new(Description {
            descriptor: Arc::clone(&described.descriptor),
            methods: definitions.methods.clone().into(),
        }));
        let network = self
            .network
            .read()
            .clone()
            .unwrap_or_else(|| NetworkSpec::from(described.descriptor.as_ref()))
            .with_routes(definitions.routes.clone());
        *self.network.write() = Some(network);
        Ok(())
    }

    /// The effective capability grant every instance of this app enforces.
    pub async fn grants(&self) -> GrantSet {
        self.select_internal().grants().await
    }

    /// The grant actually in force on one instance: manifest ∩ approval.
    pub async fn effective_grants(&self) -> GrantSet {
        self.select_internal().effective_grants().await
    }

    /// Whether this app may use `capability` under the same gate the host
    /// imports apply (manifest request plus operator approval).
    pub async fn allows_capability(&self, capability: crate::host::Capability) -> bool {
        self.select_internal().allows_capability(capability).await
    }

    /// Trust every capability the app declared, for `ferris dev` only.
    ///
    /// Replaces each instance's operator approval with its manifest request, so
    /// a dev app does not need a `grants.toml` it would never ship. Never call
    /// this from `serve`/`run`.
    pub async fn approve_declared_grants(&self) {
        let hosts = self.declared_http_hosts();
        for plugin in self.instances() {
            plugin
                .approve_declared_grants_with_hosts(hosts.clone())
                .await;
        }
    }

    /// The outbound hosts the app's descriptor declares, for the dev-only
    /// approval and for a recovery candidate.
    #[must_use]
    pub(crate) fn declared_http_hosts(&self) -> Vec<String> {
        self.cached_descriptor()
            .and_then(|descriptor| {
                descriptor
                    .http_policy()
                    .map(|policy| policy.allowed_hosts.clone())
            })
            .unwrap_or_default()
    }

    // ---------------------------------------------------------------------
    // Requests, exports and lifecycle
    // ---------------------------------------------------------------------

    /// Bind the ambient user on one instance for a call the host makes outside
    /// the pool's request path.
    pub async fn set_current_user(&self, user: Option<User>) {
        self.select_internal().set_current_user(user).await;
    }

    /// Announce a live stream and pin it to one instance, so every later frame
    /// and lifecycle event reaches the store that owns its guest-side state.
    pub async fn register_stream(&self, stream_id: &str, info: StreamInfo) {
        let (index, lease) = self.select_internal_indexed();
        lease.register_stream(stream_id, info).await;
        self.streams.lock().insert(stream_id.to_string(), index);
    }

    /// Forget a pinned stream on every instance (idempotent).
    pub async fn unregister_stream(&self, stream_id: &str) {
        let pinned = self.streams.lock().remove(stream_id);
        let Some(index) = pinned else {
            return;
        };
        let instance = self.instances.lock().get(index).cloned();
        if let Some(instance) = instance {
            instance.unregister_stream(stream_id).await;
        }
    }

    /// See [`Plugin::handle_request`](super::Plugin::handle_request).
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn handle_request(&self, req: &Request) -> FResult<Response> {
        let _permit = self.admit().await;
        self.select()?.handle_request(req).await
    }

    /// See [`Plugin::handle_request_owned`](super::Plugin::handle_request_owned).
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn handle_request_owned(&self, req: Request) -> FResult<Response> {
        let _permit = self.admit().await;
        self.select()?.handle_request_owned(req).await
    }

    /// See [`Plugin::handle_request_as`](super::Plugin::handle_request_as).
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn handle_request_as(&self, req: &Request, user: Option<User>) -> FResult<Response> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?.handle_request_as(req, user).await
        })
        .await
    }

    /// See [`Plugin::handle_request_as_owned`](super::Plugin::handle_request_as_owned).
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn handle_request_as_owned(
        &self,
        req: Request,
        user: Option<User>,
    ) -> FResult<Response> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?.handle_request_as_owned(req, user).await
        })
        .await
    }

    /// See [`Plugin::handle_request_for_route`](super::Plugin::handle_request_for_route).
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn handle_request_for_route(
        &self,
        route_id: &str,
        req: &Request,
        user: Option<User>,
    ) -> FResult<Response> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?
                .handle_request_for_route(route_id, req, user)
                .await
        })
        .await
    }

    /// See [`Plugin::handle_request_for_route_owned`](super::Plugin::handle_request_for_route_owned).
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn handle_request_for_route_owned(
        &self,
        route_id: &str,
        req: Request,
        user: Option<User>,
    ) -> FResult<Response> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?
                .handle_request_for_route_owned(route_id, req, user)
                .await
        })
        .await
    }

    /// The app-wide `/plugins/{app}` route.
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn handle_method(
        &self,
        method: &str,
        req: &Request,
        user: Option<User>,
    ) -> FResult<Response> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?.handle_method(method, req, user).await
        })
        .await
    }

    /// [`Self::handle_method`] taking ownership of the request.
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn handle_method_owned(
        &self,
        method: &str,
        req: Request,
        user: Option<User>,
    ) -> FResult<Response> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?.handle_method_owned(method, req, user).await
        })
        .await
    }

    /// Forward one lifecycle event to one instance.
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the event.
    pub async fn on_doctype_event(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<User>,
    ) -> FResult<()> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?
                .on_doctype_event(event, doctype, name, data, user)
                .await
        })
        .await
    }

    /// Forward one lifecycle event to **an idle** instance.
    ///
    /// Tries every instance once: with N instances an event that finds instance
    /// zero busy can still be delivered immediately on another. `Ok(None)` means
    /// every instance was busy, which the outbox treats as "not due yet".
    ///
    /// # Errors
    ///
    /// The instance that accepted the event rejects or traps it.
    pub async fn try_on_doctype_event(
        &self,
        event: &str,
        doctype: &str,
        name: &str,
        data: &str,
        user: Option<User>,
    ) -> FResult<Option<()>> {
        let _permit = match self.try_admit() {
            Ok(permit) => permit,
            // Every permit is in use: the outbox leaves the event for a later
            // pass instead of queueing it in front of this app's running calls.
            Err(()) => return Ok(None),
        };
        let ambient = user.clone();
        let stack = super::call::call_stack();
        ferris_document::with_user(ambient, async move {
            let instances = self.instances();
            for instance in instances {
                // A frame of this same task owns the store lock; trying it here
                // would only observe a busy instance. Try the next one.
                if stack.contains(&instance.serial()) {
                    continue;
                }
                if instance.is_poisoned() {
                    // Recovery is already replacing it; delivering to another
                    // healthy instance is preferable to failing the whole event.
                    continue;
                }
                if instance
                    .try_on_doctype_event(event, doctype, name, data, user.clone())
                    .await?
                    .is_some()
                {
                    return Ok(Some(()));
                }
            }
            Ok(None)
        })
        .await
    }

    /// Run one background job on an instance.
    ///
    /// # Errors
    ///
    /// The selected instance rejects, traps or times out the job.
    pub async fn on_job(
        &self,
        job_type: &str,
        payload: &str,
        user: Option<User>,
        timeout: Option<std::time::Duration>,
        job_id: Option<&str>,
    ) -> FResult<String> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        let job = job_id.map(str::to_string);
        let audited_job = job.clone();
        ferris_document::with_job(audited_job, async move {
            ferris_document::with_user(ambient, async move {
                self.select()?
                    .on_job(job_type, payload, user, timeout, job.as_deref())
                    .await
            })
            .await
        })
        .await
    }

    /// Forward one stream chunk to the instance the stream is pinned to.
    ///
    /// # Errors
    ///
    /// The pinned instance rejects or traps the chunk.
    pub async fn handle_stream(&self, stream_id: &str, chunk: &[u8]) -> FResult<Vec<u8>> {
        let _permit = self.admit().await;
        self.lease_for_stream(stream_id)?
            .handle_stream(stream_id, chunk)
            .await
    }

    /// [`Self::handle_stream`] bound to an ambient user.
    ///
    /// # Errors
    ///
    /// The pinned instance rejects or traps the chunk.
    pub async fn handle_stream_as(
        &self,
        stream_id: &str,
        chunk: &[u8],
        user: Option<User>,
    ) -> FResult<Vec<u8>> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.lease_for_stream(stream_id)?
                .handle_stream_as(stream_id, chunk, user)
                .await
        })
        .await
    }

    /// Forward one datagram to the instance its socket is pinned to.
    ///
    /// # Errors
    ///
    /// The pinned instance rejects or traps the datagram.
    pub async fn handle_datagram(
        &self,
        stream_id: &str,
        data: &[u8],
        peer: &str,
    ) -> FResult<Vec<u8>> {
        let _permit = self.admit().await;
        self.lease_for_stream(stream_id)?
            .handle_datagram(stream_id, data, peer)
            .await
    }

    /// [`Self::handle_datagram`] bound to an ambient user.
    ///
    /// # Errors
    ///
    /// The pinned instance rejects or traps the datagram.
    pub async fn handle_datagram_as(
        &self,
        stream_id: &str,
        data: &[u8],
        peer: &str,
        user: Option<User>,
    ) -> FResult<Vec<u8>> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.lease_for_stream(stream_id)?
                .handle_datagram_as(stream_id, data, peer, user)
                .await
        })
        .await
    }

    /// Deliver one stream lifecycle event to the pinned instance.
    ///
    /// # Errors
    ///
    /// The pinned instance rejects or traps the event.
    pub async fn on_stream_event(&self, stream_id: &str, event: StreamEvent) -> FResult<()> {
        let _permit = self.admit().await;
        self.lease_for_stream(stream_id)?
            .on_stream_event(stream_id, event)
            .await
    }

    /// [`Self::on_stream_event`] bound to an ambient user.
    ///
    /// # Errors
    ///
    /// The pinned instance rejects or traps the event.
    pub async fn on_stream_event_as(
        &self,
        stream_id: &str,
        event: StreamEvent,
        user: Option<User>,
    ) -> FResult<()> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.lease_for_stream(stream_id)?
                .on_stream_event_as(stream_id, event, user)
                .await
        })
        .await
    }

    /// Serve one UI asset.
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn ui_asset(&self, path: &str) -> FResult<Vec<u8>> {
        let _permit = self.admit().await;
        self.select()?.ui_asset(path).await
    }

    /// Render one widget.
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn ui_widget(&self, widget: &str, params: &[(String, String)]) -> FResult<String> {
        let _permit = self.admit().await;
        self.select()?.ui_widget(widget, params).await
    }

    /// [`Self::ui_widget`] bound to an ambient user.
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the request.
    pub async fn ui_widget_as(
        &self,
        widget: &str,
        params: &[(String, String)],
        user: Option<User>,
    ) -> FResult<String> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?.ui_widget_as(widget, params, user).await
        })
        .await
    }

    /// Ask the app to run one lifecycle hook on an instance.
    ///
    /// # Errors
    ///
    /// The selected instance rejects or traps the hook.
    pub async fn lifecycle_hook(
        &self,
        hook: LifecycleHook,
        app: &str,
        from_version: Option<&str>,
        to_version: Option<&str>,
        user: Option<User>,
    ) -> FResult<Option<Response>> {
        let _permit = self.admit().await;
        let ambient = user.clone();
        ferris_document::with_user(ambient, async move {
            self.select()?
                .lifecycle_hook(hook, app, from_version, to_version, user)
                .await
        })
        .await
    }

    /// Ask one instance for a Virtual `DocType` operation.
    ///
    /// # Errors
    ///
    /// See [`Plugin::virtual_call`](super::Plugin::virtual_call).
    pub fn virtual_call(
        &self,
        op: &str,
        doctype: &str,
        name: Option<&str>,
        payload: &str,
        user: Option<User>,
    ) -> FResult<String> {
        self.select()?
            .virtual_call(op, doctype, name, payload, user)
    }

    /// Ask one instance for a Virtual `DocField` value.
    ///
    /// # Errors
    ///
    /// See [`Plugin::virtual_field`](super::Plugin::virtual_field).
    pub fn virtual_field(
        &self,
        doctype: &str,
        field: &str,
        document: &str,
        user: Option<User>,
    ) -> FResult<String> {
        self.select()?.virtual_field(doctype, field, document, user)
    }

    /// Ask one instance for several Virtual `DocField` values in one call.
    ///
    /// # Errors
    ///
    /// See [`Plugin::virtual_fields`](super::Plugin::virtual_fields).
    pub fn virtual_fields(
        &self,
        doctype: &str,
        fields: &[&str],
        documents: &[String],
        user: Option<User>,
    ) -> FResult<String> {
        self.select()?
            .virtual_fields(doctype, fields, documents, user)
    }
}

#[cfg(test)]
mod tests {
    use super::CallGate;

    /// The backpressure this pins: a pool hands out only its own permits, a
    /// pool at its ceiling refuses non-blocking admission, and a re-entrant
    /// call is not charged a second permit (instance selection is its bound).
    #[tokio::test]
    async fn perf_gate_hands_out_only_its_own_permits_and_skips_reentry() {
        let gate = CallGate::new(2);
        assert_eq!(gate.available(), 2);

        let first = gate.admit(false).await.expect("first permit");
        let second = gate.admit(false).await.expect("second permit");
        assert_eq!(gate.available(), 0);
        assert!(
            gate.try_admit(false).is_err(),
            "a third top-level call must not enter until one finishes"
        );

        assert!(
            gate.admit(true).await.is_none(),
            "a re-entrant call is bounded by the pool, not the gate"
        );
        assert_eq!(gate.available(), 0, "re-entry must not consume a permit");

        drop(first);
        drop(second);
        assert_eq!(gate.available(), 2);
        assert!(gate.try_admit(false).is_ok());
    }
}
