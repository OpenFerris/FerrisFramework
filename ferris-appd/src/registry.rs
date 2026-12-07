//! Host-side registry of process apps.
//!
//! Kept next to the supervisor so both the server and the CLI share one type;
//! the server's router consumes it through [`AppCaller`].

use std::sync::Arc;

use crate::supervisor::AppCaller;

/// One process app: its name, descriptor and call surface.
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
    apps: Vec<ProcessApp>,
}

impl ProcessApps {
    /// Build the registry from the booted process apps.
    #[must_use]
    pub fn new(apps: Vec<ProcessApp>) -> Arc<Self> {
        Arc::new(Self { apps })
    }

    /// The apps, name-sorted so method registration is deterministic.
    #[must_use]
    pub fn apps(&self) -> &[ProcessApp] {
        &self.apps
    }

    /// Look up one app by name.
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&ProcessApp> {
        self.apps.iter().find(|app| app.name == name)
    }

    /// Whether any process app is registered.
    #[must_use]
    #[allow(clippy::missing_const_for_fn)]
    pub fn is_empty(&self) -> bool {
        self.apps.is_empty()
    }

    /// The latest `/proc` metrics of every app that has reported them.
    #[must_use]
    pub fn metrics(&self) -> Vec<(&str, crate::metrics::ProcessMetrics)> {
        self.apps
            .iter()
            .filter_map(|app| {
                app.caller
                    .metrics()
                    .map(|metrics| (app.name.as_str(), metrics))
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
                    .apps
                    .iter()
                    .map(|app| app.name.as_str())
                    .collect::<Vec<_>>(),
            )
            .finish()
    }
}
