//! Running a blocking guest call from an async host.
//!
//! A guest export is synchronous, and every import it makes bridges back into
//! the host services with `Handle::current().block_on(...)`
//! (`host/imports/mod.rs`). The call therefore must not run on a thread that is
//! currently driving the runtime: `Handle::block_on` refuses that
//! ("Cannot start a runtime from within a runtime"), and
//! `tokio::task::block_in_place` itself panics on a current-thread runtime —
//! which is exactly the reactor a `#[tokio::test]` or an embedded host builds.
//!
//! [`run_blocking`] is the one seam that runs such a call:
//!
//! * a multi-thread runtime parks the worker with `block_in_place`, the
//!   cheapest option and the one production has always used;
//! * a current-thread runtime delegates the call to a scoped OS thread that
//!   entered the runtime handle, so `Handle::current()` resolves and no thread
//!   is ever both polling a future and blocking;
//! * outside any runtime the call simply runs inline.
//!
//! This is deliberately **not** the component-model-async migration: a host
//! import that awaits a future needing the current-thread runtime's own I/O
//! driver is still driven from the helper thread, and a long timer-driven
//! service there remains a known limitation until the imports become `async fn`.

/// Run a synchronous guest call without blocking a runtime worker.
///
/// See the module documentation for why each branch exists. A panic inside
/// `operation` is propagated to the caller.
pub fn run_blocking<T: Send>(operation: impl FnOnce() -> T + Send) -> T {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(operation)
        }
        Ok(handle) => std::thread::scope(|scope| {
            scope
                .spawn(move || {
                    // `enter` only makes `Handle::current()` work on this
                    // thread; it does not mark it as driving the runtime, so the
                    // imports' `block_on` is allowed.
                    let _entered = handle.enter();
                    operation()
                })
                .join()
                .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
        }),
        Err(_) => operation(),
    }
}

#[cfg(test)]
mod tests {
    use super::run_blocking;

    /// A current-thread runtime cannot `block_in_place`; the helper moves the
    /// call to a thread where `Handle::current()` still resolves, which is what
    /// the import bridge needs.
    #[tokio::test]
    async fn a_current_thread_runtime_runs_the_call_on_a_helper_thread() {
        let worker = std::thread::current().id();
        let (ran_on, current) = run_blocking(|| {
            // Would panic if the helper thread had not entered the handle.
            let handle = tokio::runtime::Handle::current();
            (std::thread::current().id(), handle.runtime_flavor())
        });
        assert_ne!(ran_on, worker, "the call must not block the reactor thread");
        assert_eq!(current, tokio::runtime::RuntimeFlavor::CurrentThread);
    }

    /// Outside a runtime the call runs inline: there is no reactor to protect.
    #[test]
    fn outside_a_runtime_the_call_runs_inline() {
        let worker = std::thread::current().id();
        assert_eq!(run_blocking(|| std::thread::current().id()), worker);
    }
}
