//! Entering and leaving a guest export: the instance lock, the epoch deadline
//! and the re-entry flag.
//!
//! The WIT exports keep their synchronous lift, but the host imports are real
//! futures (`imports: { default: async }`), and a store with async imports only
//! accepts the `*_async` entry points. [`block_on_guest`] turns the generated
//! export future back into the synchronous `Plugin` API at the call site, so
//! wasmtime drives the host futures on the call's fiber instead of parking a
//! worker per import.

use std::future::Future;
use std::sync::Arc;

use crate::FerrisApp;
use crate::error::{Result as FResult, WasmError};
use crate::host::HostApi;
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

    /// True while this thread is driving a guest call's future. A nested call
    /// (a host import that reads a Virtual `DocType`) must not enter the tokio
    /// runtime a second time; [`block_on_guest`] moves it to the setup runtime.
    static DRIVING_CALL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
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

/// Restores [`DRIVING_CALL`] on drop, so a panicking call cannot leave the
/// thread marked as a driver.
struct DrivingGuard;

impl DrivingGuard {
    fn enter() -> Self {
        DRIVING_CALL.with(|flag| flag.set(true));
        Self
    }
}

impl Drop for DrivingGuard {
    fn drop(&mut self) {
        DRIVING_CALL.with(|flag| flag.set(false));
    }
}

/// Drive one guest-export future to completion on the caller's thread when that
/// is legal, and on a helper thread when it is not.
///
/// * A multi-thread runtime hands the worker's core to another thread with
///   `block_in_place`, so the reactor keeps running while this thread waits.
///   When the caller already came through [`crate::run_blocking`] this is free.
/// * A current-thread runtime (every default `#[tokio::test]`, an embedded
///   host) cannot block its only reactor thread, so the call runs on a scoped
///   helper that entered the runtime handle.
/// * Outside a runtime there is no reactor to protect and the setup runtime
///   drives it.
/// * A nested call from inside another guest call cannot enter the runtime
///   again; the setup runtime moves it to its own thread.
pub(super) fn block_on_guest<T: Send>(future: impl Future<Output = T> + Send) -> T {
    if DRIVING_CALL.with(std::cell::Cell::get) {
        return crate::setup::block_on(future);
    }
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(|| {
                let _driving = DrivingGuard::enter();
                handle.block_on(future)
            })
        }
        Ok(handle) => std::thread::scope(|scope| {
            scope
                .spawn(move || {
                    let _driving = DrivingGuard::enter();
                    let _entered = handle.enter();
                    handle.block_on(future)
                })
                .join()
                .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
        }),
        Err(_) => crate::setup::block_on(future),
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

/// Clears the ambient identity around one guest call.
///
/// The identity (`platform.current-user`), certificate service mode and request
/// context are per-instance host state, not per-call arguments: an entry point
/// that binds an identity must leave nothing behind, or the next export that
/// binds none — `describe`, `ui-asset`, a queued `doctype-event` — runs as the
/// previous caller. Entering clears whatever a previous call left (including a
/// call that trapped before its own cleanup) and dropping clears whatever this
/// call bound, so a panic in the guest call cannot leak an identity either.
///
/// It holds a clone of the host's [`HostApi`] rather than a borrow of the store:
/// the closure that runs the guest needs `&mut Store`, and the reset on drop
/// still runs if that closure unwinds.
pub(super) struct HostScope {
    api: Arc<dyn HostApi>,
}

impl HostScope {
    /// Clear the instance's ambient scope and arm the reset-on-drop.
    pub(super) fn enter(store: &wasmtime::Store<RealHostState>) -> Self {
        let api = store.data().api().clone();
        Self::clear(&api);
        Self { api }
    }

    fn clear(api: &Arc<dyn HostApi>) {
        api.set_current_user(None);
        api.set_certificate_service(false);
        api.set_request_context(None);
    }
}

impl Drop for HostScope {
    fn drop(&mut self) {
        Self::clear(&self.api);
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
        // Every guest call starts from a clean ambient scope and leaves one
        // behind, even when the guest traps mid-call.
        let _scope = HostScope::enter(&store);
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

#[cfg(test)]
mod tests {
    use super::block_on_guest;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    /// The guest call is driven with `block_in_place`, not by parking the only
    /// runtime thread: a sibling task keeps ticking while the future (here a
    /// host-style `sleep`, the shape of an import that really awaits) is
    /// pending. This is the host-side half of the spike's measured result.
    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn a_pending_guest_future_does_not_park_the_runtime() {
        let ticks = Arc::new(AtomicU64::new(0));
        let counter = Arc::clone(&ticks);
        let ticker = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(1)).await;
                counter.fetch_add(1, Ordering::Relaxed);
            }
        });

        let started = Instant::now();
        let answer = block_on_guest(async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            7_u32
        });
        let elapsed = started.elapsed();
        ticker.abort();

        assert_eq!(answer, 7);
        assert!(
            elapsed >= Duration::from_millis(45),
            "the future must have really been awaited, took {elapsed:?}"
        );
        assert!(
            ticks.load(Ordering::Relaxed) > 0,
            "a sibling task never ran: the guest call parked the only worker"
        );
    }
}
