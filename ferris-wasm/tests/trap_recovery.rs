#![allow(unused_crate_dependencies)]

//! Regression test for trap recovery in [`PluginStore`].
//!
//! A wasm trap leaves the `wasmtime::Store` poisoned — wasmtime refuses to
//! re-enter that instance (`cannot enter component instance`), so **every**
//! later call on the plugin fails until the store swaps in a fresh instance.
//! That is the "wedge" a single trapped frame used to cause. This test proves
//! the store rebuilds the component from the bytes it remembers and that the
//! next request succeeds.
//!
//! The fixture is a separate crate, built on demand:
//!
//! ```sh
//! cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-trap/Cargo.toml
//! ```
//!
//! and the test skips — loudly, on stdout — when the component is absent, so a
//! fresh clone stays green without prebuilt binaries in the repository.
//!
//! Without the fix (`PluginStore::recover_after_trap` absent and the entry
//! points not guarded) the `loaded()` pointer never changes and `/ping` after
//! the trap fails, so both assertions below fail.

use std::path::PathBuf;
use std::sync::Arc;

use ferris_core::{DatabaseConfig, DatabaseType, SslMode, Value};
use ferris_db::create_pool;
use ferris_document::engine::{DocumentEngine, EngineContext};
use ferris_wasm::{Capability, PluginStore, Request, RuntimeConfig, SharedRuntime, StreamInfo};

mod support;

/// The virtual DocType the host registers from the app's `doctypes/` bundle.
const VIRTUAL_DEFINITION: &str = r#"{
    "name": "ProbeTrapVirtual",
    "module": "probe",
    "is_virtual": true,
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"}
    ]
}"#;

/// One dev server's plugin store. Epoch interrupts stay off: nothing ticks the
/// epoch in a test, so the load/call deadlines never fire and the trap comes
/// solely from the guest's explicit `unreachable`.
async fn store() -> PluginStore {
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            fail_fast: false,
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

fn fixture(rel: &str) -> PathBuf {
    support::resolve(rel)
}

/// The typed request the 2.0 contract hands the guest: a plain GET.
fn get(path: &str) -> Request {
    Request {
        method: "GET".to_string(),
        path: path.to_string(),
        query: String::new(),
        headers: vec![],
        body: vec![],
        client_identity: None,
    }
}

/// The response body as text (every route this test calls answers UTF-8).
fn body(resp: ferris_wasm::Response) -> String {
    String::from_utf8(resp.body).expect("fixture response body is UTF-8")
}

/// Drive one guest route. The probe's `/contract`/`/stream` routes bridge back
/// to the host as real futures, so the call is simply awaited.
async fn call(store: &PluginStore, path: &str) -> ferris_wasm::Response {
    store
        .handle_request("probe", &get(path))
        .await
        .unwrap_or_else(|e| panic!("{path} must answer: {e}"))
}

#[tokio::test]
async fn a_trapped_instance_is_replaced_and_the_next_request_succeeds() {
    let path = fixture("tests/fixtures/probe-trap/target/wasm32-wasip2/debug/probe_trap.wasm");
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-trap/Cargo.toml"
        );
        return;
    }
    let store = store().await;
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("probe-trap must instantiate");
    let before = store
        .loaded()
        .expect("plugin loaded before the trap")
        .instance_serials();

    // A sane instance answers.
    assert_eq!(
        body(
            store
                .handle_request("probe", &get("/ping"))
                .await
                .expect("ping before the trap"),
        ),
        "pong"
    );

    // The guest traps deterministically on `/trap`.
    let trapped = store.handle_request("probe", &get("/trap")).await;
    let err = trapped.expect_err("/trap must raise a wasm trap");
    assert!(
        format!("{err}").contains("trap"),
        "expected a trap error, got: {err}"
    );

    // The store must not stay wedged: it publishes a fresh instance…
    let after = store
        .loaded()
        .expect("plugin loaded after the trap")
        .instance_serials();
    assert_ne!(
        before, after,
        "trap recovery must replace the poisoned instance with a fresh one"
    );

    // …and the fresh instance serves again.
    assert_eq!(
        body(
            store
                .handle_request("probe", &get("/ping"))
                .await
                .expect("ping after the trap"),
        ),
        "pong"
    );
}

#[tokio::test]
async fn recovery_is_repeatable_after_repeated_traps() {
    let path = fixture("tests/fixtures/probe-trap/target/wasm32-wasip2/debug/probe_trap.wasm");
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-trap/Cargo.toml"
        );
        return;
    }
    let store = store().await;
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("probe-trap must instantiate");

    // Two trap→recover rounds: the store keeps recovering rather than
    // degrading into a silently-dead handler, and each recovered instance is a
    // fresh one (not a reuse of the previous Arc).
    let mut previous = store.loaded().expect("first plugin").instance_serials();
    for _ in 0..2 {
        assert!(
            store.handle_request("probe", &get("/trap")).await.is_err(),
            "/trap must keep trapping"
        );
        let current = store.loaded().expect("recovered plugin").instance_serials();
        assert_ne!(previous, current, "each trap must publish a fresh instance");
        assert_eq!(
            body(
                store
                    .handle_request("probe", &get("/ping"))
                    .await
                    .expect("ping after recovery"),
            ),
            "pong"
        );
        previous = current;
    }
}

/// R1 (P0): recovery must publish a **described** instance.
///
/// A trap resets every per-instance enforcement fact. Before the fix the store
/// swapped in a primordial-only instance: `streams` was denied, `may_publish`
/// failed open, the secret config key became readable, the network surface was
/// `None` and every virtual `DocType` provider kept pointing at the dead
/// instance. This test traps a wired `probe-trap` that declares all of those,
/// then asserts the recovered instance still enforces its contract, still
/// serves its virtual `DocType` and still sees the stream the transport
/// registered (metadata and carry-over buffer).
#[tokio::test(flavor = "multi_thread")]
async fn recovery_restores_the_described_contract_and_live_stream_state() {
    let path = fixture("tests/fixtures/probe-trap/target/wasm32-wasip2/debug/probe_trap.wasm");
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-trap/Cargo.toml"
        );
        return;
    }
    let bytes = std::fs::read(&path).expect("read probe_trap.wasm");
    // `streams` is a specific capability: the failing branch of the operator
    // approval would deny the guest's `streams.*` imports even though the
    // declaration survived. Approve it the way `ferris app install` does, in the
    // app's world directory.
    let worlds = std::env::temp_dir().join(format!("ferris-wasm-trap-{}", std::process::id()));
    let app_dir = worlds.join("probe");
    std::fs::create_dir_all(&app_dir).expect("create the app world");
    std::fs::write(
        app_dir.join("grants.toml"),
        "capabilities = [\"streams\"]\n",
    )
    .expect("write the operator approval");

    let store = Arc::new(store().await.with_worlds(worlds.clone()));
    store
        .swap_load_and_wire(&bytes, "probe")
        .await
        .expect("probe-trap must load and wire");
    store
        .register_app_doctypes("probe", vec![VIRTUAL_DEFINITION.to_string()])
        .expect("the app's virtual DocType metadata must register");
    let before = store
        .loaded()
        .expect("plugin loaded before the trap")
        .instance_serials();

    // A live connection the transport already accepted, plus a carry-over
    // buffer the guest left behind. Both live on the instance and must move
    // with the recovery.
    store
        .register_stream("probe", "probe-stream", StreamInfo::new("websocket"))
        .await
        .expect("register the live stream");
    assert_eq!(body(call(&store, "/set-buffer").await), "ok");

    let contract_before = body(call(&store, "/contract").await);
    assert_eq!(
        contract_before,
        "streams=true;declared-denied=false;undeclared-denied=true;secret-denied=true",
        "the healthy instance enforces its declaration"
    );
    assert_eq!(
        body(call(&store, "/stream").await),
        "websocket|partial-frame",
        "the guest sees the registered stream and its buffer"
    );

    // A real trap poisons the instance; the store recovers.
    let trapped = store.handle_request("probe", &get("/trap")).await;
    let err = trapped.expect_err("/trap must raise a wasm trap");
    assert!(format!("{err}").contains("trap"), "expected a trap: {err}");

    let after_pool = store.loaded().expect("plugin loaded after the trap");
    let after = after_pool.instance_serials();
    assert_ne!(before, after, "recovery must publish a fresh instance");

    // Grants and network surface are back (a primordial-only instance had
    // neither).
    assert!(
        after_pool.grants().await.contains(Capability::Streams),
        "the specific `streams` grant must survive recovery"
    );
    assert!(
        store.network().is_ok(),
        "the declared network surface must survive recovery"
    );

    // Subscription enforcement and the secret config key are installed again;
    // a fail-open recovery would let the guest publish anywhere and read or
    // write the operator-owned key.
    assert_eq!(
        body(call(&store, "/contract").await),
        contract_before,
        "the recovered instance must enforce the same declaration"
    );

    // The live stream registry and the carry-over buffer moved with it.
    assert_eq!(
        body(call(&store, "/stream").await),
        "websocket|partial-frame",
        "stream metadata and buffer must survive recovery"
    );

    // The virtual `DocType` provider was rebound to the new instance without
    // re-running the schema work.
    let meta = ferris_schema::registry::get_doctype("ProbeTrapVirtual")
        .expect("the app's virtual declaration reached the registry");
    assert!(meta.is_virtual, "the declaration keeps `is_virtual`");
    let engine = DocumentEngine::new(store.pool().clone());
    let ctx = EngineContext::new("ProbeTrapVirtual", "")
        .with_meta(&meta)
        .allow_anonymous(true);
    let document = engine
        .get(&ctx, "trap-1")
        .await
        .expect("the virtual DocType provider must answer after recovery");
    assert_eq!(
        document.get("title").and_then(Value::as_str),
        Some("survived")
    );

    let _ = std::fs::remove_dir_all(&worlds);
}

/// R1: a candidate whose `describe()` traps is **not** published.
///
/// Publishing a primordial-only instance is worse than keeping a dead one: it
/// silently drops the grants and the fail-closed defaults. `recover_after_trap`
/// is private, so the test asserts the observable contract: the poisoned
/// instance stays current and the app stays dead instead of serving with its
/// enforcement reset.
#[tokio::test]
async fn recovery_refuses_to_publish_an_instance_that_cannot_describe_itself() {
    let path = fixture(
        "tests/fixtures/probe-describe-trap/target/wasm32-wasip2/debug/probe_describe_trap.wasm",
    );
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-describe-trap/Cargo.toml"
        );
        return;
    }
    let store = store().await;
    // A load path that does not describe: the component serves until it traps.
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("probe-describe-trap must instantiate");
    let before = store
        .loaded()
        .expect("plugin loaded before the trap")
        .instance_serials();
    assert_eq!(body(call_with(&store, "/ping").await), "pong");

    let err = store
        .handle_request("probe", &get("/trap"))
        .await
        .expect_err("/trap must raise a wasm trap");
    assert!(format!("{err}").contains("trap"), "expected a trap: {err}");

    let after = store
        .loaded()
        .expect("an instance is still current")
        .instance_serials();
    assert_eq!(
        before, after,
        "a candidate that cannot describe itself must not replace the trapped instance"
    );
    assert!(
        store.handle_request("probe", &get("/ping")).await.is_err(),
        "the store must surface the trap instead of serving a half-enforced instance"
    );
}

/// [`call`] for a store that is not wrapped in an `Arc` (the recovery-refusal
/// test never wires anything).
async fn call_with(store: &PluginStore, path: &str) -> ferris_wasm::Response {
    store
        .handle_request("probe", &get(path))
        .await
        .unwrap_or_else(|e| panic!("{path} must answer: {e}"))
}
