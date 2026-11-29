//! `GET /api/website/forms/{name}`: the portal's configuration read.
//!
//! A signed-in submitter must be able to read the resolved form (target
//! `DocType`, route and flags) without the administrator-only preview or the
//! route inventory. The test mounts the real router so it proves the route is
//! inside the global auth gate, not just that the handler compiles.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use ferris_api::DocStore;
use ferris_auth::login::{Backend, DbSessionStore};
use ferris_auth::{ApiKeyManager, AuthState, SessionConfig, UserStore, UserType};
use ferris_core::{Config, DatabaseConfig, value};
use ferris_schema::{DoctypeMeta, FieldMeta, RolePermission, register_doctype};
use tower::ServiceExt;

use crate::roles::ServerRoles;
use crate::{ServerSettings, build_router};

const DOCTYPE: &str = "Portal Config Probe";

fn probe_meta() -> DoctypeMeta {
    DoctypeMeta::new(DOCTYPE, "Website")
        .title_field("title")
        .field(FieldMeta::data("title").label("Title").required())
        .field(FieldMeta::data("note").label("Note"))
        .permission(
            RolePermission::new("System Manager")
                .read()
                .write()
                .create(),
        )
}

/// A router with only the API role, one `System Manager` account and one
/// stored `Web Form` targeting the probe `DocType`.
async fn setup() -> (Router, String) {
    let pool = ferris_db::memory_db().await.expect("memory db");
    let store = UserStore::new(pool.clone());
    store.init().await.expect("user table");
    let owner = store
        .create(
            "portal-config@harness.local",
            "Portal config",
            None,
            UserType::SystemUser,
            "Harness-Password-123",
            &["System Manager".to_string()],
        )
        .await
        .expect("test account");
    let keys = ApiKeyManager::new();
    let (record, secret) = keys.create(&owner.id, None, None).await.expect("api key");
    let authorization = format!("token {}:{secret}", record.key);
    let auth = AuthState::new(SessionConfig::default())
        .with_user_validator(Arc::new(store))
        .with_api_keys(Arc::new(keys));

    let settings = ServerSettings::new(
        "127.0.0.1".to_string(),
        0,
        ServerRoles::parse(&["api".to_string()]).expect("api role"),
        DatabaseConfig::default(),
        Config::default(),
    );
    let modules = ferris_api::ModuleRegistry::new(Vec::new());
    let session_handlers =
        ferris_api::SessionHandlers::without_store(SessionConfig::default(), pool.clone());
    let app = build_router(
        &settings,
        pool.clone(),
        auth,
        session_handlers,
        Backend::new(pool.clone()),
        DbSessionStore::new(pool.clone()),
        &modules,
        #[cfg(feature = "email")]
        None,
    );

    // `build_router` registers the framework catalogue; the probe lives only
    // in this test binary, so it is registered after boot.
    register_doctype(probe_meta());
    let form = ferris_document::with_user(
        Some(owner.to_user()),
        DocStore::create(
            &pool,
            "Web Form",
            value!({
                "name": "Portal Probe",
                "title": "Portal Probe",
                "route": "/portal-probe",
                "doc_type": DOCTYPE,
                "published": true,
                "allow_edit": true,
                "show_list": true,
            }),
        ),
    )
    .await
    .expect("the form is stored");
    assert_eq!(
        form.get("name").and_then(ferris_core::Value::as_str),
        Some("Portal Probe")
    );

    (app, authorization)
}

async fn get(app: &Router, uri: &str, authorization: Option<&str>) -> (StatusCode, String) {
    let mut builder = Request::builder().method("GET").uri(uri);
    if let Some(value) = authorization {
        builder = builder.header(header::AUTHORIZATION, value);
    }
    let response = app
        .clone()
        .oneshot(builder.body(Body::empty()).expect("request"))
        .await
        .expect("response");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    (status, String::from_utf8(bytes.to_vec()).expect("utf8"))
}

/// The portal read is not public: an anonymous caller is refused before the
/// form is ever loaded.
#[tokio::test]
async fn the_form_configuration_requires_a_session() {
    let (app, _authorization) = setup().await;
    let (status, _body) = get(&app, "/api/website/forms/Portal%20Probe", None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

/// Any signed-in caller reads the resolved configuration, including the flags
/// and the target `DocType` the portal needs.
#[tokio::test]
async fn a_signed_in_caller_reads_the_resolved_form() {
    let (app, authorization) = setup().await;
    let (status, body) = get(
        &app,
        "/api/website/forms/Portal%20Probe",
        Some(&authorization),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let payload: serde_json::Value = serde_json::from_str(&body).expect("json");
    assert_eq!(payload["doctype"], DOCTYPE);
    assert_eq!(payload["route"], "/portal-probe");
    assert_eq!(payload["allow_edit"], true);
    assert_eq!(payload["show_list"], true);
    assert!(
        payload["fields"]
            .as_array()
            .is_some_and(|fields| !fields.is_empty()),
        "the resolved inputs are part of the payload"
    );
    assert!(
        payload.get("routes").is_none() && payload.get("collisions").is_none(),
        "the administrative route inventory is not part of the portal read"
    );
}
