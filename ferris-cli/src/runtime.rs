//! The tokio runtime a command's blocking work runs on.
//!
//! Six commands each built their own, and they disagreed: `migrate` and
//! `doctor` asked for a current-thread runtime, `tenant` asked for a multi-thread
//! one with a single worker (which is a current-thread runtime with extra
//! bookkeeping), and the three benchmarks asked for a full multi-thread one
//! whether or not they spawn anything. One place decides.
//!
//! The worker **stack** is part of that decision. A post-commit `data.apply`
//! hook chain is deep enough to overflow tokio's 2 MiB default in a debug
//! build; `[runtime] worker_stack_mb` (or `FERRIS_WORKER_STACK_MB`) sets it and
//! [`crate::config::RuntimeConfig`] owns the validation. `main` resolves the
//! value once and installs it here, so every runtime this module builds uses
//! the same size without threading the config through every caller.

use anyhow::Result;
use std::sync::atomic::{AtomicUsize, Ordering};

/// Stack for a runtime nobody configured: the same 16 MiB the default config
/// asks for.
const DEFAULT_STACK_BYTES: usize = crate::config::DEFAULT_WORKER_STACK_MB * 1024 * 1024;

/// `0` means "not configured"; a real value is always positive because
/// [`crate::config::RuntimeConfig::stack_bytes`] rejects zero.
static WORKER_STACK_BYTES: AtomicUsize = AtomicUsize::new(0);

/// Install the process-wide worker stack resolved from `[runtime]`.
///
/// Called once by `main` after the config (and its environment overrides) are
/// loaded. Kept fallible-free because the caller already validated the value;
/// a zero would panic inside tokio, so it is refused here as a programming
/// error instead of becoming a runtime crash on the first request.
///
/// # Panics
///
/// Panics when `bytes` is zero. [`crate::config::RuntimeConfig::stack_bytes`]
/// never returns zero, so this is a caller bug rather than a config error.
pub fn set_worker_stack_bytes(bytes: usize) {
    assert!(
        bytes > 0,
        "the worker stack must be positive; validate `[runtime] worker_stack_mb` first"
    );
    WORKER_STACK_BYTES.store(bytes, Ordering::Relaxed);
}

/// The stack every runtime built by this module uses.
#[must_use]
pub fn worker_stack_bytes() -> usize {
    match WORKER_STACK_BYTES.load(Ordering::Relaxed) {
        0 => DEFAULT_STACK_BYTES,
        bytes => bytes,
    }
}

/// A multi-thread runtime for a server-like command, using the configured
/// worker stack and tokio's default worker count.
///
/// # Errors
///
/// Returns an error when tokio cannot create the runtime or the reactor.
pub fn server_runtime() -> Result<tokio::runtime::Runtime> {
    server_runtime_with_stack(worker_stack_bytes())
}

/// [`server_runtime`] with an explicit stack, for a caller that resolved
/// `[runtime]` itself (`ferris serve` reads the config it was handed).
///
/// # Errors
///
/// Returns an error when the stack is zero or tokio cannot create the runtime.
pub fn server_runtime_with_stack(stack_bytes: usize) -> Result<tokio::runtime::Runtime> {
    server_runtime_with_stack_and_workers(stack_bytes, 0)
}

/// [`server_runtime_with_stack`] with `[server] workers` applied.
///
/// `workers` is the configured async worker count: `0` means "not configured"
/// (tokio's own default, one worker per core), anything else is passed to the
/// builder. The value is clamped to at least one so a hand-edited `0` never
/// panics inside tokio.
///
/// # Errors
///
/// Returns an error when the stack is zero or tokio cannot create the runtime.
pub fn server_runtime_with_stack_and_workers(
    stack_bytes: usize,
    workers: usize,
) -> Result<tokio::runtime::Runtime> {
    if stack_bytes == 0 {
        anyhow::bail!("the worker stack must be positive");
    }
    let mut builder = tokio::runtime::Builder::new_multi_thread();
    if workers > 0 {
        builder.worker_threads(workers);
    }
    builder
        .thread_stack_size(stack_bytes)
        .thread_name("ferris-server")
        .enable_all()
        .build()
        .map_err(|e| anyhow::anyhow!("failed to start async runtime: {e}"))
}

/// A runtime for `block_on` work in a synchronous command.
///
/// `workers` is `None` for a current-thread runtime — enough for a migration or a
/// health check — and `Some(n)` when the command really spawns `n` tasks, which
/// is what the database benchmark does.
///
/// # Errors
///
/// Returns an error when tokio cannot create the runtime or the reactor.
pub fn block_on_runtime(workers: Option<usize>) -> Result<tokio::runtime::Runtime> {
    block_on_runtime_with_stack(workers, worker_stack_bytes())
}

/// [`block_on_runtime`] with an explicit stack, so the size can be exercised
/// without mutating the process-wide value from a test.
///
/// # Errors
///
/// Returns an error when the stack is zero or tokio cannot create the runtime.
pub fn block_on_runtime_with_stack(
    workers: Option<usize>,
    stack_bytes: usize,
) -> Result<tokio::runtime::Runtime> {
    if stack_bytes == 0 {
        anyhow::bail!("the worker stack must be positive");
    }
    let mut builder = match workers {
        Some(_) => tokio::runtime::Builder::new_multi_thread(),
        None => tokio::runtime::Builder::new_current_thread(),
    };
    if let Some(workers) = workers {
        builder.worker_threads(workers.max(1));
    }
    builder
        .thread_stack_size(stack_bytes)
        .enable_all()
        .build()
        .map_err(|e| anyhow::anyhow!("failed to start async runtime: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_shapes_build_and_run() {
        for workers in [None, Some(1), Some(4)] {
            let rt = block_on_runtime(workers)
                .unwrap_or_else(|e| panic!("{workers:?} must build a runtime: {e}"));
            // A runtime that cannot drive the reactor is not a runtime.
            let answer = rt.block_on(async { 1 + 1 });
            assert_eq!(answer, 2, "{workers:?}");
        }
    }

    #[test]
    fn a_worker_count_of_zero_still_gives_a_worker() {
        // `worker_threads(0)` is a panic inside tokio, and `clamp_concurrency`
        // is not the only thing that can produce a zero.
        let rt = block_on_runtime(Some(0)).expect("zero workers must not panic");
        assert_eq!(rt.block_on(async { 7 }), 7);
    }

    /// `[server] workers` is applied to the server runtime: a configured count
    /// must build (and run tasks) just like the tokio default does.
    #[test]
    fn the_server_runtime_honours_a_configured_worker_count() {
        let rt = server_runtime_with_stack_and_workers(8 * 1024 * 1024, 2)
            .expect("a two-worker server runtime must build");
        let answer = rt.block_on(async { tokio::spawn(async { 3 + 4 }).await.unwrap() });
        assert_eq!(answer, 7);
        // `0` is the "not configured" sentinel and must not panic either.
        let rt = server_runtime_with_stack_and_workers(8 * 1024 * 1024, 0)
            .expect("zero means tokio's default worker count");
        assert_eq!(rt.block_on(async { 1 }), 1);
    }

    #[test]
    fn the_default_stack_is_the_configured_default() {
        // Tests run in parallel and another test may have installed a value;
        // the invariant that matters is that it is never below the floor.
        assert!(worker_stack_bytes() >= crate::config::MIN_WORKER_STACK_MB * 1024 * 1024);
    }

    /// The configured stack must reach the **worker** thread, not the test
    /// thread that drives `block_on`. The recursion consumes ~3 MiB, more than
    /// tokio's 2 MiB default, so this test only passes when the builder really
    /// applied `thread_stack_size`.
    #[test]
    fn the_configured_stack_reaches_a_worker_thread() {
        const DEPTH: usize = 768;
        const FRAME: usize = 4096;
        fn descend(depth: usize) -> usize {
            let buffer = std::hint::black_box([0u8; FRAME]);
            let here = usize::from(buffer[0]);
            if depth == 0 {
                here
            } else {
                descend(depth - 1) + here
            }
        }

        let stack = crate::config::DEFAULT_WORKER_STACK_MB * 1024 * 1024;
        let rt = block_on_runtime_with_stack(Some(1), stack)
            .expect("a 16 MiB worker runtime must build");
        let reached = rt
            .block_on(async { tokio::spawn(async { descend(DEPTH) }).await })
            .expect("the worker task must not panic");
        assert_eq!(reached, 0);
    }
}
