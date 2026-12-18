#![allow(unused_crate_dependencies)]

//! The host's append-only document audit.
//!
//! These tests live in their own binary because the observer is a **global**
//! hook: an audit test installs it against its own database, and running it in
//! the lib test binary would let it observe (or replace) the hook other unit
//! tests use. One process, one lock, one database at a time.

use std::sync::Mutex;

use ferris_core::Value;
use ferris_core::audit::AuditEvent;
use ferris_document::engine::{DocumentEngine, EngineContext, ListQuery};
use ferris_document::{with_app, with_user};
use ferris_schema::{DoctypeMeta, FieldMeta};
use serde_json::json;

/// The observer is process-global; every test here installs it with its own
/// pool, so the tests run one at a time.
static SCOPE: Mutex<()> = Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    SCOPE
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn user(id: &str, roles: &[&str]) -> ferris_auth::User {
    let mut user = ferris_auth::User::system_user(format!("{id}@ferris.local"), id.to_string());
    user.id = id.to_string();
    user.roles = roles.iter().map(|role| (*role).to_string()).collect();
    user
}

async fn rows(db: &ferris_db::Db) -> Vec<Value> {
    let mut ctx = EngineContext::new("Audit Event", "");
    ctx.allow_anonymous = true;
    let (rows, _total) = DocumentEngine::new(db.clone())
        .list(
            &ctx,
            &ListQuery {
                limit: Some(100),
                ..Default::default()
            },
        )
        .await
        .expect("Audit Event list");
    rows
}

fn register_audit_types() {
    ferris_auth::doctypes::register_doctypes();
    ferris_server::doctypes::register_doctypes();
}

/// A normal write leaves exactly one row with the write's actor, app, document
/// and action. The audit insert itself does not produce a second row (the
/// observer skips its own table).
#[tokio::test(flavor = "multi_thread")]
async fn a_write_leaves_one_trace_and_the_trace_is_not_audited() {
    let _scope = lock();
    register_audit_types();
    let db = ferris_db::memory_db().await.expect("in-memory db");
    ferris_server::observability::install_document_audit(&db);

    let doctype = format!("Audit Probe {}", uuid::Uuid::new_v4().simple());
    ferris_schema::register_doctype(DoctypeMeta {
        name: doctype.clone(),
        fields: vec![FieldMeta::data("title")],
        ..Default::default()
    });

    let author = user("ada", &["System Manager"]);
    let mut ctx = EngineContext::new(&doctype, "");
    ctx.user = Some(author.clone());
    let document = with_app(Some("crm".to_string()), async {
        with_user(Some(author.clone()), async {
            DocumentEngine::new(db.clone())
                .create(&ctx, Value::from_json(json!({"title": "first"})))
                .await
        })
        .await
    })
    .await
    .expect("the write commits");

    let rows = rows(&db).await;
    let trace: Vec<&Value> = rows
        .iter()
        .filter(|row| row.get("doctype").and_then(Value::as_str) == Some(doctype.as_str()))
        .collect();
    assert_eq!(trace.len(), 1, "one write, one audit row: {rows:#?}");
    let row = trace[0];
    assert_eq!(row.get("actor").and_then(Value::as_str), Some("ada"));
    assert_eq!(row.get("app").and_then(Value::as_str), Some("crm"));
    assert_eq!(
        row.get("document_name").and_then(Value::as_str),
        document.get("name").and_then(Value::as_str)
    );
    assert_eq!(row.get("action").and_then(Value::as_str), Some("insert"));
}

/// A `write-disposition.silent` write suppresses the plugin forwarder, not the
/// audit observer: the row still leaves a trace.
#[tokio::test(flavor = "multi_thread")]
async fn a_silent_write_still_leaves_a_trace() {
    let _scope = lock();
    register_audit_types();
    let db = ferris_db::memory_db().await.expect("in-memory db");
    ferris_server::observability::install_document_audit(&db);

    let doctype = format!("Audit Silent {}", uuid::Uuid::new_v4().simple());
    ferris_schema::register_doctype(DoctypeMeta {
        name: doctype.clone(),
        fields: vec![FieldMeta::data("title")],
        ..Default::default()
    });

    let author = user("ada", &["System Manager"]);
    let mut ctx = EngineContext::new(&doctype, "");
    ctx.user = Some(author);
    ctx.suppress_events = true;
    DocumentEngine::new(db.clone())
        .create(&ctx, Value::from_json(json!({"title": "silent"})))
        .await
        .expect("the silent write commits");

    let rows = rows(&db).await;
    let trace: Vec<&Value> = rows
        .iter()
        .filter(|row| row.get("doctype").and_then(Value::as_str) == Some(doctype.as_str()))
        .collect();
    assert_eq!(trace.len(), 1, "a silent write is still audited: {rows:#?}");
    assert_eq!(
        trace[0].get("action").and_then(Value::as_str),
        Some("insert")
    );
}

/// Writing an audit row directly (the system path that mints an id) does not
/// spawn another audit row: the observer excludes every audit `DocType`.
#[tokio::test(flavor = "multi_thread")]
async fn writing_the_trace_does_not_recurse() {
    let _scope = lock();
    register_audit_types();
    let db = ferris_db::memory_db().await.expect("in-memory db");
    ferris_server::observability::install_document_audit(&db);

    let event = AuditEvent::DocumentWrite {
        actor: "ada".into(),
        app: "crm".into(),
        doctype: "Equipo".into(),
        name: "EQ-1".into(),
        action: "update".into(),
    };
    ferris_server::observability::record_document_write(&db, &event, Some("req-1"), Some("job-1"))
        .await
        .expect("the audit row is written");

    let rows = rows(&db).await;
    // The row's *column* `doctype` is `Equipo`; a recursive write would have
    // produced a second row whose column is `Audit Event`.
    let recursive: Vec<&Value> = rows
        .iter()
        .filter(|row| row.get("doctype").and_then(Value::as_str) == Some("Audit Event"))
        .collect();
    assert!(
        recursive.is_empty(),
        "the audit insert must not audit itself: {rows:#?}"
    );
    assert_eq!(rows.len(), 1, "exactly the one row we wrote");
    assert_eq!(
        rows[0].get("request_id").and_then(Value::as_str),
        Some("req-1")
    );
    assert_eq!(rows[0].get("job_id").and_then(Value::as_str), Some("job-1"));
}
