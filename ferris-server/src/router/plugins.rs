//! WASM plugin plumbing: the RPC method handlers registered from each app's
//! descriptor.
//!
//! The primary concurrency bound is per app, inside the plugin pool's permit
//! gate, so a slow app waits behind its own calls and never consumes another
//! app's capacity. There is no process-wide quota: the runtime is unbounded and
//! the process is the unit of failure.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{ApiState, MethodHandler};
use ferris_core::Value;
use ferris_wasm::{PluginErrorKind, PluginStore, Request as PluginRequest, WasmError};

use crate::client_identity::current_client_identity;
use crate::request_context::current_request_headers;

/// Request body handed to a WASM plugin. The runtime is unbounded, so this is
/// no longer a quota; it keeps the name for the call sites that pass an
/// explicit limit to `to_bytes`.
pub(super) const PLUGIN_BODY_LIMIT_BYTES: usize = usize::MAX;

/// Run one plugin operation.
///
/// There is no process-wide semaphore: the per-app pool still serializes calls
/// on one instance, but the framework does not cap how many apps or requests
/// are in flight. The OS cgroup is the ceiling.
pub(super) async fn run_plugin<T>(operation: impl std::future::Future<Output = T>) -> T {
    operation.await
}

/// Register one [`MethodHandler`] per API method **every** loaded app declares
/// in its typed `describe()` descriptor.
///
/// Multi-app installs are the reason this iterates the registry instead of the
/// most recent swap: each app's methods resolve to that app (SRV17).
///
/// Each handler forwards `/api/method/<name>` to the plugin's `handle-request`
/// export at the reserved `/api/method/<name>` route, authorized as the
/// authenticated caller. Registration happens once at boot: the handler itself
/// re-verifies the descriptor on every call so a hot reload that drops a
/// method answers `404` instead of dispatching to a stale export.
pub(super) async fn register_plugin_methods(api: &ApiState, plugins: &Arc<PluginStore>) {
    // The host already runs one scheduler over this database (it starts before
    // the modules boot). Hand it to the plugin host so a guest's `schedule`
    // calls use that engine instead of the host building a second one over the
    // same lease. First installation wins.
    if let Some(scheduler) = api.handles.scheduler() {
        plugins.with_scheduler_runtime(scheduler);
    }

    for plugin in plugins.plugins() {
        let name = plugin.name().to_string();
        if plugins.is_process_only(&name) {
            continue;
        }
        let Ok(methods) = plugins.method_specs_for(&name).await else {
            // This app's `describe()` failed: skip it, keep the others.
            continue;
        };
        for method in methods.iter() {
            // An override must have something to shadow: a typo would otherwise
            // publish a method that only looks like it replaces a framework API.
            if method.overrides && !api.methods.contains(&method.name) {
                tracing::error!(
                    app = %name,
                    method = %method.name,
                    "declared an `overrides` method with nothing below it; not registered"
                );
                continue;
            }
            api.methods.declare(
                method.name.clone(),
                Arc::new(PluginMethodHandler {
                    plugins: Arc::clone(plugins),
                    plugin: name.clone(),
                    method: method.name.clone(),
                }),
            );
            if method.overrides {
                // One line per inherited API: an operator can see which app
                // shadows a framework method without reading the config.
                tracing::info!(
                    method = %method.name,
                    chain = ?api.methods.owners(&method.name),
                    "app method overrides an existing API"
                );
            }
        }
    }
}

/// `MethodHandler` forwarding a framework `/api/method/<name>` call to the
/// loaded WASM plugin's `handle-request` export at the reserved
/// `/api/method/<name>` route, bound to the authenticated caller.
#[derive(Clone)]
struct PluginMethodHandler {
    plugins: Arc<PluginStore>,
    plugin: String,
    method: String,
}

#[async_trait]
impl MethodHandler for PluginMethodHandler {
    fn owner(&self) -> Option<&str> {
        Some(&self.plugin)
    }

    async fn call(&self, params: Value) -> ferris_core::Result<Value> {
        let body = serde_json::to_vec(&params).map_err(|e| {
            ferris_core::Error::Validation(ferris_core::ValidationError::Invalid(format!(
                "cannot serialize method params: {e}"
            )))
        })?;
        let route = format!("/api/method/{}", self.method);

        // The authenticated caller's identity is scoped thread-locally by the
        // API router's `bind_ambient_user` layer; capture it before the guest
        // call so the plugin's `session` import reports the real caller (the
        // same user `session.can` and host docstore calls check).
        let user = ferris_document::current_user();

        // The verified client-certificate identity (mTLS) is scoped as a
        // task-local by `bind_client_identity`; like the user it is captured
        // before the guest call, so the request keeps the identity it arrived
        // with whatever thread the guest resumes on.
        let client_identity = current_client_identity();

        // The inbound request's context headers (`x-request-id`,
        // `accept-language`, `x-timezone`, …) are scoped by
        // `bind_request_context` for the same reason. They are the only
        // inbound headers the guest sees on this path; cookies and
        // `authorization` are never copied, so `platform.context` gets its
        // correlation id and locale without leaking a credential.
        let mut headers = vec![("content-type".to_string(), "application/json".to_string())];
        headers.extend(current_request_headers());

        // Re-verify the descriptor on every call: after a hot reload the plugin
        // may have dropped/renamed the method, and a stale registration must
        // answer `not-found` instead of dispatching blindly.
        let declared = self
            .plugins
            .method_specs_for(&self.plugin)
            .await
            .map_err(|e| map_plugin_error(&e))?;
        if declared.iter().all(|spec| spec.name != self.method) {
            return Err(ferris_core::Error::Document(
                ferris_core::DocumentError::NotFound {
                    doctype: "plugin method".to_string(),
                    name: self.method.clone(),
                },
            ));
        }

        // The RPC path is always a JSON POST; the guest sees the same shape a
        // REST caller would (method/query/headers were invisible in 1.0). The
        // context headers ride along so `platform.context` reports the caller's
        // correlation id, locale and timezone.
        let request = PluginRequest {
            method: "POST".to_string(),
            path: route,
            query: String::new(),
            headers,
            body,
            client_identity: client_identity.map(ferris_wasm::wit_client_identity),
        };

        // `method:<name>` is the route id: a guest that dispatches on it
        // must not fall through to its path matcher (the old `plugins` id made
        // every declared method an `unknown route`).
        let plugin = self.plugin.clone();
        let method = self.method.clone();
        let resp = self
            .plugins
            .handle_method_owned(&plugin, &method, request, user)
            .await
            .map_err(|e| map_plugin_error(&e))?;

        // 1.0 had no status to honour (the body was the whole reply). A 4xx/5xx
        // from the guest is now a failure of the method call, not a JSON result
        // to hand back as `Value`.
        if resp.status >= 400 {
            let preview: String = String::from_utf8_lossy(&resp.body)
                .chars()
                .take(512)
                .collect();
            return Err(ferris_core::Error::Validation(
                ferris_core::ValidationError::Invalid(format!(
                    "plugin method `{}` failed with status {}: {preview}",
                    self.method, resp.status
                )),
            ));
        }

        serde_json::from_slice(&resp.body).map_err(|e| {
            ferris_core::Error::Validation(ferris_core::ValidationError::Invalid(format!(
                "plugin method `{}` returned a non-JSON body: {e}",
                self.method
            )))
        })
    }
}

/// Translate an error from forwarding a plugin call into the typed
/// [`ferris_core::Error`] the REST layer's `error_response` maps to a status:
/// `WasmError::PluginError` keeps its typed kind (NotFound → 404,
/// PermissionDenied → 403, ValidationFailed → 400, Conflict → 409,
/// RateLimited → 401), traps are internal failures, and wiring errors mean the
/// plugin could not serve the method (404).
fn map_plugin_error(err: &anyhow::Error) -> ferris_core::Error {
    if let Some(wasm) = err.downcast_ref::<WasmError>() {
        return match wasm {
            WasmError::PluginError { kind, message, .. } => match kind {
                PluginErrorKind::NotFound => {
                    ferris_core::Error::Document(ferris_core::DocumentError::NotFound {
                        doctype: "plugin method".to_string(),
                        name: message.clone(),
                    })
                }
                PluginErrorKind::PermissionDenied => {
                    ferris_core::Error::Authz(ferris_core::AuthzError::PermissionDenied {
                        action: "plugin method".to_string(),
                        resource: message.clone(),
                    })
                }
                PluginErrorKind::ValidationFailed => ferris_core::Error::Validation(
                    ferris_core::ValidationError::Invalid(message.clone()),
                ),
                PluginErrorKind::Conflict => {
                    ferris_core::Error::Document(ferris_core::DocumentError::AlreadyExists {
                        doctype: "plugin method".to_string(),
                        name: message.clone(),
                    })
                }
                PluginErrorKind::RateLimited(_) => {
                    ferris_core::Error::Auth(ferris_core::AuthError::RateLimited)
                }
                // 504: the guest (or the deadline around it) reported that the
                // call did not complete in time. It maps to the job-timeout
                // variant, which `ferris-api` renders as `504 Gateway Timeout`
                // instead of the generic 500 a plain internal error gets.
                PluginErrorKind::Timeout => ferris_core::Error::Job(ferris_core::JobError::Timeout),
                // 501 on the direct routes. `/api/method/*` goes through the
                // Core error taxonomy, which has no 501 variant today; keep the
                // message and degrade to 500 instead of inventing a status the
                // REST mapper cannot render.
                PluginErrorKind::Unsupported | PluginErrorKind::Unimplemented => {
                    ferris_core::Error::Job(ferris_core::JobError::Failed(message.clone()))
                }
                PluginErrorKind::Internal => {
                    ferris_core::Error::Job(ferris_core::JobError::Failed(message.clone()))
                }
            },
            // A plugin that re-entered its own busy instance (or that stayed
            // busy for the whole wait budget) is temporarily unavailable. It is
            // not a 404: the caller may retry once the outer call finishes.
            WasmError::PluginBusy { .. } | WasmError::Reentrant { .. } => {
                ferris_core::Error::Job(ferris_core::JobError::Busy(err.to_string()))
            }
            WasmError::UnknownPrincipal { user_id } => ferris_core::Error::Job(
                ferris_core::JobError::Failed(format!("job principal `{user_id}` does not exist")),
            ),
            // A trap is the guest crashing the call; nothing the caller can
            // retry.
            WasmError::Trap { .. } => {
                ferris_core::Error::Job(ferris_core::JobError::Failed(err.to_string()))
            }
            _ => ferris_core::Error::Document(ferris_core::DocumentError::NotFound {
                doctype: "plugin method".to_string(),
                name: err.to_string(),
            }),
        };
    }
    // Wiring errors from the guard rails of `handle_request_as`: the plugin is
    // not loaded, or its name no longer matches the requested one. Those mean
    // "this method cannot be served right now", not a client mistake.
    let msg = err.to_string();
    if msg.contains("not loaded") || msg.contains("mismatch") {
        ferris_core::Error::Document(ferris_core::DocumentError::NotFound {
            doctype: "plugin method".to_string(),
            name: msg,
        })
    } else {
        ferris_core::Error::Job(ferris_core::JobError::Failed(msg))
    }
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    use axum::{
        Router,
        body::Body,
        extract::State,
        http::{Request, StatusCode},
        middleware::from_fn,
        response::{IntoResponse, Response},
        routing::post,
    };
    use ferris_api::ApiState;
    use ferris_wasm::{PluginStore, RuntimeConfig, SharedRuntime, WasmError};
    use tower::ServiceExt;

    use super::{map_plugin_error, register_plugin_methods};
    use crate::request_context::bind_request_context;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../ferris-wasm/tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm")
    }

    /// An `ApiState` with `probe-ok`'s declared `probe.context` method
    /// registered, or `None` when the fixture was never built (say so instead
    /// of failing on a fresh checkout).
    async fn api_with_probe() -> Option<ApiState> {
        let path = fixture();
        if !path.exists() {
            eprintln!(
                "SKIPPED: cargo build --target wasm32-wasip2 \
                 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
            );
            return None;
        }
        let runtime = Arc::new(
            SharedRuntime::new(RuntimeConfig {
                enable_epoch_interrupts: false,
                ..Default::default()
            })
            .expect("SharedRuntime"),
        );
        let pool = ferris_db::memory_db().await.expect("in-memory sqlite pool");
        let store = Arc::new(PluginStore::new(runtime, pool.clone()));
        store.set_host_definitions(
            "probe",
            ferris_wasm::HostDefinitions {
                routes: vec![ferris_wasm::descriptor::RouteSpec {
                    id: "probe".to_string(),
                    method: "*".to_string(),
                    path: "/".to_string(),
                    kind: ferris_wasm::descriptor::RouteKind::Http,
                    auth: Some(ferris_wasm::RouteAuth::None),
                    body_limit: None,
                    tls_server: None,
                    listener: None,
                }],
                methods: vec![ferris_wasm::MethodSpec {
                    name: "probe.context".to_string(),
                    params: Vec::new(),
                    returns: "string".to_string(),
                    description: "Echoes the platform context of the call".to_string(),
                    overrides: false,
                }],
            },
        );
        store
            .swap_load_with_name(&path, "probe")
            .await
            .expect("probe-ok instantiates");
        store
            .describe_of("probe")
            .await
            .expect("probe describes itself");
        let api = ApiState::new(pool);
        register_plugin_methods(&api, &store).await;
        Some(api)
    }

    /// The `/api/method` shape: the registry carries the call to the plugin
    /// handler, which forwards to the guest. `MethodRegistry::call` checks the
    /// ambient caller, so the test binds one exactly as `bind_ambient_user`
    /// does in production.
    async fn dispatch(State(api): State<ApiState>) -> Response {
        let user = ferris_auth::user::User::system_user(
            "context-test@ferris.local".to_string(),
            "Context Test".to_string(),
        );
        let called = ferris_document::with_user(Some(user), async {
            api.methods
                .call(
                    "probe.context",
                    ferris_core::Value::from_json(serde_json::json!({})),
                )
                .await
        })
        .await;
        match called {
            Ok(value) => (
                StatusCode::OK,
                value.as_str().unwrap_or_default().to_string(),
            )
                .into_response(),
            Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
        }
    }

    fn app(api: ApiState) -> Router {
        Router::new()
            .route("/api/method/probe.context", post(dispatch))
            .with_state(api)
            .layer(from_fn(bind_request_context))
    }

    /// The regression this pins: the synthetic `Request` used to carry only
    /// `content-type`, so the guest read `request-id = none`. A `/api/method`
    /// call now carries the inbound context headers into `platform.context`
    /// without ever forwarding the caller's cookies or `authorization`.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_method_call_carries_the_request_context_to_the_guest() {
        let Some(api) = api_with_probe().await else {
            return;
        };
        let response = app(api)
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/method/probe.context")
                    .header("x-request-id", "rid-123")
                    .header("accept-language", "es-ES,es;q=0.9")
                    .header("x-timezone", "Europe/Madrid")
                    // Never forwarded to the guest.
                    .header("cookie", "session=secret")
                    .header("authorization", "Bearer secret")
                    .body(Body::from("{}"))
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
            "es-ES|Europe/Madrid|rid-123|false",
            "the request id, locale and timezone reach the guest; credentials do not"
        );
    }

    /// A call with no context header leaves the guest on the host defaults and
    /// reports no correlation id, never a stale one.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_method_call_without_context_headers_reports_no_request_id() {
        let Some(api) = api_with_probe().await else {
            return;
        };
        let response = app(api)
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/method/probe.context")
                    .body(Body::from("{}"))
                    .expect("request builds"),
            )
            .await
            .expect("router answers");

        let body = axum::body::to_bytes(response.into_body(), 1 << 16)
            .await
            .expect("body reads");
        assert_eq!(String::from_utf8_lossy(&body), "en|UTC|-|false");
    }

    /// A plugin that re-entered its own busy instance is a retryable `503`, not
    /// the generic "not found" a wiring error used to become.
    #[test]
    fn a_reentrant_plugin_maps_to_a_busy_job_error() {
        let error = anyhow::Error::new(WasmError::Reentrant {
            name: "probe".to_string(),
            call: "handle-request",
        });
        let mapped = map_plugin_error(&error);
        assert!(
            matches!(
                mapped,
                ferris_core::Error::Job(ferris_core::JobError::Busy(_))
            ),
            "unexpected mapping: {mapped:?}"
        );
    }
}
