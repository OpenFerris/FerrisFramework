//! Process-isolated apps in the server router.
//!
//! A process app owns its own OS process and talks to the host over
//! `ferris-appd`'s RPC socket. The router only needs two things from it: the
//! descriptor it declared at boot (routes/methods) and a way to run a request.
//! Both are behind [`AppCaller`], so the server does not depend on the concrete
//! `AppQueue` and a test can use a mock.

use std::sync::Arc;

use async_trait::async_trait;
use ferris_api::{ApiState, MethodHandler};
use ferris_core::{Error, ValidationError, Value};
use ferris_wasm::{Request, UserContext};

pub use ferris_appd::registry::ProcessApps;

/// Register one `/api/method/<name>` handler per process method.
///
/// The handler re-checks the descriptor on every call, exactly like the
/// in-process path, so a stale boot table answers `not-found` instead of
/// dispatching to a method the worker no longer declares.
#[allow(clippy::result_large_err)]
pub fn register_process_methods(api: &ApiState, apps: &Arc<ProcessApps>) {
    for app in apps.apps() {
        for method in &app.descriptor().methods {
            if method.overrides
                && !api.methods.contains(&method.name)
                && !apps.apps().iter().any(|other| {
                    other.name != app.name
                        && other
                            .descriptor()
                            .methods
                            .iter()
                            .any(|m| m.name == method.name)
                })
            {
                tracing::error!(
                    app = %app.name,
                    method = %method.name,
                    "process app declared an `overrides` method with nothing below it; not registered"
                );
                continue;
            }
            api.methods.declare(
                method.name.clone(),
                Arc::new(ProcessMethodHandler {
                    apps: Arc::clone(apps),
                    app: app.name.clone(),
                    method: method.name.clone(),
                }),
            );
            if method.overrides {
                tracing::info!(
                    method = %method.name,
                    chain = ?api.methods.owners(&method.name),
                    "process app overrides an existing API"
                );
            }
        }
    }
}

/// `MethodHandler` forwarding a framework method call to the app process.
struct ProcessMethodHandler {
    apps: Arc<ProcessApps>,
    app: String,
    method: String,
}

#[allow(clippy::result_large_err)]
async fn call_process_method(
    apps: &ProcessApps,
    app: &str,
    method: &str,
    params: Value,
) -> ferris_core::Result<Value> {
    let body = serde_json::to_vec(&params).map_err(|error| {
        Error::Validation(ValidationError::Invalid(format!(
            "cannot serialize method params: {error}"
        )))
    })?;
    let user = ferris_document::current_user().map(|user| UserContext {
        name: user.id,
        email: user.email,
        roles: user.roles,
    });
    let mut headers = vec![("content-type".to_string(), "application/json".to_string())];
    headers.extend(crate::request_context::current_request_headers());
    let request = Request {
        method: "POST".to_string(),
        path: format!("/api/method/{method}"),
        query: String::new(),
        headers,
        body,
        client_identity: crate::client_identity::current_client_identity()
            .map(ferris_wasm::wit_client_identity),
    };
    let process = apps.get(app).ok_or_else(|| {
        Error::Validation(ValidationError::Invalid(format!(
            "process app `{app}` is not registered"
        )))
    })?;
    let response = process
        .caller
        .call(&format!("method:{method}"), request, user)
        .await
        .map_err(|error| {
            Error::Validation(ValidationError::Invalid(format!(
                "process app `{app}` failed: {error:#}"
            )))
        })?;
    if response.status >= 400 {
        let preview: String = String::from_utf8_lossy(&response.body)
            .chars()
            .take(512)
            .collect();
        return Err(Error::Validation(ValidationError::Invalid(format!(
            "process method `{method}` failed with status {}: {preview}",
            response.status
        ))));
    }
    serde_json::from_slice(&response.body).map_err(|error| {
        Error::Validation(ValidationError::Invalid(format!(
            "process method `{method}` returned invalid JSON: {error}"
        )))
    })
}

#[async_trait]
impl MethodHandler for ProcessMethodHandler {
    fn owner(&self) -> Option<&str> {
        Some(&self.app)
    }

    async fn call(&self, params: Value) -> ferris_core::Result<Value> {
        call_process_method(&self.apps, &self.app, &self.method, params).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ferris_appd::protocol::{ProcessDescriptor, ProcessMethod};
    use ferris_appd::registry::ProcessApp;
    use ferris_appd::supervisor::AppCaller;
    use ferris_wasm::Response;
    use std::sync::Mutex;

    struct Mock {
        descriptor: ProcessDescriptor,
        seen: Mutex<Option<(String, Request)>>,
    }

    #[async_trait]
    impl AppCaller for Mock {
        async fn call(
            &self,
            route_id: &str,
            request: Request,
            _user: Option<ferris_wasm::UserContext>,
        ) -> anyhow::Result<Response> {
            *self.seen.lock().unwrap() = Some((route_id.to_string(), request));
            Ok(Response {
                status: 200,
                headers: Vec::new(),
                body: br#"{"ok":true}"#.to_vec(),
            })
        }

        fn descriptor(&self) -> &ProcessDescriptor {
            &self.descriptor
        }
    }

    #[tokio::test]
    async fn a_process_method_call_crosses_with_the_declared_route_id() {
        let descriptor = ProcessDescriptor {
            routes: Vec::new(),
            methods: vec![ProcessMethod {
                name: "probe.echo".to_string(),
                params: vec![("value".to_string(), "string".to_string())],
                returns: "json".to_string(),
                description: String::new(),
                overrides: false,
            }],
            auth_mode: "session".to_string(),
        };
        let mock = Arc::new(Mock {
            descriptor,
            seen: Mutex::new(None),
        });
        let apps = ProcessApps::new(vec![ProcessApp {
            name: "probe".to_string(),
            caller: mock.clone(),
        }]);
        let value = call_process_method(
            &apps,
            "probe",
            "probe.echo",
            ferris_core::Value::from_json(serde_json::json!({"value": "hi"})),
        )
        .await
        .expect("process method");
        assert_eq!(
            value,
            ferris_core::Value::from_json(serde_json::json!({"ok": true}))
        );
        let (route, request) = mock.seen.lock().unwrap().clone().expect("call");
        assert_eq!(route, "method:probe.echo");
        assert_eq!(request.path, "/api/method/probe.echo");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&request.body).expect("json"),
            serde_json::json!({"value": "hi"})
        );
    }
}
