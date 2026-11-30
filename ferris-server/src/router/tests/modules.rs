//! The composition root mounts the real native modules.
//!
//! The unit tests in `ferris-print`/`ferris-report` prove the handlers; this
//! one proves the server's wiring: the registry, the `/api` mount, the shared
//! auth layer and the `OpenAPI` fragments all agree.

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::extract::FromRef;
use axum::http::{Method, Request, StatusCode, header};
use axum::middleware::from_fn_with_state;
use ferris_api::ApiState;
use ferris_auth::middleware::require_auth;
use ferris_auth::{ApiKeyManager, AuthState, SessionConfig, UserStore, UserType};
use ferris_core::FeatureFlags;
use tower::ServiceExt;

use super::super::modules::native_modules;

#[derive(Clone)]
struct TestState {
    api: Arc<ApiState>,
    auth: AuthState,
    /// `Authorization: token <key>:<secret>` for the test account.
    authorization: String,
}

impl FromRef<TestState> for Arc<ApiState> {
    fn from_ref(state: &TestState) -> Self {
        state.api.clone()
    }
}

impl FromRef<TestState> for AuthState {
    fn from_ref(state: &TestState) -> Self {
        state.auth.clone()
    }
}

async fn state(features: FeatureFlags) -> TestState {
    let pool = ferris_db::memory_db().await.expect("memory db");
    let store = UserStore::new(pool.clone());
    store.init().await.expect("user table");
    let owner = store
        .create(
            "modules@harness.local",
            "Modules",
            None,
            UserType::SystemUser,
            "Harness-Password-123",
            &["System Manager".to_string()],
        )
        .await
        .expect("test account");
    let keys = ApiKeyManager::new();
    let (record, secret) = keys.create(&owner.id, None, None).await.expect("api key");
    let auth = AuthState::new(SessionConfig::default())
        .with_user_validator(Arc::new(store))
        .with_api_keys(Arc::new(keys));
    TestState {
        api: Arc::new(ApiState::new(pool).with_features(features)),
        auth,
        authorization: format!("token {}:{secret}", record.key),
    }
}

fn app(state: &TestState, modules: &[Arc<dyn ferris_api::Module>]) -> Router {
    let router: Router<TestState> = Router::new().merge(
        ferris_api::api_router_with_modules(state.clone(), modules)
            .layer(from_fn_with_state(state.auth.clone(), require_auth)),
    );
    router.with_state(state.clone())
}

async fn request(
    app: Router,
    method: Method,
    uri: &str,
    state: &TestState,
) -> (StatusCode, String) {
    let response = app
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header(header::AUTHORIZATION, state.authorization.clone())
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    (status, String::from_utf8(bytes.to_vec()).expect("utf8"))
}

/// Every compiled vertical reaches the same registry, and none is listed twice.
#[test]
fn every_compiled_feature_is_registered_once() {
    let modules = native_modules(&FeatureFlags::default());
    let names: Vec<&str> = modules
        .modules()
        .iter()
        .map(|module| module.name())
        .collect();
    for expected in [
        "files",
        "print",
        "report",
        "email",
        "integrations",
        "website",
        "realtime",
        "jobs",
        "scheduler",
        "script",
    ] {
        #[cfg(feature = "files")]
        if expected == "files" {
            assert!(names.contains(&expected), "{names:?}");
        }
        #[cfg(feature = "print")]
        if expected == "print" {
            assert!(names.contains(&expected), "{names:?}");
        }
        #[cfg(feature = "report")]
        if expected == "report" {
            assert!(names.contains(&expected), "{names:?}");
        }
        #[cfg(feature = "email")]
        if expected == "email" {
            assert!(names.contains(&expected), "{names:?}");
        }
        #[cfg(feature = "integrations")]
        if expected == "integrations" {
            assert!(names.contains(&expected), "{names:?}");
        }
        #[cfg(feature = "cms")]
        if expected == "website" {
            assert!(names.contains(&expected), "{names:?}");
        }
        #[cfg(feature = "realtime")]
        if expected == "realtime" {
            assert!(names.contains(&expected), "{names:?}");
        }
        #[cfg(feature = "jobs")]
        if expected == "jobs" {
            assert!(names.contains(&expected), "{names:?}");
        }
        #[cfg(feature = "scheduler")]
        if expected == "scheduler" {
            assert!(names.contains(&expected), "{names:?}");
        }
        if expected == "script" {
            assert!(names.contains(&expected), "{names:?}");
        }
    }
    let unique: std::collections::HashSet<_> = names.iter().copied().collect();
    assert_eq!(unique.len(), names.len(), "{names:?}");
}

/// No two modules document the same path: the fused router would reject the
/// merge, and `/api/openapi.json` would advertise one route twice.
#[test]
fn no_module_documents_another_modules_path() {
    let modules = native_modules(&FeatureFlags::default());
    let mut seen = std::collections::HashSet::new();
    for module in modules.modules() {
        for (path, _) in module.openapi().paths {
            assert!(
                seen.insert(path.clone()),
                "`{path}` is documented by more than one module"
            );
        }
    }
}

#[tokio::test]
async fn the_registered_modules_are_mounted_and_documented() {
    let features = FeatureFlags::default();
    let modules = native_modules(&features);
    crate::catalog::register_doctype_catalog(&modules);
    let state = state(features).await;

    // The module registry contributes paths only when it is given to the
    // router; the OpenAPI fragments come from that same registry.
    let api = Arc::new(
        (*state.api)
            .clone()
            .with_openapi_fragments(modules.openapi_fragments()),
    );
    let state = TestState { api, ..state };

    let (status, body) = request(
        app(&state, modules.modules()),
        Method::GET,
        "/api/print/formats/Print%20Format",
        &state,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, body) = request(
        app(&state, modules.modules()),
        Method::GET,
        "/api/report",
        &state,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");

    let (status, body) = request(
        app(&state, modules.modules()),
        Method::GET,
        "/api/openapi.json",
        &state,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body.contains("/api/print/"), "{body}");
    assert!(body.contains("/api/report"), "{body}");

    // The host's auth layer wraps module routes too.
    let response = app(&state, modules.modules())
        .oneshot(
            Request::builder()
                .uri("/api/print/formats/Print%20Format")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

/// The email module is mounted by the same registry and documented by the same
/// fragment table. Without a running hub the handler answers `503`; the point
/// here is that it is not a `404`.
#[cfg(feature = "email")]
#[tokio::test]
async fn the_email_module_is_mounted_and_documented() {
    let features = FeatureFlags::default();
    let modules = native_modules(&features);
    let state = state(features).await;
    let api = Arc::new(
        (*state.api)
            .clone()
            .with_openapi_fragments(modules.openapi_fragments()),
    );
    let state = TestState { api, ..state };

    let (status, body) = request(
        app(&state, modules.modules()),
        Method::POST,
        "/api/email/send",
        &state,
    )
    .await;
    assert_ne!(
        status,
        StatusCode::NOT_FOUND,
        "the email module route must be mounted: {body}"
    );

    let (status, body) = request(
        app(&state, modules.modules()),
        Method::GET,
        "/api/openapi.json",
        &state,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body.contains("/api/email/send"), "{body}");
}
