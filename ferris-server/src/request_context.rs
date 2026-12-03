//! Ambient (task-scoped) inbound-request context for RPC handlers.
//!
//! `/api/method/<name>` handlers receive only the decoded parameters, so a
//! forwarder into a WASM guest builds a synthetic `HttpRequest` and cannot see
//! the original headers. The guest's `platform.context` is derived from those
//! headers (`request-id`, `locale`, `timezone`), so without this scope a plugin
//! called over `/api/method` always reports `request-id = none`.
//!
//! [`bind_request_context`] copies an **allowlist** of context headers into a
//! task-local before the handler runs; [`current_request_headers`] reads them
//! back **before** the blocking WASM call, where task-locals are not visible
//! (the same constraint `ferris_document::current_user` documents).
//!
//! The allowlist is deliberately narrow: cookies, `authorization` and every
//! other credential never cross into a guest through this path. Forwarding a
//! whole inbound request is the declared-route surface's job
//! (`plugin_http::to_wit_request`), not this one.

use axum::extract::Request;
use axum::http::HeaderMap;
use axum::middleware::Next;
use axum::response::Response;

/// The inbound headers that feed `platform.context`.
///
/// These names are the contract `RequestContext::from_headers` (in
/// `ferris-wasm`) reads: a correlation id (any of the three spellings), the
/// caller's first `accept-language` tag and the requested timezone (both
/// spellings). The host sanitizes the values; this layer only decides which
/// names may travel.
pub const CONTEXT_HEADERS: [&str; 6] = [
    "x-request-id",
    "x-correlation-id",
    "x-frappe-request-id",
    "accept-language",
    "x-timezone",
    "x-time-zone",
];

tokio::task_local! {
    /// Context headers of the HTTP request currently executing.
    static CURRENT_REQUEST_HEADERS: Vec<(String, String)>;
}

/// Run `fut` with `headers` as the ambient request context.
///
/// An empty list shadows any outer scope: a request that carries no context
/// header must not observe the previous request's values on the same task. A
/// handler that runs outside an HTTP request (a job, a boot-time call) reads an
/// empty list and the guest sees the host defaults.
pub async fn with_request_headers<T, F>(headers: Vec<(String, String)>, fut: F) -> T
where
    F: std::future::Future<Output = T>,
{
    CURRENT_REQUEST_HEADERS.scope(headers, fut).await
}

/// The context headers scoped for the current task, or an empty list.
///
/// The request path copies them into the WIT request **before** awaiting the
/// guest: a plugin call takes the identity it was handed, never the ambient
/// task-local, so a request that resumes on another worker thread still sends
/// the headers it arrived with.
#[must_use]
pub fn current_request_headers() -> Vec<(String, String)> {
    CURRENT_REQUEST_HEADERS
        .try_with(Clone::clone)
        .unwrap_or_default()
}

/// Copy the allowlisted context headers into the ambient task-local for
/// `next`.
///
/// Names are matched case-insensitively by [`HeaderMap`] and stored lowercase,
/// which is what the guest-shaped `HttpRequest` carries. A value that is not a
/// visible-ASCII string is skipped; the host sanitizes the value itself before
/// it reaches `platform.context`.
pub async fn bind_request_context(request: Request, next: Next) -> Response {
    let headers = context_headers(request.headers());
    with_request_headers(headers, next.run(request)).await
}

/// The allowlisted headers present in `headers`, lowercased, values trimmed.
fn context_headers(headers: &HeaderMap) -> Vec<(String, String)> {
    CONTEXT_HEADERS
        .iter()
        .filter_map(|name| {
            let value = headers.get(*name)?.to_str().ok()?.trim();
            (!value.is_empty()).then(|| ((*name).to_string(), value.to_string()))
        })
        .collect()
}

/// The inbound correlation id, if the caller supplied one.
///
/// The order is the contract `RequestContext::from_headers` in `ferris-wasm`
/// applies: `x-request-id` wins over `x-correlation-id`, which wins over the
/// Frappe spelling. The value is trimmed and capped so a hostile header cannot
/// write an unbounded string into a log row.
#[must_use]
pub(crate) fn request_id(headers: &HeaderMap) -> Option<String> {
    ["x-request-id", "x-correlation-id", "x-frappe-request-id"]
        .iter()
        .find_map(|name| headers.get(*name)?.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.len() <= 255)
        .map(str::to_string)
}

/// The correlation id scoped for the current task, if the request carried one.
///
/// Used by the document-audit hook: a write caused by an HTTP request records
/// the id its caller sent, while a job or a boot task has none.
#[must_use]
pub(crate) fn current_request_id() -> Option<String> {
    let headers = CURRENT_REQUEST_HEADERS.try_with(Clone::clone).ok()?;
    ["x-request-id", "x-correlation-id", "x-frappe-request-id"]
        .iter()
        .find_map(|name| {
            headers
                .iter()
                .find(|(header, _)| header == name)
                .map(|(_, value)| value.trim())
                .filter(|value| !value.is_empty() && value.len() <= 255)
                .map(str::to_string)
        })
}

#[cfg(test)]
mod tests {
    use axum::Router;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use axum::middleware::from_fn;
    use axum::routing::get;
    use tower::ServiceExt;

    use super::{bind_request_context, current_request_headers, with_request_headers};

    /// The middleware is the only place that decides what may travel: the
    /// context headers arrive, credentials do not.
    #[tokio::test]
    async fn only_context_headers_are_scoped() {
        let app = Router::new()
            .route(
                "/probe",
                get(|| async {
                    let headers = current_request_headers();
                    let names: Vec<&str> = headers.iter().map(|(name, _)| name.as_str()).collect();
                    names.join(",")
                }),
            )
            .layer(from_fn(bind_request_context));

        let response = app
            .oneshot(
                Request::builder()
                    .uri("/probe")
                    .header("X-Request-Id", " req-7 ")
                    .header("accept-language", "es-ES,es;q=0.9")
                    .header("x-time-zone", "Europe/Madrid")
                    .header("cookie", "session=secret")
                    .header("authorization", "Bearer secret")
                    .header("x-probe-key", "yes")
                    .body(Body::empty())
                    .expect("request builds"),
            )
            .await
            .expect("router answers");

        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), 1 << 16)
            .await
            .expect("body reads");
        assert_eq!(
            String::from_utf8_lossy(&body),
            "x-request-id,accept-language,x-time-zone",
            "only the context allowlist is scoped, credentials never are"
        );
    }

    /// With no context header the list is empty, so a handler on the same task
    /// cannot observe another request's id.
    #[tokio::test]
    async fn a_request_without_context_headers_scopes_an_empty_list() {
        let app = Router::new()
            .route(
                "/probe",
                get(|| async { format!("{:?}", current_request_headers()) }),
            )
            .layer(from_fn(bind_request_context));

        let response = app
            .oneshot(
                Request::builder()
                    .uri("/probe")
                    .body(Body::empty())
                    .expect("request builds"),
            )
            .await
            .expect("router answers");

        let body = axum::body::to_bytes(response.into_body(), 1 << 16)
            .await
            .expect("body reads");
        assert_eq!(String::from_utf8_lossy(&body), "[]");
    }

    /// An inner request without context headers shadows the outer scope, so a
    /// nested handler cannot inherit a previous request's correlation id.
    #[tokio::test]
    async fn an_empty_request_shadows_an_outer_scope() {
        let outer = vec![("x-request-id".to_string(), "outer".to_string())];
        let inner = with_request_headers(outer, async {
            with_request_headers(Vec::new(), async { current_request_headers() }).await
        })
        .await;
        assert!(
            inner.is_empty(),
            "the inner request must scope an empty list"
        );
    }
}
