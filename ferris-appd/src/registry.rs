//! Host-side registry of process apps.
//!
//! Kept next to the supervisor so both the server and the CLI share one type;
//! the server's router consumes it through [`AppCaller`].

use std::sync::Arc;

use crate::supervisor::AppCaller;

/// One process app: its name, descriptor and call surface.
#[derive(Clone)]
pub struct ProcessApp {
    pub name: String,
    pub caller: Arc<dyn AppCaller>,
}

impl ProcessApp {
    /// The descriptor the worker sent on `Ready`.
    #[must_use]
    pub fn descriptor(&self) -> &crate::protocol::ProcessDescriptor {
        self.caller.descriptor()
    }
}

/// Every process app registered for this server.
pub struct ProcessApps {
    apps: std::sync::RwLock<Vec<ProcessApp>>,
}

impl ProcessApps {
    /// Build the registry from the booted process apps.
    #[must_use]
    pub fn new(apps: Vec<ProcessApp>) -> Arc<Self> {
        let mut apps = apps;
        apps.sort_by(|left, right| left.name.cmp(&right.name));
        Arc::new(Self {
            apps: std::sync::RwLock::new(apps),
        })
    }

    /// A snapshot of the apps, name-sorted so method registration is
    /// deterministic.
    #[must_use]
    pub fn apps(&self) -> Vec<ProcessApp> {
        self.apps
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Look up one app by name.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<ProcessApp> {
        self.apps
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .find(|app| app.name == name)
            .cloned()
    }

    /// Replace (or add) one app's caller. The router holds the app name, so a
    /// hot reload only has to swap the queue; methods/routes resolve the
    /// current caller on every request.
    pub fn replace(&self, app: ProcessApp) {
        let mut apps = self
            .apps
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(existing) = apps.iter_mut().find(|existing| existing.name == app.name) {
            *existing = app;
        } else {
            apps.push(app);
            apps.sort_by(|left, right| left.name.cmp(&right.name));
        }
    }

    /// Drop one app's caller (a hot reload that turned it metadata-only).
    /// Returns whether it was registered.
    pub fn remove(&self, name: &str) -> bool {
        let mut apps = self
            .apps
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let before = apps.len();
        apps.retain(|app| app.name != name);
        apps.len() != before
    }

    /// Whether any process app is registered.
    #[must_use]
    #[allow(clippy::missing_const_for_fn)]
    pub fn is_empty(&self) -> bool {
        self.apps
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .is_empty()
    }

    /// The latest `/proc` metrics of every app that has reported them.
    #[must_use]
    pub fn metrics(&self) -> Vec<(String, crate::metrics::ProcessMetrics)> {
        self.apps
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .filter_map(|app| {
                app.caller
                    .metrics()
                    .map(|metrics| (app.name.clone(), metrics))
            })
            .collect()
    }
}

impl std::fmt::Debug for ProcessApps {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ProcessApps")
            .field(
                "apps",
                &self
                    .apps()
                    .iter()
                    .map(|app| app.name.as_str())
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::ProcessDescriptor;
    use async_trait::async_trait;
    use ferris_wasm::{Request, Response, UserContext};

    struct FakeCaller {
        reply: &'static str,
    }

    #[async_trait]
    impl AppCaller for FakeCaller {
        async fn call(
            &self,
            _route_id: &str,
            _request: Request,
            _user: Option<UserContext>,
        ) -> anyhow::Result<Response> {
            Ok(Response {
                status: 200,
                headers: Vec::new(),
                body: self.reply.as_bytes().to_vec(),
            })
        }

        fn descriptor(&self) -> &ProcessDescriptor {
            static DESCRIPTOR: std::sync::OnceLock<ProcessDescriptor> = std::sync::OnceLock::new();
            DESCRIPTOR.get_or_init(ProcessDescriptor::default)
        }
    }

    fn app(name: &str, reply: &'static str) -> ProcessApp {
        ProcessApp {
            name: name.to_string(),
            caller: Arc::new(FakeCaller { reply }),
        }
    }

    fn request() -> Request {
        Request {
            method: "GET".to_string(),
            path: "/probe".to_string(),
            query: String::new(),
            headers: Vec::new(),
            body: Vec::new(),
            client_identity: None,
        }
    }

    /// The router resolves the caller by name on every request, so a hot reload
    /// only has to swap the queue: the next call reaches the new worker.
    #[tokio::test]
    async fn replace_swaps_the_caller_the_router_resolves() {
        let apps = ProcessApps::new(vec![app("probe", "old")]);

        let before = apps.get("probe").expect("registered");
        let response = before
            .caller
            .call("probe", request(), None)
            .await
            .expect("the old caller answers");
        assert_eq!(response.body, b"old");

        apps.replace(app("probe", "new"));

        let after = apps.get("probe").expect("still registered");
        let response = after
            .caller
            .call("probe", request(), None)
            .await
            .expect("the new caller answers");
        assert_eq!(response.body, b"new");
        assert_eq!(apps.apps().len(), 1, "replace must not duplicate the app");
    }

    /// A reload of a new app adds it, and the snapshot stays name-sorted so
    /// method registration is deterministic.
    #[tokio::test]
    async fn replace_adds_an_unknown_app_in_name_order() {
        let apps = ProcessApps::new(vec![app("zeta", "z"), app("alpha", "a")]);
        apps.replace(app("middle", "m"));
        let names: Vec<String> = apps.apps().into_iter().map(|app| app.name).collect();
        assert_eq!(names, vec!["alpha", "middle", "zeta"]);
    }
}
