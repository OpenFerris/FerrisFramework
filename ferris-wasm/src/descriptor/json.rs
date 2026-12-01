//! The stable JSON projection the dev endpoint `/plugins/{name}` serves.
//!
//! Every mirror here is serialization-only: the plugin boundary is the typed
//! WIT record, and this module is what `/plugins/{name}` prints. It projects
//! the network surface (`capabilities`, `routes`, `auth_mode`, the HTTP/TLS
//! defaults). It is projected here with **every piece of inline TLS material
//! redacted**, because the WIT contract promises a key cannot leak through a
//! descriptor read.

use serde::Serialize;

use ferris_core::themes::ThemeSpec;
use ferris_core::ui_extensions::{DashboardSpec, UiExtensionSpec, WebsiteSpec, WidgetDefSpec};
use ferris_core::workspaces::{WorkspaceFolderSpec, WorkspaceSpec};

use super::doctype::ConfigDoctype;
use super::method::MethodSpec;
use super::registries::{
    dashboard_spec, form_view_spec, website_spec, widget_def_spec, workspace_spec,
};
use crate::ferris::framework::descriptor::Descriptor;
use crate::ferris::framework::descriptor_network::{Route, RouteKind};
use crate::ferris::framework::descriptor_ui::ConfigItem;
use crate::ferris::framework::types::{
    ClientAuth, HttpPolicy, RedirectPolicy, RouteAuth, TlsClient, TlsMaterial, TlsServer,
    TlsVersion,
};

/// Extension slot: a pubsub channel the app participates in.
#[derive(Debug, Clone, Serialize)]
pub struct SubscriptionJson {
    pub channel: String,
}

/// One declared config key (mirror of `descriptor-ui::config-item`).
///
/// This is the *schema only* — the projected JSON never carries stored values,
/// so a `secret` key's value cannot leak through a descriptor read.
#[derive(Debug, Clone, Serialize)]
pub struct ConfigJson {
    pub key: String,
    pub label: Option<String>,
    pub value_type: String,
    pub required: bool,
    pub default: Option<String>,
    pub description: Option<String>,
}

impl From<&ConfigItem> for ConfigJson {
    fn from(item: &ConfigItem) -> Self {
        Self {
            key: item.key.clone(),
            label: item.label.clone(),
            value_type: item.value_type.clone(),
            required: item.required,
            default: item.default.clone(),
            description: item.description.clone(),
        }
    }
}

/// One mounted route (mirror of `descriptor-network::route`). The listener and
/// the TLS material are summarized as booleans/ids: the endpoint advertises the
/// surface, not the secrets behind it.
#[derive(Debug, Clone, Serialize)]
pub struct RouteJson {
    pub id: String,
    pub method: String,
    pub path: String,
    pub kind: String,
    pub auth: String,
    pub body_limit: Option<u32>,
    pub tls_server: bool,
    pub listener: Option<String>,
}

/// The app-wide outbound policy (mirror of `types::http-policy`).
#[derive(Debug, Clone, Serialize)]
pub struct HttpPolicyJson {
    pub allowed_hosts: Vec<String>,
    pub allow_private: bool,
    pub max_body: Option<u64>,
    pub timeout_ms: Option<u32>,
    pub redirects: String,
    pub allow_credentials: bool,
}

/// The app-wide outbound TLS defaults (mirror of `types::tls-client`), with
/// material reduced to its source.
#[derive(Debug, Clone, Serialize)]
pub struct TlsClientJson {
    pub cert: Option<String>,
    pub key: Option<String>,
    pub ca: Option<String>,
    pub server_name: Option<String>,
    pub alpn: Vec<String>,
    pub min_version: String,
    pub verify: bool,
}

/// The app-wide inbound TLS defaults (mirror of `types::tls-server`), with
/// material reduced to its source.
#[derive(Debug, Clone, Serialize)]
pub struct TlsServerJson {
    pub cert: String,
    pub key: String,
    pub ca: Option<String>,
    pub client_auth: String,
    pub sni: Vec<String>,
    pub alpn: Vec<String>,
    pub min_version: String,
}

/// The dev endpoint's view of the descriptor: a host-built, stable projection
/// of the typed contract.
///
/// Only the sections the app actually declared appear, so a guest that uses
/// none of them keeps a small JSON surface (`capabilities`, the network
/// defaults and empty Desk sections).
#[derive(Debug, Clone, Serialize)]
pub struct DescriptorJson {
    /// What the app asked the operator for (`describe().capabilities`).
    pub capabilities: Vec<String>,
    /// The surface the host mounts.
    pub routes: Vec<RouteJson>,
    /// The default auth of routes that declare none.
    pub auth_mode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub http_policy: Option<HttpPolicyJson>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tls_client: Option<TlsClientJson>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tls_server: Option<TlsServerJson>,
    pub doctypes: Vec<ConfigDoctype>,
    pub themes: Vec<ThemeSpec>,
    pub folders: Vec<WorkspaceFolderSpec>,
    pub workspaces: Vec<WorkspaceSpec>,
    pub methods: Vec<MethodSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub form_views: Option<Vec<UiExtensionSpec>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dashboards: Option<Vec<DashboardSpec>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub widgets: Option<Vec<WidgetDefSpec>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub website: Option<WebsiteSpec>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assets: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subscriptions: Option<Vec<SubscriptionJson>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config: Option<Vec<ConfigJson>>,
    /// Locales the app declares; the catalogues travel in the package under
    /// `locales/<tag>.toml`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locales: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// Apps this app needs at boot. The boot loader orders by these and fails
    /// when one is absent, so the projection exposes them for diagnosis.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requires_apps: Option<Vec<String>>,
}

impl From<&Descriptor> for DescriptorJson {
    fn from(described: &Descriptor) -> Self {
        let website = described.website();
        Self {
            capabilities: described
                .capabilities
                .iter()
                .map(|capability| {
                    crate::host::Capability::from_wit(*capability)
                        .name()
                        .to_string()
                })
                .collect(),
            routes: described.routes().into_iter().map(route_json).collect(),
            auth_mode: route_auth_name(&described.auth_mode()).to_string(),
            http_policy: described.http_policy().map(http_policy_json),
            tls_client: described.tls_client().map(tls_client_json),
            tls_server: described.tls_server().map(tls_server_json),
            doctypes: described
                .doctypes()
                .into_iter()
                .map(ConfigDoctype::from)
                .collect(),
            themes: described
                .themes()
                .into_iter()
                .map(ThemeSpec::from)
                .collect(),
            folders: described
                .folders()
                .into_iter()
                .map(WorkspaceFolderSpec::from)
                .collect(),
            workspaces: described
                .workspaces()
                .into_iter()
                .map(workspace_spec)
                .collect(),
            methods: described
                .methods()
                .into_iter()
                .map(MethodSpec::from)
                .collect(),
            form_views: some_or_none(
                described
                    .form_views()
                    .into_iter()
                    .map(form_view_spec)
                    .collect(),
            ),
            dashboards: some_or_none(
                described
                    .dashboards()
                    .into_iter()
                    .map(dashboard_spec)
                    .collect(),
            ),
            widgets: some_or_none(
                described
                    .widgets()
                    .into_iter()
                    .map(widget_def_spec)
                    .collect(),
            ),
            website: if website.is_empty() {
                None
            } else {
                Some(website_spec(&website))
            },
            assets: some_or_none(described.assets().into_iter().map(str::to_string).collect()),
            subscriptions: some_or_none(
                described
                    .subscriptions()
                    .into_iter()
                    .map(|channel| SubscriptionJson {
                        channel: channel.to_string(),
                    })
                    .collect(),
            ),
            config: some_or_none(
                described
                    .config()
                    .into_iter()
                    .map(ConfigJson::from)
                    .collect(),
            ),
            locales: some_or_none(
                described
                    .locales()
                    .into_iter()
                    .map(str::to_string)
                    .collect(),
            ),
            version: described.version.clone(),
            requires_apps: some_or_none(
                described
                    .requires_apps()
                    .into_iter()
                    .map(str::to_string)
                    .collect(),
            ),
        }
    }
}

/// An empty declaration list projects as an absent section.
fn some_or_none<T>(items: Vec<T>) -> Option<Vec<T>> {
    if items.is_empty() { None } else { Some(items) }
}

// -- route projections ------------------------------------------------------

fn route_json(route: &Route) -> RouteJson {
    RouteJson {
        id: route.id.clone(),
        method: route.method.clone(),
        path: route.path.clone(),
        kind: match route.kind {
            RouteKind::Http => "http",
            RouteKind::Stream => "stream",
        }
        .to_string(),
        auth: route.auth.as_ref().map_or_else(
            || "inherit".to_string(),
            |auth| route_auth_name(auth).to_string(),
        ),
        body_limit: route.body_limit,
        tls_server: route.tls_server.is_some(),
        listener: route
            .listener
            .as_ref()
            .and_then(|listener| listener.address.clone()),
    }
}

const fn route_auth_name(auth: &RouteAuth) -> &'static str {
    match auth {
        RouteAuth::None => "none",
        RouteAuth::Session => "session",
        // The token's config key name is not a secret, but it is not part of
        // the public projection either: the Desk only needs the kind.
        RouteAuth::Capability(_) => "capability",
    }
}

fn http_policy_json(policy: &HttpPolicy) -> HttpPolicyJson {
    HttpPolicyJson {
        allowed_hosts: policy.allowed_hosts.clone(),
        allow_private: policy.allow_private,
        max_body: policy.max_body,
        timeout_ms: policy.timeout_ms,
        redirects: redirect_policy_name(policy.redirects).to_string(),
        allow_credentials: policy.allow_credentials,
    }
}

const fn redirect_policy_name(policy: RedirectPolicy) -> &'static str {
    match policy {
        RedirectPolicy::None => "none",
        RedirectPolicy::Limited(_) => "limited",
        RedirectPolicy::Follow => "follow",
    }
}

const fn tls_version_name(version: TlsVersion) -> &'static str {
    match version {
        TlsVersion::Tls12 => "tls12",
        TlsVersion::Tls13 => "tls13",
    }
}

const fn client_auth_name(auth: ClientAuth) -> &'static str {
    match auth {
        ClientAuth::None => "none",
        ClientAuth::Optional => "optional",
        ClientAuth::Required => "required",
    }
}

/// How one piece of TLS material is sourced — **never** its value.
///
/// An inline `pem` is reported as `<redacted>`: the plugin projects this JSON
/// at `/plugins/{name}`, and a private key must not travel with it.
fn material_source(material: &TlsMaterial) -> String {
    match material {
        TlsMaterial::Pem(_) => "pem:<redacted>".to_string(),
        TlsMaterial::Secret(key) => format!("secret:{key}"),
    }
}

fn tls_client_json(client: &TlsClient) -> TlsClientJson {
    TlsClientJson {
        cert: client.cert.as_ref().map(material_source),
        key: client.key.as_ref().map(material_source),
        ca: client.ca.as_ref().map(material_source),
        server_name: client.server_name.clone(),
        alpn: client.alpn.clone(),
        min_version: tls_version_name(client.min_version).to_string(),
        verify: client.verify,
    }
}

fn tls_server_json(server: &TlsServer) -> TlsServerJson {
    TlsServerJson {
        cert: material_source(&server.cert),
        key: material_source(&server.key),
        ca: server.ca.as_ref().map(material_source),
        client_auth: client_auth_name(server.client_auth).to_string(),
        sni: server.sni.clone(),
        alpn: server.alpn.clone(),
        min_version: tls_version_name(server.min_version).to_string(),
    }
}
