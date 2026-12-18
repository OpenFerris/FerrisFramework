//! Boot smoke test for a process-isolated app.
//!
//! It exercises the real `bootstrap` path: discover `plugins/probe.wasm`, filter
//! it out of the in-process store, spawn `ferris-appd`, and call the app through
//! the host RPC. The router mounting is unit-tested separately; this test proves
//! the boot seam and the worker/RPC handshake.
//!
//! The `ferris-appd` binary must be next to the test binary's target directory;
//! a checkout that only built the CLI skips loudly.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ferris_cli::commands::plugin_boot;
use ferris_cli::config::{AppRuntimeConfig, WasmConfig};
use ferris_core::AppsConfig;
use ferris_wasm::Request;

fn probe() -> Option<PathBuf> {
    let local = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(
        "../ferris-wasm/tests/fixtures/probe-unbounded/target/wasm32-wasip2/debug/probe_unbounded.wasm",
    );
    if local.exists() {
        return Some(local);
    }
    std::env::var_os("CARGO_TARGET_DIR").and_then(|target| {
        let path = PathBuf::from(target)
            .join("wasm32-wasip2")
            .join("debug")
            .join("probe_unbounded.wasm");
        path.exists().then_some(path)
    })
}

fn appd_binary() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("FERRIS_APPD_BIN") {
        return Some(PathBuf::from(path));
    }
    if let Some(target) = std::env::var_os("CARGO_TARGET_DIR") {
        let candidate = PathBuf::from(target).join("debug").join("ferris-appd");
        if candidate.exists() {
            return Some(candidate);
        }
    }
    let current = std::env::current_exe().ok()?;
    let candidate = current.parent()?.parent()?.join("ferris-appd");
    candidate.exists().then_some(candidate)
}

/// Write the fixture definitions the probe's world carries now that routes and
/// methods are fixture rows instead of `describe()` declarations.
fn write_probe_fixtures(plugins: &std::path::Path) {
    let fixtures = plugins.join("probe").join("fixtures");
    std::fs::create_dir_all(&fixtures).expect("probe fixtures dir");
    std::fs::write(
        fixtures.join("route.json"),
        r#"{"doctype":"Route","records":[{"name":"probe","method":"*","path":"/probe","kind":"http"}]}"#,
    )
    .expect("route fixture");
    std::fs::write(
        fixtures.join("method.json"),
        r#"{"doctype":"Method","records":[{"name":"probe.echo","params":[],"returns":"json","description":"Echo"}]}"#,
    )
    .expect("method fixture");
}

fn request(path: &str) -> Request {
    Request {
        method: "GET".to_string(),
        path: path.to_string(),
        query: String::new(),
        headers: Vec::new(),
        body: Vec::new(),
        client_identity: None,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bootstrap_spawns_a_process_app_and_calls_it_over_rpc() {
    let Some(probe) = probe() else {
        eprintln!("SKIPPED: build ferris-wasm/tests/fixtures/probe-unbounded for wasm32-wasip2");
        return;
    };
    let Some(appd) = appd_binary() else {
        eprintln!("SKIPPED: ferris-appd binary not built");
        return;
    };

    let project = std::env::temp_dir().join(format!("ferris-process-app-{}", std::process::id()));
    let plugins = project.join("plugins");
    std::fs::create_dir_all(&plugins).expect("plugins dir");
    std::fs::copy(&probe, plugins.join("probe.wasm")).expect("copy probe");
    write_probe_fixtures(&plugins);

    let mut wasm = WasmConfig::default();
    wasm.apps.insert(
        "probe".to_string(),
        AppRuntimeConfig {
            call_timeout_ms: Some(5_000),
            ..AppRuntimeConfig::default()
        },
    );
    let pool = ferris_db::memory_db().await.expect("memory db");
    let (store, process_apps) =
        plugin_boot::bootstrap(pool, &AppsConfig::default(), &project, &wasm, Some(&appd))
            .await
            .expect("bootstrap")
            .expect("a component was found");
    assert!(
        store.plugins().is_empty(),
        "the host released the worker app's metadata instance"
    );
    assert!(
        store.is_process_only("probe"),
        "the request path must not dispatch in-process"
    );
    let cached = store
        .describe_json_for("probe")
        .await
        .expect("the descriptor stays cached after the instance is released");
    assert!(
        cached.contains("/probe"),
        "the cached descriptor still names the app route"
    );
    let apps = process_apps.expect("process registry");
    let app = apps.get("probe").expect("probe process app");
    assert!(
        app.descriptor()
            .routes
            .iter()
            .any(|route| route.path == "/probe")
    );
    let response = app
        .caller
        .call("probe", request("/ping"), None)
        .await
        .expect("RPC request");
    assert_eq!(String::from_utf8(response.body).expect("utf8"), "pong");

    let _ = std::fs::remove_dir_all(&project);
}

/// A hot reload swaps the queue behind the registry name: the next request
/// reaches the new worker, and the old process is reaped.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn replacing_a_worker_serves_the_next_request() {
    let Some(probe) = probe() else {
        eprintln!("SKIPPED: build ferris-wasm/tests/fixtures/probe-unbounded for wasm32-wasip2");
        return;
    };
    let Some(appd) = appd_binary() else {
        eprintln!("SKIPPED: ferris-appd binary not built");
        return;
    };

    let project =
        std::env::temp_dir().join(format!("ferris-process-reload-{}", std::process::id()));
    let plugins = project.join("plugins");
    let _ = std::fs::remove_dir_all(&project);
    std::fs::create_dir_all(&plugins).expect("plugins dir");
    std::fs::copy(&probe, plugins.join("probe.wasm")).expect("copy probe");
    write_probe_fixtures(&plugins);

    let mut wasm = WasmConfig::default();
    wasm.apps.insert(
        "probe".to_string(),
        AppRuntimeConfig {
            call_timeout_ms: Some(5_000),
            ..AppRuntimeConfig::default()
        },
    );
    let pool = ferris_db::memory_db().await.expect("memory db");
    let (store, process_apps) =
        plugin_boot::bootstrap(pool, &AppsConfig::default(), &project, &wasm, Some(&appd))
            .await
            .expect("bootstrap")
            .expect("a component was found");
    let registry = process_apps.expect("process registry");
    assert_eq!(
        registry
            .get("probe")
            .expect("probe registered")
            .caller
            .call("probe", request("/ping"), None)
            .await
            .expect("first worker answers")
            .body,
        b"pong"
    );

    let api =
        ferris_appd::host_rpc::host_api(ferris_db::memory_db().await.expect("memory db"), None)
            .expect("host api");
    let queue = ferris_appd::supervisor::AppQueue::start_with(
        &appd,
        plugins.join("probe.wasm"),
        "probe",
        api,
        ferris_appd::supervisor::DEFAULT_APP_NICE,
        Some(Duration::from_secs(5)),
        None,
        ferris_appd::cgroup::CgroupLimits::default(),
        None,
    )
    .await
    .expect("the replacement worker starts");
    registry.replace(ferris_appd::registry::ProcessApp {
        name: "probe".to_string(),
        caller: Arc::new(queue),
    });

    assert_eq!(
        registry
            .get("probe")
            .expect("still registered")
            .caller
            .call("probe", request("/ping"), None)
            .await
            .expect("the replaced worker answers")
            .body,
        b"pong"
    );
    assert_eq!(
        registry.apps().len(),
        1,
        "replace must not duplicate the app"
    );
    let _ = store;

    let _ = std::fs::remove_dir_all(&project);
}
