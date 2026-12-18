//! Mount the routes a process app declared at boot.
//!
//! The table is built once, like the in-process declared routes. Each handler
//! enforces the route's auth (`none`, `session` or `capability:<name>`), then
//! forwards the request to the app's process over the supervisor queue. The
//! host keeps the session/auth/CSRF policy; the worker only sees the resulting
//! `Request` and the bound user.

use std::collections::HashSet;
use std::sync::Arc;

use axum::{
    Extension, Router,
    body::Body,
    extract::ws::{Message, WebSocket, WebSocketUpgrade},
    extract::{Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{MethodRouter, any, delete, get, head, options, patch, post, put},
};
use ferris_appd::protocol::ProcessRoute;
use tracing::{error, warn};

use crate::client_identity::PluginClientIdentity;
use crate::router::plugin_http::{PluginUser, plugin_response, to_wit_request_with_limit};
use crate::router::process_app::ProcessApps;
use crate::router::state::AppState;

use super::csrf::require_csrf_gate;

const CAPABILITY_HEADER: &str = "x-ferris-capability";
const RESERVED_PREFIXES: &[&str] = &[
    "/",
    "/api",
    "/desk",
    "/plugins",
    "/assets",
    "/health",
    "/events",
    "/login",
    "/settings",
    "/report",
    "/kanban",
    "/calendar",
    "/tree",
    "/gantt",
];

#[derive(Clone)]
struct ProcessRouteContext {
    app: String,
    route_id: String,
    path: String,
    auth: String,
    body_limit: usize,
}

/// Build the root router for every process app's declared HTTP routes.
pub fn build(apps: &Arc<ProcessApps>, reserved: &HashSet<String>) -> Router<AppState> {
    let mut router = Router::new();
    let mut seen = HashSet::new();
    for app in apps.apps() {
        for route in &app.descriptor().routes {
            if route.kind == "stream" {
                let context = ProcessRouteContext {
                    app: app.name.clone(),
                    route_id: route.id.clone(),
                    path: route.path.clone(),
                    auth: resolve_auth(&route.auth, &app.descriptor().auth_mode),
                    body_limit: usize::MAX,
                };
                let handler = get(process_stream_handler).layer(Extension(context));
                router = router.route(&route.path, handler);
                continue;
            }
            if route.kind != "http" {
                warn!(app = %app.name, route = %route.id, "unknown process route kind");
                continue;
            }
            if let Some(reason) = refused_path(&route.path) {
                error!(app = %app.name, route = %route.id, path = %route.path, %reason, "process route not mounted");
                continue;
            }
            if reserved.contains(&route.path) {
                error!(app = %app.name, route = %route.id, path = %route.path, "process route collides with an in-process route; not mounted");
                continue;
            }
            let key = format!("{} {}", route.path, route.method);
            if !seen.insert(key) {
                error!(app = %app.name, route = %route.id, path = %route.path, "duplicate process route; keeping the first");
                continue;
            }
            let context = ProcessRouteContext {
                app: app.name.clone(),
                route_id: route.id.clone(),
                path: route.path.clone(),
                auth: resolve_auth(&route.auth, &app.descriptor().auth_mode),
                body_limit: route.body_limit.map_or(usize::MAX, |limit| {
                    usize::try_from(limit).unwrap_or(usize::MAX)
                }),
            };
            let handler = method_router(route).layer(Extension(context.clone()));
            router = router.route(&route.path, handler);
            // A declared route is a prefix: `/probe` also serves `/probe/...`.
            let prefix = format!("{}/{{*rest}}", route.path.trim_end_matches('/'));
            let handler = method_router(route).layer(Extension(context));
            router = router.route(&prefix, handler);
        }
    }
    router
}

fn method_router(route: &ProcessRoute) -> MethodRouter<AppState> {
    match route.method.as_str() {
        "GET" => get(process_route_handler),
        "POST" => post(process_route_handler),
        "PUT" => put(process_route_handler),
        "PATCH" => patch(process_route_handler),
        "DELETE" => delete(process_route_handler),
        "HEAD" => head(process_route_handler),
        "OPTIONS" => options(process_route_handler),
        _ => any(process_route_handler),
    }
}

fn resolve_auth(route: &str, app_default: &str) -> String {
    match route {
        "inherit" | "" => app_default.to_string(),
        other => other.to_string(),
    }
}

fn refused_path(path: &str) -> Option<&'static str> {
    if !path.starts_with('/') {
        return Some("path must start with `/`");
    }
    if path.contains('{') || path.contains('}') || path.contains("..") {
        return Some("path must be literal");
    }
    if RESERVED_PREFIXES
        .iter()
        .any(|reserved| path == *reserved || path.starts_with(&format!("{reserved}/")))
    {
        return Some("path collides with a framework surface");
    }
    None
}

async fn authorize_route(
    app: &AppState,
    context: &ProcessRouteContext,
    session_user: Option<ferris_auth::User>,
    headers: &axum::http::HeaderMap,
) -> Result<Option<ferris_auth::User>, StatusCode> {
    match context.auth.as_str() {
        "none" => Ok(None),
        "session" => session_user.map(Some).ok_or(StatusCode::UNAUTHORIZED),
        auth if auth.starts_with("capability:") => {
            let capability = auth.trim_start_matches("capability:");
            let supplied = headers
                .get(CAPABILITY_HEADER)
                .and_then(|value| value.to_str().ok());
            super::capability::authorize_capability(
                &app.api.pool,
                &context.app,
                capability,
                supplied,
            )
            .await?;
            Ok(None)
        }
        other => {
            warn!(app = %context.app, auth = other, "unknown process route auth; refusing");
            Err(StatusCode::FORBIDDEN)
        }
    }
}

async fn process_stream_handler(
    State(app): State<AppState>,
    Extension(context): Extension<ProcessRouteContext>,
    Extension(PluginUser(session_user)): Extension<PluginUser>,
    headers: axum::http::HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    let Some(apps) = app.process_apps.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(process) = apps.get(&context.app) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let user = match authorize_route(&app, &context, session_user, &headers).await {
        Ok(user) => user,
        Err(status) => return status.into_response(),
    };
    let user_context = user.as_ref().map(|user| ferris_wasm::UserContext {
        name: user.id.clone(),
        email: user.email.clone(),
        roles: user.roles.clone(),
    });
    let caller = Arc::clone(&process.caller);
    let route_id = context.route_id.clone();
    let app_name = context.app.clone();
    ws.on_upgrade(move |socket| {
        run_process_stream(socket, caller, app_name, route_id, user_context)
    })
}

async fn run_process_stream(
    mut socket: WebSocket,
    caller: Arc<dyn ferris_appd::supervisor::AppCaller>,
    app: String,
    route_id: String,
    user: Option<ferris_wasm::UserContext>,
) {
    let stream_id = format!(
        "process:{app}:{route_id}:{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |duration| duration.as_nanos())
    );
    if caller.stream_event(&stream_id, "opened").await.is_err() {
        return;
    }
    while let Some(message) = socket.recv().await {
        let chunk = match message {
            Ok(Message::Binary(bytes)) => bytes,
            Ok(Message::Text(text)) => axum::body::Bytes::from(text.to_string().into_bytes()),
            Ok(Message::Close(_)) | Err(_) => break,
            Ok(Message::Ping(_) | Message::Pong(_)) => continue,
        };
        match caller.stream_chunk(&stream_id, &chunk).await {
            Ok(reply) if !reply.is_empty() => {
                if socket.send(Message::Binary(reply.into())).await.is_err() {
                    break;
                }
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    let _ = user;
    let _ = caller.stream_event(&stream_id, "closed").await;
}

async fn process_route_handler(
    State(app): State<AppState>,
    Extension(context): Extension<ProcessRouteContext>,
    Extension(PluginUser(session_user)): Extension<PluginUser>,
    Extension(PluginClientIdentity(client_identity)): Extension<PluginClientIdentity>,
    req: Request<Body>,
) -> Response {
    let Some(apps) = app.process_apps.as_ref() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(process) = apps.get(&context.app) else {
        warn!(app = %context.app, "process route for an app that is not registered");
        return StatusCode::NOT_FOUND.into_response();
    };
    let mutating = !matches!(
        *req.method(),
        axum::http::Method::GET | axum::http::Method::HEAD | axum::http::Method::OPTIONS
    );
    let user = match authorize_route(&app, &context, session_user, req.headers()).await {
        Ok(user) => user,
        Err(status) => return status.into_response(),
    };
    let user_context = user.as_ref().map(|user| ferris_wasm::UserContext {
        name: user.id.clone(),
        email: user.email.clone(),
        roles: user.roles.clone(),
    });
    // A `session` mutation is a cookie-authenticated write: the canonical REST
    // gate decides it, once the route policy and the caller are known. A
    // `none` route is deliberately public and a `capability` route carries a
    // non-ambient token, so neither goes through CSRF.
    if mutating && context.auth == "session" {
        return require_csrf_gate(&app.auth, req, move |req| {
            let process = process.clone();
            let context = context.clone();
            let user_context = user_context.clone();
            let client_identity = client_identity.clone();
            async move {
                forward_process(process, context, user_context, client_identity, req).await
            }
        })
        .await;
    }
    forward_process(process, context, user_context, client_identity, req).await
}

/// Send one request to the app process and map its reply.
async fn forward_process(
    process: ferris_appd::registry::ProcessApp,
    context: ProcessRouteContext,
    user_context: Option<ferris_wasm::UserContext>,
    client_identity: Option<ferris_core::ClientIdentity>,
    req: Request<Body>,
) -> Response {
    let path = tail(&context.path, req.uri().path());
    let request =
        match to_wit_request_with_limit(path, req, client_identity, context.body_limit).await {
            Ok(request) => request,
            Err(status) => return status.into_response(),
        };
    match process
        .caller
        .call(&context.route_id, request, user_context)
        .await
    {
        Ok(response) => plugin_response(response),
        Err(error) => {
            error!(app = %context.app, route = %context.route_id, %error, "process route failed");
            StatusCode::BAD_GATEWAY.into_response()
        }
    }
}

fn tail(prefix: &str, path: &str) -> String {
    let tail = path.strip_prefix(prefix).unwrap_or(path);
    if tail.is_empty() {
        "/".to_string()
    } else {
        tail.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_route_inherits_the_app_auth_mode() {
        assert_eq!(resolve_auth("inherit", "session"), "session");
        assert_eq!(resolve_auth("", "none"), "none");
        assert_eq!(resolve_auth("none", "session"), "none");
    }

    #[test]
    fn framework_paths_are_refused() {
        assert!(refused_path("/api/x").is_some());
        assert!(refused_path("/desk/foo").is_some());
        assert!(refused_path("/plugins/app").is_some());
        assert!(refused_path("relative").is_some());
        assert!(refused_path("/webhook").is_none());
    }

    #[test]
    fn the_guest_sees_the_tail_after_the_route_prefix() {
        assert_eq!(tail("/process", "/process/ping"), "/ping");
        assert_eq!(tail("/process", "/process"), "/");
    }
}
