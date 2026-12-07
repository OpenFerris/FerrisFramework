#![allow(unused_crate_dependencies)]

//! Unbounded runtime: the app owns the machine's resources; only security is
//! enforced.
//!
//! The `probe-unbounded` guest proves the three halves of the contract:
//!
//! * it allocates and touches 128 MiB, above the old 64 MiB `StoreLimits`
//!   ceiling;
//! * it busy-loops for 11 s, above the old 10 s per-request epoch budget;
//! * it calls `http::send` without the `http` capability and receives the
//!   typed `permission-denied`, so removing resource quotas did not remove the
//!   capability gate.
//!
//! Build the fixture first:
//! ```sh
//! cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-unbounded/Cargo.toml
//! ```

use std::path::PathBuf;
use std::time::{Duration, Instant};

mod support;

use ferris_core::{DatabaseConfig, DatabaseType, SslMode};
use ferris_db::create_pool;
use ferris_wasm::{PluginStore, Request, RuntimeConfig, SharedRuntime};

async fn store() -> PluginStore {
    let runtime =
        std::sync::Arc::new(SharedRuntime::new(RuntimeConfig::default()).expect("SharedRuntime"));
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

fn fixture() -> PathBuf {
    support::resolve(
        "tests/fixtures/probe-unbounded/target/wasm32-wasip2/debug/probe_unbounded.wasm",
    )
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

async fn body(store: &PluginStore, path: &str) -> String {
    let response = store
        .handle_request("probe", &get(path))
        .await
        .unwrap_or_else(|error| panic!("{path} must answer: {error}"));
    String::from_utf8(response.body).expect("the fixture answers UTF-8")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_app_is_not_limited_by_memory_or_cpu_and_security_still_applies() {
    let path = fixture();
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 \
             --manifest-path ferris-wasm/tests/fixtures/probe-unbounded/Cargo.toml"
        );
        return;
    }
    let store = store().await;
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("probe-unbounded must instantiate");

    // 128 MiB > the old 64 MiB per-instance cap. The guest touches every page,
    // so the growth is real, not a lazy reservation.
    assert_eq!(body(&store, "/big/128").await, "ok|134217728");

    // 11 s > the old 10 s HTTP epoch budget. The call must finish normally.
    let started = Instant::now();
    assert_eq!(body(&store, "/spin/11000").await, "spun|11000");
    assert!(
        started.elapsed() >= Duration::from_millis(10_500),
        "the guest must actually run past the old 10 s budget: {:?}",
        started.elapsed()
    );

    // Security is intact: no `http` capability, so the import is refused with
    // the typed permission-denied before any socket is opened.
    assert_eq!(body(&store, "/http-denied").await, "denied");
}
