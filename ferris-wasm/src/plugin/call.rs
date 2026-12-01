//! Entering and leaving a guest export: the instance lock, the epoch deadline
//! and the task-scoped re-entry flag.
//!
//! The WIT exports keep their synchronous lift and the host imports are real
//! futures (`imports: { default: async }`), so every entry point is an `async
//! fn`: the generated `call_*` future is awaited directly instead of being
//! parked on a helper thread. The store lives behind a [`tokio::sync::Mutex`]
//! so the guard can be held across those awaits without blocking a worker.
//!
//! Re-entry is tracked per **task**, not per thread: a guest call may be
//! resumed on any worker thread, and a host import runs inside the same task as
//! the export that called it.

use std::sync::Arc;
use std::time::Duration;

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
pub(super) const VIRTUAL_LOCK_BUDGET: Duration = Duration::from_secs(5);

tokio::task_local! {
    /// True while the current **task** is executing a guest export.
    ///
    /// A `before-*` lifecycle hook raised from *inside* a guest call — a plugin
    /// calling `docstore.create`/`update` from `handle-stream` or
    /// `handle-request` — cannot re-enter the already-locked instance, so that
    /// hook is skipped instead of deadlocking on the store lock.
    ///
    /// A task-local, not a thread-local: the component-model event loop may
    /// resume a call on another worker thread, and the host imports run inside
    /// the same task as the export that called them. Outside a guest call
    /// (the drainer thread, an engine write that is not plugin-initiated) the
    /// key is simply absent, which reads as `false`.
    pub(super) static IN_GUEST_CALL: bool;
}

/// Whether the current task is inside a guest export (on any plugin). Lets the
/// synchronous `before-*` dispatch and the Virtual `DocType` bridge detect
/// re-entry before they touch the store lock.
#[must_use]
pub(crate) fn in_guest_call() -> bool {
    IN_GUEST_CALL.try_with(|inside| *inside).unwrap_or(false)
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
    /// Whether the current task is already executing a guest export of this
    /// instance. [`Self::invoke`] would wait on its own lock forever.
    pub(super) fn in_guest_call(&self) -> bool {
        in_guest_call()
    }

    /// Run `f` against the plugin's store, with the epoch deadline armed so a
    /// runaway plugin is trapped instead of blocking the host.
    pub(super) async fn invoke<T>(
        &self,
        f: impl AsyncFnOnce(&mut wasmtime::Store<RealHostState>, &FerrisApp) -> FResult<T>,
    ) -> FResult<T> {
        self.invoke_bounded(None, f).await
    }

    /// [`Self::invoke`] with a bound on how long it waits for the instance.
    ///
    /// The Virtual `DocType` bridge takes this path: two apps that read each
    /// other's virtual `DocType`s would otherwise wait forever, so a cycle
    /// becomes the typed [`WasmError::PluginBusy`] instead.
    pub(super) async fn invoke_bounded<T>(
        &self,
        budget: Option<Duration>,
        f: impl AsyncFnOnce(&mut wasmtime::Store<RealHostState>, &FerrisApp) -> FResult<T>,
    ) -> FResult<T> {
        let Some(budget) = budget else {
            let mut store = self.store.lock().await;
            return self.call_in(&mut store, f).await;
        };
        let mut store = tokio::time::timeout(budget, self.store.lock())
            .await
            .map_err(|_| WasmError::PluginBusy {
                name: self.name.clone(),
                seconds: budget.as_secs(),
            })?;
        self.call_in(&mut store, f).await
    }

    /// Run one guest call against an already-locked store.
    ///
    /// Arms the per-call epoch deadline, resets the ambient identity and marks
    /// the task as being inside a guest call for the duration of `f`.
    pub(super) async fn call_in<T>(
        &self,
        store: &mut wasmtime::Store<RealHostState>,
        f: impl AsyncFnOnce(&mut wasmtime::Store<RealHostState>, &FerrisApp) -> FResult<T>,
    ) -> FResult<T> {
        store.set_epoch_deadline(PER_CALL_EPOCH_BUDGET);
        // Every guest call starts from a clean ambient scope and leaves one
        // behind, even when the guest traps mid-call.
        let _scope = HostScope::enter(store);
        IN_GUEST_CALL.scope(true, f(store, &self.instance)).await
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    /// A guest call is a plain future: a sibling task keeps ticking while it is
    /// pending, because nothing parks a worker thread. This is the host-side
    /// half of the spike's measured result.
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
        // The shape of a guest call whose import awaits the host.
        let answer = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            7_u32
        }
        .await;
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

    /// The re-entry flag is task-scoped: it is visible to the code running
    /// inside the scope (a host import on the same task) and invisible outside.
    #[tokio::test]
    async fn the_re_entry_flag_is_task_scoped() {
        assert!(!super::in_guest_call());
        super::IN_GUEST_CALL
            .scope(true, async {
                assert!(super::in_guest_call());
            })
            .await;
        assert!(!super::in_guest_call());

        // A sibling task does not inherit the scope of the task that spawned it.
        let seen = tokio::spawn(async { super::in_guest_call() }).await;
        assert_eq!(seen.expect("join"), false);
    }
}
