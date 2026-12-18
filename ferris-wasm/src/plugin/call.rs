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
use std::time::{Duration, Instant};

use wasmtime::component::Accessor;

use crate::FerrisApp;
use crate::budget::{CallKind, EpochBudget};
use crate::error::{Result as FResult, WasmError};
use crate::host::HostApi;
use crate::host_impl::RealHostState;
use crate::metrics::CallOutcome;

use super::errors::plugin_error;
use super::instance::Plugin;
use super::stream::{ResponseStreamTimeout, ResponseTooLarge};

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

    /// Instantiation serials of every guest call this **task** is executing,
    /// outermost first.
    ///
    /// The pool excludes every serial in this stack when it selects an instance:
    /// a hook, a virtual `DocType` read or a method call raised from inside a
    /// guest call cannot pick the store the outer frame holds, or the task would
    /// wait on its own lock. A task-local, for the same reason as
    /// [`IN_GUEST_CALL`]: the component-model event loop may resume on another
    /// worker thread. Outside a guest call the key is absent (an empty stack).
    pub(super) static CALL_STACK: Vec<u64>;
}

/// Whether the current task is inside a guest export (on any plugin). Lets the
/// synchronous `before-*` dispatch and the Virtual `DocType` bridge detect
/// re-entry before they touch the store lock.
#[must_use]
pub(crate) fn in_guest_call() -> bool {
    IN_GUEST_CALL.try_with(|inside| *inside).unwrap_or(false)
}

/// Instantiation serials the current task is already executing, outermost
/// first.
#[must_use]
pub(crate) fn call_stack() -> Vec<u64> {
    CALL_STACK.try_with(Clone::clone).unwrap_or_default()
}

/// Run `fut` with `stack` as the re-entry exclusion set.
///
/// Used when a dispatch is moved to a fresh thread: the new thread has no
/// task-local of its own, but it must still refuse every instance the outer
/// task owns.
pub(crate) async fn with_call_stack<T, F>(stack: Vec<u64>, fut: F) -> T
where
    F: std::future::Future<Output = T>,
{
    CALL_STACK.scope(stack, fut).await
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

impl Plugin {
    /// Run one guest export as a concurrent task of this instance, under the
    /// epoch budget configured for `kind`.
    ///
    /// The nine `ferris-app` exports are `async func` (WIT 0.4.0), so the
    /// generated `call_*` methods take an [`Accessor`] and have to run inside
    /// [`wasmtime::Store::run_concurrent`]. `f` receives that accessor plus the
    /// instance, returns the guest's own `result<_, error>` lifted into the
    /// host error type, and is expected to set any ambient identity *inside*
    /// its body (the store is only reachable through the accessor there).
    ///
    /// Both error layers are mapped here, once: the wasmtime error of driving
    /// the call (a trap, an expired epoch deadline, a poisoned store) becomes
    /// [`WasmError::Trap`] labelled with `call`, the epoch interrupt becomes
    /// the typed [`WasmError::Timeout`], and the guest's own `types::error`
    /// becomes the typed [`WasmError::PluginError`].
    pub(super) async fn invoke<T>(
        &self,
        call: &'static str,
        kind: CallKind,
        f: impl AsyncFnOnce(
            &Accessor<RealHostState>,
            &FerrisApp,
        ) -> wasmtime::Result<std::result::Result<T, crate::Error>>,
    ) -> FResult<T> {
        self.invoke_bounded(call, kind, None, f).await
    }

    /// [`Self::invoke`] with a bound on how long it waits for the instance.
    ///
    /// The Virtual `DocType` bridge takes this path: two apps that read each
    /// other's virtual `DocType`s would otherwise wait forever, so a cycle
    /// becomes the typed [`WasmError::PluginBusy`] instead.
    pub(super) async fn invoke_bounded<T>(
        &self,
        call: &'static str,
        kind: CallKind,
        wait: Option<Duration>,
        f: impl AsyncFnOnce(
            &Accessor<RealHostState>,
            &FerrisApp,
        ) -> wasmtime::Result<std::result::Result<T, crate::Error>>,
    ) -> FResult<T> {
        // Refuse before touching the store lock: a call that tries to run on an
        // instance this same task is already executing can never succeed — the
        // outer frame owns the lock — so waiting here is a deadlock, not
        // backpressure.
        if call_stack().contains(&self.serial) {
            return Err(WasmError::Reentrant {
                name: self.name.clone(),
                call,
            });
        }
        let started = Instant::now();
        let mut store = if let Some(wait) = wait {
            match tokio::time::timeout(wait, self.store.lock()).await {
                Ok(store) => {
                    self.metrics.record_lock_wait(call, started.elapsed());
                    store
                }
                Err(_) => {
                    // The instance stayed busy for the whole budget. The call
                    // never reached the guest, but it is still a timeout of this
                    // export (and the caller gets the typed retryable error).
                    let elapsed = started.elapsed();
                    self.metrics.record_lock_wait(call, elapsed);
                    self.metrics.record(call, elapsed, CallOutcome::Timeout);
                    return Err(WasmError::PluginBusy {
                        name: self.name.clone(),
                        seconds: wait.as_secs(),
                    });
                }
            }
        } else {
            let store = self.store.lock().await;
            self.metrics.record_lock_wait(call, started.elapsed());
            store
        };
        self.call_in(&mut store, call, self.budgets.for_kind(kind), f)
            .await
    }

    /// [`Self::invoke`] with an explicit epoch budget.
    ///
    /// `handle-job` takes this path: the effective deadline is the operator's
    /// job ceiling narrowed by the job row's own `timeout`, which
    /// [`CallBudgets::for_job`] resolves before the call.
    pub(super) async fn invoke_with_budget<T>(
        &self,
        call: &'static str,
        budget: EpochBudget,
        f: impl AsyncFnOnce(
            &Accessor<RealHostState>,
            &FerrisApp,
        ) -> wasmtime::Result<std::result::Result<T, crate::Error>>,
    ) -> FResult<T> {
        if call_stack().contains(&self.serial) {
            return Err(WasmError::Reentrant {
                name: self.name.clone(),
                call,
            });
        }
        let wait_started = Instant::now();
        let mut store = self.store.lock().await;
        self.metrics.record_lock_wait(call, wait_started.elapsed());
        self.call_in(&mut store, call, budget, f).await
    }

    /// Run one guest call against an already-locked store.
    ///
    /// Arms the per-call epoch deadline, resets the ambient identity and marks
    /// the task as being inside a guest call for the duration of `f`.
    ///
    /// `run_concurrent` cannot nest: a host import that re-enters this instance
    /// would panic inside wasmtime, so the task-scoped flag refuses it first
    /// (see [`in_guest_call`]).
    pub(super) async fn call_in<T>(
        &self,
        store: &mut wasmtime::Store<RealHostState>,
        call: &'static str,
        budget: EpochBudget,
        f: impl AsyncFnOnce(
            &Accessor<RealHostState>,
            &FerrisApp,
        ) -> wasmtime::Result<std::result::Result<T, crate::Error>>,
    ) -> FResult<T> {
        let started = Instant::now();
        store.set_epoch_deadline(budget.ticks);
        // Every guest call starts from a clean ambient scope and leaves one
        // behind, even when the guest traps mid-call. The guard owns a clone of
        // the host API, so it survives the borrow the event loop takes.
        let _scope = HostScope::enter(store);
        let instance = &self.instance;
        // The stack records every frame this task is running, so a nested call
        // (a hook or a virtual read) excludes all of them, not only the
        // innermost. `CURRENT_APP` travels with the frame for the audit hook.
        let mut stack = call_stack();
        stack.push(self.serial);
        let app = Some(self.name.clone());
        // Two wasmtime layers: the event loop's own error, then the call's.
        let outcome = ferris_document::with_app(
            app,
            CALL_STACK.scope(stack, async {
                IN_GUEST_CALL
                    .scope(true, async {
                        store
                            .run_concurrent(async |accessor| f(accessor, instance).await)
                            .await
                    })
                    .await
            }),
        )
        .await;
        let result = match outcome {
            Ok(Ok(Ok(value))) => Ok(value),
            Ok(Ok(Err(error))) => Err(plugin_error(&self.name, call, &error)),
            Ok(Err(source)) | Err(source) => {
                // A trap (or an epoch interrupt, which wasmtime also records as
                // a trap) leaves the store poisoned: the pool must replace this
                // instance before it serves again. Marking the instance, not the
                // app, is what lets recovery replace exactly one slot.
                self.mark_poisoned();
                Err(self.trap_or_timeout(call, budget, source))
            }
        };
        self.metrics.record(
            call,
            started.elapsed(),
            match &result {
                Ok(_) => CallOutcome::Ok,
                Err(WasmError::Timeout { .. }) => CallOutcome::Timeout,
                Err(WasmError::Trap { .. }) => CallOutcome::Trap,
                Err(_) => CallOutcome::Error,
            },
        );
        result
    }

    /// Classify a wasmtime failure: a response-drain timeout (or an expired
    /// epoch deadline) is the typed [`WasmError::Timeout`] (HTTP 504,
    /// retryable); an oversized response is a clear internal plugin error; and
    /// anything else is a trap.
    ///
    /// The drain markers are downcast from the wasmtime error instead of
    /// matching on message text, so a guest that writes a lookalike message
    /// cannot spoof a timeout.
    fn trap_or_timeout(
        &self,
        call: &'static str,
        budget: EpochBudget,
        source: wasmtime::Error,
    ) -> WasmError {
        classify_failure(&self.name, call, budget, source)
    }
}

/// The one classification point for a wasmtime failure raised while driving an
/// export.
///
/// Kept free so the marker downcasts can be unit-tested without building an
/// instance.
fn classify_failure(
    name: &str,
    call: &'static str,
    budget: EpochBudget,
    source: wasmtime::Error,
) -> WasmError {
    if let Some(timeout) = source.downcast_ref::<ResponseStreamTimeout>() {
        return WasmError::Timeout {
            name: name.to_string(),
            call,
            budget_ms: timeout.timeout_ms,
        };
    }
    if source.downcast_ref::<ResponseTooLarge>().is_some() {
        // The store is poisoned (the sink dropped the stream before its end),
        // so this is a trap-shaped failure: `guard_trap` replaces the instance,
        // and the source carries the size reason. A typed plugin error would
        // leave a pool slot marked poisoned but unrecovered.
        return WasmError::Trap {
            name: name.to_string(),
            call,
            source,
        };
    }
    if crate::error::is_epoch_interrupt(&source) {
        return WasmError::Timeout {
            name: name.to_string(),
            call,
            budget_ms: budget.millis,
        };
    }
    WasmError::Trap {
        name: name.to_string(),
        call,
        source,
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{Duration, Instant};

    /// A response-drain timeout marker becomes the typed 504, carrying the
    /// configured wall-clock budget (not the epoch budget).
    #[test]
    fn a_response_stream_timeout_marker_becomes_a_typed_504() {
        let marker = super::super::stream::ResponseStreamTimeout { timeout_ms: 42 };
        let error = wasmtime::Error::new(marker);
        let classified = super::classify_failure(
            "app",
            "handle-request",
            super::EpochBudget {
                ticks: 10,
                millis: 100,
            },
            error,
        );
        match classified {
            crate::WasmError::Timeout { budget_ms, .. } => assert_eq!(budget_ms, 42),
            other => panic!("expected WasmError::Timeout, got {other:?}"),
        }
    }

    /// An oversized response becomes a trap-shaped 500 whose source names the
    /// cap, so recovery replaces the poisoned instance instead of leaving a
    /// dead slot.
    #[test]
    fn an_oversized_response_marker_becomes_a_trap() {
        let marker = super::super::stream::ResponseTooLarge {
            max_bytes: 16,
            received: 17,
        };
        let error = wasmtime::Error::new(marker);
        let classified = super::classify_failure(
            "app",
            "handle-request",
            super::EpochBudget {
                ticks: 10,
                millis: 100,
            },
            error,
        );
        match classified {
            crate::WasmError::Trap { source, .. } => {
                assert!(source.to_string().contains("16-byte limit"));
            }
            other => panic!("expected WasmError::Trap, got {other:?}"),
        }
    }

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
        assert!(!seen.expect("join"));
    }

    /// The running-instance stack is task-scoped and nests: a hook raised from
    /// inside a call sees both frames, so the pool can exclude every store this
    /// task already owns.
    #[tokio::test]
    async fn the_running_instance_stack_nests() {
        assert!(super::call_stack().is_empty());
        super::CALL_STACK
            .scope(vec![7], async {
                assert_eq!(super::call_stack().last().copied(), Some(7));
                super::CALL_STACK
                    .scope(vec![7, 9], async {
                        assert_eq!(super::call_stack(), vec![7, 9]);
                        assert_eq!(super::call_stack().last().copied(), Some(9));
                    })
                    .await;
                assert_eq!(super::call_stack().last().copied(), Some(7));
            })
            .await;
        assert!(super::call_stack().is_empty());

        let seen = tokio::spawn(async { super::call_stack() }).await;
        assert!(seen.expect("join").is_empty());
    }
}
