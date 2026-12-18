//! Process vs metadata-only classification.

use crate::descriptor::{HostDefinitions, MethodSpec, RouteKind, RouteSpec};
use crate::ferris::framework::descriptor::{Declaration, Descriptor};
use crate::ferris::framework::descriptor_ui::Theme;
use crate::ferris::framework::types::RouteAuth;

fn metadata_only() -> Descriptor {
    Descriptor {
        capabilities: Vec::new(),
        declarations: vec![
            Declaration::AuthMode(RouteAuth::None),
            Declaration::Theme(Theme {
                id: "dark".into(),
                label: "Dark".into(),
                dark: true,
                vars: Vec::new(),
            }),
            Declaration::Locale("en".into()),
        ],
        version: None,
    }
}

#[test]
fn metadata_only_needs_no_process() {
    assert!(!metadata_only().needs_process());
    assert!(!HostDefinitions::default().needs_process());
}

#[test]
fn a_fixture_route_or_method_needs_a_process() {
    let definitions = HostDefinitions {
        routes: vec![RouteSpec {
            id: "ping".into(),
            method: "GET".into(),
            path: "/ping".into(),
            kind: RouteKind::Http,
            auth: None,
            body_limit: None,
            tls_server: None,
            listener: None,
        }],
        methods: Vec::new(),
    };
    assert!(definitions.needs_process());

    let methods = HostDefinitions {
        routes: Vec::new(),
        methods: vec![MethodSpec {
            name: "app.ping".into(),
            params: Vec::new(),
            returns: "string".into(),
            description: String::new(),
            overrides: false,
        }],
    };
    assert!(methods.needs_process());
}

#[test]
fn declared_assets_are_metadata() {
    let mut asset = metadata_only();
    asset.declarations.push(Declaration::Asset("app.js".into()));
    assert!(
        !asset.needs_process(),
        "a declared asset is a static file under `assets/`"
    );
}
