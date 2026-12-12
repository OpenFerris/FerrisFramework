//! The app namespace hands its `session` mutations to the canonical CSRF gate.
//!
//! `/api/plugins/<app>/*` resolves the declared policy in the handler (a
//! public `none` webhook and a `session` API share the prefix), so the gate is
//! not a router layer there: [`require_csrf_gate`] runs the same
//! `ferris_auth::middleware::require_csrf` the REST API mounts over the rest of
//! the dispatch. This pins that call with a real `tower-sessions` record: no
//! token is the gate's `403`, the session's own token reaches the continuation.
//!
//! The continuation stands in for the guest forward: this suite does not build
//! a wasm fixture, so there is no guest to answer.

use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::response::{IntoResponse, Response};
use ferris_auth::{AuthState, SessionConfig};
use tower_sessions::{MemoryStore, Session};

use crate::router::csrf::require_csrf_gate;

/// A session holding the token the client would echo on a mutation.
async fn session_with_token() -> (Session, String) {
    let session = Session::new(None, Arc::new(MemoryStore::default()), None);
    let token = ferris_auth::login::ensure_csrf_token(&session)
        .await
        .expect("a fresh in-memory session accepts a token");
    (session, token)
}

/// One `POST` into the app namespace with the caller's session and an optional
/// `X-CSRF-Token`, answering whatever the gate (or the continuation) returns.
async fn post(session: Session, token: Option<&str>) -> Response {
    let mut request = Request::builder()
        .method("POST")
        .uri("/api/plugins/probe/echo")
        .body(Body::empty())
        .expect("request builds");
    request.extensions_mut().insert(session);
    if let Some(token) = token {
        request.headers_mut().insert(
            ferris_auth::CSRF_HEADER,
            token.parse().expect("a header value"),
        );
    }
    require_csrf_gate(
        &AuthState::new(SessionConfig::default()),
        request,
        |_| async { StatusCode::OK.into_response() },
    )
    .await
}

/// A cookie-authenticated mutation to the app namespace is 403 without the
/// session's token and reaches the app with it.
#[tokio::test]
async fn app_namespace_mutations_carry_the_session_csrf_token() {
    let (session, token) = session_with_token().await;

    let refused = post(session.clone(), None).await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    let body = String::from_utf8(
        axum::body::to_bytes(refused.into_body(), usize::MAX)
            .await
            .expect("body reads")
            .to_vec(),
    )
    .expect("body is text");
    assert!(
        body.contains("CSRF token missing or invalid"),
        "the 403 is the canonical gate's: {body}"
    );

    // A wrong token is the same wall: the positive case is the token itself.
    let rejected = post(session.clone(), Some("not-the-token")).await;
    assert_eq!(rejected.status(), StatusCode::FORBIDDEN);

    let allowed = post(session, Some(&token)).await;
    assert_eq!(allowed.status(), StatusCode::OK);

    // A safe method carries no mutation and needs no token.
    let mut read = Request::builder()
        .method("GET")
        .uri("/api/plugins/probe/echo")
        .body(Body::empty())
        .expect("request builds");
    read.extensions_mut().insert(session_with_token().await.0);
    let response = require_csrf_gate(&AuthState::new(SessionConfig::default()), read, |_| async {
        StatusCode::OK.into_response()
    })
    .await;
    assert_eq!(response.status(), StatusCode::OK);
}
