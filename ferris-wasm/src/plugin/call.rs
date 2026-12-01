//! Entering and leaving a guest export: the instance lock, the epoch deadline
//! and the re-entry flag.

use crate::FerrisApp;
use crate::error::{Result as FResult, WasmError};
use crate::host_impl::RealHostState;

use super::instance::Plugin;

/// How long a host-side Virtual `DocType` call waits for an instance that is
/// busy serving another request before it answers a typed timeout.
///
/// Calls on one instance serialize by design (one wasm store), so a short wait
/// is the normal path. A wait longer than the guest's own call budget can only
/// mean a cycle between two apps that read each other's virtual `DocType`s; that
/// must be a retryable timeout, never a blocked worker.
pub(super) const VIRTUAL_LOCK_BUDGET: std::time::Duration = std::time::Duration::from_secs(5);

thread_local! {
    /// True while the current thread is executing a guest export. A `before-*`
    /// lifecycle hook raised from *inside* a guest call — a plugin calling
    /// `docstore.create`/`update` from `handle-stream` or `handle-request` —
    /// cannot re-enter the already-locked instance, so that hook is skipped
    /// instead of deadlocking on the store lock.
    pub(super) static IN_GUEST_CALL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether the current thread is inside a guest export (on any plugin). Lets
/// the synchronous `before-*` dispatch detect re-entry.
#[must_use]
pub(crate) fn in_guest_call() -> bool {
    IN_GUEST_CALL.with(std::cell::Cell::get)
}

/// Restores [`IN_GUEST_CALL`] to its previous value on drop, so the flag is
/// correct even if the guest call unwinds.
pub(super) struct GuestCallGuard(pub(super) bool);

impl Drop for GuestCallGuard {
    fn drop(&mut self) {
        let previous = self.0;
        IN_GUEST_CALL.with(|flag| flag.set(previous));
    }
}

/// Clears the instance's owner marker on drop, so a guest that unwinds cannot
/// leave the instance looking busy on a thread that is no longer inside it.
pub(super) struct OwnerGuard<'a>(pub(super) &'a super::instance::Plugin);

impl Drop for OwnerGuard<'_> {
    fn drop(&mut self) {
        *self.0.owner.lock() = None;
    }
}

/// Epoch ticks budgeted for one **guest call** (≈10 s at the default 10 ms
/// tick). Every export (`invoke`, `doctype_event`) re-arms this before entry.
///
/// This must be well above a single tick, and above any legitimate host-side
/// import. The epoch clock keeps ticking while a host import runs, so a call
/// that crosses into a cold docstore query (first SQLite pool hit, DDL, catalog
/// materialization) is charged for that wall time; a 1 s budget trapped those
/// calls at the first guest checkpoint instead of only catching runaway loops.
/// Ten seconds matches the instantiation budget and still interrupts a true
/// infinite loop. See `SolmecBOX/docs/SEED-TRAP.md` for the observed 2–3 s host
/// paths this covers.
pub(super) const PER_CALL_EPOCH_BUDGET: u64 = 1_000;

impl Plugin {
    /// Run `f` against the plugin's store, with the epoch deadline armed so a
    /// runaway plugin is trapped instead of blocking the host.
    #[allow(clippy::significant_drop_tightening)] // the lock guard must outlive `f`, which borrows the store; the mutex is not reentrant
    pub(super) fn invoke<T>(
        &self,
        f: impl FnOnce(
            &mut wasmtime::Store<RealHostState>,
            &FerrisApp,
        ) -> std::result::Result<T, WasmError>,
    ) -> FResult<T> {
        self.invoke_on(self.store.lock(), f)
    }

    /// [`Self::invoke`] with a bound on how long it waits for the instance.
    ///
    /// The Virtual `DocType` bridge takes this path: two apps that read each
    /// other's virtual `DocType`s would otherwise block a worker forever, so a
    /// cycle becomes the typed [`WasmError::PluginBusy`] instead.
    pub(super) fn invoke_bounded<T>(
        &self,
        budget: std::time::Duration,
        f: impl FnOnce(
            &mut wasmtime::Store<RealHostState>,
            &FerrisApp,
        ) -> std::result::Result<T, WasmError>,
    ) -> FResult<T> {
        let Some(store) = self.store.try_lock_for(budget) else {
            return Err(WasmError::PluginBusy {
                name: self.name.clone(),
                seconds: budget.as_secs(),
            });
        };
        self.invoke_on(store, f)
    }

    /// Run `f` against an already-locked store.
    #[allow(clippy::significant_drop_tightening)] // the guard must outlive `f`, which borrows the store
    fn invoke_on<T>(
        &self,
        mut store: parking_lot::MutexGuard<'_, wasmtime::Store<RealHostState>>,
        f: impl FnOnce(
            &mut wasmtime::Store<RealHostState>,
            &FerrisApp,
        ) -> std::result::Result<T, WasmError>,
    ) -> FResult<T> {
        // Mark the instance as busy on this thread *before* the guest runs, so
        // a host-side provider reached from inside this call can tell re-entry
        // (same thread, would deadlock) from legitimate cross-thread
        // serialization (another thread waits on `store`).
        *self.owner.lock() = Some(std::thread::current().id());
        let _owner_guard = OwnerGuard(self);
        let was = IN_GUEST_CALL.with(|flag| flag.replace(true));
        let _call_guard = GuestCallGuard(was);
        store.set_epoch_deadline(PER_CALL_EPOCH_BUDGET);
        f(&mut store, &self.instance)
    }

    /// Whether the calling thread is already executing a guest export on this
    /// instance. [`Self::invoke`] would deadlock in that case.
    pub(super) fn is_owner_thread(&self) -> bool {
        self.owner
            .lock()
            .is_some_and(|owner| owner == std::thread::current().id())
    }
}
