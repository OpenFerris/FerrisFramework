use super::cargo_files::{render_cargo_config, render_cargo_toml};
use super::command::validate_project_name;
use super::config_files::{
    render_app_catalogue, render_bench_toml, render_standalone_toml, write_locales,
};
use super::lib_rs::render_lib_rs;
use super::metadata::{render_hooks, render_task_doctype, render_task_fixture, write_metadata};
use super::project_docs::render_readme;
use super::toolchain::render_toolchain_toml;

#[test]
fn cargo_toml_is_a_standalone_component() {
    let manifest = render_cargo_toml("my-app");
    assert!(manifest.contains("name = \"my-app\""));
    assert!(manifest.contains("crate-type = [\"cdylib\"]"));
    assert!(
        manifest.contains("wit-bindgen = { version = \"0.62\", features = [\"async-spawn\"] }"),
        "a guest that returns a streamed response needs `async-spawn`:\n{manifest}"
    );
    assert!(
        manifest.contains("[profile.dev]\nopt-level = 1"),
        "dev guests must not build at opt-level 0 (the async lift's allocator \
         path costs ~3–4 ns/byte):\n{manifest}"
    );
    assert!(manifest.contains("[workspace]"));
    assert!(
        !manifest
            .lines()
            .any(|line| line.trim_start().starts_with("ferris-")),
        "no framework dependency"
    );
}

/// The world declares every export as `result<_, types::Error>`; a
/// scaffold returning plain `String` does not compile (16 errors
/// reproduced on 2026-10-07 — keep these signatures exact).
#[test]
fn lib_rs_matches_the_world_export_signatures() {
    let src = render_lib_rs("my-app");
    assert!(src.contains("wit_bindgen::generate!"));
    assert!(src.contains("async fn describe() -> Result<descriptor::Descriptor, Error>"));
    // DocTypes are files, not declarations: the template points at the bundle
    // and must not emit the retired `Declaration::Doctype`.
    assert!(
        src.contains("world/doctypes/Task.json"),
        "the scaffold must say where the DocType metadata lives"
    );
    assert!(
        !src.contains("Declaration::Doctype"),
        "DocTypes are no longer declared in `describe()`"
    );
    // The request crosses as a typed record (method/path/query/headers/body
    // bytes) and the reply as a typed response, not two `String`s. The
    // export also takes the id of the route the host matched.
    assert!(src.contains(
        "async fn handle_request(route_id: String, req: Request) -> Result<Response, Error>"
    ));
    assert!(src.contains(") -> Result<(), Error>"));
    assert!(src.contains(
        "async fn handle_stream(stream_id: String, chunk: Vec<u8>) -> Result<Vec<u8>, Error>"
    ));
    // Stream lifecycle is its own export — open/close/error no longer ride
    // on an empty chunk.
    assert!(
        src.contains(
            "async fn handle_stream_event(stream_id: String, event: StreamEvent) -> Result<(), Error>"
        ),
        "the scaffold must export the stream lifecycle callback"
    );
    // The job callback (the cron re-entry): `job-type` + JSON `payload` in,
    // a result `String` out.
    assert!(src.contains(
        "async fn handle_job(job_type: String, payload: String) -> Result<String, Error>"
    ));
    // Datagrams have their own export, sibling of `handle-stream`.
    assert!(
        src.contains("async fn handle_datagram("),
        "the scaffold must export the datagram callback"
    );
    // The WIT error is the typed `types::Error`, never `String`.
    assert!(
        !src.contains("Result<String, String>"),
        "exports must not use String as the error type"
    );
    // Only events the host actually dispatches (`EVENT_POINTS` in
    // ferris-wasm/src/store.rs): no `before-*`, no `after-submit`.
    assert!(src.contains("\"created\""));
    assert!(!src.contains("after-submit"));
    assert!(!src.contains("before-save"));
    // The schedule payload matches what `jobs_schedule` parses
    // (cron/job_name/payload) — not the dead `function`/`args` keys.
    assert!(src.contains("task_nightly"));
    assert!(!src.contains("app.on_submit"));
    // Contract 0.4.0 lifts every export asynchronously, so all nine must be
    // `async fn`. `generate!` carries no `async: true`: the WIT drives the
    // lift kind, and every import is awaited at the call site.
    for export in [
        "describe",
        "handle_request",
        "doctype_event",
        "handle_stream",
        "handle_stream_event",
        "handle_datagram",
        "handle_job",
        "ui_asset",
        "ui_widget",
    ] {
        assert!(
            src.contains(&format!("async fn {export}(")),
            "`{export}` must be an `async fn`"
        );
    }
    assert!(!src.contains("async: true"));
    // Contract 0.4.0 also makes every import async and turns the request and
    // response bodies into `stream<u8>`. Pin the three mechanics: drain the
    // inbound body before dispatch, return the reader of a fresh pair, and
    // write it from a spawned child task (writing before returning deadlocks
    // at any size). Every import call carries `.await`.
    assert!(
        src.contains("let body = String::from_utf8_lossy(&inbound.collect().await).into_owned();"),
        "the scaffold must drain the request body stream"
    );
    assert!(
        src.contains("let (mut writer, reader) = wit_stream::new::<u8>();"),
        "the response body must be a guest-created stream pair"
    );
    assert!(
        src.contains("wit_bindgen::spawn_local(async move {"),
        "the response writer must run in a spawned child task"
    );
    assert!(src.contains("let _leftover = writer.write_all(body).await;"));
    for awaited in [
        "platform::current_user().await?",
        "data::list(\"Task\".to_string(), all()).await?",
        "data::write(write).await?",
        "data::next_name(\"TASK-.-YYYY-####\".to_string()).await?",
        "events::notify(",
        "events::publish(",
        "streams::describe(stream_id).await?",
        "jobs::schedule(",
    ] {
        assert!(src.contains(awaited), "the scaffold must await `{awaited}`");
    }
}

/// The app declares what it needs and what it serves. A scaffold that omits
/// `capabilities` compiles but is granted nothing, so every non-primordial
/// service call would answer `permission-denied`; one that omits a `Route`
/// declaration never sees `handle-request` at all. Pin both, plus the flat
/// `declarations` pattern.
#[test]
fn lib_rs_declares_capabilities_and_declarations() {
    let src = render_lib_rs("my-app");
    assert!(
        src.contains("capabilities: vec!["),
        "the descriptor must request capabilities"
    );
    for capability in [
        "types::Capability::Routes",
        "types::Capability::DocstoreRead",
        "types::Capability::DocstoreWrite",
        "types::Capability::Scheduler",
        "types::Capability::Notifications",
        "types::Capability::Pubsub",
    ] {
        assert!(
            src.contains(capability),
            "the scaffold uses the service, so it must ask for `{capability}`"
        );
    }
    assert!(
        !src.contains("Capability::Mqtt") && !src.contains("mqtt"),
        "MQTT is not part of the contract"
    );
    // One flat list of declarations, projected by kind.
    assert!(src.contains("declarations: vec!["));
    assert!(src.contains("descriptor::Declaration::AuthMode(types::RouteAuth::None)"));
    assert!(!src.contains("descriptor::Declaration::Route"));
    assert!(!src.contains("descriptor::Declaration::Method"));
    assert!(!src.contains("descriptor::Declaration::Folder"));
    assert!(!src.contains("descriptor::Declaration::Workspace"));
    assert!(src.contains("descriptor::Declaration::Locale(\"en\".to_string())"));
    assert!(
        src.contains("descriptor::Declaration::Subscription(\"app:announcements\".to_string())")
    );
    // A published channel must be declared, or `events::publish` refuses it.
    // The scaffold exercises the focused interfaces it declares; every import
    // is awaited, and records cross async imports by value.
    assert!(src.contains("data::get(doctype.clone(), vec![name.clone()])"));
    assert!(src.contains("data::list(\"Task\".to_string(), all())"));
    assert!(src.contains("data::write(write)"));
    assert!(src.contains("data::next_name(\"TASK-.-YYYY-####\".to_string())"));
    assert!(src.contains("platform::current_user()"));
    assert!(src.contains("streams::describe(stream_id)"));
    assert!(src.contains("events::publish("));
    assert!(src.contains("jobs::schedule("));
    assert!(src.contains("version: None"));
}

/// The redesign replaced the single `io`/`platform` grab bag and the many
/// per-kind descriptor fields. A scaffold that still emits the old names
/// compiles nowhere: pin that the template cannot regress.
#[test]
fn lib_rs_uses_the_focused_interfaces_only() {
    let src = render_lib_rs("my-app");
    for old in [
        "data::write_doc",
        "data::list_docs",
        "data::get_docs",
        "data::apply_ops",
        "data::set_docstatus",
        "io::",
        "HttpRequest",
        "platform::schedule",
        "platform::enqueue_job",
        "routes:",
        "doctypes:",
        "auth_mode:",
        "ui_extensions:",
        "plugin_version:",
        "website:",
    ] {
        assert!(
            !src.contains(old),
            "the scaffold must not emit the old name `{old}`"
        );
    }
    for module in [
        "descriptor",
        "data",
        "events",
        "jobs",
        "platform",
        "streams",
        "types",
    ] {
        assert!(
            src.contains(module),
            "the scaffold must use the generated `{module}` module"
        );
    }
}

#[test]
fn the_bench_config_points_at_the_fixed_layout() {
    let cfg = render_bench_toml();
    assert!(cfg.contains("type = \"sqlite\""));
    assert!(cfg.contains("roles = [\"api\", \"web\", \"realtime\"]"));
    assert!(cfg.contains("wasm_dir = \"apps\""));
    assert!(cfg.contains("enabled = []"));
    assert!(cfg.contains("default_locale = \"en\""));
    assert!(cfg.contains("supported = [\"en\", \"es\"]"));
}

#[test]
fn a_standalone_app_keeps_the_plugins_layout() {
    let cfg = render_standalone_toml("my-app");
    assert!(cfg.contains("name = \"my-app.db\""));
    assert!(cfg.contains("wasm_dir = \"plugins\""));
}

/// Without `targets` in the pin, a fresh machine fails at first build
/// with `can't find crate for core` (H-J). New apps target `WASIp3`; the legacy
/// target stays pinned so an app can still be switched back to `WASIp2`.
#[test]
fn toolchain_pins_the_component_targets() {
    let toml = render_toolchain_toml();
    assert!(
        toml.contains("targets = [\"wasm32-wasip3\", \"wasm32-wasip2\"]"),
        "{toml}"
    );
    assert!(toml.contains("channel = \"1.100.0\""));
}

/// `.cargo/config.toml` is the app's declaration of its target; the CLI reads
/// it to decide where the artifact lands.
#[test]
fn the_cargo_config_targets_wasip3_by_default() {
    let config = render_cargo_config();
    assert!(config.contains("[build]"), "{config}");
    assert!(config.contains("target = \"wasm32-wasip3\""), "{config}");
}

#[test]
fn accepts_valid_project_names() {
    for name in ["app", "my-app", "my_app", "App42"] {
        assert!(validate_project_name(name).is_ok(), "rejected {name:?}");
    }
}

#[test]
fn rejects_unsafe_project_names() {
    for bad in ["", "1app", "app/name", "app name", "app\"x", "..", "-app"] {
        assert!(validate_project_name(bad).is_err(), "accepted {bad:?}");
    }
}

/// The README ships to every new project, so it must describe the same contract
/// as the scaffold: the current WIT version, the focused import interfaces, and
/// one explanation of grants versus compiled features.
#[test]
fn the_readme_describes_the_current_contract_once() {
    let readme = render_readme("my-app");
    assert!(readme.contains("ferris:framework@0.4.0"), "{readme}");
    assert!(readme.contains("wasm32-wasip3"), "{readme}");
    assert!(!readme.contains("six interfaces"), "{readme}");
    for interface in [
        "types",
        "data",
        "descriptor",
        "http",
        "streams",
        "events",
        "platform",
        "jobs",
    ] {
        assert!(readme.contains(&format!("`{interface}`")), "{interface}");
    }
    assert!(
        readme.contains("declarations"),
        "the README must explain the flat declaration list"
    );
    assert_eq!(
        readme.matches("platform::features()").count(),
        1,
        "the feature-detection paragraph must not be repeated"
    );
    assert!(
        !readme.contains("describe().routes"),
        "routes are `Declaration::Route` entries now"
    );
    assert!(
        !readme.contains("`streams` and `streams`"),
        "the scaffold needs exactly one specific grant"
    );
    assert!(
        readme.contains("## Metadata lives in `world/`"),
        "the README must explain where the durable metadata lives"
    );
    for entry in [
        "world/doctypes/*.json",
        "world/fixtures/*.json",
        "world/hooks.json",
        "world/reports/*.json",
        "world/print_formats/*.json",
        "world/server_scripts/*.json",
        "world/client_scripts/*.json",
        "world/locales/<tag>.toml",
        "world/docperm.toml",
        "world/plugin.toml",
    ] {
        assert!(readme.contains(entry), "the README must list `{entry}`");
    }
    assert!(
        readme.contains("ferris migrate"),
        "the README must say when the files are applied"
    );
}

/// The scaffold's first request must mount. `path = "/"` is refused by the
/// host (`RootClaim`) and `/plugins/<app>` is dev-only, so the generated app
/// owns `/apps/<app>`: a unique, production-mountable prefix.
#[test]
fn the_scaffold_route_is_mountable_and_namespaced() {
    let src = render_lib_rs("billing");
    assert!(
        !src.contains("descriptor::Declaration::Route"),
        "routes live in fixtures now"
    );
    let route = super::metadata::render_route_fixture("billing");
    assert!(route.contains("\"/apps/billing\""), "{route}");
    assert!(!route.contains("\"path\": \"/\""), "{route}");
    let folder = super::metadata::render_folder_fixture();
    assert!(folder.contains("\"doctype\": \"Folder\""), "{folder}");
    let workspace = super::metadata::render_workspace_fixture("billing");
    assert!(
        workspace.contains("\"doctype\": \"Workspace\""),
        "{workspace}"
    );
    let method = super::metadata::render_method_fixture("billing");
    assert!(method.contains("\"billing.ping\""), "{method}");
    assert!(src.contains("version: None"));
    assert!(src.contains("if let Some(method) = route_id.strip_prefix(\"method:\")"));
}

/// The descriptor must declare exactly the catalogues the package ships.
/// `ferris app install` refuses a mismatch, so the scaffold cannot declare a
/// locale it does not create (or create one it does not declare).
#[test]
fn the_scaffold_declares_and_ships_the_english_locale() {
    let src = render_lib_rs("my-app");
    assert!(
        src.contains("descriptor::Declaration::Locale(\"en\".to_string())"),
        "the descriptor must declare the scaffold's catalogue"
    );

    let catalogue = render_app_catalogue("my-app");
    assert!(catalogue.contains("\"doctype.Task.label\""), "{catalogue}");
    assert!(
        catalogue.contains("\"field.Task.subject.label\""),
        "{catalogue}"
    );
    assert!(
        catalogue.contains("\"workspace.my-app.label\""),
        "{catalogue}"
    );

    let dir = std::env::temp_dir().join(format!("ferris-new-locales-{}", uuid::Uuid::new_v4()));
    write_locales(&dir, "my-app").expect("the scaffold writes its catalogue");
    let path = dir.join("world/locales/en.toml");
    let text = std::fs::read_to_string(&path).expect("world/locales/en.toml exists");
    let locale = ferris_core::i18n::Locale::parse("en").expect("en is a locale tag");
    let catalog = ferris_core::i18n::Catalog::from_toml(locale, &text)
        .expect("the scaffold catalogue parses");
    assert!(!catalog.is_empty(), "the catalogue cannot be empty");
    std::fs::remove_dir_all(&dir).ok();
}

/// The scaffold ships the durable metadata tree and every file it writes is
/// valid against the same loader the host uses at install and boot.
#[test]
fn the_scaffold_ships_a_valid_metadata_tree() {
    let dir = std::env::temp_dir().join(format!("ferris-new-metadata-{}", uuid::Uuid::new_v4()));
    write_metadata(&dir, "my-app").expect("the scaffold writes the metadata tree");
    let world = dir.join("world");

    assert!(
        std::fs::read_to_string(world.join("plugin.toml"))
            .unwrap()
            .contains("name = \"my-app\""),
        "the scaffold ships the manifest in world/plugin.toml"
    );
    let doctype = std::fs::read_to_string(world.join("doctypes/Task.json"))
        .expect("world/doctypes/Task.json exists");
    let meta: ferris_schema::DoctypeMeta =
        serde_json::from_str(&doctype).expect("Task.json is a DoctypeMeta");
    assert_eq!(meta.name, "Task");
    assert_eq!(meta.title_field.as_deref(), Some("subject"));
    for (fieldname, fieldtype) in [
        ("subject", "Data"),
        ("status", "Select"),
        ("due_date", "Date"),
    ] {
        let field = meta
            .fields
            .iter()
            .find(|field| field.fieldname == fieldname)
            .unwrap_or_else(|| panic!("Task declares `{fieldname}`"));
        assert_eq!(field.fieldtype, fieldtype, "{fieldname}");
    }

    let hooks: ferris_api::app_metadata::HooksFile =
        serde_json::from_str(&render_hooks()).expect("hooks.json is a HooksFile");
    assert!(hooks.doc_events.is_empty() && hooks.scheduler.is_empty());
    assert!(
        std::fs::read_to_string(world.join("hooks.json"))
            .unwrap()
            .contains("\"doc_events\"")
    );

    let fixture: serde_json::Value =
        serde_json::from_str(&render_task_fixture()).expect("the fixture is JSON");
    assert_eq!(fixture["doctype"], "Task");
    assert_eq!(fixture["records"][0]["name"], "TASK-EXAMPLE");
    assert!(world.join("fixtures/task.json").is_file());

    for entry in [
        "reports",
        "print_formats",
        "server_scripts",
        "client_scripts",
    ] {
        assert!(
            world.join(entry).is_dir(),
            "the scaffold creates `world/{entry}/`"
        );
    }

    // The real loader/validator: names, fieldtypes and the fixture target.
    let bundle = crate::commands::plugin_world::read_world_metadata(&world)
        .expect("the scaffold bundle is valid");
    assert_eq!(bundle.doctypes.len(), 1);
    assert_eq!(
        bundle.fixtures.len(),
        5,
        "task plus route/method/folder/workspace"
    );
    for target in ["Route", "Method", "Folder", "Workspace"] {
        assert!(
            bundle
                .fixtures
                .iter()
                .any(|fixture| fixture.doctype == target),
            "scaffold ships a {target} fixture"
        );
    }
    assert!(bundle.hooks.is_some());

    // The DocType declaration is data, not a second copy in `describe()`.
    assert!(render_task_doctype("my-app").contains("\"name\": \"Task\""));

    std::fs::remove_dir_all(&dir).ok();
}
