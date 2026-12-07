#![allow(unused_crate_dependencies)]
#![allow(clippy::assert_is_empty, clippy::similar_names, clippy::too_many_lines)]

//! Diagnostics: parse the framework WIT with `wit-parser` to surface layout
//! problems fast (the `bindgen!` macro reports them opaquely).
//!
//! This doubles as a contract guard for the plugin boundary: every host
//! service the guest can import must be declared in the world, every world
//! export the host forwards to must be advertised here, and the shapes the
//! guest compiles against (capabilities, declarations, routes, TLS policy, the
//! stream and datagram lifecycle, the document store and the app world) are
//! pinned field by field, so a host-side rename cannot drift them silently.

use std::collections::BTreeMap;

use wit_parser::{Resolve, Type, TypeDefKind, TypeOwner, WorldItem, WorldKey};

/// Package version every copy of the contract must declare.
const PACKAGE: &str = "package ferris:framework@0.4.5;";

/// The interfaces the contract declares, in declaration order.
const SERVICES: [&str; 16] = [
    "types",
    "data",
    "http",
    "streams",
    "datagrams",
    "dns",
    "platform",
    "config",
    "cache",
    "jobs",
    "pki",
    "process",
    "events",
    "descriptor-ui",
    "descriptor-network",
    "descriptor",
];

/// The interfaces the world imports, in declaration order.
const IMPORTS: [&str; 14] = [
    "types",
    "data",
    "http",
    "streams",
    "datagrams",
    "dns",
    "platform",
    "config",
    "cache",
    "jobs",
    "pki",
    "process",
    "events",
    "descriptor",
];

/// Flatten a world's imports and exports into a `name -> item` map, resolving
/// the display name from either key form (`WorldKey::Name` for named/inline
/// items, or the interface's own name for `WorldKey::Interface`).
fn items<'a>(ctx: &'a Resolve, world: &'a wit_parser::World) -> BTreeMap<String, &'a WorldItem> {
    let mut map: BTreeMap<String, &'a WorldItem> = BTreeMap::new();
    for (key, item) in world.imports.iter().chain(world.exports.iter()) {
        let name = match key {
            WorldKey::Name(name) => name.clone(),
            WorldKey::Interface(id) => ctx.interfaces[*id]
                .name
                .clone()
                .unwrap_or_else(|| "(inline interface)".to_string()),
        };
        if matches!(map.get(&name), Some(WorldItem::Interface { .. })) {
            continue;
        }
        map.insert(name, item);
    }
    map
}

/// Display names of the functions an imported service interface declares.
fn interface_fns<'a>(
    ctx: &'a Resolve,
    items: &BTreeMap<String, &'a WorldItem>,
    service: &str,
) -> Vec<&'a str> {
    let item = items
        .get(service)
        .unwrap_or_else(|| panic!("import `{service}` missing from the world"));
    match item {
        WorldItem::Interface { id, .. } => ctx.interfaces[*id]
            .functions
            .keys()
            .map(String::as_str)
            .collect(),
        other => panic!("`{service}` is not an interface import: {other:?}"),
    }
}

/// The interface behind an imported world item.
fn iface<'a>(
    ctx: &'a Resolve,
    items: &BTreeMap<String, &'a WorldItem>,
    service: &str,
) -> &'a wit_parser::Interface {
    match items.get(service) {
        Some(WorldItem::Interface { id, .. }) => &ctx.interfaces[*id],
        other => panic!("`{service}` is not an interface import: {other:?}"),
    }
}

/// One function of an interface, panicking with its name when absent.
fn func<'a>(iface: &'a wit_parser::Interface, name: &str) -> &'a wit_parser::Function {
    iface
        .functions
        .get(name)
        .unwrap_or_else(|| panic!("`{name}` missing from the interface"))
}

/// The interface named `name` anywhere in the resolve (for the descriptor
/// sub-interfaces and types used through `use`).
fn interface<'a>(ctx: &'a Resolve, name: &str) -> &'a wit_parser::Interface {
    ctx.interfaces
        .iter()
        .find_map(|(_, i)| (i.name.as_deref() == Some(name)).then_some(i))
        .unwrap_or_else(|| panic!("interface `{name}` missing from the resolve"))
}

/// `(name, rendered type)` pairs of a record's fields, in declaration order.
fn record_fields<'a>(
    ctx: &'a Resolve,
    iface: &'a wit_parser::Interface,
    name: &str,
) -> Vec<(&'a str, String)> {
    let def = iface
        .types
        .get(name)
        .unwrap_or_else(|| panic!("record `{name}` missing from the interface"));
    let TypeDefKind::Record(record) = &ctx.types[*def].kind else {
        panic!("`{name}` is not a record");
    };
    record
        .fields
        .iter()
        .map(|f| (f.name.as_str(), type_str(ctx, &f.ty)))
        .collect()
}

/// `(name, rendered payload)` pairs of a variant's cases, in declaration order
/// (`None` for a payload-less case).
fn variant_cases<'a>(
    ctx: &'a Resolve,
    iface: &'a wit_parser::Interface,
    name: &str,
) -> Vec<(&'a str, Option<String>)> {
    let def = iface
        .types
        .get(name)
        .unwrap_or_else(|| panic!("variant `{name}` missing from the interface"));
    let TypeDefKind::Variant(variant) = &ctx.types[*def].kind else {
        panic!("`{name}` is not a variant");
    };
    variant
        .cases
        .iter()
        .map(|case| {
            (
                case.name.as_str(),
                case.ty.as_ref().map(|t| type_str(ctx, t)),
            )
        })
        .collect()
}

/// Case names of an enum, in declaration order.
fn enum_cases<'a>(ctx: &'a Resolve, iface: &'a wit_parser::Interface, name: &str) -> Vec<&'a str> {
    let def = iface
        .types
        .get(name)
        .unwrap_or_else(|| panic!("enum `{name}` missing from the interface"));
    let TypeDefKind::Enum(enumeration) = &ctx.types[*def].kind else {
        panic!("`{name}` is not an enum");
    };
    enumeration.cases.iter().map(|c| c.name.as_str()).collect()
}

/// `(name, rendered type)` pairs of a function's parameters.
fn param_strs<'a>(ctx: &'a Resolve, f: &'a wit_parser::Function) -> Vec<(&'a str, String)> {
    f.params
        .iter()
        .map(|p| (p.name.as_str(), type_str(ctx, &p.ty)))
        .collect()
}

/// The rendered ok/err types of a `result<ok, err>` return (`None` for `_`).
fn result_types<'a>(
    ctx: &'a Resolve,
    f: &'a wit_parser::Function,
) -> (Option<String>, Option<String>) {
    let ret = f
        .result
        .unwrap_or_else(|| panic!("`{}` returns nothing", f.name));
    let Type::Id(id) = ret else {
        panic!("`{}` does not return a result: {ret:?}", f.name);
    };
    let TypeDefKind::Result(res) = &ctx.types[id].kind else {
        panic!("`{}` does not return a result", f.name);
    };
    (
        res.ok.as_ref().map(|t| type_str(ctx, t)),
        res.err.as_ref().map(|t| type_str(ctx, t)),
    )
}

/// The `ferris-app` world from a parsed resolve.
fn framework_world(ctx: &Resolve) -> &wit_parser::World {
    ctx.worlds
        .iter()
        .find_map(|(_, w)| (w.name == "ferris-app").then_some(w))
        .unwrap_or_else(|| panic!("world `ferris-app` not found"))
}

/// `(interface, type)` display name of a named WIT type.
///
/// A world-level or interface-level `use` re-exports the type as an alias;
/// follow those aliases to the interface definition.
fn type_name<'a>(ctx: &'a Resolve, ty: &Type) -> (&'a str, &'a str) {
    let mut current = ty;
    loop {
        let Type::Id(id) = current else {
            panic!("expected a named type, got {current:?}");
        };
        let def = &ctx.types[*id];
        match (&def.owner, &def.kind) {
            (TypeOwner::Interface(iface), _) => {
                return (
                    ctx.interfaces[*iface].name.as_deref().unwrap_or("(inline)"),
                    def.name.as_deref().unwrap_or("(anonymous)"),
                );
            }
            (_, TypeDefKind::Type(alias)) => current = alias,
            (owner, _) => panic!(
                "`{}` is neither an interface type nor an alias (owner {owner:?})",
                def.name.as_deref().unwrap_or("(anonymous)")
            ),
        }
    }
}

/// Render a WIT type the way the source writes it — enough of a grammar for
/// the shapes the boundary uses (`wit_parser::Type` has no `Display`).
fn type_str(ctx: &Resolve, ty: &Type) -> String {
    match ty {
        Type::Bool => "bool".to_string(),
        Type::U8 => "u8".to_string(),
        Type::U16 => "u16".to_string(),
        Type::U32 => "u32".to_string(),
        Type::U64 => "u64".to_string(),
        Type::S8 => "s8".to_string(),
        Type::S16 => "s16".to_string(),
        Type::S32 => "s32".to_string(),
        Type::S64 => "s64".to_string(),
        Type::F32 => "f32".to_string(),
        Type::F64 => "f64".to_string(),
        Type::Char => "char".to_string(),
        Type::String => "string".to_string(),
        Type::ErrorContext => "error-context".to_string(),
        Type::Id(id) => {
            let def = &ctx.types[*id];
            match &def.kind {
                TypeDefKind::List(inner) => format!("list<{}>", type_str(ctx, inner)),
                TypeDefKind::Tuple(tuple) => format!(
                    "tuple<{}>",
                    tuple
                        .types
                        .iter()
                        .map(|t| type_str(ctx, t))
                        .collect::<Vec<_>>()
                        .join(", ")
                ),
                TypeDefKind::Option(inner) => format!("option<{}>", type_str(ctx, inner)),
                TypeDefKind::Stream(Some(inner)) => format!("stream<{}>", type_str(ctx, inner)),
                TypeDefKind::Stream(None) => "stream".to_string(),
                TypeDefKind::Future(Some(inner)) => format!("future<{}>", type_str(ctx, inner)),
                TypeDefKind::Future(None) => "future".to_string(),
                _ => def
                    .name
                    .clone()
                    .unwrap_or_else(|| "(anonymous)".to_string()),
            }
        }
    }
}

/// The `package …;` declaration of a contract source, which follows the banner
/// comment (so the file does not literally *start* with it).
fn declared_package(source: &str) -> Option<&str> {
    source
        .lines()
        .map(str::trim)
        .find(|line| line.starts_with("package "))
}

/// The interfaces a world imports directly, from the source's `import <name>;`
/// lines, in declaration order.
///
/// `Resolve::worlds[…].imports` also carries the interfaces pulled in
/// transitively by `descriptor` (its `descriptor-ui`/`descriptor-network` uses),
/// so it cannot answer "how many does the world declare?" by itself.
fn declared_imports(source: &str) -> Vec<&str> {
    source
        .lines()
        .map(str::trim)
        .filter_map(|line| line.strip_prefix("import ")?.strip_suffix(';'))
        .collect()
}

/// The exported top-level functions of the world, in declaration order.
fn export_fns(world: &wit_parser::World) -> Vec<&str> {
    world
        .exports
        .iter()
        .filter_map(|(_, item)| match item {
            WorldItem::Function(f) => Some(f.name.as_str()),
            _ => None,
        })
        .collect()
}

/// Parse the framework contract once per test.
fn resolve() -> Resolve {
    let mut ctx = Resolve::default();
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/wit/ferris.wit");
    ctx.push_path(path)
        .unwrap_or_else(|e| panic!("wit parse failed on {path}: {e}"));
    ctx
}

#[test]
fn framework_wit_parses() {
    let ctx = resolve();

    // Exactly one world, and exactly the declared interfaces.
    assert_eq!(ctx.worlds.len(), 1, "the contract declares one world");
    let declared: Vec<&str> = ctx
        .interfaces
        .iter()
        .filter_map(|(_, i)| i.name.as_deref())
        .collect();
    let mut declared_sorted = declared.clone();
    let mut expected = SERVICES.to_vec();
    declared_sorted.sort_unstable();
    expected.sort_unstable();
    assert_eq!(
        declared_sorted, expected,
        "the contract declares the focused interfaces"
    );

    let world = framework_world(&ctx);
    let imports = items(&ctx, world);

    for service in IMPORTS {
        assert!(
            imports.contains_key(service),
            "missing import `{service}` in world `ferris-app`"
        );
    }

    assert_eq!(
        export_fns(world),
        vec![
            "describe",
            "handle-request",
            "doctype-event",
            "handle-stream",
            "handle-stream-event",
            "handle-datagram",
            "handle-job",
            "ui-asset",
            "ui-widget",
        ],
        "world `ferris-app` exports"
    );

    assert_eq!(
        interface_fns(&ctx, &imports, "data"),
        vec![
            "list",
            "list-json",
            "get",
            "write",
            "apply",
            "count",
            "aggregate",
            "next-name",
            "rename",
            "set-status",
            "meta",
            "field-types",
            "doctypes",
            "call",
        ]
    );
    assert_eq!(interface_fns(&ctx, &imports, "http"), vec!["send"]);
    assert_eq!(
        interface_fns(&ctx, &imports, "streams"),
        vec![
            "connect",
            "listen",
            "send",
            "close",
            "describe",
            "read-state",
            "write-state",
        ]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "datagrams"),
        vec![
            "udp-connect",
            "udp-listen",
            "udp-send",
            "udp-close",
            "raw-open",
            "raw-send",
            "raw-close",
        ]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "dns"),
        vec!["serve", "update", "stop"]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "platform"),
        vec![
            "current-user",
            "can",
            "grants",
            "features",
            "context",
            "log"
        ]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "config"),
        vec!["get", "set", "list", "delete"]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "cache"),
        vec!["get", "set", "delete", "clear"]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "jobs"),
        vec![
            "schedule",
            "enqueue",
            "enqueue-id",
            "status",
            "cancel",
            "list"
        ]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "pki"),
        vec!["sign", "ca", "revoke", "is-revoked"]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "process"),
        vec!["run", "spawn", "wait", "kill"]
    );
    assert_eq!(
        interface_fns(&ctx, &imports, "events"),
        vec!["publish", "notify"]
    );

    // Pure vocabulary interfaces carry no functions.
    assert!(interface_fns(&ctx, &imports, "types").is_empty());
    assert!(interface_fns(&ctx, &imports, "descriptor").is_empty());

    let source = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/wit/ferris.wit"))
        .expect("the wit file is readable");
    assert_eq!(
        declared_imports(&source),
        IMPORTS,
        "world `ferris-app` declares exactly the fourteen imports, in order"
    );
    assert_eq!(
        declared_package(&source),
        Some(PACKAGE),
        "the contract must declare the framework package: {:?}",
        source.lines().next().unwrap_or("<empty>")
    );
}

/// The classified failure is the whole error taxonomy: a guest branches on the
/// variant and the host maps it to a status without parsing text. All nine
/// cases and their payloads are pinned, including the two `501` cases the host
/// used to fold into `internal`.
#[test]
fn error_taxonomy_is_pinned() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let types = iface(&ctx, &imports, "types");

    assert_eq!(
        variant_cases(&ctx, types, "error"),
        vec![
            ("not-found", Some("string".to_string())),
            ("permission-denied", Some("string".to_string())),
            ("validation-failed", Some("string".to_string())),
            ("conflict", Some("string".to_string())),
            ("rate-limited", Some("u32".to_string())),
            ("timeout", Some("string".to_string())),
            ("unsupported", Some("string".to_string())),
            ("unimplemented", Some("string".to_string())),
            ("internal", Some("string".to_string())),
        ],
        "the nine `types.error` variants, in WIT order"
    );
}

/// 0.4.0 makes the nine world exports `async func` and every imported function
/// `async func` as well.
///
/// The lift kind is part of the contract: the host drives an async call as a
/// concurrent guest task (`Store::run_concurrent`), which is what lets a guest
/// suspend on WASI p3 I/O. The imports are async in both directions: the guest
/// awaits them and the host-side binding may await database, network or job
/// work without parking a worker while the guest is suspended.
#[test]
fn world_exports_and_imports_are_async() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let world_items = items(&ctx, world);

    let exports: Vec<&str> = export_fns(world);
    assert_eq!(exports.len(), 9, "the world exports nine functions");
    for name in exports {
        let Some(WorldItem::Function(function)) = world_items.get(name) else {
            panic!("export `{name}` is not a freestanding function");
        };
        assert!(
            function.kind.is_async(),
            "export `{name}` must be declared `async func`: a sync lift cannot suspend on p3 I/O"
        );
    }

    for service in IMPORTS {
        for (name, function) in &iface(&ctx, &world_items, service).functions {
            assert!(
                function.kind.is_async(),
                "import `{service}.{name}` must be declared `async func`: an audit of the imported \
                 surface must not leave a synchronous host call that parks a worker"
            );
        }
    }
}

/// The typed request boundary: the matched route id plus the typed inbound
/// request and the app's typed response, both from `types`. The bodies are
/// `stream<u8>`, not buffered lists.
#[test]
fn handle_request_is_typed() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);

    let handle_request = match imports.get("handle-request") {
        Some(WorldItem::Function(f)) => f,
        other => panic!("`handle-request` is not a function export: {other:?}"),
    };
    assert_eq!(
        param_strs(&ctx, handle_request),
        vec![
            ("route-id", "string".to_string()),
            ("req", "request".to_string()),
        ],
        "handle-request takes the matched route id and the typed request"
    );
    assert_eq!(
        result_types(&ctx, handle_request),
        (Some("response".to_string()), Some("error".to_string())),
        "handle-request returns `result<types::response, types::error>`"
    );
    let Type::Id(req_id) = handle_request.params[1].ty else {
        panic!("handle-request's second parameter is not a named type");
    };
    assert_eq!(
        type_name(&ctx, &Type::Id(req_id)),
        ("types", "request"),
        "handle-request's parameter must be the typed inbound request record"
    );
    let ret = handle_request
        .result
        .unwrap_or_else(|| panic!("handle-request returns nothing"));
    let Type::Id(ret_id) = ret else {
        panic!("handle-request must return `result<response, error>`: {ret:?}");
    };
    let TypeDefKind::Result(res) = &ctx.types[ret_id].kind else {
        panic!("handle-request does not return a result");
    };
    assert_eq!(
        type_name(&ctx, &res.ok.expect("ok type")),
        ("types", "response"),
        "handle-request ok type is the app response, not the outbound `http` one"
    );

    let types = iface(&ctx, &imports, "types");
    assert_eq!(
        record_fields(&ctx, types, "request"),
        vec![
            ("method", "string".to_string()),
            ("path", "string".to_string()),
            ("query", "string".to_string()),
            ("headers", "list<tuple<string, string>>".to_string()),
            ("body", "stream<u8>".to_string()),
            ("client-identity", "option<client-identity>".to_string()),
        ],
        "request fields"
    );
    assert_eq!(
        record_fields(&ctx, types, "response"),
        vec![
            ("status", "u16".to_string()),
            ("headers", "list<tuple<string, string>>".to_string()),
            ("body", "stream<u8>".to_string()),
        ],
        "the app response carries a streamed body"
    );
    assert_eq!(
        record_fields(&ctx, types, "client-identity"),
        vec![
            ("subject", "string".to_string()),
            ("common-name", "option<string>".to_string()),
            ("fingerprint", "string".to_string()),
            ("issuer", "string".to_string()),
        ],
        "client-identity fields"
    );
}

/// Only the app's own inbound request and outbound response are streamed.
/// Outbound HTTP keeps `list<u8>` bodies under the host's size policy, and the
/// two `response` records stay distinct types (one per interface).
#[test]
fn app_bodies_are_streams_and_outbound_http_stays_buffered() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let types = iface(&ctx, &imports, "types");
    let http = iface(&ctx, &imports, "http");

    assert_eq!(
        record_fields(&ctx, types, "request")
            .into_iter()
            .find(|(name, _)| *name == "body"),
        Some(("body", "stream<u8>".to_string())),
        "types.request.body must be a `stream<u8>`"
    );
    assert_eq!(
        record_fields(&ctx, types, "response")
            .into_iter()
            .find(|(name, _)| *name == "body"),
        Some(("body", "stream<u8>".to_string())),
        "types.response.body must be a `stream<u8>`"
    );
    assert_eq!(
        record_fields(&ctx, http, "request")
            .into_iter()
            .find(|(name, _)| *name == "body"),
        Some(("body", "option<list<u8>>".to_string())),
        "outbound http.request.body stays a buffered `option<list<u8>>`"
    );
    assert_eq!(
        record_fields(&ctx, http, "response")
            .into_iter()
            .find(|(name, _)| *name == "body"),
        Some(("body", "list<u8>".to_string())),
        "outbound http.response.body stays a buffered `list<u8>`"
    );

    let app_response = types
        .types
        .get("response")
        .unwrap_or_else(|| panic!("types.response is missing"));
    let outbound_response = http
        .types
        .get("response")
        .unwrap_or_else(|| panic!("http.response is missing"));
    assert_ne!(
        app_response, outbound_response,
        "the app response and the outbound http response are distinct records"
    );
}

/// `describe` exports the typed `descriptor`: capabilities and one flat list of
/// declarations. The declaration kinds are the whole app surface.
#[test]
fn describe_is_typed() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);

    let describe = match imports.get("describe") {
        Some(WorldItem::Function(f)) => f,
        other => panic!("`describe` is not a function export: {other:?}"),
    };
    assert!(describe.params.is_empty());
    assert_eq!(
        result_types(&ctx, describe),
        (Some("descriptor".to_string()), Some("error".to_string()))
    );

    let descriptor = interface(&ctx, "descriptor");
    assert_eq!(
        record_fields(&ctx, descriptor, "descriptor"),
        vec![
            ("capabilities", "list<capability>".to_string()),
            ("declarations", "list<declaration>".to_string()),
            ("version", "option<string>".to_string()),
        ],
        "descriptor record fields"
    );
    assert_eq!(
        variant_cases(&ctx, descriptor, "declaration"),
        vec![
            ("route", Some("route".to_string())),
            ("theme", Some("theme".to_string())),
            ("folder", Some("folder".to_string())),
            ("workspace", Some("workspace".to_string())),
            ("method", Some("method".to_string())),
            ("form-view", Some("form-view".to_string())),
            ("widget", Some("widget-def".to_string())),
            ("dashboard", Some("dashboard".to_string())),
            ("website", Some("website-route".to_string())),
            ("config", Some("config-item".to_string())),
            ("locale", Some("string".to_string())),
            ("asset", Some("string".to_string())),
            ("subscription", Some("string".to_string())),
            ("auth-mode", Some("route-auth".to_string())),
            ("http-policy", Some("http-policy".to_string())),
            ("tls-client", Some("tls-client".to_string())),
            ("tls-server", Some("tls-server".to_string())),
            ("requires-app", Some("string".to_string())),
        ]
    );
}

/// The explicit sandbox: capabilities, the network declarations and their TLS
/// and policy vocabulary.
#[test]
fn capabilities_and_routes_are_declarative() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let types = iface(&ctx, &imports, "types");
    let network = interface(&ctx, "descriptor-network");

    assert_eq!(
        enum_cases(&ctx, types, "capability"),
        vec![
            "routes",
            "http",
            "http-unrestricted",
            "tls-client",
            "tls-server",
            "streams",
            "streams-listen",
            "docstore-read",
            "docstore-write",
            "filesystem",
            "overrides",
            "pki",
            "scheduler",
            "config",
            "notifications",
            "pubsub",
            "udp",
            "dns-server",
            "raw-sockets",
            "process",
            "threads",
        ],
        "capability enum"
    );
    assert_eq!(
        record_fields(&ctx, types, "grant-set"),
        vec![("capabilities", "list<capability>".to_string())]
    );
    assert_eq!(
        variant_cases(&ctx, types, "route-auth"),
        vec![
            ("none", None),
            ("session", None),
            ("capability", Some("string".to_string())),
        ]
    );
    assert_eq!(
        record_fields(&ctx, network, "route"),
        vec![
            ("id", "string".to_string()),
            ("method", "string".to_string()),
            ("path", "string".to_string()),
            ("kind", "route-kind".to_string()),
            ("auth", "option<route-auth>".to_string()),
            ("body-limit", "option<u32>".to_string()),
            ("tls-server", "option<tls-server>".to_string()),
            ("listener", "option<stream-listen>".to_string()),
        ]
    );
    assert_eq!(
        enum_cases(&ctx, network, "route-kind"),
        vec!["http", "stream"]
    );

    assert_eq!(
        record_fields(&ctx, types, "http-policy"),
        vec![
            ("allowed-hosts", "list<string>".to_string()),
            ("allow-private", "bool".to_string()),
            ("max-body", "option<u64>".to_string()),
            ("timeout-ms", "option<u32>".to_string()),
            ("redirects", "redirect-policy".to_string()),
            ("allow-credentials", "bool".to_string()),
        ]
    );
    assert_eq!(
        variant_cases(&ctx, types, "redirect-policy"),
        vec![
            ("none", None),
            ("limited", Some("u8".to_string())),
            ("follow", None),
        ]
    );
    assert_eq!(
        variant_cases(&ctx, types, "tls-material"),
        vec![
            ("pem", Some("string".to_string())),
            ("secret", Some("string".to_string())),
        ]
    );
    assert_eq!(
        enum_cases(&ctx, types, "tls-version"),
        vec!["tls12", "tls13"]
    );
    assert_eq!(
        enum_cases(&ctx, types, "client-auth"),
        vec!["none", "optional", "required"]
    );
    assert_eq!(
        record_fields(&ctx, types, "tls-client"),
        vec![
            ("cert", "option<tls-material>".to_string()),
            ("key", "option<tls-material>".to_string()),
            ("ca", "option<tls-material>".to_string()),
            ("server-name", "option<string>".to_string()),
            ("alpn", "list<string>".to_string()),
            ("min-version", "tls-version".to_string()),
            ("verify", "bool".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, types, "tls-server"),
        vec![
            ("cert", "tls-material".to_string()),
            ("key", "tls-material".to_string()),
            ("ca", "option<tls-material>".to_string()),
            ("client-auth", "client-auth".to_string()),
            ("sni", "list<string>".to_string()),
            ("alpn", "list<string>".to_string()),
            ("min-version", "tls-version".to_string()),
        ]
    );
    assert_eq!(
        enum_cases(&ctx, types, "stream-transport"),
        vec!["websocket", "tcp", "tls", "udp", "raw", "icmp"]
    );
    assert_eq!(
        record_fields(&ctx, types, "stream-listen"),
        vec![
            ("transport", "stream-transport".to_string()),
            ("address", "option<string>".to_string()),
            ("port", "option<u16>".to_string()),
            ("tls", "option<tls-server>".to_string()),
            ("auth", "option<route-auth>".to_string()),
            ("max-frame", "option<u32>".to_string()),
            ("idle-timeout-seconds", "option<u32>".to_string()),
        ]
    );
}

/// The document store has one write primitive and one batch. `document` is the
/// wire record; `write-op` carries kind, body and disposition.
#[test]
fn data_surface_has_one_write_and_one_batch() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let data = iface(&ctx, &imports, "data");

    assert_eq!(
        param_strs(&ctx, func(data, "write")),
        vec![("write", "write-op".to_string())]
    );
    assert_eq!(
        result_types(&ctx, func(data, "write")),
        (
            Some("option<document>".to_string()),
            Some("error".to_string())
        )
    );
    assert_eq!(
        param_strs(&ctx, func(data, "apply")),
        vec![
            ("ops", "list<write-op>".to_string()),
            ("idempotency-key", "option<string>".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(data, "apply")),
        (
            Some("list<option<document>>".to_string()),
            Some("error".to_string())
        )
    );
    assert_eq!(
        record_fields(&ctx, data, "write-op"),
        vec![
            ("kind", "op-kind".to_string()),
            ("doctype", "string".to_string()),
            ("name", "option<string>".to_string()),
            ("ref", "option<string>".to_string()),
            ("data", "option<string>".to_string()),
            ("expected-version", "option<string>".to_string()),
            ("disposition", "write-disposition".to_string()),
        ]
    );
    assert_eq!(
        enum_cases(&ctx, data, "op-kind"),
        vec!["create", "update", "upsert", "delete", "submit", "cancel"]
    );
    assert_eq!(
        enum_cases(&ctx, data, "write-disposition"),
        vec!["emit-events", "silent"]
    );

    assert_eq!(
        param_strs(&ctx, func(data, "get")),
        vec![
            ("doctype", "string".to_string()),
            ("names", "list<string>".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(data, "get")),
        (
            Some("list<option<document>>".to_string()),
            Some("error".to_string())
        )
    );

    assert_eq!(
        record_fields(&ctx, data, "document"),
        vec![
            ("name", "string".to_string()),
            ("doctype", "string".to_string()),
            ("owner", "string".to_string()),
            ("docstatus", "string".to_string()),
            ("data", "string".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, data, "filter"),
        vec![
            ("field", "string".to_string()),
            ("op", "op".to_string()),
            ("value", "string".to_string()),
        ]
    );
    assert_eq!(
        enum_cases(&ctx, data, "op"),
        vec![
            "eq", "ne", "like", "in", "gt", "gte", "lt", "lte", "between"
        ]
    );
    assert_eq!(
        record_fields(&ctx, data, "sort"),
        vec![
            ("field", "string".to_string()),
            ("desc", "bool".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, data, "query"),
        vec![
            ("filters", "list<filter>".to_string()),
            ("or-groups", "option<list<list<filter>>>".to_string()),
            ("search", "option<string>".to_string()),
            ("order-by", "list<sort>".to_string()),
            ("limit", "option<u32>".to_string()),
            ("offset", "option<u32>".to_string()),
            ("fields", "option<list<string>>".to_string()),
        ]
    );
    assert_eq!(
        param_strs(&ctx, func(data, "list-json")),
        vec![
            ("doctype", "string".to_string()),
            ("request", "string".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(data, "list-json")),
        (Some("string".to_string()), Some("error".to_string()))
    );
    assert_eq!(
        record_fields(&ctx, data, "aggregate-spec"),
        vec![
            ("fn", "aggregate-fn".to_string()),
            ("field", "string".to_string()),
            ("alias", "option<string>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, data, "aggregate-row"),
        vec![
            ("group", "list<tuple<string, string>>".to_string()),
            ("values", "list<tuple<string, string>>".to_string()),
        ]
    );
}

/// The focused network interfaces: HTTP, byte streams, datagrams, DNS and
/// events.
#[test]
fn network_interfaces_are_focused() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let http = iface(&ctx, &imports, "http");
    let streams = iface(&ctx, &imports, "streams");
    let datagrams = iface(&ctx, &imports, "datagrams");
    let dns = iface(&ctx, &imports, "dns");
    let events = iface(&ctx, &imports, "events");

    assert_eq!(
        record_fields(&ctx, http, "request"),
        vec![
            ("method", "string".to_string()),
            ("url", "string".to_string()),
            ("headers", "headers".to_string()),
            ("body", "option<list<u8>>".to_string()),
            ("timeout-ms", "option<u32>".to_string()),
            ("redirects", "option<redirect-policy>".to_string()),
            ("tls", "option<tls-client>".to_string()),
            ("policy", "option<http-policy>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, http, "response"),
        vec![
            ("status", "u16".to_string()),
            ("headers", "headers".to_string()),
            ("body", "list<u8>".to_string()),
        ]
    );
    assert_eq!(
        param_strs(&ctx, func(http, "send")),
        vec![("request", "request".to_string())]
    );

    assert_eq!(
        record_fields(&ctx, streams, "stream-info"),
        vec![
            ("transport", "string".to_string()),
            ("peer", "string".to_string()),
            ("auth-required", "bool".to_string()),
            ("created-at", "u64".to_string()),
            ("bytes-received", "u64".to_string()),
            ("client-identity", "option<client-identity>".to_string()),
            ("registration-id", "string".to_string()),
            ("listener", "option<string>".to_string()),
            ("protocol", "option<string>".to_string()),
            ("local-addr", "option<string>".to_string()),
            ("remote-addr", "option<string>".to_string()),
            ("port", "option<u16>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, streams, "connect-spec"),
        vec![
            ("transport", "stream-transport".to_string()),
            ("uri", "string".to_string()),
            ("address", "option<string>".to_string()),
            ("port", "option<u16>".to_string()),
            ("tls", "option<tls-client>".to_string()),
            ("policy", "option<http-policy>".to_string()),
            ("max-frame", "option<u32>".to_string()),
            ("idle-timeout-seconds", "option<u32>".to_string()),
        ]
    );

    assert_eq!(
        record_fields(&ctx, datagrams, "udp-spec"),
        vec![
            ("address", "string".to_string()),
            ("port", "option<u16>".to_string()),
            ("local-address", "option<string>".to_string()),
            ("local-port", "option<u16>".to_string()),
            ("broadcast", "bool".to_string()),
            ("ttl", "option<u8>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, datagrams, "udp-listener"),
        vec![
            ("address", "option<string>".to_string()),
            ("port", "option<u16>".to_string()),
            ("broadcast", "bool".to_string()),
            ("max-datagram", "option<u32>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, datagrams, "raw-spec"),
        vec![
            ("transport", "stream-transport".to_string()),
            ("address", "option<string>".to_string()),
            ("port", "option<u16>".to_string()),
            ("ip-protocol", "option<u8>".to_string()),
        ]
    );
    assert_eq!(
        param_strs(&ctx, func(datagrams, "udp-send")),
        vec![
            ("stream-id", "string".to_string()),
            ("datagram", "list<u8>".to_string()),
            ("peer", "option<string>".to_string()),
        ]
    );
    assert_eq!(
        param_strs(&ctx, func(datagrams, "raw-send")),
        vec![
            ("stream-id", "string".to_string()),
            ("packet", "list<u8>".to_string()),
            ("destination", "option<string>".to_string()),
        ]
    );
    for (name, param) in [
        ("udp-close", "stream-id"),
        ("raw-close", "stream-id"),
        ("stop", "listener-id"),
    ] {
        let f = if name == "stop" {
            func(dns, name)
        } else {
            func(datagrams, name)
        };
        assert!(f.result.is_none(), "`{name}` must not return a result");
        assert_eq!(param_strs(&ctx, f), vec![(param, "string".to_string())]);
    }

    assert_eq!(
        enum_cases(&ctx, dns, "record-type"),
        vec!["a", "aaaa", "cname", "mx", "txt", "srv", "ptr", "ns", "soa"]
    );
    assert_eq!(
        record_fields(&ctx, dns, "record"),
        vec![
            ("name", "string".to_string()),
            ("type", "record-type".to_string()),
            ("ttl", "u32".to_string()),
            ("data", "string".to_string()),
            ("priority", "option<u16>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, dns, "soa"),
        vec![
            ("primary-ns", "string".to_string()),
            ("admin", "string".to_string()),
            ("serial", "u32".to_string()),
            ("refresh", "u32".to_string()),
            ("retry", "u32".to_string()),
            ("expire", "u32".to_string()),
            ("minimum-ttl", "u32".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, dns, "zone"),
        vec![
            ("origin", "string".to_string()),
            ("address", "option<string>".to_string()),
            ("port", "option<u16>".to_string()),
            ("records", "list<record>".to_string()),
            ("soa", "option<soa>".to_string()),
        ]
    );
    assert_eq!(
        param_strs(&ctx, func(dns, "serve")),
        vec![("zone", "zone".to_string())]
    );
    assert_eq!(
        param_strs(&ctx, func(dns, "update")),
        vec![
            ("listener-id", "string".to_string()),
            ("zone", "zone".to_string()),
        ]
    );

    assert_eq!(
        param_strs(&ctx, func(events, "publish")),
        vec![
            ("channel", "string".to_string()),
            ("event-type", "string".to_string()),
            ("payload", "string".to_string()),
        ]
    );
    assert_eq!(
        param_strs(&ctx, func(events, "notify")),
        vec![
            ("to", "string".to_string()),
            ("channel", "string".to_string()),
            ("title", "string".to_string()),
            ("message", "string".to_string()),
        ]
    );
}

/// Identity, config, cache, jobs, PKI and process are focused interfaces in
/// place of the former single `platform` surface.
#[test]
fn platform_config_jobs_pki_and_process_are_focused() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let platform = iface(&ctx, &imports, "platform");
    let config = iface(&ctx, &imports, "config");
    let cache = iface(&ctx, &imports, "cache");
    let jobs = iface(&ctx, &imports, "jobs");
    let pki = iface(&ctx, &imports, "pki");
    let process = iface(&ctx, &imports, "process");

    assert_eq!(
        record_fields(&ctx, platform, "permission-check"),
        vec![
            ("doctype", "string".to_string()),
            ("action", "string".to_string()),
            ("name", "option<string>".to_string()),
        ]
    );
    assert_eq!(
        param_strs(&ctx, func(platform, "can")),
        vec![("checks", "list<permission-check>".to_string())]
    );
    assert_eq!(
        result_types(&ctx, func(platform, "can")),
        (Some("list<bool>".to_string()), Some("error".to_string()))
    );
    assert_eq!(
        result_types(&ctx, func(platform, "grants")),
        (Some("grant-set".to_string()), Some("error".to_string()))
    );
    assert!(func(platform, "current-user").params.is_empty());
    assert_eq!(
        record_fields(&ctx, platform, "execution-context"),
        vec![
            ("site", "string".to_string()),
            ("locale", "string".to_string()),
            ("timezone", "string".to_string()),
            ("request-id", "option<string>".to_string()),
            ("job-id", "option<string>".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(platform, "context")),
        (
            Some("execution-context".to_string()),
            Some("error".to_string())
        )
    );
    assert_eq!(
        param_strs(&ctx, func(platform, "log")),
        vec![
            ("level", "string".to_string()),
            ("message", "string".to_string()),
        ]
    );

    assert_eq!(
        param_strs(&ctx, func(config, "get")),
        vec![("key", "string".to_string())]
    );
    assert_eq!(
        param_strs(&ctx, func(config, "set")),
        vec![
            ("key", "string".to_string()),
            ("value", "string".to_string()),
        ]
    );
    assert!(func(config, "list").params.is_empty());
    assert_eq!(
        param_strs(&ctx, func(config, "delete")),
        vec![("key", "string".to_string())]
    );

    assert_eq!(
        param_strs(&ctx, func(cache, "set")),
        vec![
            ("key", "string".to_string()),
            ("value", "string".to_string()),
            ("ttl-seconds", "option<u32>".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(cache, "delete")),
        (Some("bool".to_string()), Some("error".to_string()))
    );

    assert_eq!(
        record_fields(&ctx, jobs, "job-state"),
        vec![
            ("id", "string".to_string()),
            ("status", "string".to_string()),
            ("error", "option<string>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, jobs, "schedule-info"),
        vec![
            ("id", "string".to_string()),
            ("job-name", "string".to_string()),
            ("cron", "string".to_string()),
            ("enabled", "bool".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(jobs, "schedule")),
        (Some("string".to_string()), Some("error".to_string()))
    );
    assert_eq!(
        param_strs(&ctx, func(jobs, "enqueue-id")),
        vec![
            ("job-type", "string".to_string()),
            ("payload", "string".to_string()),
        ]
    );
    assert_eq!(
        param_strs(&ctx, func(jobs, "cancel")),
        vec![("schedule-id", "string".to_string())]
    );
    assert!(func(jobs, "list").params.is_empty());

    assert_eq!(
        enum_cases(&ctx, pki, "cert-usage"),
        vec!["client", "server"]
    );
    assert_eq!(
        param_strs(&ctx, func(pki, "sign")),
        vec![
            ("csr-der-b64", "string".to_string()),
            ("ttl-seconds", "u32".to_string()),
            ("usage", "cert-usage".to_string()),
        ]
    );

    assert_eq!(
        record_fields(&ctx, process, "process-spec"),
        vec![
            ("program", "string".to_string()),
            ("args", "list<string>".to_string()),
            ("env", "list<tuple<string, string>>".to_string()),
            ("cwd", "option<string>".to_string()),
            ("stdin", "option<list<u8>>".to_string()),
            ("timeout-ms", "option<u32>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, process, "process-output"),
        vec![
            ("status", "s32".to_string()),
            ("stdout", "list<u8>".to_string()),
            ("stderr", "list<u8>".to_string()),
            ("timed-out", "bool".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(process, "run")),
        (
            Some("process-output".to_string()),
            Some("error".to_string())
        )
    );
    assert_eq!(
        result_types(&ctx, func(process, "spawn")),
        (Some("string".to_string()), Some("error".to_string()))
    );
    assert_eq!(
        param_strs(&ctx, func(process, "wait")),
        vec![("process-id", "string".to_string())]
    );
    assert_eq!(
        param_strs(&ctx, func(process, "kill")),
        vec![("process-id", "string".to_string())]
    );
}

/// Stream lifecycle is its own export. `handle-stream` carries data only (an
/// empty frame is legitimate) and `handle-stream-event` reports `opened` /
/// `closed` / `error` once per stream, in order.
#[test]
fn stream_lifecycle_has_its_own_export() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);

    let Some(WorldItem::Function(handle_stream)) = imports.get("handle-stream") else {
        panic!("handle-stream must be an exported function");
    };
    assert_eq!(
        param_strs(&ctx, handle_stream),
        vec![
            ("stream-id", "string".to_string()),
            ("chunk", "list<u8>".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, handle_stream),
        (Some("list<u8>".to_string()), Some("error".to_string()))
    );

    let Some(WorldItem::Function(handle_event)) = imports.get("handle-stream-event") else {
        panic!("handle-stream-event must be an exported function");
    };
    assert_eq!(
        param_strs(&ctx, handle_event),
        vec![
            ("stream-id", "string".to_string()),
            ("event", "stream-event".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, handle_event),
        (None, Some("error".to_string()))
    );

    let Some(WorldItem::Function(handle_datagram)) = imports.get("handle-datagram") else {
        panic!("handle-datagram must be an exported function");
    };
    assert_eq!(
        param_strs(&ctx, handle_datagram),
        vec![
            ("stream-id", "string".to_string()),
            ("data", "list<u8>".to_string()),
            ("peer", "string".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, handle_datagram),
        (Some("list<u8>".to_string()), Some("error".to_string()))
    );

    let types = iface(&ctx, &imports, "types");
    assert_eq!(
        variant_cases(&ctx, types, "stream-event"),
        vec![
            ("opened", None),
            ("closed", None),
            ("error", Some("string".to_string())),
        ]
    );
}

/// The Desk-facing descriptor shapes stay pinned here because the guest
/// constructor, the host projection and the `/api/ui-extensions` feed all
/// compile against them; a field rename would break every installed app.
#[test]
fn descriptor_shapes_are_pinned() {
    let ctx = resolve();
    let ui = interface(&ctx, "descriptor-ui");

    assert_eq!(
        record_fields(&ctx, ui, "grid-size"),
        vec![("span", "u8".to_string()), ("rows", "u8".to_string())]
    );
    for (record, field, ty) in [
        ("widget-param", "group", "option<string>"),
        ("widget-def", "icon", "option<string>"),
        ("widget-def", "category", "option<string>"),
        ("widget-def", "size", "option<grid-size>"),
        ("widget-def", "min", "option<grid-size>"),
        ("widget-instance", "col", "option<u8>"),
        ("widget-instance", "row", "option<u16>"),
        ("widget-instance", "rows", "option<u8>"),
    ] {
        let fields = record_fields(&ctx, ui, record);
        assert!(
            fields.iter().any(|(n, t)| *n == field && t == ty),
            "{record} must carry `{field}: {ty}`: found {fields:?}"
        );
    }

    assert_eq!(
        variant_cases(&ctx, ui, "doc-view"),
        vec![
            ("form", None),
            ("dashboard-native", None),
            ("dashboard-fixed", Some("string".to_string())),
            ("dashboard-link", Some("string".to_string())),
            ("dashboard-document", Some("dashboard-format".to_string())),
            ("custom", None),
        ]
    );
    assert_eq!(
        record_fields(&ctx, ui, "dashboard-format"),
        vec![
            ("widgets", "option<string>".to_string()),
            ("layout", "option<string>".to_string()),
            ("label", "option<string>".to_string()),
            ("config", "option<string>".to_string()),
        ]
    );

    let def = record_fields(&ctx, ui, "widget-def");
    for field in [
        "preview",
        "code-path",
        "script",
        "stylesheet",
        "ssr",
        "renderer",
        "version",
    ] {
        assert!(
            def.iter()
                .any(|(name, ty)| *name == field && ty == "option<string>"),
            "widget-def must carry `{field}: option<string>`: found {def:?}"
        );
    }

    assert_eq!(
        record_fields(&ctx, ui, "style-spec"),
        vec![
            ("background", "option<string>".to_string()),
            ("background-custom", "option<string>".to_string()),
            ("border-color", "option<string>".to_string()),
            ("border-width", "option<u8>".to_string()),
            ("border-radius", "option<u8>".to_string()),
            ("padding", "option<u8>".to_string()),
            ("shadow", "option<string>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, ui, "dashboard-style"),
        vec![
            ("background", "option<string>".to_string()),
            ("background-custom", "option<string>".to_string()),
            ("gap-px", "option<u8>".to_string()),
            ("columns", "option<u8>".to_string()),
            ("row-height-px", "option<u8>".to_string()),
            ("max-rows", "option<u8>".to_string()),
            ("title-full-screen", "option<bool>".to_string()),
        ]
    );

    // `form-view` is the only UI extension slot; there is no free-form slot.
    assert_eq!(
        record_fields(&ctx, ui, "form-view"),
        vec![
            ("doctype", "option<string>".to_string()),
            ("component", "string".to_string()),
            ("label", "option<string>".to_string()),
            ("props", "list<tuple<string, string>>".to_string()),
            ("requires", "option<string>".to_string()),
        ]
    );
    assert_eq!(
        record_fields(&ctx, ui, "method"),
        vec![
            ("name", "string".to_string()),
            ("params", "list<tuple<string, string>>".to_string()),
            ("returns", "string".to_string()),
            ("description", "string".to_string()),
            ("overrides", "bool".to_string()),
        ]
    );
}

/// The host is modular, so the contract carries feature detection
/// (`platform.features`). The running binary reports what it compiled.
#[test]
fn features_report_the_compiled_set() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let platform = iface(&ctx, &imports, "platform");

    assert!(
        func(platform, "features").params.is_empty(),
        "platform.features takes no parameters"
    );
    assert_eq!(
        result_types(&ctx, func(platform, "features")),
        (Some("list<string>".to_string()), Some("error".to_string()))
    );
}

/// The cache is app-scoped text with a bounded TTL and its own focused
/// interface.
#[test]
fn cache_is_app_scoped_text_with_a_bounded_ttl() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let cache = iface(&ctx, &imports, "cache");

    assert_eq!(
        result_types(&ctx, func(cache, "get")),
        (
            Some("option<string>".to_string()),
            Some("error".to_string())
        )
    );
    assert_eq!(
        param_strs(&ctx, func(cache, "set")),
        vec![
            ("key", "string".to_string()),
            ("value", "string".to_string()),
            ("ttl-seconds", "option<u32>".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(cache, "delete")),
        (Some("bool".to_string()), Some("error".to_string()))
    );
    assert!(func(cache, "clear").params.is_empty());

    let types = iface(&ctx, &imports, "types");
    let capabilities = enum_cases(&ctx, types, "capability");
    assert!(
        !capabilities.contains(&"cache"),
        "cache is ungated; adding a capability variant would break guests that match the enum"
    );
}

/// The guest owns a world through `filesystem`, has no blob/file host API, and
/// a method can override another with an explicit `super` through `data.call`.
#[test]
fn world_and_method_overrides_are_part_of_the_contract() {
    let ctx = resolve();
    let world = framework_world(&ctx);
    let imports = items(&ctx, world);
    let data = iface(&ctx, &imports, "data");
    let types = iface(&ctx, &imports, "types");

    let capabilities = enum_cases(&ctx, types, "capability");
    assert!(capabilities.contains(&"filesystem"), "{capabilities:?}");
    assert!(capabilities.contains(&"overrides"), "{capabilities:?}");
    for retired in ["blobs", "files", "secrets"] {
        assert!(
            !capabilities.contains(&retired),
            "`{retired}` is not part of the capability set"
        );
    }

    assert_eq!(
        param_strs(&ctx, func(data, "call")),
        vec![
            ("name", "string".to_string()),
            ("params", "string".to_string()),
        ]
    );
    assert_eq!(
        result_types(&ctx, func(data, "call")),
        (Some("string".to_string()), Some("error".to_string()))
    );
}

/// The mirror copy the `ferris new` scaffold (and the git-ignored `test/`
/// guest) compiles against must track the same wave and stay **byte-identical**:
/// two different contracts under one package version is how a scaffolded guest
/// loads on one host and fails on another.
#[test]
fn mirror_wit_is_byte_identical() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/wit/ferris.wit");
    let mirror = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/wit/ferris.wit");
    let source = std::fs::read_to_string(path).expect("the wit file is readable");
    let Ok(mirror_source) = std::fs::read_to_string(mirror) else {
        eprintln!("skipping: {mirror} is absent (the scaffold is not part of the repository)");
        return;
    };
    assert_eq!(
        declared_package(&mirror_source),
        Some(PACKAGE),
        "the scaffold's mirror WIT must declare the same wave: {:?}",
        mirror_source.lines().next().unwrap_or("<empty>")
    );
    assert_eq!(
        source, mirror_source,
        "the two WIT copies must stay byte-identical"
    );
}
