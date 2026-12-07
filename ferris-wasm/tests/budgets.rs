#![allow(unused_crate_dependencies)]

//! P1.12 — per-export epoch budgets.
//!
//! One budget for every export made a queued job die at the HTTP deadline; the
//! job row says `timeout = 300 s`, but the guest was interrupted at ~10 s. This
//! test pins the replacement contract:
//!
//! * HTTP, job, describe and lifecycle each use their own budget;
//! * a job's effective budget is `min(job.timeout, job_call_budget_ms)`, so the
//!   operator ceiling always wins;
//! * an expired deadline is the typed [`WasmError::Timeout`] (HTTP 504), never
//!   a generic trap;
//! * a budget above its operator ceiling fails the boot.
//!
//! The `probe-ok` fixture exposes the time controls:
//! `/sleep/<ms>`, job type `sleep` (payload in ms), a 5 ms `describe`, and a
//! 200 ms `/app-install` hook when the envelope names `slow-lifecycle`.
//!
//! Build it first:
//! ```sh
//! cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml
//! ```

use std::path::PathBuf;
use std::time::{Duration, Instant};

mod support;

use ferris_core::{DatabaseConfig, DatabaseType, SslMode};
use ferris_db::create_pool;
use ferris_wasm::{LifecycleHook, PluginStore, Request, RuntimeConfig, SharedRuntime, WasmError};

/// One dev server's store on in-memory SQLite, with a 1 ms epoch tick so the
/// tests measure budgets rather than tick granularity.
async fn store_with(config: RuntimeConfig) -> PluginStore {
    let runtime = std::sync::Arc::new(SharedRuntime::new(config).expect("SharedRuntime"));
    let pool = create_pool(&DatabaseConfig {
        r#type: DatabaseType::SQLite,
        host: "localhost".into(),
        port: 0,
        name: ":memory:".into(),
        user: String::new(),
        password: String::new(),
        max_connections: 5,
        min_connections: 1,
        connect_timeout_secs: 5,
        idle_timeout_secs: 300,
        max_lifetime_secs: 3600,
        ssl_mode: SslMode::Disable,
        slow_query_ms: 500,
        schema: None,
    })
    .await
    .expect("in-memory sqlite pool");
    PluginStore::new(runtime, pool)
}

fn budgets(http: u64, job: u64, describe: u64, lifecycle: u64) -> RuntimeConfig {
    RuntimeConfig {
        // The budget suite opts into the sandbox profile: production is
        // unbounded and does not arm an epoch deadline at all. It also needs
        // the recovery path, because every case here intentionally times out.
        sandboxed: true,
        fail_fast: false,
        enable_epoch_interrupts: true,
        epoch_increment_ms: 1,
        http_call_budget_ms: http,
        job_call_budget_ms: job,
        describe_budget_ms: describe,
        lifecycle_budget_ms: lifecycle,
        ..Default::default()
    }
}

fn probe_ok() -> PathBuf {
    support::resolve("tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm")
}

/// Load `probe-ok` or skip loudly (fresh clone without prebuilt fixtures).
async fn loaded_store(config: RuntimeConfig) -> Option<PluginStore> {
    if !probe_ok().exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
        );
        return None;
    }
    let store = store_with(config).await;
    store
        .swap_load_with_name(probe_ok(), "probe")
        .await
        .expect("probe-ok must instantiate");
    Some(store)
}

fn get(path: &str) -> Request {
    Request {
        method: "GET".to_string(),
        path: path.to_string(),
        query: String::new(),
        headers: Vec::new(),
        body: Vec::new(),
        client_identity: None,
    }
}

/// The error must be the typed timeout (504), not a generic trap (500).
#[track_caller]
fn assert_timeout(error: &anyhow::Error) {
    let wasm = error
        .downcast_ref::<WasmError>()
        .unwrap_or_else(|| panic!("expected a WasmError, got: {error}"));
    assert!(
        matches!(wasm, WasmError::Timeout { .. }),
        "expected the typed timeout, got: {wasm}"
    );
    assert_eq!(wasm.status(), Some(504));
}

/// HTTP and job budgets are independent: the HTTP deadline does not cut a job
/// that the operator allowed to run longer.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn http_and_job_budgets_are_independent() {
    // HTTP gets 100 ms, the job 2 s.
    let Some(store) = loaded_store(budgets(100, 2_000, 2_000, 2_000)).await else {
        return;
    };

    let err = store
        .handle_request("probe", &get("/sleep/150"))
        .await
        .expect_err("150 ms must exceed the 100 ms HTTP budget");
    assert_timeout(&err);

    // The same guest, on the job export, sleeps 1.5 s and finishes: the HTTP
    // deadline did not leak into the job path.
    let out = store
        .handle_job_bounded("sleep", "1500", None, None, None)
        .await
        .expect("a 1.5 s job fits the 2 s job budget");
    assert_eq!(out, "slept|1500");
}

/// A job that outlives `job_call_budget_ms` is the typed timeout, and the
/// result is not a trap.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_job_over_its_budget_is_a_typed_timeout() {
    let Some(store) = loaded_store(budgets(2_000, 1_000, 2_000, 2_000)).await else {
        return;
    };
    let err = store
        .handle_job_bounded("sleep", "1500", None, None, None)
        .await
        .expect_err("1.5 s must exceed the 1 s job budget");
    assert_timeout(&err);
    assert!(
        err.to_string().contains("budget"),
        "the message must name the budget: {err}"
    );
}

/// The job row's own timeout narrows the budget but cannot widen the
/// operator's ceiling.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_row_timeout_narrows_but_never_widens_the_ceiling() {
    // Ceiling 5 s: the row's 100 ms timeout cuts the guest sooner.
    let Some(store) = loaded_store(budgets(2_000, 5_000, 2_000, 2_000)).await else {
        return;
    };
    let err = store
        .handle_job_bounded("sleep", "500", None, Some(Duration::from_millis(100)), None)
        .await
        .expect_err("the row's 100 ms timeout must win over the 5 s ceiling");
    assert_timeout(&err);

    // Ceiling 150 ms: the row's 300 s timeout cannot buy more than that.
    let Some(store) = loaded_store(budgets(2_000, 150, 2_000, 2_000)).await else {
        return;
    };
    let started = Instant::now();
    let err = store
        .handle_job_bounded("sleep", "500", None, Some(Duration::from_secs(300)), None)
        .await
        .expect_err("the 300 s row timeout must be clamped to the 150 ms ceiling");
    assert_timeout(&err);
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "the guest must die near the operator ceiling, not the row timeout"
    );
}

/// `describe` uses its own budget: a slow declaration is not clipped by the
/// HTTP deadline.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn describe_uses_its_own_budget() {
    let Some(store) = loaded_store(budgets(5, 2_000, 2_000, 2_000)).await else {
        return;
    };
    store
        .describe()
        .await
        .expect("a 5 ms describe fits the 2 s describe budget");

    // The same 5 ms declaration does not fit a 1 ms describe budget, even
    // though the HTTP budget is larger.
    let Some(store) = loaded_store(budgets(2_000, 2_000, 1, 2_000)).await else {
        return;
    };
    let err = store
        .describe()
        .await
        .expect_err("the describe deadline must interrupt the 5 ms declaration");
    assert_timeout(&err);
}

/// A lifecycle hook uses the lifecycle budget, not the request budget.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn lifecycle_uses_its_own_budget() {
    // HTTP is 100 ms, lifecycle 2 s: the 200 ms hook still runs.
    let Some(store) = loaded_store(budgets(100, 2_000, 2_000, 2_000)).await else {
        return;
    };
    let response = store
        .lifecycle_hook_for(
            "probe",
            "slow-lifecycle",
            LifecycleHook::Install,
            None,
            None,
            None,
        )
        .await
        .expect("probe accepts the hook")
        .expect("the route is implemented");
    assert_eq!(response.status, 200);

    // Lifecycle 50 ms, HTTP 2 s: the same hook now times out.
    let Some(store) = loaded_store(budgets(2_000, 2_000, 2_000, 50)).await else {
        return;
    };
    let err = store
        .lifecycle_hook_for(
            "probe",
            "slow-lifecycle",
            LifecycleHook::Install,
            None,
            None,
            None,
        )
        .await
        .expect_err("the 200 ms hook must exceed the 50 ms lifecycle budget");
    assert_timeout(&err);
}

/// A budget above its operator ceiling is a boot error naming both fields.
#[test]
fn a_ceiling_below_the_requested_budget_fails_the_boot() {
    let cases = [
        (
            RuntimeConfig {
                http_call_budget_ms: 500,
                max_http_call_budget_ms: 100,
                ..Default::default()
            },
            "http_call_budget_ms",
            "max_http_call_budget_ms",
        ),
        (
            RuntimeConfig {
                job_call_budget_ms: 500,
                max_job_call_budget_ms: 100,
                ..Default::default()
            },
            "job_call_budget_ms",
            "max_job_call_budget_ms",
        ),
        (
            RuntimeConfig {
                describe_budget_ms: 500,
                max_describe_budget_ms: 100,
                ..Default::default()
            },
            "describe_budget_ms",
            "max_describe_budget_ms",
        ),
        (
            RuntimeConfig {
                lifecycle_budget_ms: 500,
                max_lifecycle_budget_ms: 100,
                ..Default::default()
            },
            "lifecycle_budget_ms",
            "max_lifecycle_budget_ms",
        ),
    ];
    for (config, field, cap) in cases {
        let error = SharedRuntime::new(config).expect_err("the boot must refuse the budget");
        let message = error.to_string();
        assert!(
            message.contains(field) && message.contains(cap),
            "the error must name `{field}` and `{cap}`: {message}"
        );
    }
}

/// A zero tick period cannot be converted to a deadline.
#[test]
fn a_zero_tick_period_is_a_boot_error() {
    let error = SharedRuntime::new(RuntimeConfig {
        epoch_increment_ms: 0,
        ..Default::default()
    })
    .expect_err("zero ticks per millisecond must not divide");
    assert!(
        error.to_string().contains("epoch_increment_ms"),
        "unexpected error: {error}"
    );
}
