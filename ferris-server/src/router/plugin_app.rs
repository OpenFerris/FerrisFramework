//! App-owned namespaces: `/api/plugins/<app>/*` and `/desk/<app>/*`.
//!
//! Every app owns its own URL space. An app routes freely *inside* it — the host only resolves the app
//! name, enforces the Desk session for pages, resolves the declared route policy
//! (`none`/`session`/`capability`) for the API and forwards the relative path to
//! `handle-request` with a stable route id (`api` / `page`). Nothing under
//! `/api/plugins` or `/desk/<app>` can shadow a framework path: the first is a
//! framework-owned prefix added here, the second is registered **per app** as a
//! static segment.
//!
//! Hot reload: the page routes are built at boot, one pattern per loaded app.
//! An app that appears after a reload is reachable through `/api/plugins`
//! immediately (one catch-all) but its `/desk/<app>` pages need a restart, like
//! every declared route (`plugin_routes::mod`).

use std::sync::Arc;

#[cfg(feature = "web")]
use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use ferris_auth::User;
use ferris_core::ClientIdentity;
use ferris_wasm::descriptor::{NetworkSpec, RouteSpec};
use ferris_wasm::{PluginStore, Request as PluginRequest, RouteAuth};

use super::csrf::require_csrf_gate;
use super::plugin_http::{PluginUser, plugin_response, to_wit_request_with_limit};
use super::plugins::run_plugin;
use super::state::AppState;
use crate::client_identity::PluginClientIdentity;

/// Route id the guest receives for `/api/plugins/<app>/…`.
pub(super) const API_ROUTE_ID: &str = "api";

/// Route id the guest receives for `/desk/<app>/…`.
pub(super) const PAGE_ROUTE_ID: &str = "page";

/// The framework-owned API namespace of one app.
///
/// Mounted outside the `/api/*` router because `/api/plugins` is not a child the
/// framework's resource permissions own, and the app's own JSON API must not
/// inherit them. It carries **no** `require_auth_or_device` layer: the mount
/// only resolves the optional caller (`bind_plugin_user`) and the mTLS facts
/// (`bind_client_identity`), and [`dispatch`] enforces the policy the app
/// declares for the matched route — `session`, `capability`, or an explicitly
/// public `none`, defaulting to `session` for anything undeclared.
///
/// The CSRF gate is not a router layer either: the same prefix serves public
/// `none` webhooks and `capability` callers. A `session` mutation is handed to
/// the canonical [`require_csrf`](ferris_auth::middleware::require_csrf) gate
/// inside [`dispatch`], once the policy is known.
pub(super) fn api_router() -> Router<AppState> {
    Router::new().route("/api/plugins/{app}/{*rest}", any(api_dispatch))
}

async fn api_dispatch(
    State(app): State<AppState>,
    Path((name, rest)): Path<(String, String)>,
    req: Request<Body>,
) -> Response {
    dispatch(&app, &name, rest, req, true).await
}

/// The auth policy for `path`, from the app's declared routes.
///
/// A declared route applies when its method matches (`*` included) and its
/// `path` is a segment-wise prefix; the longest match wins (the same rule the
/// router uses). No match is `session`: the namespace never becomes public by
/// accident.
fn resolve_policy(network: Option<&NetworkSpec>, method: &str, path: &str) -> (String, RouteAuth) {
    let Some(network) = network else {
        return (API_ROUTE_ID.to_string(), RouteAuth::Session);
    };
    let mut best: Option<&RouteSpec> = None;
    for route in &network.routes {
        if !method_matches(&route.method, method) || !path_prefix(&route.path, path) {
            continue;
        }
        if best.is_none_or(|current| route.path.len() > current.path.len()) {
            best = Some(route);
        }
    }
    match best {
        Some(route) => (
            route.id.clone(),
            route
                .auth
                .clone()
                .unwrap_or_else(|| network.auth_mode.clone()),
        ),
        None => (API_ROUTE_ID.to_string(), RouteAuth::Session),
    }
}

fn method_matches(declared: &str, method: &str) -> bool {
    declared == "*" || declared.eq_ignore_ascii_case(method)
}

fn path_prefix(declared: &str, path: &str) -> bool {
    if declared == "/" {
        return true;
    }
    let declared = declared.trim_end_matches('/');
    path == declared || path.starts_with(&format!("{declared}/"))
}

/// A `capability(name)` route: the caller sends the provisioned token in
/// `x-ferris-capability`; an unprovisioned capability is refused (403), not
/// treated as a bad token.
async fn capability_ok(
    plugins: &PluginStore,
    name: &str,
    capability: &str,
    headers: &axum::http::HeaderMap,
) -> bool {
    use ferris_core::Value;
    use ferris_db::Stmt;
    use ferris_wasm::CONFIG_TABLE;
    let key = format!("route.{capability}.token");
    let row = plugins
        .pool()
        .fetch_optional(&Stmt::new(
            format!("SELECT value FROM {CONFIG_TABLE} WHERE plugin = ? AND key = ?"),
            vec![Value::from(name), Value::from(key.as_str())],
        ))
        .await
        .ok()
        .flatten();
    let Some(expected) = row.and_then(|row| row.opt_str("value")) else {
        return false;
    };
    let supplied = headers
        .get("x-ferris-capability")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    supplied.len() == expected.len()
        && supplied
            .bytes()
            .zip(expected.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

/// Everything the guest forward needs that is known before the CSRF gate runs.
///
/// Cloneable so the gate can hand the request to a continuation without
/// re-resolving the plugin, the policy or the caller.
#[derive(Clone)]
struct Forward {
    plugins: Arc<PluginStore>,
    name: String,
    path: String,
    route_id: String,
    user: Option<User>,
    client_identity: Option<ClientIdentity>,
    request_id: Option<String>,
    started: std::time::Instant,
}

/// Forward one request to the app that owns the first path segment.
async fn dispatch(
    app: &AppState,
    name: &str,
    rest: String,
    req: Request<Body>,
    api: bool,
) -> Response {
    let Some(plugins) = app.plugins.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if plugins.get(name).is_none() {
        tracing::warn!(app = %name, "app namespace request for an app that is not loaded");
        return StatusCode::NOT_FOUND.into_response();
    }
    if plugins.is_process_only(name) {
        return StatusCode::NOT_FOUND.into_response();
    }

    let user: Option<User> = req
        .extensions()
        .get::<PluginUser>()
        .and_then(|pu| pu.0.clone());
    let client_identity = req
        .extensions()
        .get::<PluginClientIdentity>()
        .and_then(|pi| pi.0.clone());

    let path = if rest.is_empty() {
        "/".to_string()
    } else {
        format!("/{rest}")
    };
    // Read the correlation id before the request is consumed and forwarded; it
    // is a log field of the dispatch line, never a metric label.
    let request_id = crate::request_context::request_id(req.headers());
    let started = std::time::Instant::now();

    // The app declares the policy next to each route; `/api/plugins/<app>/…`
    // uses the same table. Unmatched paths are `session` (fail-closed), so an
    // app that wants a public endpoint says so.
    let (route_id, auth) = if api {
        let network = plugins.network_for(name).ok();
        resolve_policy(network.as_ref(), req.method().as_str(), &path)
    } else {
        // Pages are a Desk surface: always a session, always the Desk
        // `web_auth_guard` at mount; the app does not get to make one public.
        (PAGE_ROUTE_ID.to_string(), RouteAuth::Session)
    };
    let mutating = !matches!(
        *req.method(),
        axum::http::Method::GET | axum::http::Method::HEAD | axum::http::Method::OPTIONS
    );
    let forward = Forward {
        plugins,
        name: name.to_string(),
        path,
        route_id,
        user,
        client_identity,
        request_id,
        started,
    };
    match &auth {
        // An explicitly public route owns its own authorization (a webhook
        // signature, for example): there is no ambient credential for CSRF to
        // protect, so the gate is deliberately skipped.
        RouteAuth::None => {}
        RouteAuth::Session => {
            if forward.user.is_none() {
                return StatusCode::UNAUTHORIZED.into_response();
            }
            if mutating {
                // The same prefix also serves public `none` and `capability`
                // routes, so the CSRF gate cannot be a router layer. Hand the
                // mutation to the canonical REST gate once the policy is known.
                return require_csrf_gate(&app.auth, req, move |req| {
                    let forward = forward.clone();
                    async move { forward_to_guest(forward, req).await }
                })
                .await;
            }
        }
        // A provisioned capability token is a non-ambient credential, verified
        // by `capability_ok`; it never rides a browser cookie, so no CSRF.
        RouteAuth::Capability(capability) => {
            if !capability_ok(forward.plugins.as_ref(), name, capability, req.headers()).await {
                return StatusCode::UNAUTHORIZED.into_response();
            }
        }
    }
    forward_to_guest(forward, req).await
}

/// Send the request to the guest and turn its reply (or failure) into a
/// response.
async fn forward_to_guest(forward: Forward, req: Request<Body>) -> Response {
    let Forward {
        plugins,
        name,
        path,
        route_id,
        user,
        client_identity,
        request_id,
        started,
    } = forward;
    // No plugin-specific byte cap: the request is bounded by the host's global
    // body limit (`[server] body_limit_mb`), the same ceiling every other route
    // of this process has. A cap here would silently truncate an app's API.
    let request: PluginRequest =
        match to_wit_request_with_limit(path, req, client_identity, usize::MAX).await {
            Ok(request) => request,
            Err(status) => return status.into_response(),
        };

    let route = route_id;
    let outcome =
        run_plugin(plugins.handle_request_for_route_owned(&name, &route, request, user)).await;

    match outcome {
        Ok(reply) => {
            tracing::debug!(
                app = %name,
                export = "handle-request",
                route = %route,
                request_id = request_id.as_deref().unwrap_or("-"),
                duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
                status = reply.status,
                "app request dispatched"
            );
            plugin_response(reply)
        }
        Err(error) => {
            let response = super::plugin_error::plugin_error_response(&error);
            tracing::warn!(
                app = %name,
                export = "handle-request",
                route = %route,
                request_id = request_id.as_deref().unwrap_or("-"),
                duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
                status = response.status().as_u16(),
                %error,
                "app namespace request failed"
            );
            response
        }
    }
}
