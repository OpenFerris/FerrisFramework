//! The canonical CSRF gate for a handler that decides its policy per route.
//!
//! The REST API mounts [`ferris_auth::middleware::require_csrf`] as a router
//! layer. An app namespace cannot: one prefix serves declared `session` routes,
//! public `none` webhooks and `capability` routes side by side, and a layer
//! cannot decide per path. Such a namespace resolves the policy first and hands
//! only a gated mutation to [`require_csrf_gate`], which runs that same
//! middleware over a one-shot continuation. There is no second comparison and
//! no second cookie reader here: the session lookup, the constant-time
//! comparison and the `403` body are the canonical gate's.

use std::convert::Infallible;
use std::future::Future;

use axum::body::Body;
use axum::extract::Request;
use axum::middleware::from_fn_with_state;
use axum::response::Response;
use ferris_auth::AuthState;
use ferris_auth::middleware::require_csrf;
use tower::{Layer, ServiceExt};

/// Run the canonical [`require_csrf`] gate over `request`, then `continue_with`.
///
/// A refused request is the gate's own `403` response; an allowed one reaches
/// `continue_with` with the request untouched (the gate never rewrites it).
pub(super) async fn require_csrf_gate<F, Fut>(
    auth: &AuthState,
    request: Request<Body>,
    continue_with: F,
) -> Response
where
    F: FnMut(Request<Body>) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = Response> + Send + 'static,
{
    let gated = from_fn_with_state(auth.clone(), require_csrf).layer(tower::service_fn(
        move |request: Request<Body>| {
            let mut continue_with = continue_with.clone();
            async move { Ok::<Response, Infallible>(continue_with(request).await) }
        },
    ));
    match gated.oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    }
}
