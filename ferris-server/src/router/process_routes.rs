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
    extract::{Request, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{MethodRouter, any, delete, get, head, options, patch, post, put},
};
use ferris_appd::protocol::ProcessRoute;
use ferris_core::Value;
use ferris_db::{Db, Stmt};
use tracing::{error, warn};

use crate::client_identity::PluginClientIdentity;
use crate::router::plugin_http::{PluginUser, plugin_response, to_wit_request_with_limit};
use crate::router::process_app::ProcessApps;
use crate::router::state::AppState;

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
const CONFIG_TABLE: &str = "tabAppConfig";

#[derive(Clone)]
struct ProcessRouteContext {
    app: String,
    route_id: String,
    path: String,
    auth: String,
    body_limit: usize,
}

/// Build the root router for every process app's declared HTTP routes.
pub fn build(apps: &Arc<ProcessApps>) -> Router<AppState> {
    let mut router = Router::new();
    let mut seen = HashSet::new();
    for app in apps.apps() {
        for route in &app.descriptor().routes {
            if route.kind != "http" {
                warn!(app = %app.name, route = %route.id, "process stream route not mounted in phase 3");
                continue;
            }
            if let Some(reason) = refused_path(&route.path) {
                error!(app = %app.name, route = %route.id, path = %route.path, %reason, "process route not mounted");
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
    let user = match context.auth.as_str() {
        "none" => None,
        "session" => {
            let Some(user) = session_user else {
                return StatusCode::UNAUTHORIZED.into_response();
            };
            if mutating && !super::plugin_app::csrf_ok(&app, req.headers()).await {
                return StatusCode::FORBIDDEN.into_response();
            }
            Some(user)
        }
        auth if auth.starts_with("capability:") => {
            let capability = auth.trim_start_matches("capability:");
            if !capability_ok(&app.api.pool, &context.app, capability, req.headers()).await {
                return StatusCode::UNAUTHORIZED.into_response();
            }
            None
        }
        other => {
            warn!(app = %context.app, auth = other, "unknown process route auth; refusing");
            return StatusCode::FORBIDDEN.into_response();
        }
    };
    let user_context = user.as_ref().map(|user| ferris_wasm::UserContext {
        name: user.id.clone(),
        email: user.email.clone(),
        roles: user.roles.clone(),
    });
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

async fn capability_ok(
    db: &Db,
    app: &str,
    capability: &str,
    headers: &axum::http::HeaderMap,
) -> bool {
    let key = format!("route.{capability}.token");
    let row = db
        .fetch_optional(&Stmt::new(
            format!("SELECT value FROM {CONFIG_TABLE} WHERE plugin = ? AND key = ?"),
            vec![Value::from(app), Value::from(key.as_str())],
        ))
        .await
        .ok()
        .flatten();
    let Some(expected) = row.and_then(|row| row.opt_str("value")) else {
        return false;
    };
    let supplied = headers
        .get(CAPABILITY_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    supplied.len() == expected.len()
        && supplied
            .bytes()
            .zip(expected.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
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
