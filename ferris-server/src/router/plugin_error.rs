//! The error body of a plugin dispatch failure.
//!
//! The three HTTP entry points (`/plugins/<app>/*`, `/api/plugins|/desk/<app>/*`
//! and the declared routes) used to answer a bare status, so a browser or a
//! curl caller saw `404` and nothing else. The body is deliberately small and
//! derived from what the host already logs: the typed status the guest chose
//! and the existing error text. It is not an API to enumerate internals — the
//! message is the same one the warning line carries, never a config secret or a
//! new payload.

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use ferris_wasm::WasmError;

/// Turn a failed plugin dispatch into the response the caller receives.
///
/// Status precedence is unchanged from the handlers this replaces:
/// * a typed [`WasmError`] carries the guest's semantic status
///   (`PluginError::status()` — 404/403/422/409/429 — traps `500`, an expired
///   budget `504`, a busy instance `503`);
/// * a host-side "not loaded"/"mismatch" guard means the plugin cannot serve
///   the route, so `404`;
/// * anything else keeps the historical `400`.
pub(crate) fn plugin_error_response(error: &anyhow::Error) -> Response {
    let status = error
        .downcast_ref::<WasmError>()
        .and_then(WasmError::status)
        .or_else(|| {
            let message = error.to_string();
            (message.contains("not loaded") || message.contains("mismatch"))
                .then_some(StatusCode::NOT_FOUND.as_u16())
        })
        .and_then(|code| StatusCode::from_u16(code).ok())
        .unwrap_or(StatusCode::BAD_REQUEST);
    let kind = match error.downcast_ref::<WasmError>() {
        Some(WasmError::PluginError { .. }) => "plugin",
        Some(WasmError::Timeout { .. }) => "timeout",
        Some(WasmError::Trap { .. }) => "trap",
        Some(WasmError::PluginBusy { .. } | WasmError::Reentrant { .. }) => "busy",
        Some(_) => "wasm",
        None => "host",
    };
    (
        status,
        Json(serde_json::json!({
            "error": {
                "kind": kind,
                "message": error.to_string(),
            }
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use ferris_wasm::PluginErrorKind;

    async fn body_json(response: Response) -> serde_json::Value {
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    /// A guest rejection keeps its typed status and names what failed, without
    /// the bare-status body the handlers used to send.
    #[tokio::test]
    async fn a_guest_rejection_carries_its_status_and_a_json_body() {
        let error = anyhow::Error::new(WasmError::PluginError {
            name: "demo".to_string(),
            call: "handle-request",
            kind: PluginErrorKind::ValidationFailed,
            message: "subject is required".to_string(),
        });
        let response = plugin_error_response(&error);
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let body = body_json(response).await;
        assert_eq!(body["error"]["kind"], "plugin");
        assert!(
            body["error"]["message"]
                .as_str()
                .is_some_and(|message| message.contains("subject is required")),
            "{body}"
        );
    }

    /// A host guard that says the plugin cannot serve this path stays a 404,
    /// and an untyped failure keeps the historical 400.
    #[tokio::test]
    async fn host_guards_and_untyped_failures_keep_their_status() {
        let missing = anyhow::anyhow!("plugin `demo` is not loaded");
        let response = plugin_error_response(&missing);
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(body_json(response).await["error"]["kind"], "host");

        let untyped = anyhow::anyhow!("socket closed");
        let response = plugin_error_response(&untyped);
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(response).await["error"]["kind"], "host");
    }
}
