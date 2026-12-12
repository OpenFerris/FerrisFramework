//! Plugin HTTP surface: describe, UI assets/widgets and request forwarding.

use std::sync::Arc;

use axum::{
    body::{Body, to_bytes},
    extract::{Extension, FromRequestParts, Path as AxumPath, Query as AxumQuery, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use ferris_auth::AuthState;
use ferris_auth::User;
use ferris_auth::middleware::OptionalUser;
use ferris_core::ClientIdentity;
use ferris_wasm::{
    PluginStore, Request as PluginRequest, Response as PluginResponse, sanitize_response_headers,
};
use serde::Deserialize;
use tracing::warn;

use super::plugins::{PLUGIN_BODY_LIMIT_BYTES, run_plugin};
use super::process_app::ProcessApps;
use crate::client_identity::PluginClientIdentity;

/// Ambient identity bound to plugin HTTP requests. Resolved from the desk
/// session cookie before the plugin runs; `None` means the
/// caller was anonymous, which the plugin's `session` import reports as a
/// guest rather than a fabricated identity.
#[derive(Clone)]
pub(super) struct PluginUser(pub(super) Option<User>);

/// Resolve the optional session user for plugin routes and stash it in request
/// extensions, without rejecting anonymous callers. Plugins keep working for
/// public endpoints, but `session::current` inside a logged-in request now
/// returns the real user (id/email/roles) instead of always a guest — the id
/// is what the plugin uses to target in-app notifications at the caller.
pub async fn bind_plugin_user(
    State(auth): State<AuthState>,
    request: Request<Body>,
    next: Next,
) -> Result<Response, Response> {
    let (mut parts, body) = request.into_parts();
    let user = OptionalUser::from_request_parts(&mut parts, &auth)
        .await
        .map(|extractor| extractor.0)
        // `OptionalUser::Rejection` is `Infallible`; spelling the arm out keeps
        // the request path free of `expect` (SRV12).
        .unwrap_or_else(|never| match never {});
    parts.extensions.insert(PluginUser(user));
    let request = Request::from_parts(parts, body);
    Ok(next.run(request).await)
}

pub(super) async fn plugin_describe(
    State(plugins): State<Arc<PluginStore>>,
    AxumPath(name): AxumPath<String>,
) -> Result<axum::response::Response, StatusCode> {
    // The wasm call is blocking and its host imports need a tokio context, so
    // park this worker out of the scheduler while it runs. `describe_json_for`
    // projects the typed WIT `descriptor` record onto the stable JSON surface
    // `/plugins/{name}` has served since 1.x, resolving the app by name (SRV17).
    let desc = run_plugin(plugins.describe_json_for(&name)).await;
    match desc {
        Ok(desc) => axum::response::Response::builder()
            .header("content-type", "application/json")
            .body(Body::from(desc))
            .map_err(|error| {
                tracing::error!(%error, "building the plugin describe response failed");
                StatusCode::INTERNAL_SERVER_ERROR
            }),
        Err(_) => Err(StatusCode::NOT_FOUND),
    }
}

/// `GET /plugins/{name}/asset/{*path}` — relay one of the loaded plugin's
/// UI assets (script, stylesheet, image…) from its `ui-asset` export. The
/// content type is guessed from the path extension; unknown extensions fall
/// back to `application/octet-stream`.
pub(super) async fn plugin_ui_asset(
    State(plugins): State<Arc<PluginStore>>,
    Extension(process_apps): Extension<Option<Arc<ProcessApps>>>,
    AxumPath((name, path)): AxumPath<(String, String)>,
    headers: HeaderMap,
    uri: Uri,
) -> Result<axum::response::Response, StatusCode> {
    let content_type = asset_content_type(&path);
    // The `Widget` DocType owns widget source. When the row declares this
    // asset path, the stored script wins over the app's embedded copy, so a
    // widget edited in the Desk is served at its original URL and relative
    // `import`s keep resolving. Only `.js` is looked up: the app's shared
    // runtime and stylesheets still come from `ui-asset`.
    let is_script = std::path::Path::new(&path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("js"));
    if is_script
        && let Some(script) =
            ferris_api::widgets::script_by_path(plugins.pool(), &name, &path).await
    {
        return axum::response::Response::builder()
            .header("content-type", content_type)
            .header("cache-control", "no-store, max-age=0")
            .body(Body::from(script))
            .map_err(|error| {
                tracing::error!(%error, "building the plugin asset response failed");
                StatusCode::INTERNAL_SERVER_ERROR
            });
    }
    // A declared asset is a file shipped in the app's `assets/` directory. Serve
    // it without waking the guest: a metadata-only app has no live instance, but
    // its CSS/JS/images still belong to the Desk. Only a dynamic asset (no file
    // on disk) falls through to `ui-asset`, which requires an execution app.
    if let Some(world) = plugins.world_of(&name)
        && let Some(bytes) = static_asset(&world, &path)
    {
        return Ok(asset_response(
            bytes,
            content_type,
            &path,
            uri.query(),
            headers.get(header::IF_NONE_MATCH),
        ));
    }
    // The worker owns the app's `ui-asset` export once the host releases its
    // metadata instance. Serve it through the same queue as requests.
    if let Some(process) = process_apps.as_ref().and_then(|apps| apps.get(&name)) {
        return match process.caller.ui_asset(&path).await {
            Ok(bytes) => Ok(asset_response(
                bytes,
                content_type,
                &path,
                uri.query(),
                headers.get(header::IF_NONE_MATCH),
            )),
            Err(_) => Err(StatusCode::NOT_FOUND),
        };
    }
    let asset_path = path.clone();
    let bytes = run_plugin(plugins.ui_asset(&name, &asset_path)).await;
    match bytes {
        Ok(bytes) => Ok(asset_response(
            bytes,
            content_type,
            &path,
            uri.query(),
            headers.get(header::IF_NONE_MATCH),
        )),
        Err(_) => Err(StatusCode::NOT_FOUND),
    }
}

/// Cache policy for an asset whose URL carries a content hash.
///
/// The app owns its build (Vite, esbuild, a hand-written bundle): the server
/// does not compile `.ts`/`.scss` or invent a manifest. It does guarantee the
/// browser can cache what the app shipped: a hashed name/`?v=` is immutable for
/// a year, and an unhashed request revalidates every five minutes with the
/// weak `ETag` below. The manifest in `plugin.toml` carries no per-asset hashes
/// today, so the hash is computed from the bytes the guest returns.
const ASSET_CACHE_IMMUTABLE: &str = "public, max-age=31536000, immutable";
const ASSET_CACHE_REVALIDATE: &str = "public, max-age=300, must-revalidate";

/// Build the `200`/`304` response for one app asset.
///
/// The `ETag` is a weak digest of the uncompressed bytes: the server may gzip
/// or brotli the body, so a strong validator would be a lie. `If-None-Match`
/// still lets a revalidation answer `304` without a body.
///
/// The asset is **moved** into the response body: the digest is computed from
/// the borrow first, so a `100 KiB`–`2 MiB` bundle is not copied a second time
/// per `GET`.
fn asset_response(
    bytes: Vec<u8>,
    content_type: &'static str,
    path: &str,
    query: Option<&str>,
    if_none_match: Option<&HeaderValue>,
) -> axum::response::Response {
    let etag = asset_etag(&bytes);
    let cache = asset_cache_control(path, query);
    let not_modified = if_none_match.is_some_and(|value| etag_matches(value, &etag));
    let mut builder = axum::response::Response::builder()
        .header(header::CONTENT_TYPE, content_type)
        .header(header::ETAG, &etag)
        .header(header::CACHE_CONTROL, cache);
    if not_modified {
        builder = builder.status(StatusCode::NOT_MODIFIED);
        return builder.body(Body::empty()).unwrap_or_else(|error| {
            tracing::error!(%error, "building the 304 asset response failed");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        });
    }
    builder.body(Body::from(bytes)).unwrap_or_else(|error| {
        tracing::error!(%error, "building the plugin asset response failed");
        StatusCode::INTERNAL_SERVER_ERROR.into_response()
    })
}

/// Weak `ETag` over the asset bytes.
fn asset_etag(bytes: &[u8]) -> String {
    format!("W/\"{}\"", ferris_core::crypto::sha256_hex(bytes))
}

/// Immutable only when the URL names the content; otherwise a short,
/// revalidating cache.
fn asset_cache_control(path: &str, query: Option<&str>) -> &'static str {
    if has_content_hash(path, query) {
        ASSET_CACHE_IMMUTABLE
    } else {
        ASSET_CACHE_REVALIDATE
    }
}

/// Whether the path or query carries something that looks like a content hash:
/// `app.3f2a1b9c.js`, `app-3f2a1b9c.js` or `?v=3f2a1b9c`.
fn has_content_hash(path: &str, query: Option<&str>) -> bool {
    let in_query = query.is_some_and(|query| {
        query.split('&').any(|pair| {
            let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
            matches!(key, "v" | "hash" | "version" | "digest") && looks_like_hash(value)
        })
    });
    if in_query {
        return true;
    }
    path.rsplit('/').next().is_some_and(|file| {
        let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
        stem.split(['.', '-', '_']).any(looks_like_hash)
    })
}

/// A Vite/rollup-style digest: 8–64 hex characters.
///
/// A short all-digit token (`20260101`) is a date, not a digest, so a short
/// name also needs at least one `a`–`f`; long tokens are accepted as-is.
fn looks_like_hash(value: &str) -> bool {
    (8..=64).contains(&value.len())
        && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        && (value.len() >= 16 || value.bytes().any(|byte| byte.is_ascii_alphabetic()))
}

/// `If-None-Match` comparison with weak semantics (the server's `ETag` is weak).
fn etag_matches(header: &HeaderValue, etag: &str) -> bool {
    let Ok(raw) = header.to_str() else {
        return false;
    };
    let ours = etag.strip_prefix("W/").unwrap_or(etag);
    raw.split(',').map(str::trim).any(|candidate| {
        candidate == "*" || candidate.strip_prefix("W/").unwrap_or(candidate) == ours
    })
}

/// Query string of [`plugin_ui_widget`]: `params` carries the instance's
/// (name, value) pairs as a JSON array of pairs, URL-encoded — the same
/// values the mounted element receives in `data-params`.
#[derive(Debug, Default, Deserialize)]
pub(super) struct WidgetSsrQuery {
    #[serde(default)]
    params: Option<String>,
}

/// `GET /plugins/{name}/widget/{widget}?params=…` — SSR markup for one widget
/// *definition* rendered with an instance's parameters, via the plugin's
/// `ui-widget` export. The Desk prints it before the widget's custom element
/// hydrates.
pub(super) async fn plugin_ui_widget(
    State(plugins): State<Arc<PluginStore>>,
    Extension(process_apps): Extension<Option<Arc<ProcessApps>>>,
    AxumPath((name, widget)): AxumPath<(String, String)>,
    Extension(PluginUser(user)): Extension<PluginUser>,
    AxumQuery(query): AxumQuery<WidgetSsrQuery>,
) -> Result<axum::response::Response, StatusCode> {
    let params: Vec<(String, String)> = query
        .params
        .as_deref()
        .filter(|raw| !raw.is_empty())
        .map(serde_json::from_str)
        .transpose()
        .map_err(|_| StatusCode::BAD_REQUEST)?
        .unwrap_or_default();
    // Bind the ambient session so SSR that reads documents is authorized as
    // the real caller — the same identity the live widget will read as.
    let html = if let Some(process) = process_apps.as_ref().and_then(|apps| apps.get(&name)) {
        let user = user.as_ref().map(|user| ferris_wasm::UserContext {
            name: user.id.clone(),
            email: user.email.clone(),
            roles: user.roles.clone(),
        });
        process.caller.ui_widget(&widget, &params, user).await
    } else {
        run_plugin(plugins.ui_widget_as(&name, &widget, &params, user)).await
    };
    match html {
        Ok(html) => axum::response::Response::builder()
            .header("content-type", "text/html; charset=utf-8")
            .body(Body::from(html))
            .map_err(|error| {
                tracing::error!(%error, "building the plugin widget response failed");
                StatusCode::INTERNAL_SERVER_ERROR
            }),
        Err(_) => Err(StatusCode::NOT_FOUND),
    }
}

/// Read one static asset under `world/assets/`.
///
/// The path is guest-controlled, so absolute components, `..` and any symlink
/// that escapes the asset root are refused before the host reads a byte.
fn static_asset(world: &std::path::Path, path: &str) -> Option<Vec<u8>> {
    use std::path::Component;
    let relative = std::path::Path::new(path);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_) | Component::CurDir))
    {
        return None;
    }
    let root = world.join("assets").canonicalize().ok()?;
    let file = root.join(relative).canonicalize().ok()?;
    if !file.starts_with(&root) || !file.is_file() {
        return None;
    }
    std::fs::read(file).ok()
}

/// Map an asset path extension to a content type for `plugin_ui_asset`.
fn asset_content_type(path: &str) -> &'static str {
    match path
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase()
        .as_str()
    {
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "html" | "htm" => "text/html; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// Forward an arbitrary `<app>/<rest>` request to the guest (dev only).
///
/// The production ingress is the declared-route router (per-route auth) and
/// `/api/plugins` (declared policy); `build_router` mounts this catch-all only
/// when `[server] dev` is on because it forwards every path under the fixed
/// `plugins` route id with an optional caller.
pub(super) async fn plugin_handle_request(
    State(plugins): State<Arc<PluginStore>>,
    AxumPath((name, rest)): AxumPath<(String, String)>,
    req: Request<Body>,
) -> Result<axum::response::Response, StatusCode> {
    // Ambient session user resolved by `bind_plugin_user` (`None` when the
    // caller is anonymous). Forwarded so `session::current` inside the guest
    // reports the real id — the value the plugin uses to target notifications.
    let user = req
        .extensions()
        .get::<PluginUser>()
        .and_then(|pu| pu.0.clone());
    // Verified mTLS certificate facts for this connection, stashed by
    // `bind_client_identity` (`None` for plain HTTP or an anonymous client).
    let client_identity = req
        .extensions()
        .get::<PluginClientIdentity>()
        .and_then(|pi| pi.0.clone());

    let path = if rest.is_empty() {
        "/".to_string()
    } else {
        format!("/{rest}")
    };
    let request_id = crate::request_context::request_id(req.headers());
    let started = std::time::Instant::now();
    let request = to_wit_request(path, req, client_identity).await?;

    let outcome = run_plugin(plugins.handle_request_as_owned(&name, request, user)).await;

    match outcome {
        Ok(reply) => {
            tracing::debug!(
                app = %name,
                export = "handle-request",
                request_id = request_id.as_deref().unwrap_or("-"),
                duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
                status = reply.status,
                "plugin request dispatched"
            );
            Ok(plugin_response(reply))
        }
        Err(e) => {
            // The typed status the guest chose, the host's "cannot serve this
            // route" guards, and the small JSON body all live in `plugin_error`
            // so the three dispatch paths cannot drift.
            let response = super::plugin_error::plugin_error_response(&e);
            warn!(
                app = %name,
                export = "handle-request",
                request_id = request_id.as_deref().unwrap_or("-"),
                duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
                status = response.status().as_u16(),
                error = %e,
                "plugin request failed"
            );
            Ok(response)
        }
    }
}

/// Build the host response from the plugin's typed `http.response`: status
/// and body verbatim, headers after [`sanitize_response_headers`] (hop-by-hop
/// and framework-owned pairs dropped), defaulting to the 1.0
/// `text/plain; charset=utf-8` when the plugin set no `content-type`.
pub(super) fn plugin_response(resp: PluginResponse) -> axum::response::Response {
    let headers = sanitize_response_headers(&resp.headers);
    let status = StatusCode::from_u16(resp.status).unwrap_or_else(|_| {
        warn!(
            status = resp.status,
            "plugin returned an invalid status; answering 500"
        );
        StatusCode::INTERNAL_SERVER_ERROR
    });
    let mut builder = axum::response::Response::builder().status(status);
    if !headers
        .iter()
        .any(|(name, _)| *name == header::CONTENT_TYPE)
    {
        builder = builder.header(header::CONTENT_TYPE, "text/plain; charset=utf-8");
    }
    // The pairs are already validated `HeaderName`/`HeaderValue`s, so the
    // builder does not parse (or copy) them a second time.
    for (name, value) in headers {
        builder = builder.header(name, value);
    }
    match builder.body(Body::from(resp.body)) {
        Ok(response) => response,
        Err(error) => {
            // `sanitize_response_headers` validates every pair, so this is
            // defence in depth: a rejected header must not panic the worker
            // (SRV12).
            warn!(%error, "plugin response headers were rejected; answering 500");
            let mut response =
                axum::response::Response::new(Body::from("invalid plugin response headers"));
            *response.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
            response
        }
    }
}

/// Project an axum request into the typed `Request` the guest sees:
/// method and path verbatim, the query string **without** the leading `?`
/// (absent → empty), header values as lossy UTF-8 (a `string` field cannot
/// carry raw header bytes), the body as **raw bytes** — no UTF-8
/// round-trip, so uploads arrive intact — and the verified client-certificate
/// identity, when the caller presented one.
pub(super) async fn to_wit_request(
    path: String,
    req: Request<Body>,
    client_identity: Option<ClientIdentity>,
) -> Result<PluginRequest, StatusCode> {
    to_wit_request_with_limit(path, req, client_identity, PLUGIN_BODY_LIMIT_BYTES).await
}

/// [`to_wit_request`] with the route's own body cap.
///
/// A declared route may ask for a smaller limit than the host-wide plugin cap
/// (`types.route.body-limit`); the caller has already clamped it, so this is the
/// value `to_bytes` enforces. An oversized body is `413` before the guest sees
/// any of it.
pub(super) async fn to_wit_request_with_limit(
    path: String,
    req: Request<Body>,
    client_identity: Option<ClientIdentity>,
    limit: usize,
) -> Result<PluginRequest, StatusCode> {
    let method = req.method().as_str().to_owned();
    let query = req.uri().query().unwrap_or_default().to_owned();
    let headers = req
        .headers()
        .iter()
        .map(|(name, value)| {
            (
                name.as_str().to_owned(),
                String::from_utf8_lossy(value.as_bytes()).into_owned(),
            )
        })
        .collect();
    let body = to_bytes(req.into_body(), limit)
        .await
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    Ok(PluginRequest {
        method,
        path,
        query,
        headers,
        body: body.to_vec(),
        client_identity: client_identity.map(ferris_wasm::wit_client_identity),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferris_wasm::{PluginStore, SharedRuntime};

    fn request_etag(response: &axum::response::Response) -> String {
        response
            .headers()
            .get(header::ETAG)
            .and_then(|value| value.to_str().ok())
            .expect("every asset response carries an ETag")
            .to_string()
    }

    /// A plugin response keeps duplicate headers (the builder appends, it does
    /// not replace) and gets the documented text/plain default only when the
    /// guest named no `content-type`.
    #[test]
    fn a_plugin_response_keeps_duplicates_and_defaults_the_content_type() {
        let response = plugin_response(PluginResponse {
            status: 201,
            headers: vec![
                ("X-Multi".to_string(), "one".to_string()),
                ("x-multi".to_string(), "two".to_string()),
            ],
            body: b"ok".to_vec(),
        });
        assert_eq!(response.status(), StatusCode::CREATED);
        let values = response
            .headers()
            .get_all("x-multi")
            .iter()
            .map(|value| value.to_str().expect("ASCII test value"))
            .collect::<Vec<_>>();
        assert_eq!(values, vec!["one", "two"]);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/plain; charset=utf-8"
        );

        let typed = plugin_response(PluginResponse {
            status: 200,
            headers: vec![("Content-Type".to_string(), "application/json".to_string())],
            body: Vec::new(),
        });
        assert_eq!(
            typed.headers().get_all(header::CONTENT_TYPE).iter().count(),
            1,
            "the default is not appended beside the guest's content-type"
        );
        assert_eq!(
            typed.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/json"
        );
    }

    /// An unhashed URL revalidates; a hashed one is immutable. Both carry a
    /// stable weak ETag computed from the bytes.
    #[test]
    fn assets_carry_a_stable_etag_and_a_cache_policy() {
        let plain = asset_response(
            b"console.log(1)".to_vec(),
            "application/javascript; charset=utf-8",
            "ui/app.js",
            None,
            None,
        );
        assert_eq!(plain.status(), StatusCode::OK);
        assert_eq!(
            plain.headers().get(header::CACHE_CONTROL).unwrap(),
            ASSET_CACHE_REVALIDATE
        );
        assert!(request_etag(&plain).starts_with("W/\""));

        let hashed = asset_response(
            b"console.log(1)".to_vec(),
            "application/javascript; charset=utf-8",
            "ui/app.3f2a1b9c.js",
            None,
            None,
        );
        assert_eq!(
            hashed.headers().get(header::CACHE_CONTROL).unwrap(),
            ASSET_CACHE_IMMUTABLE
        );
        assert_eq!(
            request_etag(&plain),
            request_etag(&hashed),
            "the ETag is a digest of the bytes, not of the URL"
        );

        let query = asset_response(
            b"body{}".to_vec(),
            "text/css; charset=utf-8",
            "ui/app.css",
            Some("v=3f2a1b9c"),
            None,
        );
        assert_eq!(
            query.headers().get(header::CACHE_CONTROL).unwrap(),
            ASSET_CACHE_IMMUTABLE
        );
    }

    /// A `200` moves the asset into the body unchanged: the `ETag` is computed
    /// from the borrow, the bytes are not copied again.
    #[tokio::test]
    async fn a_200_moves_the_asset_bytes_into_the_body() {
        let bytes = b"console.log(1)".to_vec();
        let response = asset_response(
            bytes.clone(),
            "application/javascript; charset=utf-8",
            "ui/app.js",
            None,
            None,
        );
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("the asset body is readable");
        assert_eq!(&body[..], bytes.as_slice());
    }

    #[tokio::test]
    async fn a_matching_if_none_match_is_304_without_a_body() {
        let first = asset_response(
            b"body".to_vec(),
            "application/javascript; charset=utf-8",
            "ui/app.js",
            None,
            None,
        );
        let etag = HeaderValue::from_str(&request_etag(&first)).unwrap();
        let cached = asset_response(
            b"body".to_vec(),
            "application/javascript; charset=utf-8",
            "ui/app.js",
            None,
            Some(&etag),
        );
        assert_eq!(cached.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(request_etag(&cached), request_etag(&first));
        let body = axum::body::to_bytes(cached.into_body(), usize::MAX)
            .await
            .expect("the 304 body is readable");
        assert!(body.is_empty(), "a 304 carries no body");
    }

    #[test]
    fn only_lookalike_digests_trigger_the_immutable_policy() {
        assert!(has_content_hash("ui/app.3f2a1b9c.js", None));
        assert!(has_content_hash("ui/app.css", Some("hash=deadbeef")));
        assert!(!has_content_hash("ui/app.js", Some("v=1")));
        assert!(!has_content_hash("ui/app.js", None));
        assert!(!has_content_hash("ui/index-20260101.js", None));
    }

    #[test]
    fn static_assets_are_confined_to_the_assets_directory() {
        let world = std::env::temp_dir().join(format!("ferris-assets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&world);
        std::fs::create_dir_all(world.join("assets/ui")).expect("assets dir");
        std::fs::write(world.join("assets/ui/app.js"), b"console.log(1)").expect("asset");
        assert_eq!(
            static_asset(&world, "ui/app.js").as_deref(),
            Some(&b"console.log(1)"[..])
        );
        assert!(static_asset(&world, "../secret").is_none());
        assert!(static_asset(&world, "/etc/passwd").is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hostname", world.join("assets/leak"))
                .expect("symlink");
            assert!(
                static_asset(&world, "leak").is_none(),
                "a symlink out of assets/ is refused"
            );
        }
        let _ = std::fs::remove_dir_all(&world);
    }

    /// An app that is not loaded is a `404`, never an empty `200`.
    #[tokio::test]
    async fn an_unknown_app_asset_is_404() {
        let store = Arc::new(PluginStore::new(
            Arc::new(SharedRuntime::default()),
            ferris_db::memory_db().await.expect("memory db"),
        ));
        let outcome = plugin_ui_asset(
            State(store),
            Extension(None),
            AxumPath(("missing".to_string(), "ui/app.js".to_string())),
            HeaderMap::new(),
            Uri::from_static("/plugins/missing/asset/ui/app.js"),
        )
        .await;
        assert_eq!(
            outcome.expect_err("no app is loaded"),
            StatusCode::NOT_FOUND
        );
    }
}
