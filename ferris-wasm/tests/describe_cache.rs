#![allow(unused_crate_dependencies)]

//! Describe-cache regression (R3).
//!
//! `describe()` used to be re-entered per API call and per `/plugins/{name}`
//! read, and each call restaged the `DocType`s declared through
//! `schema.declare-doctype` into a vector nothing drained — once per call.
//! The `probe-describe` fixture counts its own `describe()` invocations and
//! declares one `DocType`, so this test pins both halves: several
//! `methods_for`/`describe_json_for` reads enter the guest **once**, and the
//! declaration is drained **once** (a second take is empty).
//!
//! The fixture is built on demand:
//!
//! ```sh
//! cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-describe/Cargo.toml
//! ```
//!
//! and the test skips — loudly, on stdout — when the component is absent.

use std::path::{Path, PathBuf};

use ferris_core::{DatabaseConfig, DatabaseType, SslMode};
use ferris_db::create_pool;
use ferris_wasm::{PluginStore, Request, RuntimeConfig, SharedRuntime};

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
        schema: None,
    })
    .await
    .expect("in-memory sqlite pool");
    PluginStore::new(runtime, pool)
}

fn fixture() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/probe-describe/target/wasm32-wasip2/debug/probe_describe.wasm")
}

/// The guest's own `describe()` counter, read through `handle-request`.
async fn describe_count(store: &PluginStore) -> u32 {
    let response = store
        .handle_request(
            "probe",
            &Request {
                method: "GET".to_string(),
                path: "/describe-count".to_string(),
                query: String::new(),
                headers: vec![],
                body: vec![],
                client_identity: None,
            },
        )
        .await
        .expect("/describe-count answers");
    String::from_utf8(response.body)
        .expect("the counter is UTF-8")
        .parse()
        .expect("the counter is a number")
}

#[tokio::test]
async fn several_describe_reads_enter_the_guest_once_and_drain_one_declaration() {
    let path = fixture();
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-describe/Cargo.toml"
        );
        return;
    }
    let store = store().await;
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("probe-describe must instantiate");

    // The shapes every boot/API consumer uses.
    for _ in 0..3 {
        let methods = store.methods_for("probe").await.expect("methods_for");
        assert_eq!(methods.len(), 1, "the one declared method is projected");
    }
    for _ in 0..2 {
        let json = store
            .describe_json_for("probe")
            .await
            .expect("describe_json_for");
        assert!(
            json.contains("probe.count"),
            "the projection is cached: {json}"
        );
    }
    assert!(
        store.describe_of("probe").await.is_ok(),
        "describe_of is cached too"
    );

    assert_eq!(
        describe_count(&store).await,
        1,
        "the guest must be described once, not once per read"
    );

    let plugin = store.loaded().expect("probe loaded");
    let declared = plugin.take_declared_doctypes();
    assert_eq!(
        declared.len(),
        1,
        "exactly one declaration was staged by the one describe"
    );
    assert!(
        declared[0].contains("ProbeDescribe"),
        "the drained declaration is the guest's DocType: {}",
        declared[0]
    );
    assert!(
        plugin.take_declared_doctypes().is_empty(),
        "a second take must be empty; nothing restages on a cached read"
    );
}
