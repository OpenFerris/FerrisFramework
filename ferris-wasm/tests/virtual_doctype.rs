#![allow(unused_crate_dependencies)]

//! End-to-end test of the Virtual DocType bridge (audit A9).
//!
//! The app declares `ProbeVirtual` with `is_virtual: true` and answers
//! `list`/`count`/`get`/`create`/`update`/`delete` on the reserved
//! `virtual-call` route of `handle-request`. The test drives the **engine**
//! (the same surface the HTTP API uses), so it proves the whole seam:
//!
//! * the host registers the app as the provider when the declaration is
//!   virtual — no Rust-side registration;
//! * `list` returns the page and `total` is the guest's `count` (2 of 10), not
//!   the page length;
//! * `get`/`create`/`update`/`delete` round-trip through the guest;
//! * the guest's typed `validation-failed` and its `404` both survive as the
//!   matching core error, and no `tabProbeVirtual` row is ever read or written.
//!
//! The fixture is a separate crate, built on demand:
//!
//! ```sh
//! cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-virtual/Cargo.toml
//! ```
//!
//! and the test skips — loudly, on stdout — when the component is absent, so a
//! fresh clone stays green without prebuilt binaries in the repository.

use std::path::PathBuf;
use std::sync::Arc;

use ferris_core::{DatabaseConfig, DatabaseType, Error, SslMode, ValidationError, Value};
use ferris_db::create_pool;
use ferris_document::engine::{DocumentEngine, EngineContext, ListQuery};
use ferris_wasm::{PluginStore, RuntimeConfig, SharedRuntime};

mod support;

/// The virtual DocType the host registers from the app's `doctypes/` bundle.
const DEFINITION: &str = r#"{
    "name": "ProbeVirtual",
    "module": "probe",
    "is_virtual": true,
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "idx", "fieldtype": "Int", "label": "Index"}
    ]
}"#;

/// The virtual provider and the schema registry are process-wide, so the two
/// tests in this binary must not register/replace `ProbeVirtual` while the
/// other is reading through it.
static GLOBAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

async fn store() -> PluginStore {
    let runtime = Arc::new(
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

fn fixture() -> PathBuf {
    support::resolve("tests/fixtures/probe-virtual/target/wasm32-wasip2/debug/probe_virtual.wasm")
}

/// Load the fixture and register its schema (which registers the virtual
/// provider).
async fn wired_store() -> Option<Arc<PluginStore>> {
    let path = fixture();
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-virtual/Cargo.toml"
        );
        return None;
    }
    let bytes = std::fs::read(&path).expect("read probe-virtual.wasm");
    let store = Arc::new(store().await);
    store
        .swap_load_and_wire(&bytes, "probe")
        .await
        .expect("probe-virtual must load and wire");
    store
        .register_app_doctypes("probe", vec![DEFINITION.to_string()])
        .expect("the app's DocType metadata must register");
    Some(store)
}

/// The engine context the API builds for an anonymous read. `allow_anonymous`
/// keeps the test on the engine's public contract instead of minting a user;
/// the provider still receives the authorized caller (none) and the guest sees
/// an anonymous identity.
fn ctx<'a>(meta: &'a ferris_schema::DoctypeMeta) -> EngineContext<'a> {
    EngineContext::new("ProbeVirtual", "")
        .with_meta(meta)
        .allow_anonymous(true)
}

// Multi-thread: `PluginStore::new` drives the naming-series setup on the
// shared setup runtime, and the pool must be free to return the connections
// its own background tasks own. A current-thread runtime parks those tasks for
// as long as `new` blocks, which is the `pool exhausted` this suite regresses.
#[tokio::test(flavor = "multi_thread")]
async fn the_engine_reads_a_wasm_virtual_doctype_through_its_provider() {
    let _guard = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let Some(store) = wired_store().await else {
        return;
    };
    let meta = ferris_schema::registry::get_doctype("ProbeVirtual")
        .expect("the app's declaration reached the registry");
    assert!(meta.is_virtual, "the declaration keeps `is_virtual`");
    let engine = DocumentEngine::new(store.pool().clone());
    let ctx = ctx(&meta);

    // `list`: two rows of ten, and the total is the guest's count (audit A9).
    let first = ListQuery {
        limit: Some(2),
        ..Default::default()
    };
    let (documents, total) = engine.list(&ctx, &first).await.expect("list");
    assert_eq!(documents.len(), 2, "the page carries two rows");
    assert_eq!(total, 10, "the total is `count`, not the page length");
    assert_eq!(
        documents[0].get("name").and_then(Value::as_str),
        Some("v-0")
    );

    // The second page is still total = 10: the page must not move the total.
    let second = ListQuery {
        limit: Some(2),
        offset: Some(8),
        ..Default::default()
    };
    let (documents, total) = engine.list(&ctx, &second).await.expect("page 2");
    assert_eq!(documents.len(), 2);
    assert_eq!(total, 10);

    // `get`: the document crosses back intact.
    let document = engine.get(&ctx, "v-3").await.expect("get");
    assert_eq!(document.get("title").and_then(Value::as_str), Some("Row 3"));

    // `create`: the guest names the document, and the engine reports that name.
    let mut body = std::collections::HashMap::new();
    body.insert("title".to_string(), Value::from("Created"));
    let created = engine
        .create(&ctx, Value::Object(body))
        .await
        .expect("create");
    let name = created
        .get("name")
        .and_then(Value::as_str)
        .expect("the provider named the document")
        .to_string();
    assert_eq!(
        created.get("title").and_then(Value::as_str),
        Some("Created")
    );
    assert_eq!(
        engine
            .list(&ctx, &ListQuery::default())
            .await
            .expect("list after create")
            .1,
        11
    );

    // `update`: the engine passes the name and the guest stores the body.
    let mut body = std::collections::HashMap::new();
    body.insert("title".to_string(), Value::from("Updated"));
    let updated = engine
        .update(&ctx, &name, Value::Object(body))
        .await
        .expect("update");
    assert_eq!(
        updated.get("title").and_then(Value::as_str),
        Some("Updated")
    );
    assert_eq!(
        engine
            .get(&ctx, &name)
            .await
            .expect("read back")
            .get("title")
            .and_then(Value::as_str),
        Some("Updated")
    );

    // `delete`: the guest removes it and the total returns to ten.
    engine.delete(&ctx, &name).await.expect("delete");
    assert_eq!(
        engine
            .list(&ctx, &ListQuery::default())
            .await
            .expect("list after delete")
            .1,
        10
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_guest_rejection_and_a_guest_status_stay_typed() {
    let _guard = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    let Some(store) = wired_store().await else {
        return;
    };
    let meta = ferris_schema::registry::get_doctype("ProbeVirtual")
        .expect("the app's declaration reached the registry");
    let engine = DocumentEngine::new(store.pool().clone());
    let ctx = ctx(&meta);

    // The guest answers a WIT `validation-failed`: the engine surfaces it as
    // the same typed class, with the guest's message.
    let error = engine.get(&ctx, "boom").await.expect_err("boom is refused");
    assert!(
        matches!(&error, Error::Validation(ValidationError::Invalid(message))
            if message.contains("boom")),
        "unexpected error: {error:?}"
    );

    // The guest answers `404` for a missing row: the engine reports
    // `NotFound`, not a generic provider failure.
    let error = engine
        .get(&ctx, "missing")
        .await
        .expect_err("missing is not found");
    assert!(
        matches!(
            &error,
            Error::Document(ferris_core::DocumentError::NotFound { doctype, name })
                if doctype == "ProbeVirtual" && name == "missing"
        ),
        "unexpected error: {error:?}"
    );
}
