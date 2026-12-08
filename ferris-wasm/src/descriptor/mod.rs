//! Host-facing projection of the app's typed `descriptor`.
//!
//! The WIT `interface descriptor` defines the shape of `describe()`: the app
//! advertises capabilities and one flat list of [`Declaration`]s. This module
//! adapts that list to the host surfaces that consume it:
//!
//! - themes / folders / workspaces → the `ferris-core` registries,
//! - methods → [`MethodSpec`],
//! - the whole descriptor → [`DescriptorJson`], the stable host-side JSON the
//!   dev endpoint `/plugins/{name}` serves (projected from typed data, not by
//!   echoing the guest's payload back).
//!
//! `DocType` declarations are deliberately absent: durable metadata lives as files under
//! `plugins/<app>/` and is registered by the host, never declared here.
//!
//! Nothing here **decodes** app JSON: the plugin boundary is the generated
//! records. The accessors below are the one place that turns the declaration
//! list into the sections the rest of the host reads (`routes()`, `themes()`,
//! …), so a new declaration kind is added here instead of being duplicated in
//! every consumer.
//!
//! Split by concern: `registries` adapts the theme/workspace/widget specs,
//! `json` is the wire mirror the dev endpoint serializes, and `method` is the
//! API method spec.

use crate::ferris::framework::{
    descriptor as wit, descriptor_network as network, descriptor_ui as ui, types,
};

mod json;
mod method;
#[path = "network.rs"]
mod network_spec;
mod registries;

pub use json::{
    ConfigJson, DescriptorJson, HttpPolicyJson, RouteJson, SubscriptionJson, TlsClientJson,
    TlsServerJson,
};
pub use method::MethodSpec;
pub use network_spec::{NetworkSpec, RouteKind, RouteSpec};
pub use registries::{
    DESK_MOUNTED_SLOT, dashboard_spec, form_view_spec, website_spec, widget_def_spec,
    workspace_spec,
};

/// The sections the rest of the host reads out of the flat declaration list.
///
/// Each accessor filters `declarations` by kind and keeps declaration order; a
/// kind that is declared twice is returned twice (the host decides whether that
/// is a conflict). The single-valued network defaults (`auth-mode`,
/// `http-policy`, `tls-client`, `tls-server`) resolve to the first declaration
/// so a repeated one cannot silently change the surface halfway through.
impl wit::Descriptor {
    /// Every `route` declaration, in order.
    #[must_use]
    pub fn routes(&self) -> Vec<&network::Route> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Route(route) => Some(route),
                _ => None,
            })
            .collect()
    }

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

    /// Every `folder` declaration, in order.
    #[must_use]
    pub fn folders(&self) -> Vec<&ui::Folder> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Folder(folder) => Some(folder),
                _ => None,
            })
            .collect()
    }

    /// Every `workspace` declaration, in order.
    #[must_use]
    pub fn workspaces(&self) -> Vec<&ui::Workspace> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Workspace(workspace) => Some(workspace),
                _ => None,
            })
            .collect()
    }

    /// Every `method` declaration, in order.
    #[must_use]
    pub fn methods(&self) -> Vec<&ui::Method> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Method(method) => Some(method),
                _ => None,
            })
            .collect()
    }

    /// Every `form-view` declaration, in order. `form-view` is the only UI
    /// extension slot the Solid Desk mounts.
    #[must_use]
    pub fn form_views(&self) -> Vec<&ui::FormView> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::FormView(view) => Some(view),
                _ => None,
            })
            .collect()
    }

    /// Every `widget` definition, in order.
    #[must_use]
    pub fn widgets(&self) -> Vec<&ui::WidgetDef> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Widget(widget) => Some(widget),
                _ => None,
            })
            .collect()
    }

    /// Every `dashboard` declaration, in order.
    #[must_use]
    pub fn dashboards(&self) -> Vec<&ui::Dashboard> {
        self.declarations
            .iter()
            .filter_map(|declaration| match declaration {
                wit::Declaration::Dashboard(dashboard) => Some(dashboard),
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

    /// Whether the host must keep a live instance to run this app.
    ///
    /// Metadata-only apps (themes, folders, workspaces, form views, config,
    /// locales, outbound policy) are projected from `describe()` and can be
    /// dropped. Every declaration the host answers by calling a guest export
    /// needs a worker: routes and methods (`handle-request`),
    /// widgets/dashboards (`ui-widget`), websites and inbound TLS listeners.
    /// Declared assets are static files under the app's `assets/`; only a
    /// dynamic `ui-asset` needs a worker, and that is not visible in the
    /// descriptor.
    #[must_use]
    pub fn needs_process(&self) -> bool {
        !self.routes().is_empty()
            || !self.methods().is_empty()
            || !self.widgets().is_empty()
            || !self.dashboards().is_empty()
            || !self.website().is_empty()
            || self.tls_server().is_some()
    }
}

#[cfg(test)]
mod tests;
