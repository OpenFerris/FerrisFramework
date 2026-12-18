//! The network surface an app declares: capabilities, routes, the default auth
//! and the HTTP/TLS policy, kept host-side in the shape the server mounts.
//!
//! Routes, certificates and listeners live in the descriptor while their
//! **execution** stays in the host: the guest declares, the host grants, the
//! server binds. This module is the seam between the two — it reads the
//! typed declarations once, when `describe()` runs, and stores the result on
//! the [`Plugin`](crate::Plugin) so the router can mount routes without calling
//! back into the guest.
//!
//! Nothing here executes anything: no socket is bound, no certificate is
//! loaded. Binding is the server phase's job, and the material it needs is
//! carried verbatim.

use crate::ferris::framework::descriptor::Descriptor;
use crate::ferris::framework::types::{HttpPolicy, RouteAuth, TlsClient, TlsServer};
use crate::host::{Capability, StreamListenerSpec};

/// What one declared route asks the host to mount.
///
/// Not `PartialEq`: the TLS records it carries are generated bindings, which
/// derive `Debug`/`Clone` only.
#[derive(Debug, Clone)]
pub struct RouteSpec {
    /// The id the guest receives in `handle-request`.
    pub id: String,
    /// `GET`, `POST`, … or `*`; ignored for a stream route.
    pub method: String,
    /// A prefix matched segment-wise under `/plugins/{app}`.
    pub path: String,
    /// Plain HTTP (answered by `handle-request`) or a stream surface.
    pub kind: RouteKind,
    /// The auth the route requires; `None` inherits
    /// [`NetworkSpec::auth_mode`].
    pub auth: Option<RouteAuth>,
    /// Request body cap, already declared in bytes (the server clamps it to its
    /// own maximum before honouring it).
    pub body_limit: Option<u32>,
    /// The server certificate this route serves with, when it terminates TLS
    /// itself.
    pub tls_server: Option<TlsServer>,
    /// The listener a stream route owns.
    pub listener: Option<StreamListenerSpec>,
}

/// The transport of a declared route.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RouteKind {
    /// Plain HTTP, answered by `handle-request`.
    Http,
    /// An HTTP upgrade or a mounted listener, handled as a stream.
    Stream,
}

/// The app's whole network declaration, host-side.
#[derive(Debug, Clone)]
pub struct NetworkSpec {
    /// What the app **asked** for. The granted subset lives in
    /// [`HostState::grants`](crate::host::HostState::grants) and is what
    /// `platform.grants` reports.
    pub capabilities: Vec<Capability>,
    /// The surface to mount. Empty means `handle-request` is never called.
    pub routes: Vec<RouteSpec>,
    /// The default auth of routes that declare none.
    pub auth_mode: RouteAuth,
    /// The app-wide outbound policy, intersected with the host's own.
    pub http_policy: Option<HttpPolicy>,
    /// The app-wide outbound TLS defaults.
    pub tls_client: Option<TlsClient>,
    /// The app-wide inbound TLS defaults.
    pub tls_server: Option<TlsServer>,
}

impl NetworkSpec {
    /// The route declared under `id`, if any.
    #[must_use]
    pub fn route(&self, id: &str) -> Option<&RouteSpec> {
        self.routes.iter().find(|route| route.id == id)
    }

    /// Replace the mounted routes with the app's fixture-defined routes.
    #[must_use]
    pub fn with_routes(mut self, routes: Vec<RouteSpec>) -> Self {
        self.routes = routes;
        self
    }
}

impl From<&Descriptor> for NetworkSpec {
    fn from(described: &Descriptor) -> Self {
        Self {
            capabilities: described
                .capabilities
                .iter()
                .map(|capability| Capability::from_wit(*capability))
                .collect(),
            routes: Vec::new(),
            auth_mode: described.auth_mode(),
            http_policy: described.http_policy().cloned(),
            tls_client: described.tls_client().cloned(),
            tls_server: described.tls_server().cloned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An app that never declares `auth-mode` is not public by accident.
    #[test]
    fn a_missing_auth_mode_defaults_to_session() {
        let described = crate::ferris::framework::descriptor::Descriptor {
            version: None,
            capabilities: Vec::new(),
            declarations: Vec::new(),
        };
        assert!(matches!(described.auth_mode(), RouteAuth::Session));
    }

    #[test]
    fn fixture_routes_replace_the_empty_descriptor_routes() {
        let described = crate::ferris::framework::descriptor::Descriptor {
            version: None,
            capabilities: Vec::new(),
            declarations: Vec::new(),
        };
        let network = NetworkSpec::from(&described).with_routes(vec![RouteSpec {
            id: "api".into(),
            method: "GET".into(),
            path: "/api-demo".into(),
            kind: RouteKind::Http,
            auth: None,
            body_limit: None,
            tls_server: None,
            listener: None,
        }]);
        assert!(network.route("api").is_some());
    }
}
