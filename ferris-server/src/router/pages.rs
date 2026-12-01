//! Public CMS pages/forms stored in the database and the Solid Desk terminal.
//!
//! A direct load of a stored `Web Page`/`Web Form` is served here as the raw
//! `html` document the administrator authored with `ferris-website`; every
//! other browser path is answered with the built SPA's `index.html`, which is
//! what lets the client router resolve the route. API paths never reach this
//! catch-all and keep their JSON 404.
//!
//! A `Web Form` is not rendered from metadata. The `GET` is the stored page;
//! the `POST` is a minimal JSON/form endpoint that creates one document and
//! answers `{ "ok": true, "name": … }`. The page's own JavaScript decides what
//! to show.
//!
//! There are two route sources with very different lifetimes:
//!
//! * the **live registry** (`ferris_core::ui_extensions`) a plugin populates in
//!   `describe()`, which a dev hot-reload can change without a restart — it is
//!   re-read on every request and never cached;
//! * the **stored** `Web Page` / `Web Form` / `Dashboard` documents an
//!   administrator edits in the Desk. They have no boot-time registration, so
//!   before this module the only way to reach one was client-side navigation:
//!   a direct load of its route fell into `not_found_fallback` (FRA-09/FRA-18).
//!
//! The guard below resolves both and keeps the failure semantics intact: a
//! path nothing claims still takes the exact `not_found_fallback` it would have
//! taken without the splat route (JSON for API-shaped callers, the small HTML
//! page for browsers). A published page is server-rendered HTML with its stored
//! content sanitised; a draft is a 404, never a preview.
//!
//! # Public form abuse controls
//!
//! A submission is limited twice: by the TCP peer (before the body is read) and
//! by the caller identity (the session user). Forwarding headers are **not**
//! trusted — they are caller-controlled — so a deployment behind a reverse
//! proxy sees the proxy's address in the IP bucket and every client shares it.
//! The identity bucket still separates accounts; an operator that needs a real
//! per-client IP must terminate the proxy in a layer that provides
//! `ConnectInfo` with the client address (or add a trusted-proxy extractor
//! here).
//!
//! # Trust boundary of the raw page
//!
//! `html`, `css` and `javascript` are authored by a `System Manager`; they are
//! the site's code, not caller data, and they are served **unsanitised**. The
//! CSP is the control: [`apply_security_headers`](super::security) mints one
//! nonce per response and this module stamps every `<script>` with it. Inline
//! event handlers (`onclick=…`) and a script served without the nonce stay
//! blocked by design; site code belongs in `<script>` or in the `javascript`
//! field.

use std::collections::HashMap;
use std::net::SocketAddr;

use axum::Json;
use axum::body::to_bytes;
use axum::extract::{ConnectInfo, Form, FromRequest, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use ferris_api::types::ApiError;
use ferris_auth::RateLimiter;
use ferris_core::{AuthError, Error, ValidationError, Value};
use ferris_website::website::{
    PublicRoute, SiteSettings, WebPage, normalize_route, published_routes, resolve_public_route,
    site_settings,
};
use tracing::warn;

use super::fallback::not_found_fallback;
use super::security::CspNonce;
use super::state::AppState;

/// Submissions allowed per caller and form inside the limiter window.
const FORM_SUBMISSIONS: u32 = 10;
/// Rate-limit window for public form submissions, in seconds.
const FORM_WINDOW_SECONDS: u64 = 120;

/// One limiter for every public form: keyed per form and caller, so a flood on
/// `/contact` cannot exhaust `/apply`.
static FORM_LIMITER: std::sync::LazyLock<RateLimiter> =
    std::sync::LazyLock::new(|| RateLimiter::new(FORM_SUBMISSIONS, FORM_WINDOW_SECONDS));

/// The guard the CMS surface mounts: a stored public page or form first, then
/// the SPA terminal (`cms_page`). A path nothing claims still ends in the same
/// terminal, so an API 404 stays JSON and a browser gets the Desk shell.
pub(super) async fn public_page_guard(
    State(state): State<std::sync::Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path().to_owned();
    let nonce = csp_nonce(&request);
    if could_be_stored_route(&path) {
        match resolve_public_route(&state.api.pool, &path).await {
            Ok(PublicRoute::Page(page)) => {
                return match *request.method() {
                    Method::GET | Method::HEAD => page_response(&state, &page, &nonce).await,
                    _ => method_not_allowed(),
                };
            }
            Ok(PublicRoute::Form(form)) => {
                return match *request.method() {
                    // The stored document is the page. A form is not generated.
                    Method::GET | Method::HEAD => {
                        html_response(StatusCode::OK, form.render_raw(&nonce))
                    }
                    // The POST is the minimal submission handler mounted by
                    // `build.rs`; the guard only resolved the route.
                    Method::POST => next.run(request).await,
                    _ => method_not_allowed(),
                };
            }
            // A Desk dashboard document: the SPA resolves it client-side.
            Ok(PublicRoute::Dashboard) => return next.run(request).await,
            // A storage failure is a 404 for this request, never a 200 with an
            // empty page.
            Err(error) => {
                warn!(%error, route = %path, "public site lookup failed; answering 404");
            }
            Ok(PublicRoute::NotFound) => {}
        }
    }
    next.run(request).await
}

/// Whether a path could name a stored public route at all.
///
/// The Desk's reserved prefixes are never CMS routes (the same rule the
/// registry applies to plugin dashboards, reused here) and a path whose last
/// segment has a file extension is an asset. Answering those without a database
/// round-trip is what keeps a scanner's 404s from turning into three engine
/// queries each.
fn could_be_stored_route(path: &str) -> bool {
    ferris_core::ui_extensions::dashboard_route_problem(path).is_none()
        && !path
            .rsplit('/')
            .next()
            .is_some_and(|last| last.contains('.'))
}

/// The one answer a stored route gives to a method it does not implement.
fn method_not_allowed() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        [(header::ALLOW, "GET, HEAD, POST")],
        "Method Not Allowed",
    )
        .into_response()
}

/// The CSP nonce minted for this response by the security layer.
///
/// A request that never reached that layer (a direct handler unit test) has no
/// nonce; raw pages are then served without one and the CSP blocks their
/// scripts, which is the safe failure.
fn csp_nonce(request: &Request) -> String {
    request
        .extensions()
        .get::<CspNonce>()
        .map(|nonce| nonce.0.to_string())
        .unwrap_or_default()
}

/// The stored page as a complete HTML document with the site chrome.
async fn page_response(state: &AppState, page: &WebPage, nonce: &str) -> Response {
    let settings = site_settings_or_default(&state.api.pool).await;
    let rendered =
        ferris_website::website::WebsiteRouter::new().render_page_with(page, &settings, nonce);
    html_response(StatusCode::OK, rendered.html)
}

/// The terminal of the browser catch-all.
///
/// [`public_page_guard`] already answered every stored `Web Page`/`Web Form`.
/// What is left is a Desk route (or an unknown path): with the `web` role and a
/// bundle on disk, the SPA's `index.html` is the answer and its client router
/// resolves the route. Without a bundle — a `cms`-only build, or a deployment
/// that did not build the Desk — the ordinary 404 stands, through
/// [`not_found_fallback`] so an API-shaped caller still gets JSON.
#[cfg(feature = "cms")]
pub(super) async fn cms_page(State(state): State<AppState>, request: Request) -> Response {
    #[cfg(feature = "web")]
    if let Some(desk) = &state.desk {
        return desk.serve(request).await;
    }
    let _ = &state;
    not_found_fallback(request).await
}

/// Upper bound on a public-form body. A form submission is a small JSON object;
/// the global request limit still applies, and this keeps one endpoint from
/// buffering a large payload before parsing it.
const MAX_SUBMISSION_BYTES: usize = 256 * 1024;

/// The POST handler for a published `Web Form`.
///
/// Gate order matters: route (404), rate limit (429), body (400), CSRF (403),
/// authorization (401), then the engine's validation/write. The answer is JSON
/// in every case; the raw page decides what to display.
// The submission handler is a long, ordered gate; splitting it would hide the
// order the security decisions are applied in.
#[allow(clippy::too_many_lines, clippy::large_futures)]
pub(super) async fn website_form_submit(
    State(state): State<AppState>,
    request: Request,
) -> Response {
    let path = normalize_route(request.uri().path());
    let Ok(PublicRoute::Form(form)) = resolve_public_route(&state.api.pool, &path).await else {
        return not_found_fallback(request).await;
    };
    // Resolve the caller and the session's CSRF proof before the request is
    // consumed by the body parser.
    let session_csrf = ferris_auth::login::csrf_from_extensions(request.extensions()).await;
    let user = ferris_auth::middleware::resolve_principal(
        request.headers(),
        request.extensions(),
        &state.auth,
    )
    .await;
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0);
    let headers = request.headers().clone();
    // Two buckets: the TCP peer (cheap flood guard) and the session account.
    // Neither can multiply the budget by rotating a forwarding header.
    let ip_key = format!("website-form:{path}:ip:{}", caller_key(peer));
    if FORM_LIMITER.is_blocked(&ip_key) {
        return rate_limited();
    }
    let identity_key = user
        .as_ref()
        .map(|user| format!("website-form:{path}:user:{}", user.id));
    if let Some(key) = &identity_key
        && FORM_LIMITER.is_blocked(key)
    {
        return rate_limited();
    }
    let (submission, field_csrf) = match parse_submission(&state, request).await {
        Ok(parsed) => parsed,
        Err(error) => {
            FORM_LIMITER.record_failure(&ip_key);
            return ferris_api::router::error_response(error);
        }
    };
    if !csrf_ok(
        &state,
        &headers,
        session_csrf.as_deref(),
        field_csrf.as_deref(),
    ) {
        FORM_LIMITER.record_failure(&ip_key);
        if let Some(key) = &identity_key {
            FORM_LIMITER.record_failure(key);
        }
        return ferris_api::router::error_response(Error::Authz(
            ferris_core::AuthzError::PermissionDenied {
                action: "submit".to_string(),
                resource: form.name.clone(),
            },
        ));
    }
    if !form.can_submit(user.as_ref()) {
        FORM_LIMITER.record_failure(&ip_key);
        if let Some(key) = &identity_key {
            FORM_LIMITER.record_failure(key);
        }
        return ferris_api::router::error_response(Error::Auth(AuthError::InvalidCredentials));
    }
    match form
        .submit(&state.api.pool, user.as_ref(), &submission)
        .await
    {
        Ok(document) => {
            FORM_LIMITER.record_success(&ip_key);
            if let Some(key) = &identity_key {
                FORM_LIMITER.record_success(key);
            }
            let name = document.get("name").cloned().unwrap_or(Value::Null);
            let mut payload = ferris_core::Map::new();
            payload.insert("ok".to_string(), Value::Bool(true));
            payload.insert("name".to_string(), name);
            Json(Value::Object(payload)).into_response()
        }
        Err(error) => {
            FORM_LIMITER.record_failure(&ip_key);
            if let Some(key) = &identity_key {
                FORM_LIMITER.record_failure(key);
            }
            if matches!(
                &error,
                Error::Document(ferris_core::DocumentError::NotFound { .. })
            ) {
                warn!(%error, route = %path, "public form target no longer exists");
            }
            ferris_api::router::error_response(error)
        }
    }
}

/// Parse a submission body: JSON (`application/json`, including `+json`) or
/// form-urlencoded. A form body's `_csrf` is returned separately and is not
/// part of the document, exactly like the `_website` honeypot used to be.
#[allow(clippy::result_large_err)] // `Error` is the crate-wide type; boxing it would leak into every caller.
async fn parse_submission(
    state: &AppState,
    request: Request,
) -> Result<(Value, Option<String>), Error> {
    let content_type = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if content_type.contains("json") {
        let bytes = to_bytes(request.into_body(), MAX_SUBMISSION_BYTES)
            .await
            .map_err(|_| {
                Error::Validation(ValidationError::Invalid(
                    "the submission body could not be read".to_string(),
                ))
            })?;
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| {
            Error::Validation(ValidationError::Invalid(
                "the submission body is not valid JSON".to_string(),
            ))
        })?;
        return Ok((value, None));
    }
    if !content_type.is_empty() && !content_type.contains("application/x-www-form-urlencoded") {
        return Err(Error::Validation(ValidationError::Invalid(
            "the submission must be JSON or form-urlencoded".to_string(),
        )));
    }
    let Ok(Form(fields)) = Form::<HashMap<String, String>>::from_request(request, state).await
    else {
        return Err(Error::Validation(ValidationError::Invalid(
            "the form data could not be read".to_string(),
        )));
    };
    let csrf = fields.get("_csrf").cloned();
    let mut object = ferris_core::Map::new();
    for (key, value) in fields {
        if key == "_csrf" {
            continue;
        }
        object.insert(key, Value::String(value));
    }
    Ok((Value::Object(object), csrf))
}

/// One JSON error for a rate-limited submission.
fn rate_limited() -> Response {
    (
        StatusCode::TOO_MANY_REQUESTS,
        Json(ApiError::new(
            "too_many_requests",
            "too many submissions; try again later",
        )),
    )
        .into_response()
}

/// The install-wide site chrome, or its defaults when the Single cannot be
/// read. A settings failure must not turn a public page into a 500.
async fn site_settings_or_default(pool: &ferris_db::Db) -> SiteSettings {
    match site_settings(pool).await {
        Ok(settings) => settings,
        Err(error) => {
            warn!(%error, "Website Settings could not be read; using defaults");
            SiteSettings::default()
        }
    }
}

/// `GET /robots.txt`, built from `Website Settings`.
///
/// A stored `robots.txt` wins verbatim (the operator owns the file); without
/// one the response disallows the API/Desk and advertises the sitemap. Turning
/// `enable_google_indexing` off short-circuits to a full disallow, which is the
/// only interpretation that honours the flag.
pub(super) async fn robots_txt(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let settings = site_settings_or_default(&state.api.pool).await;
    let base = public_base_url(&state, &headers);
    let body = match robots_body(&settings) {
        RobotsBody::Custom(text) => text,
        RobotsBody::DisallowAll => "User-agent: *\nDisallow: /\n".to_string(),
        RobotsBody::Default => format!(
            "User-agent: *\nDisallow: /api/\nDisallow: /desk/\nSitemap: {base}/sitemap.xml\n"
        ),
    };
    text_response(StatusCode::OK, "text/plain; charset=utf-8", body)
}

/// `GET /sitemap.xml` over the published `Web Page`/`Web Form` routes.
///
/// The base URL is the configured `[server] external_url` when present,
/// otherwise the request `Host` over `http`. A reverse proxy that terminates
/// TLS and does not set `external_url` therefore advertises `http://` URLs; the
/// forwarded scheme is not trusted (it is caller-controlled unless the proxy is
/// listed in `trusted_proxies`).
pub(super) async fn sitemap_xml(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let routes = published_routes(&state.api.pool)
        .await
        .unwrap_or_else(|error| {
            warn!(%error, "sitemap routes could not be read");
            Vec::new()
        });
    let base = public_base_url(&state, &headers);
    text_response(
        StatusCode::OK,
        "application/xml; charset=utf-8",
        sitemap_body(&routes, &base),
    )
}

enum RobotsBody {
    Custom(String),
    DisallowAll,
    Default,
}

fn robots_body(settings: &SiteSettings) -> RobotsBody {
    if !settings.enable_google_indexing {
        return RobotsBody::DisallowAll;
    }
    if !settings.robots_txt.trim().is_empty() {
        let mut text = settings.robots_txt.trim_end().to_string();
        text.push('\n');
        return RobotsBody::Custom(text);
    }
    RobotsBody::Default
}

/// The base URL a sitemap entry is absolute against.
fn public_base_url(state: &AppState, headers: &HeaderMap) -> String {
    if let Some(origin) = state
        .api_log_base_origin
        .as_deref()
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
    {
        return origin.trim_end_matches('/').to_string();
    }
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|host| !host.is_empty() && !host.chars().any(char::is_control))
        .unwrap_or("localhost");
    format!("http://{host}")
}

/// The `sitemap.xml` document for `routes`.
fn sitemap_body(routes: &[String], base_url: &str) -> String {
    let base = base_url.trim_end_matches('/');
    let mut xml = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n");
    for route in routes {
        xml.push_str("  <url><loc>");
        xml.push_str(&escape_xml(&format!("{base}{route}")));
        xml.push_str("</loc></url>\n");
    }
    xml.push_str("</urlset>\n");
    xml
}

fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// A complete text response with an explicit media type.
fn text_response(status: StatusCode, content_type: &'static str, body: String) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "public, max-age=300"),
        ],
        body,
    )
        .into_response()
}

/// Whether the submission carries a valid anti-CSRF proof.
///
/// A caller with a session cookie must present that session's token, in the
/// `X-CSRF-Token` header or the hidden `_csrf` field. A guest has no ambient
/// credential to ride, so there is nothing a forged cross-site request could
/// gain — but the browser `Origin` is still compared with `Host` when present,
/// which is the cheap check that catches a cross-origin form post.
fn csrf_ok(
    state: &AppState,
    headers: &HeaderMap,
    session_csrf: Option<&str>,
    field_token: Option<&str>,
) -> bool {
    let has_session = cookie_value(headers, &state.auth.config.cookie_name).is_some();
    if !has_session {
        return origin_matches(headers);
    }
    let token = headers
        .get(ferris_auth::CSRF_HEADER.as_str())
        .and_then(|value| value.to_str().ok())
        .or(field_token);
    let (Some(stored), Some(token)) = (session_csrf, token) else {
        return false;
    };
    ferris_auth::crypto::constant_time_eq(stored.as_bytes(), token.as_bytes())
}

/// A named cookie from the raw `Cookie` header.
fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    raw.split(';')
        .filter_map(|pair| pair.split_once('='))
        .find(|(key, _)| key.trim() == name)
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Whether a browser `Origin` matches the request `Host`.
fn origin_matches(headers: &HeaderMap) -> bool {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    let Some(origin) = origin else {
        return true;
    };
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    origin
        .split("://")
        .nth(1)
        .and_then(|authority| authority.split('/').next())
        == Some(host)
}

/// The rate-limit identity of a caller: the TCP peer when the listener provides
/// one, otherwise a shared `unknown` bucket. Forwarding headers are deliberately
/// not consulted — they are caller-controlled and would make the limit
/// bypassable by rotating a header.
fn caller_key(peer: Option<SocketAddr>) -> String {
    peer.map_or_else(|| "unknown".to_string(), |addr| addr.ip().to_string())
}

/// A complete HTML response. Public pages are never cached at this layer: a
/// publish/unpublish edit must be visible on the next load, not after a browser
/// cache expires.
fn html_response(status: StatusCode, body: String) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferris_core::Value;

    fn stored_page(published: bool) -> Value {
        ferris_core::value!({
            "route": "/about",
            "title": "About",
            "main_section": "<p>Hello</p>",
            "content_type": "HTML",
            "published": published,
        })
    }

    /// A published stored page becomes a 200 with its content; the same row
    /// with `published` off resolves to nothing, which is what the guard turns
    /// into the ordinary 404. A draft is never a preview.
    #[test]
    fn a_published_page_is_served_and_a_draft_is_absent() {
        let page = WebPage::from_value(&stored_page(true)).expect("published page resolves");
        let html = ferris_website::website::WebsiteRouter::new()
            .render_page(&page)
            .html;
        assert!(html.contains("<p>Hello</p>"));
        assert!(WebPage::from_value(&stored_page(false)).is_none());
    }

    /// A stored `html` document is served as authored; the CSS and JavaScript
    /// columns are injected and the per-response nonce reaches every script.
    #[test]
    #[allow(clippy::literal_string_with_formatting_args)]
    fn a_raw_page_is_served_with_its_code_and_the_nonce() {
        let row = ferris_core::value!({
            "route": "/raw",
            "title": "Raw",
            "published": true,
            "html": "<!doctype html><html><head></head><body><p>Hi</p></body></html>",
            "css": "p{color:red}",
            "javascript": "boot()",
        });
        let page = WebPage::from_value(&row).expect("published page resolves");
        let html = ferris_website::website::WebsiteRouter::new()
            .render_page_with(&page, &SiteSettings::default(), "nonce-1")
            .html;
        assert!(html.contains("<style>p{color:red}</style>"));
        assert!(html.contains("<script nonce=\"nonce-1\">boot()</script>"));
        assert!(html.contains("<p>Hi</p>"));
    }

    /// A missing route and an unpublished one are indistinguishable: both
    /// resolve to `NotFound`, so the caller cannot probe for drafts.
    #[test]
    fn drafts_and_unknown_routes_are_the_same_answer() {
        let known = WebPage::from_value(&stored_page(true));
        assert!(known.is_some());
        assert!(WebPage::from_value(&stored_page(false)).is_none());
        assert!(WebPage::from_value(&ferris_core::value!({ "route": "/x" })).is_none());
    }

    #[test]
    fn csrf_origin_must_match_the_host() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "example.test".parse().expect("valid host"));
        headers.insert(
            header::ORIGIN,
            "https://example.test".parse().expect("valid origin"),
        );
        assert!(origin_matches(&headers));

        headers.insert(
            header::ORIGIN,
            "https://evil.test".parse().expect("valid origin"),
        );
        assert!(!origin_matches(&headers));

        headers.remove(header::ORIGIN);
        assert!(origin_matches(&headers));
    }

    #[test]
    fn the_session_cookie_is_read_by_name() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            "theme=dark; ferris_session=abc123; other=1"
                .parse()
                .expect("valid cookie header"),
        );
        assert_eq!(
            cookie_value(&headers, "ferris_session").as_deref(),
            Some("abc123")
        );
        assert!(cookie_value(&headers, "missing").is_none());
    }

    /// The database is only consulted for paths that could name a page: the
    /// reserved namespaces and asset-looking paths answer without a query, so
    /// an unknown `/api/...` or `/favicon.ico` stays as cheap as it was.
    #[test]
    fn only_page_shaped_paths_reach_the_database() {
        assert!(could_be_stored_route("/about"));
        assert!(could_be_stored_route("/blog/hello-world"));
        assert!(!could_be_stored_route("/api/unknown"));
        assert!(!could_be_stored_route("/static/desk.css"));
        assert!(!could_be_stored_route("/favicon.ico"));
        assert!(!could_be_stored_route("/"));
    }

    /// `robots.txt` follows the Single: a stored body wins, the flag can
    /// disallow everything, and the generated default advertises the sitemap.
    #[test]
    fn robots_follows_the_website_settings() {
        let mut settings = SiteSettings {
            enable_google_indexing: true,
            ..SiteSettings::default()
        };
        assert!(matches!(robots_body(&settings), RobotsBody::Default));
        settings.robots_txt = "User-agent: GPTBot\nDisallow: /".to_string();
        match robots_body(&settings) {
            RobotsBody::Custom(text) => {
                assert!(text.starts_with("User-agent: GPTBot"));
                assert!(text.ends_with('\n'));
            }
            _ => panic!("a stored body must win"),
        }
        settings.enable_google_indexing = false;
        assert!(matches!(robots_body(&settings), RobotsBody::DisallowAll));
    }

    #[test]
    fn the_sitemap_is_absolute_and_escaped() {
        let xml = sitemap_body(
            &["/".to_string(), "/about?a=1&b=2".to_string()],
            "https://example.test/",
        );
        assert!(xml.contains("<loc>https://example.test/</loc>"));
        assert!(xml.contains("<loc>https://example.test/about?a=1&amp;b=2</loc>"));
        assert!(!xml.contains("https://example.test//about"));
    }
}
