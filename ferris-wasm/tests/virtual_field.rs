#![allow(unused_crate_dependencies)]

//! End-to-end test of the Virtual `DocField` bridge (audit A10).
//!
//! The `probe-virtual` app declares stored `DocType`s with one `virtual` field
//! each and answers the host's reserved `virtual-field` route on
//! `handle-request`. The test drives the **engine** (the same surface the HTTP
//! API uses), so it proves the whole seam:
//!
//! * the host registers a provider for every declared virtual field when the
//!   app is wired — no Rust-side registration;
//! * the value is computed on read, the write response carries it, and an
//!   update that changes an input changes the derived value (nothing was
//!   persisted);
//! * writing the field is refused with `VirtualFieldReadOnly`;
//! * the provider receives the **redacted** document (`Password` already
//!   masked);
//! * a guest `500` is a typed `VirtualFieldProviderFailed` and a guest `404` is
//!   the typed `VirtualFieldProviderMissing`; neither panics.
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

use ferris_core::{DatabaseConfig, DatabaseType, DocumentError, Error, SslMode, Value};
use ferris_db::create_pool;
use ferris_document::engine::{DocumentEngine, EngineContext};
use ferris_wasm::{PluginStore, RuntimeConfig, SharedRuntime};

mod support;

/// The stored DocTypes (one virtual field each) the host registers from the
/// app's `doctypes/` bundle.
const DEFINITIONS: [&str; 5] = [
    r#"{
    "name": "ProbeField",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "upper", "fieldtype": "Data", "label": "Upper", "virtual": true}
    ]
}"#,
    r#"{
    "name": "ProbeFieldFails",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "explode", "fieldtype": "Data", "label": "Explode", "virtual": true}
    ]
}"#,
    r#"{
    "name": "ProbeFieldMissing",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "unhandled", "fieldtype": "Data", "label": "Unhandled", "virtual": true}
    ]
}"#,
    r#"{
    "name": "ProbeFieldRedacted",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "api_secret", "fieldtype": "Password", "label": "API Secret"},
        {"fieldname": "leak", "fieldtype": "Data", "label": "Leak", "virtual": true}
    ]
}"#,
    r#"{
    "name": "ProbeBatch",
    "module": "probe",
    "fields": [
        {"fieldname": "title", "fieldtype": "Data", "label": "Title"},
        {"fieldname": "upper", "fieldtype": "Data", "label": "Upper", "virtual": true},
        {"fieldname": "lower", "fieldtype": "Data", "label": "Lower", "virtual": true}
    ]
}"#,
];

/// The virtual provider and the schema registry are process-wide, so these
/// multi-thread tests must not replace each other's registration mid-read.
static GLOBAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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

/// Load the fixture and register its schema (which registers every virtual
/// field provider).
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
        .register_app_doctypes(
            "probe",
            DEFINITIONS
                .iter()
                .map(|definition| (*definition).to_string())
                .collect(),
        )
        .expect("the app's DocType metadata must register");
    Some(store)
}

fn ctx(meta: &ferris_schema::DoctypeMeta) -> EngineContext<'_> {
    EngineContext::new(&meta.name, "")
        .with_meta(meta)
        .allow_anonymous(true)
}

#[allow(clippy::unnecessary_wraps, clippy::result_large_err)]
fn test_hasher(plain: &str) -> ferris_core::Result<String> {
    Ok(format!("hashed:{plain}"))
}

fn body(pairs: &[(&str, &str)]) -> Value {
    let mut body = std::collections::HashMap::new();
    for (key, value) in pairs {
        body.insert((*key).to_string(), Value::from(*value));
    }
    Value::Object(body)
}

#[tokio::test(flavor = "multi_thread")]
async fn the_engine_computes_a_wasm_virtual_field_and_refuses_writes() {
    let _guard = GLOBAL.lock().await;
    let Some(store) = wired_store().await else {
        return;
    };
    let meta = ferris_schema::registry::get_doctype("ProbeField")
        .expect("the app's declaration reached the registry");
    assert!(
        meta.fields
            .iter()
            .any(|field| field.fieldname == "upper" && field.r#virtual),
        "the declaration keeps the `virtual` flag"
    );
    let engine = DocumentEngine::new(store.pool().clone());
    let ctx = ctx(&meta);

    // A write body that tries to set the computed field is refused by name.
    let error = engine
        .create(&ctx, body(&[("title", "ada"), ("upper", "INJECTED")]))
        .await
        .expect_err("the virtual field cannot be written");
    assert!(
        matches!(
            &error,
            Error::Document(DocumentError::VirtualFieldReadOnly { doctype, field })
                if doctype == "ProbeField" && field == "upper"
        ),
        "unexpected error: {error:?}"
    );

    // Create without it: the write response already carries the computed value.
    let created = engine
        .create(&ctx, body(&[("title", "ada")]))
        .await
        .expect("create");
    assert_eq!(
        created.get("upper").and_then(Value::as_str),
        Some("ADA"),
        "the guest computed the field on the write response"
    );
    let name = created
        .get("name")
        .and_then(Value::as_str)
        .expect("the engine named the document")
        .to_string();

    // A later read recomputes it.
    let read = engine.get(&ctx, &name).await.expect("get");
    assert_eq!(read.get("upper").and_then(Value::as_str), Some("ADA"));

    // Changing the input changes the derived value: nothing was stored.
    let updated = engine
        .update(&ctx, &name, body(&[("title", "grace")]))
        .await
        .expect("update");
    assert_eq!(updated.get("upper").and_then(Value::as_str), Some("GRACE"));
    assert_eq!(
        engine
            .get(&ctx, &name)
            .await
            .expect("read after update")
            .get("upper")
            .and_then(Value::as_str),
        Some("GRACE")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failing_provider_and_an_unserved_field_stay_typed() {
    let _guard = GLOBAL.lock().await;
    let Some(store) = wired_store().await else {
        return;
    };
    let engine = DocumentEngine::new(store.pool().clone());

    // The guest answers `500` for `ProbeFieldFails.explode`.
    let meta = ferris_schema::registry::get_doctype("ProbeFieldFails")
        .expect("the failing DocType is registered");
    let error = engine
        .create(&ctx(&meta), body(&[("title", "x")]))
        .await
        .expect_err("the provider fails");
    assert!(
        matches!(
            &error,
            Error::Document(DocumentError::VirtualFieldProviderFailed { doctype, field, .. })
                if doctype == "ProbeFieldFails" && field == "explode"
        ),
        "unexpected error: {error:?}"
    );

    // The guest answers `404` for `ProbeFieldMissing.unhandled`: a declared
    // virtual field with no provider is the typed missing-provider defect.
    let meta = ferris_schema::registry::get_doctype("ProbeFieldMissing")
        .expect("the unserved DocType is registered");
    let error = engine
        .create(&ctx(&meta), body(&[("title", "x")]))
        .await
        .expect_err("the field has no provider");
    assert!(
        matches!(
            &error,
            Error::Document(DocumentError::VirtualFieldProviderMissing { doctype, field })
                if doctype == "ProbeFieldMissing" && field == "unhandled"
        ),
        "unexpected error: {error:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_guest_only_sees_the_redacted_document() {
    let _guard = GLOBAL.lock().await;
    let Some(store) = wired_store().await else {
        return;
    };
    // The engine refuses to store a `Password` without the boot hasher.
    ferris_core::password::set_password_hasher(test_hasher);
    let meta = ferris_schema::registry::get_doctype("ProbeFieldRedacted")
        .expect("the redacted DocType is registered");
    let engine = DocumentEngine::new(store.pool().clone());

    let created = engine
        .create(
            &ctx(&meta),
            body(&[("title", "x"), ("api_secret", "hunter2")]),
        )
        .await
        .expect("create");
    // The guest's `leak` field echoes what the provider received; it must be
    // the mask, not the hash and certainly not the plaintext.
    let leaked = created
        .get("leak")
        .and_then(|leak| leak.get("secret"))
        .and_then(Value::as_str);
    assert_eq!(
        leaked,
        Some(ferris_core::password::PASSWORD_MASK),
        "the provider must receive the masked password"
    );
}

/// The batch surface: a page with two virtual fields reaches the guest once
/// through `virtual-fields`, never through the single-field route.
///
/// The fixture answers `500` for `ProbeBatch` on `virtual-field` on purpose, so
/// a fallback to the old route fails this test instead of passing quietly.
#[tokio::test(flavor = "multi_thread")]
async fn a_page_uses_the_batch_route_and_not_one_call_per_field() {
    let _guard = GLOBAL.lock().await;
    let Some(store) = wired_store().await else {
        return;
    };
    let meta = ferris_schema::registry::get_doctype("ProbeBatch")
        .expect("the app's declaration reached the registry");
    let engine = DocumentEngine::new(store.pool().clone());
    let ctx = ctx(&meta);
    for title in ["ada", "grace", "alan"] {
        engine
            .create(&ctx, body(&[("title", title)]))
            .await
            .expect("create");
    }
    let query = ferris_document::ListQuery {
        fields: Some(vec!["upper".to_string(), "lower".to_string()]),
        ..Default::default()
    };
    let (documents, _) = engine.list(&ctx, &query).await.expect("list");
    assert_eq!(documents.len(), 3);
    let ada = documents
        .iter()
        .find(|document| document.get("upper").and_then(Value::as_str) == Some("ADA"))
        .expect("the page carries the row for `ada`");
    assert_eq!(ada.get("lower").and_then(Value::as_str), Some("ada"));
    assert!(
        documents
            .iter()
            .any(|document| document.get("upper").and_then(Value::as_str) == Some("GRACE")),
        "the whole page was computed by the batch"
    );
}
