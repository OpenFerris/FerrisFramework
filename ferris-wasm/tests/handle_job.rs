#![allow(unused_crate_dependencies)]

//! The `handle-job` callback (WIT 4.0.0): a scheduled/enqueued job re-enters the
//! guest.
//!
//! Before `handle-job`, a plugin could register a cron schedule (or `enqueue` a
//! one-shot job) but nothing ever ran the app's code for it — a self-refresh
//! loop had to hang off a read. These tests drive the callback end to end
//! against the `probe-ok` fixture, whose `handle-job` echoes
//! `"{job-type}|{payload}"`, and pin the no-fallback contract: a store with
//! nothing loaded refuses the job instead of silently dropping it.
//!
//! Build the fixture first (it skips — loudly — when absent):
//! ```sh
//! cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml
//! ```

use std::path::PathBuf;

use ferris_core::{DatabaseConfig, DatabaseType, SslMode};
use ferris_db::create_pool;
use ferris_wasm::{PluginStore, RuntimeConfig, SharedRuntime};

mod support;

/// One dev server's plugin store on in-memory SQLite. Epoch interrupts stay
/// off: nothing ticks the epoch in a test, so the call deadlines never fire.
async fn store() -> PluginStore {
    let runtime = std::sync::Arc::new(
        SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("SharedRuntime"),
    );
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

fn probe_ok() -> PathBuf {
    support::resolve("tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm")
}

/// Load `probe-ok` or skip loudly (fresh clone without prebuilt fixtures).
async fn loaded_store() -> Option<PluginStore> {
    if !probe_ok().exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
        );
        return None;
    }
    let store = store().await;
    store
        .swap_load_with_name(probe_ok(), "probe")
        .await
        .expect("probe-ok must instantiate");
    Some(store)
}

/// The `job-type` and the JSON `payload` cross to the guest intact and its
/// result string comes back — the round trip a cron needs.
#[tokio::test]
async fn job_crosses_and_result_returns() {
    let Some(store) = loaded_store().await else {
        return;
    };
    let out = store
        .handle_job("task_nightly", "{\"doctype\":\"Task\"}")
        .await
        .expect("handle-job answers");
    assert_eq!(
        out, "task_nightly|{\"doctype\":\"Task\"}",
        "job-type/payload did not cross verbatim"
    );
}

/// No fallback: a claim while nothing is loaded fails loudly (the worker
/// retries, then dead-letters) rather than being silently dropped.
#[tokio::test]
async fn no_plugin_loaded_is_a_loud_error() {
    let store = store().await;
    let err = store
        .handle_job("task_nightly", "{}")
        .await
        .expect_err("an empty store must refuse the job");
    assert!(
        format!("{err}").contains("no plugin loaded"),
        "unexpected error: {err}"
    );
}

/// A job runs as the principal the row names (`handle_job_as`), and `data.*`
/// uses that identity: an administrator may write, a plain user is denied. The
/// payload is never consulted for the identity.
/// Runs on a 16 MiB stack: the guest call, the host bridge, the engine and the
/// hook chain nest deeper than libtest's default worker stack, and the overflow
/// aborts the whole test binary instead of failing one case. The depth is
/// legitimate (wasmtime frames + engine recursion), not unbounded.
#[test]
fn a_job_acts_as_the_bound_principal_and_not_a_payload_field() {
    std::thread::Builder::new()
        .stack_size(16 * 1024 * 1024)
        .spawn(|| {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("test runtime")
                .block_on(a_job_acts_as_the_bound_principal_inner());
        })
        .expect("test thread")
        .join()
        .expect("the job test panicked");
}

async fn a_job_acts_as_the_bound_principal_inner() {
    let Some(store) = loaded_store().await else {
        return;
    };
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: "Equipo".to_string(),
        fields: vec![ferris_schema::FieldMeta::data("probe")],
        ..Default::default()
    });

    // A document hook observes the ambient identity the job dispatch scoped:
    // the write inside the guest must run as the job principal, with roles, not
    // as an anonymous task.
    let ambient = std::sync::Arc::new(std::sync::Mutex::new(None));
    let hook_ambient = std::sync::Arc::clone(&ambient);
    ferris_core::hooks::HookRegistry::replace_global(
        "handle-job-identity-test",
        "Equipo".to_string(),
        ferris_core::hooks::HookPoint::AfterInsert,
        Box::new(move |_ctx, _doc| {
            let observed = std::sync::Arc::clone(&hook_ambient);
            Box::pin(async move {
                *observed.lock().expect("ambient lock") = ferris_document::current_user();
                Ok(())
            })
        }),
        0,
        None,
    );

    let mut admin =
        ferris_auth::User::system_user("ada@example.com".to_string(), "Ada".to_string());
    admin.id = "ada@example.com".to_string();
    admin.roles = vec!["System Manager".to_string()];
    let who = store
        .handle_job_as(
            "current-user",
            r#"{"user":"attacker@example.com"}"#,
            Some(admin.clone()),
        )
        .await
        .expect("the job answers its current user");
    assert_eq!(
        who, "ada@example.com|System Manager",
        "the payload must not choose the job identity"
    );
    let written = store
        .handle_job_as("write-equipo", "{}", Some(admin))
        .await
        .expect("an administrator may write");
    assert_eq!(written, "ok|JOB-1");
    let seen = ambient.lock().expect("ambient lock").clone();
    assert_eq!(
        seen.map(|user| user.id),
        Some("ada@example.com".to_string()),
        "the hook must run with the job's ambient user, not anonymous"
    );

    let mut plain = ferris_auth::user::User::system_user(
        "nobody@example.com".to_string(),
        "Nobody".to_string(),
    );
    plain.id = "nobody@example.com".to_string();
    let who = store
        .handle_job_as("current-user", "{}", Some(plain.clone()))
        .await
        .expect("the job answers its current user");
    assert_eq!(who, "nobody@example.com|");
    assert!(
        store
            .handle_job_as("write-equipo", "{}", Some(plain))
            .await
            .is_err(),
        "the same write must be denied for a role-less principal"
    );
}
