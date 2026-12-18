//! Host-facing projection of the app's typed `descriptor`.
//!
//! The WIT `interface descriptor` defines the shape of `describe()`: the app
//! advertises capabilities and one flat list of [`Declaration`]s. This module
//! adapts that list to the host surfaces that consume it:
//!
//! - themes and website routes → the `ferris-core` registries,
//! - fixture-defined routes and methods → [`HostDefinitions`],
//! - the whole descriptor → [`DescriptorJson`], the stable host-side JSON the
//!   dev endpoint `/plugins/{name}` serves (projected from typed data, not by
//!   echoing the guest's payload back).
//!
//! Durable metadata — DocTypes and fixture definitions of routes, methods,
//! folders, workspaces, form views, widgets and dashboards — lives as files
//! under `plugins/<app>/` and is registered by the host, never declared here.
//!
//! Nothing here **decodes** app JSON: the plugin boundary is the generated
//! records. The accessors below are the one place that turns the declaration
//! list into the sections the rest of the host reads (`routes()`, `themes()`,
//! …), so a new declaration kind is added here instead of being duplicated in
//! every consumer.
//!
//! Split by concern: `definitions` projects fixture rows into runtime routes
//! and methods, `registries` adapts the remaining theme/website declarations,
//! `json` is the wire mirror the dev endpoint serializes, and `method` is the
//! API method spec.

use crate::ferris::framework::{descriptor as wit, descriptor_ui as ui, types};

mod definitions;
mod json;
mod method;
#[path = "network.rs"]
mod network_spec;
mod registries;

pub use definitions::{HostDefinitions, METHOD_DOCTYPE, ROUTE_DOCTYPE};
pub use json::{
    ConfigJson, DescriptorJson, HttpPolicyJson, RouteJson, SubscriptionJson, TlsClientJson,
    TlsServerJson,
};
pub use method::MethodSpec;
pub use network_spec::{NetworkSpec, RouteKind, RouteSpec};
pub use registries::website_spec;

/// The only UI extension slot the Solid Desk mounts.
pub const DESK_MOUNTED_SLOT: &str = "form.view";

/// The sections the rest of the host reads out of the flat declaration list.
///
/// Each accessor filters `declarations` by kind and keeps declaration order; a
/// kind that is declared twice is returned twice (the host decides whether that
/// is a conflict). The single-valued network defaults (`auth-mode`,
/// `http-policy`, `tls-client`, `tls-server`) resolve to the first declaration
/// so a repeated one cannot silently change the surface halfway through.
impl wit::Descriptor {
    /// Every `theme` declaration, in order.
    #[must_use]
    pub fn themes(&self) -> Vec<&ui::Theme> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Theme(theme) => Some(theme),
                _ => None,
            })
            .collect()
    }

    /// Every `website` route, in order.
    #[must_use]
    pub fn website(&self) -> Vec<&ui::WebsiteRoute> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Website(route) => Some(route),
                _ => None,
            })
            .collect()
    }

    /// Every `config` key declaration, in order.
    #[must_use]
    pub fn config(&self) -> Vec<&ui::ConfigItem> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Config(item) => Some(item),
                _ => None,
            })
            .collect()
    }

    /// Every declared locale tag, in order.
    #[must_use]
    pub fn locales(&self) -> Vec<&str> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Locale(tag) => Some(tag.as_str()),
                _ => None,
            })
            .collect()
    }

    /// Every declared same-origin asset path, in order.
    #[must_use]
    pub fn assets(&self) -> Vec<&str> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Asset(path) => Some(path.as_str()),
                _ => None,
            })
            .collect()
    }

    /// Every declared pubsub channel, in order.
    #[must_use]
    pub fn subscriptions(&self) -> Vec<&str> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Subscription(channel) => Some(channel.as_str()),
                _ => None,
            })
            .collect()
    }

    /// Every app this one needs at boot, in declaration order.
    #[must_use]
    pub fn requires_apps(&self) -> Vec<&str> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::RequiresApp(app) => Some(app.as_str()),
                _ => None,
            })
            .collect()
    }

    /// The default authentication of routes that declare none. Absent means
    /// `session`: a route that says nothing is never public by accident.
    #[must_use]
    pub fn auth_mode(&self) -> types::RouteAuth {
        self.declarations
            .iter()
            .find_map(|declaration| match declaration {
                wit::Declaration::AuthMode(auth) => Some(auth.clone()),
                _ => None,
            })
            .unwrap_or(types::RouteAuth::Session)
    }

    /// The app-wide outbound HTTP policy, if declared.
    #[must_use]
    pub fn http_policy(&self) -> Option<&types::HttpPolicy> {
        self.declarations
            .iter()
            .find_map(|declaration| match declaration {
                wit::Declaration::HttpPolicy(policy) => Some(policy),
                _ => None,
            })
    }

    /// The app-wide outbound TLS defaults, if declared.
    #[must_use]
    pub fn tls_client(&self) -> Option<&types::TlsClient> {
        self.declarations
            .iter()
            .find_map(|declaration| match declaration {
                wit::Declaration::TlsClient(client) => Some(client),
                _ => None,
            })
    }

    /// The app-wide inbound TLS defaults, if declared.
    #[must_use]
    pub fn tls_server(&self) -> Option<&types::TlsServer> {
        self.declarations
            .iter()
            .find_map(|declaration| match declaration {
                wit::Declaration::TlsServer(server) => Some(server),
                _ => None,
            })
    }

    /// Whether the descriptor alone requires the host to keep a live instance.
    ///
    /// Routes, methods, hooks, widgets, dashboards and virtual DocTypes now
    /// live in the world's fixtures and are checked by the loader; the
    /// descriptor still needs a worker for website views and an inbound TLS
    /// listener. Declared assets are static files under `assets/`.
    #[must_use]
    pub fn needs_process(&self) -> bool {
        !self.website().is_empty() || self.tls_server().is_some()
    }
}

#[cfg(test)]
mod tests;
