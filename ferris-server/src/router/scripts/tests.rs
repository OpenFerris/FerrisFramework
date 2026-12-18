//! Server Script tests: catalogue loading, hook execution, API methods and the
//! client-script endpoint.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use ferris_api::method::MethodRegistry;
use ferris_api::{ApiState, OAuthState, SessionHandlers};
use ferris_auth::middleware::AuthenticatedUser;
use ferris_auth::{AuthState, OAuthManager, SessionConfig};
use ferris_core::{I18n, User, Value};
use ferris_db::Db;
use ferris_document::{DocumentEngine, EngineContext};
use ferris_schema::{DoctypeMeta, FieldMeta};
use serde_json::json;
use tower::ServiceExt as _;

use super::catalog::{ScriptCatalog, ServerScript};
use super::{CLIENT_SCRIPT, SERVER_SCRIPT};

const FIXTURE: &str = "Script Fixture";

fn register_fixture() {
    ferris_schema::doctypes::register_doctypes();
    if ferris_schema::get_doctype(FIXTURE).is_none() {
        ferris_schema::register_doctype(
            DoctypeMeta::new(FIXTURE, "test")
                .field(FieldMeta::data("status").label("Status"))
                .field(FieldMeta::data("title").label("Title")),
        );
    }
}

fn system() -> User {
    let mut user = User::system_user("Administrator".to_string(), "Administrator".to_string());
    user.roles = vec!["System Manager".to_string()];
    user
}

fn system_ctx(doctype: &str) -> EngineContext<'_> {
    let mut ctx = EngineContext::new(doctype, "");
    ctx.allow_anonymous = true;
    ctx.suppress_events = true;
    ctx
}

async fn state() -> (Db, Arc<ScriptCatalog>, MethodRegistry) {
    register_fixture();
    let db = ferris_db::memory_db().await.expect("db");
    let methods = MethodRegistry::new();
    let catalog = Arc::new(ScriptCatalog::new(db.clone(), methods.clone()));
    (db, catalog, methods)
}

/// A full `AppState` for the HTTP route, mirroring the console test's shape.
async fn app_state(db: Db) -> super::super::state::AppState {
    let session = SessionHandlers::without_store(SessionConfig::default(), db.clone());
    let api = ApiState::new(db.clone());
    let scripts = Arc::new(ScriptCatalog::new(db, api.methods.clone()));
    super::super::state::AppState {
        #[cfg(feature = "web")]
        desk: None,
        api: Arc::new(api),
        scripts,
        auth: AuthState::new(SessionConfig::default()),
        oauth: OAuthState::new(OAuthManager::default(), session.clone()),
        session,
        #[cfg(feature = "wasm")]
        pubsub: crate::sse::PubsubBus::new(),
        api_log_base_origin: None,
        #[cfg(feature = "wasm")]
        plugins: None,
        process_apps: None,
        i18n: I18n::default(),
        #[cfg(feature = "report")]
        console_limiter: Arc::new(super::super::console::ConsoleRateLimiter::new()),
    }
}

/// Create a `Server Script` row through the engine, so naming and validation
/// run exactly as in production.
async fn create_server_script(
    db: &Db,
    script_name: &str,
    script_type: &str,
    event_type: &str,
    reference_doctype: &str,
    script: &str,
) -> String {
    let meta = ferris_api::store::effective_meta(db, SERVER_SCRIPT)
        .await
        .unwrap()
        .expect("Server Script is registered");
    let mut ctx = system_ctx(SERVER_SCRIPT);
    ctx.meta = Some(&meta);
    ctx.user = Some(system());
    let doc = DocumentEngine::new(db.clone())
        .create(
            &ctx,
            Value::from_json(json!({
                "script_name": script_name,
                "script_type": script_type,
                "event_type": event_type,
                "reference_doctype": reference_doctype,
                "enabled": true,
                "script": script,
            })),
        )
        .await
        .expect("Server Script row");
    doc.get("name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

async fn create_document(db: &Db, name: &str) -> Value {
    let meta = ferris_api::store::effective_meta(db, FIXTURE)
        .await
        .unwrap()
        .expect("fixture is registered");
    let mut ctx = system_ctx(FIXTURE).with_explicit_name();
    ctx.meta = Some(&meta);
    ctx.user = Some(system());
    DocumentEngine::new(db.clone())
        .create(
            &ctx,
            Value::from_json(json!({ "name": name, "status": "open", "title": "before" })),
        )
        .await
        .expect("fixture row")
}

async fn seed_client_scripts(db: &Db) {
    let meta = ferris_api::store::effective_meta(db, CLIENT_SCRIPT)
        .await
        .unwrap()
        .expect("Client Script is registered");
    let mut ctx = system_ctx(CLIENT_SCRIPT).with_explicit_name();
    ctx.meta = Some(&meta);
    ctx.user = Some(system());
    for (name, dt, enabled) in [
        ("form.js", FIXTURE, true),
        ("other.js", "Other", true),
        ("off.js", FIXTURE, false),
    ] {
        let _ = DocumentEngine::new(db.clone())
            .create(
                &ctx,
                Value::from_json(json!({
                    "name": name,
                    "dt": dt,
                    "enabled": enabled,
                    "script": format!("// {name}"),
                })),
            )
            .await
            .expect("Client Script row");
    }
}

#[tokio::test]
async fn the_http_route_publishes_only_the_doctype_scripts() {
    let _guard = crate::test_scope::lock();
    let db = ferris_db::memory_db().await.expect("db");
    register_fixture();
    seed_client_scripts(&db).await;
    let app = super::api_routes()
        .layer(axum::Extension(AuthenticatedUser(system())))
        .with_state(app_state(db).await);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/scripts/client/Script%20Fixture")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let body = String::from_utf8_lossy(&body);
    assert!(body.contains("form.js"), "{body}");
    assert!(!body.contains("off.js"), "{body}");
    assert!(!body.contains("other.js"), "{body}");
}

/// The Desk may only *read* client scripts. `set_field_property` is a view
/// affordance; a script cannot persist metadata or a permission through this
/// route, and every write still goes through the server's own engine.
#[tokio::test]
async fn the_client_script_route_is_read_only() {
    let _guard = crate::test_scope::lock();
    let db = ferris_db::memory_db().await.expect("db");
    register_fixture();
    seed_client_scripts(&db).await;
    let app = super::api_routes()
        .layer(axum::Extension(AuthenticatedUser(system())))
        .with_state(app_state(db).await);

    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/scripts/client/Script%20Fixture")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"set_field_property":{"label":"X"}}"#))
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn the_catalogue_loads_enabled_event_and_api_rows() {
    let _guard = crate::test_scope::lock();
    let (db, catalog, methods) = state().await;
    create_server_script(
        &db,
        "on_save",
        "DocType Event",
        "After Save",
        FIXTURE,
        r#"set_value("status", "closed");"#,
    )
    .await;
    create_server_script(
        &db,
        "echo",
        "API",
        // Ignored for an API row; the column is a declared select and an
        // empty value is not one of its options.
        "Before Insert",
        "",
        r#"#{ echo: params.value }"#,
    )
    .await;

    catalog.reload().await.expect("reload");
    let events = catalog.event_scripts(FIXTURE, "After Save");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].script_name, "on_save");
    assert!(methods.contains("script.echo"));
}

#[tokio::test]
async fn an_event_hook_applies_the_script_changes() {
    let _guard = crate::test_scope::lock();
    let (db, catalog, _methods) = state().await;
    create_server_script(
        &db,
        "on_save",
        "DocType Event",
        "After Save",
        FIXTURE,
        r#"set_value("status", "closed");"#,
    )
    .await;
    catalog.reload().await.expect("reload");
    super::install(&catalog);

    let document = create_document(&db, "row-1").await;
    let meta = ferris_api::store::effective_meta(&db, FIXTURE)
        .await
        .unwrap()
        .expect("fixture");
    let mut ctx = system_ctx(FIXTURE);
    ctx.meta = Some(&meta);
    ctx.user = Some(system());
    // The engine writes the row and runs the global hooks; the hook must see
    // the same catalogue the API holds.
    let updated = DocumentEngine::new(db.clone())
        .update(&ctx, "row-1", Value::from_json(json!({ "title": "after" })))
        .await
        .expect("update");
    assert_eq!(document.get("name").and_then(Value::as_str), Some("row-1"));
    assert_eq!(
        updated.get("status").and_then(Value::as_str),
        Some("closed")
    );
}

#[tokio::test]
async fn an_event_abort_fails_the_write() {
    let _guard = crate::test_scope::lock();
    let (db, catalog, _methods) = state().await;
    // Create the row before the abort script exists: "Before Save" now also
    // runs around a create, so the fixture itself must not be the blocked write.
    create_document(&db, "row-2").await;
    create_server_script(
        &db,
        "block",
        "DocType Event",
        "Before Save",
        FIXTURE,
        r#"abort("no")"#,
    )
    .await;
    catalog.reload().await.expect("reload");
    super::install(&catalog);

    let meta = ferris_api::store::effective_meta(&db, FIXTURE)
        .await
        .unwrap()
        .expect("fixture");
    let mut ctx = system_ctx(FIXTURE);
    ctx.meta = Some(&meta);
    ctx.user = Some(system());
    let error = DocumentEngine::new(db.clone())
        .update(
            &ctx,
            "row-2",
            Value::from_json(json!({ "title": "blocked" })),
        )
        .await
        .expect_err("abort blocks the write");
    assert!(
        matches!(error, ferris_core::Error::Validation(_)),
        "{error}"
    );
}

#[tokio::test]
async fn saving_a_server_script_reloads_the_catalogue() {
    let _guard = crate::test_scope::lock();
    let (db, catalog, methods) = state().await;
    // Install before the first save so the reload hook is active.
    catalog.reload().await.expect("empty reload");
    super::install(&catalog);
    create_server_script(
        &db,
        "later",
        "DocType Event",
        "Before Insert",
        FIXTURE,
        r#"log("loaded")"#,
    )
    .await;
    // The AfterSave hook runs inside `create`; the row must already be visible.
    assert_eq!(catalog.event_scripts(FIXTURE, "Before Insert").len(), 1);
    assert!(
        !methods.contains("script.later"),
        "an event row is not an API method"
    );
}

#[tokio::test]
async fn deleting_a_server_script_reloads_the_catalogue() {
    let _guard = crate::test_scope::lock();
    let (db, catalog, _methods) = state().await;
    catalog.reload().await.expect("empty reload");
    super::install(&catalog);
    let name = create_server_script(
        &db,
        "temporary",
        "DocType Event",
        "Before Insert",
        FIXTURE,
        r#"log("temporary")"#,
    )
    .await;
    assert_eq!(catalog.event_scripts(FIXTURE, "Before Insert").len(), 1);

    let meta = ferris_api::store::effective_meta(&db, SERVER_SCRIPT)
        .await
        .unwrap()
        .expect("Server Script is registered");
    let mut ctx = system_ctx(SERVER_SCRIPT);
    ctx.meta = Some(&meta);
    ctx.user = Some(system());
    DocumentEngine::new(db.clone())
        .delete(&ctx, &name)
        .await
        .expect("delete");
    assert!(
        catalog.event_scripts(FIXTURE, "Before Insert").is_empty(),
        "OnTrash must reload the catalogue"
    );
}

#[tokio::test]
async fn the_client_endpoint_lists_only_enabled_scripts_for_the_doctype() {
    let _guard = crate::test_scope::lock();
    let (db, catalog, _methods) = state().await;
    seed_client_scripts(&db).await;
    let scripts = catalog.client_scripts(FIXTURE).await.expect("list");
    assert_eq!(scripts.len(), 1, "{scripts:?}");
    assert_eq!(scripts[0].name, "form.js");
    assert_eq!(scripts[0].script, "// form.js");
}

#[tokio::test]
async fn an_api_script_runs_with_params_and_owner_tag() {
    let _guard = crate::test_scope::lock();
    let (_db, catalog, methods) = state().await;
    let scripts = vec![ServerScript {
        name: "Echo".to_string(),
        script_name: "echo".to_string(),
        script_type: super::catalog::ScriptType::Api,
        event_type: String::new(),
        reference_doctype: String::new(),
        script: r#"#{ echo: params.value }"#.to_string(),
    }];
    // Seed the snapshot and declare through the same path `reload` uses.
    catalog.declare_for_tests(&scripts);
    assert_eq!(methods.owners("script.echo"), vec!["server-script:Echo"]);

    let caller = system();
    let output = ferris_document::with_user(
        Some(caller),
        methods.call("script.echo", Value::from_json(json!({ "value": "hola" }))),
    )
    .await
    .expect("api script");
    assert_eq!(output.get("echo").and_then(Value::as_str), Some("hola"));
}

#[tokio::test]
async fn an_unknown_client_doctype_is_not_found() {
    let _guard = crate::test_scope::lock();
    let (_db, catalog, _methods) = state().await;
    let error = catalog
        .client_scripts("Does Not Exist")
        .await
        .expect_err("unknown doctype");
    assert!(matches!(error, ferris_core::Error::Document(_)), "{error}");
}

#[test]
fn the_event_label_table_matches_the_documented_set() {
    let labels: Vec<&str> = super::EVENT_POINTS
        .iter()
        .map(|(label, _)| *label)
        .collect();
    assert_eq!(
        labels,
        vec![
            "Before Insert",
            "After Insert",
            "Before Save",
            "After Save",
            "Before Submit",
            "After Submit",
            "Before Cancel",
            "After Cancel",
            "Before Delete",
            "After Delete",
        ]
    );
}
