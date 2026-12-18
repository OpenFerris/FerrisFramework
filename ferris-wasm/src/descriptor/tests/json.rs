//! `DescriptorJson`: the wire shape `/plugins/{name}` serves.

use crate::descriptor::json::DescriptorJson;
use crate::descriptor::{HostDefinitions, MethodSpec, RouteKind, RouteSpec};
use crate::ferris::framework::descriptor::{Declaration, Descriptor};
use crate::ferris::framework::descriptor_ui::{Theme, WebsiteRoute};
use crate::ferris::framework::types::{
    ClientAuth, HttpPolicy, RedirectPolicy, RouteAuth, TlsClient, TlsMaterial, TlsServer,
    TlsVersion,
};

fn base_fixture() -> Descriptor {
    Descriptor {
        capabilities: Vec::new(),
        declarations: vec![
            Declaration::AuthMode(RouteAuth::None),
            Declaration::Theme(Theme {
                id: "dark".into(),
                label: "Dark".into(),
                dark: true,
                vars: vec![("--background".into(), "oklch(0.1 0 0)".into())],
            }),
            Declaration::Website(WebsiteRoute {
                path: "/blog".into(),
                component: "blog-index".into(),
                kind: "page".into(),
            }),
        ],
        version: None,
    }
}

#[test]
fn declared_locales_are_projected_and_absent_ones_stay_silent() {
    let mut described = base_fixture();
    described
        .declarations
        .push(Declaration::Locale("en".to_string()));
    described
        .declarations
        .push(Declaration::Locale("es".to_string()));
    let json = serde_json::to_value(DescriptorJson::from(&described)).expect("serializes");
    assert_eq!(json.get("locales"), Some(&serde_json::json!(["en", "es"])));
}

#[test]
fn descriptor_json_keeps_the_base_shape_when_slots_are_empty() {
    let mut described = base_fixture();
    described.declarations = vec![Declaration::AuthMode(RouteAuth::None)];
    let json = serde_json::to_value(DescriptorJson::from(&described)).unwrap();
    let obj = json.as_object().expect("projection must be a JSON object");
    assert!(obj.contains_key("capabilities"));
    assert!(obj.contains_key("routes"));
    assert!(obj.contains_key("auth_mode"));
    assert!(obj.contains_key("themes"));
    assert!(obj.contains_key("folders"));
    assert!(obj.contains_key("workspaces"));
    assert!(obj.contains_key("methods"));
    for optional in [
        "http_policy",
        "tls_client",
        "tls_server",
        "form_views",
        "dashboards",
        "widgets",
        "website",
        "assets",
        "subscriptions",
        "locales",
        "version",
        "requires_apps",
    ] {
        assert!(!obj.contains_key(optional), "{optional} must stay silent");
    }
}

fn filled_extension_fixture() -> Descriptor {
    let mut described = base_fixture();
    described.capabilities = vec![
        crate::ferris::framework::types::Capability::Routes,
        crate::ferris::framework::types::Capability::Http,
    ];
    described.declarations = vec![
        Declaration::AuthMode(RouteAuth::Session),
        Declaration::HttpPolicy(HttpPolicy {
            allowed_hosts: vec!["api.example.com".into()],
            allow_private: false,
            max_body: Some(16_777_216),
            timeout_ms: Some(5_000),
            redirects: RedirectPolicy::Limited(3),
            allow_credentials: false,
        }),
        Declaration::TlsClient(TlsClient {
            cert: None,
            key: None,
            ca: Some(TlsMaterial::Secret("ca.pem".into())),
            server_name: Some("peer.example.com".into()),
            alpn: vec!["h2".into()],
            min_version: TlsVersion::Tls13,
            verify: true,
        }),
        Declaration::TlsServer(TlsServer {
            cert: TlsMaterial::Pem("-----BEGIN CERTIFICATE-----".into()),
            key: TlsMaterial::Pem("-----BEGIN PRIVATE KEY-----".into()),
            ca: Some(TlsMaterial::Secret("client-ca.pem".into())),
            client_auth: ClientAuth::Required,
            sni: vec!["app.example.com".into()],
            alpn: Vec::new(),
            min_version: TlsVersion::Tls12,
        }),
        Declaration::Website(WebsiteRoute {
            path: "/blog".into(),
            component: "blog-index".into(),
            kind: "page".into(),
        }),
        Declaration::Asset("ui/invoice-actions.js".to_string()),
        Declaration::Asset("ui/ui.css".to_string()),
        Declaration::Subscription("sensor:east".into()),
        Declaration::RequiresApp("invoicing".into()),
    ];
    described.version = Some("0.1.0".into());
    described
}

#[test]
fn descriptor_json_emits_filled_extension_slots() {
    let described = filled_extension_fixture();
    let definitions = HostDefinitions {
        routes: vec![RouteSpec {
            id: "invoices".into(),
            method: "POST".into(),
            path: "/invoices".into(),
            kind: RouteKind::Http,
            auth: Some(RouteAuth::Session),
            body_limit: Some(1_048_576),
            tls_server: None,
            listener: None,
        }],
        methods: vec![MethodSpec {
            name: "invoice.ping".into(),
            params: vec![("a".into(), "string".into())],
            returns: "string".into(),
            description: "Ping".into(),
            overrides: false,
        }],
    };
    let json =
        serde_json::to_value(DescriptorJson::from(&described).with_host_definitions(&definitions))
            .unwrap();
    let obj = json.as_object().unwrap();
    assert_eq!(obj["capabilities"][0], "routes");
    assert_eq!(obj["routes"][0]["id"], "invoices");
    assert_eq!(obj["routes"][0]["kind"], "http");
    assert_eq!(obj["routes"][0]["auth"], "session");
    assert_eq!(obj["methods"][0]["name"], "invoice.ping");
    assert_eq!(obj["http_policy"]["allowed_hosts"][0], "api.example.com");
    assert_eq!(obj["tls_client"]["min_version"], "tls13");
    assert_eq!(obj["tls_server"]["client_auth"], "required");
    assert_eq!(obj["website"]["routes"][0]["path"], "/blog");
    assert_eq!(obj["website"]["routes"][0]["type"], "page");
    assert_eq!(obj["assets"][0], "ui/invoice-actions.js");
    assert_eq!(obj["subscriptions"][0]["channel"], "sensor:east");
    assert_eq!(obj["version"], "0.1.0");
    assert_eq!(obj["requires_apps"][0], "invoicing");
}

#[test]
fn descriptor_json_redacts_inline_tls_material() {
    let described = filled_extension_fixture();
    let json = serde_json::to_string(&DescriptorJson::from(&described)).unwrap();
    assert!(!json.contains("BEGIN PRIVATE KEY"));
    assert!(!json.contains("BEGIN CERTIFICATE"));
    let obj = serde_json::to_value(DescriptorJson::from(&described)).unwrap();
    assert_eq!(obj["tls_server"]["key"], "pem:<redacted>");
    assert_eq!(obj["tls_server"]["ca"], "secret:client-ca.pem");
}
