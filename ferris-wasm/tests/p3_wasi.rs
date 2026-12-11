#![allow(unused_crate_dependencies)]

//! Empirical proof for the WASI preview-3 selective linker.
//!
//! `plugin::add_selective_wasi_p3` links clocks, random and the CLI surface but
//! no filesystem (unless the world was mounted) and never `wasi:sockets`. These
//! tests prove the claims against a real `wasm32-wasip3` component; the fixture
//! is a separate crate with its own `[workspace]`, built on demand:
//!
//! ```sh
//! cargo build --target wasm32-wasip3 \
//!   --manifest-path ferris-wasm/tests/fixtures/probe-p3/Cargo.toml
//! ```
//!
//! The test skips — loudly, on stdout — when the component is absent, so a
//! fresh clone stays green without prebuilt binaries in the repository.
//!
//! The guest is not driven through `PluginStore`: p3 is proven at the seam the
//! store will use in a later step, a raw `Linker<RealHostState>` built with
//! `FerrisApp::add_to_linker` plus `add_selective_wasi_p3`. A p3 link is only
//! complete when both halves are present and the calls run on tokio (p3
//! filesystem uses `spawn_blocking`).

//! The raw-linker tests prove the seam; the last two go through the real
//! `PluginStore`/`Plugin` path (`LinkerBank` → `prepare_store` → instantiate →
//! describe/handle-request) and prove a p2 and a p3 guest share one bank.

use std::path::PathBuf;
use std::sync::Arc;

use ferris_wasm::plugin::{add_selective_wasi_p3, drain_response, lower_request};
use ferris_wasm::{
    Capability, FerrisApp, GrantSet, HostState, NullHost, PluginStore, Request, Response,
    RuntimeConfig, SharedRuntime, StreamLimits,
};
use wasmtime::component::{Component, HasSelf, Linker};

mod support;

/// The built fixtures, relative to `ferris-wasm/`.
const PROBE: &str = "tests/fixtures/probe-p3/target/wasm32-wasip3/debug/probe_p3.wasm";
const PROBE_P2: &str = "tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm";

fn fixture(rel: &str) -> PathBuf {
    support::resolve(rel)
}

/// One engine, epoch interrupts off: nothing ticks the epoch in a test, so the
/// instantiation/call deadlines would never fire (or would fire immediately).
fn runtime() -> Arc<SharedRuntime> {
    Arc::new(
        SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("SharedRuntime"),
    )
}

/// The production host surface plus the p3 WASI shape under test.
fn linker(runtime: &SharedRuntime, with_filesystem: bool) -> Linker<HostState> {
    let mut linker = Linker::new(runtime.engine_for(false).expect("base engine"));
    FerrisApp::add_to_linker::<_, HasSelf<HostState>>(&mut linker, |state| state)
        .expect("Ferris imports register");
    add_selective_wasi_p3(&mut linker, with_filesystem).expect("p3 WASI registers");
    linker
}

/// A plugin-shaped state with nothing granted and no world mounted.
fn state() -> HostState {
    HostState::new(Arc::new(NullHost))
}

fn get(path: &str) -> Request {
    Request {
        method: "GET".to_string(),
        path: path.to_string(),
        query: String::new(),
        headers: vec![],
        body: vec![],
        client_identity: None,
    }
}

/// The probe's import list, read from the artifact itself. A p3 world resolves
/// imports by full `name@version`, so the assertion is exact.
fn component_imports(bytes: &[u8]) -> Vec<String> {
    let mut names = Vec::new();
    for payload in wasmparser::Parser::new(0).parse_all(bytes) {
        if let wasmparser::Payload::ComponentImportSection(imports) =
            payload.expect("the probe is a component")
        {
            for import in imports {
                names.push(import.expect("component import").name.name.to_string());
            }
        }
    }
    names
}

/// (a) The fixture imports exactly the p3 surfaces the selective linker
/// registers, and **no** `wasi:sockets` — the host owns every socket. This pins
/// the artifact the other tests instantiate: `std::fs` is what makes the
/// filesystem conditional and `uuid` what proves the random path.
#[test]
fn the_probe_imports_the_p3_surfaces_and_no_sockets() {
    let path = fixture(PROBE);
    if !path.exists() {
        eprintln!(
            "SKIPPED: build the p3 probe first: cargo build --target wasm32-wasip3 --manifest-path ferris-wasm/tests/fixtures/probe-p3/Cargo.toml"
        );
        return;
    }
    let bytes = std::fs::read(&path).expect("read the probe");
    let imports = component_imports(&bytes);

    for expected in [
        "wasi:clocks/system-clock@0.3.0",
        "wasi:filesystem/types@0.3.0",
        "wasi:filesystem/preopens@0.3.0",
        "wasi:random/random@0.3.0",
        "wasi:cli/environment@0.3.0",
    ] {
        assert!(
            imports.iter().any(|name| name == expected),
            "probe does not import {expected}: {imports:?}"
        );
    }
    assert!(
        !imports.iter().any(|name| name.starts_with("wasi:sockets/")),
        "the probe must not import wasi:sockets: {imports:?}"
    );
    // The ferris contract is still the 0.4.0 one: the probe implements the same
    // nine async exports the host binds.
    assert!(
        imports
            .iter()
            .any(|name| name.starts_with("ferris:framework/")),
        "probe does not import the ferris contract: {imports:?}"
    );
}

/// (b) With a mounted world the component instantiates and an **async-lifted**
/// export reads `/world/…`, reads the clock and generates a v4 UUID. This is
/// the end-to-end p3 path: a sync lift could not do the filesystem call at all
/// (`cannot block a synchronous task before returning`), so a successful read
/// also proves `Store::run_concurrent` drives the async lift.
#[tokio::test]
async fn a_mounted_world_instantiates_and_an_async_export_reads_it() {
    let path = fixture(PROBE);
    if !path.exists() {
        eprintln!(
            "SKIPPED: build the p3 probe first: cargo build --target wasm32-wasip3 --manifest-path ferris-wasm/tests/fixtures/probe-p3/Cargo.toml"
        );
        return;
    }
    let runtime = runtime();
    let engine = runtime.engine_for(false).expect("base engine");
    let bytes = std::fs::read(&path).expect("read the probe");
    let component = Component::from_binary(engine, &bytes).expect("the probe compiles");

    let worlds = std::env::temp_dir().join(format!(
        "ferris-p3-worlds-{}-{}",
        std::process::id(),
        "mounted"
    ));
    let _ = std::fs::remove_dir_all(&worlds);
    std::fs::create_dir_all(&worlds).expect("worlds root");

    let mut host = state();
    host.set_plugin_name("probe-p3");
    host.set_worlds_root(Some(worlds.clone()));
    host.set_grants(GrantSet::for_declaration([Capability::Filesystem]));
    host.mount_world().expect("the world is mounted");
    assert!(host.has_world(), "the fixture needs a mounted world");
    std::fs::write(worlds.join("probe-p3/hello.txt"), b"hello from the host\n")
        .expect("seed the world");

    let mut store = wasmtime::Store::new(engine, host);
    let linker = linker(&runtime, true);
    let instance = FerrisApp::instantiate_async(&mut store, &component, &linker)
        .await
        .expect("a p3 guest instantiates against the mounted-world linker");

    // The raw seam: lower the host request into the generated `stream<u8>`
    // record, then drain the guest's response stream before leaving the
    // concurrent pass (a reader is only valid while its store is driven).
    let response = store
        .run_concurrent(async |accessor| {
            let request = lower_request(accessor, get("/read"))?;
            let response = instance
                .call_handle_request(accessor, "probe-p3".to_string(), request)
                .await??;
            drain_response(accessor, response, StreamLimits::default()).await
        })
        .await
        .expect("the concurrent event loop runs")
        .expect("the guest read its world");
    let body = String::from_utf8(response.body).expect("the probe answers UTF-8");

    let mut parts = body.split('|');
    assert_eq!(
        parts.next(),
        Some("hello from the host\n"),
        "the guest did not read /world/hello.txt: {body:?}"
    );
    let nanos: u128 = parts
        .next()
        .expect("the probe reports the clock")
        .parse()
        .expect("the clock is a number of nanoseconds");
    assert!(nanos > 0, "the p3 system clock is not live: {body:?}");
    let id = parts.next().expect("the probe reports a uuid");
    assert_eq!(id.len(), 36, "not a uuid: {body:?}");

    let _ = std::fs::remove_dir_all(&worlds);
}

/// (c) Without the filesystem shape instantiation is **refused**: no preopen,
/// no `wasi:filesystem` implementation, no silently unconfined filesystem.
/// This is the fail-closed half of the sandbox for a p3 guest.
#[tokio::test]
async fn without_the_filesystem_shape_instantiation_is_refused() {
    let path = fixture(PROBE);
    if !path.exists() {
        eprintln!(
            "SKIPPED: build the p3 probe first: cargo build --target wasm32-wasip3 --manifest-path ferris-wasm/tests/fixtures/probe-p3/Cargo.toml"
        );
        return;
    }
    let runtime = runtime();
    let engine = runtime.engine_for(false).expect("base engine");
    let bytes = std::fs::read(&path).expect("read the probe");
    let component = Component::from_binary(engine, &bytes).expect("the probe compiles");

    let mut store = wasmtime::Store::new(engine, state());
    let linker = linker(&runtime, false);
    let Err(error) = FerrisApp::instantiate_async(&mut store, &component, &linker).await else {
        panic!("a p3 guest importing the filesystem must not instantiate without it");
    };
    let message = format!("{error:?}");
    assert!(
        message.contains("wasi:filesystem"),
        "unexpected error: {message}"
    );
}

/// An in-memory pool for the store-path tests (same shape as `selective_wasi`).
async fn memory_pool() -> ferris_db::Db {
    ferris_db::create_pool(&ferris_core::DatabaseConfig {
        r#type: ferris_core::DatabaseType::SQLite,
        host: "localhost".into(),
        port: 0,
        name: ":memory:".into(),
        user: String::new(),
        password: String::new(),
        max_connections: 1,
        min_connections: 1,
        connect_timeout_secs: 5,
        idle_timeout_secs: 300,
        max_lifetime_secs: 3600,
        ssl_mode: ferris_core::SslMode::Disable,
        slow_query_ms: 500,
        schema: None,
    })
    .await
    .expect("in-memory sqlite pool")
}

/// A store on the real load path. `Some(dir)` mounts app worlds, `None` hosts
/// no app world (the fail-closed shape).
async fn store(worlds: Option<PathBuf>) -> PluginStore {
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("SharedRuntime"),
    );
    let pool = memory_pool().await;
    match worlds {
        Some(dir) => PluginStore::new(runtime, pool).with_worlds(dir),
        None => PluginStore::new(runtime, pool),
    }
}

/// The built p3 probe, or a loud skip.
fn probe_p3() -> Option<PathBuf> {
    let path = fixture(PROBE);
    if path.exists() {
        Some(path)
    } else {
        eprintln!(
            "SKIPPED: build the p3 probe first: cargo build --target wasm32-wasip3 --manifest-path ferris-wasm/tests/fixtures/probe-p3/Cargo.toml"
        );
        None
    }
}

/// The built p2 probe, or a loud skip.
fn probe_p2() -> Option<PathBuf> {
    let path = fixture(PROBE_P2);
    if path.exists() {
        Some(path)
    } else {
        eprintln!(
            "SKIPPED: build the p2 probe first: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
        );
        None
    }
}

/// (d) The real `PluginStore` path: one `LinkerBank` registers the p2 **and**
/// the p3 selective surfaces, and a `wasm32-wasip2` probe and a `wasm32-wasip3`
/// probe both load and answer against it. The p3 call respects the mounted
/// world, the clock and the random source; the p2 call keeps `SystemTime` and
/// chrono working, so linking p3 did not disturb the preview-2 shape.
#[tokio::test]
async fn the_store_serves_a_p3_and_a_p2_guest_from_one_linker_bank() {
    let (Some(p3), Some(p2)) = (probe_p3(), probe_p2()) else {
        return;
    };
    let worlds = std::env::temp_dir().join(format!(
        "ferris-p3-store-worlds-{}-{}",
        std::process::id(),
        "both"
    ));
    let _ = std::fs::remove_dir_all(&worlds);
    std::fs::create_dir_all(&worlds).expect("worlds root");

    let store = store(Some(worlds.clone())).await;
    store
        .swap_load_with_name(&p3, "probe-p3")
        .await
        .expect("the p3 probe loads through PluginStore with a mounted world");
    std::fs::write(worlds.join("probe-p3/hello.txt"), b"hello from the host\n")
        .expect("seed the p3 world");

    let response: Response = store
        .handle_request("probe-p3", &get("/read"))
        .await
        .expect("handle-request runs the async p3 export");
    let body = String::from_utf8(response.body).expect("the p3 probe answers UTF-8");
    let mut parts = body.split('|');
    assert_eq!(
        parts.next(),
        Some("hello from the host\n"),
        "the p3 guest did not read /world/hello.txt: {body:?}"
    );
    assert!(
        parts.next().expect("clock").parse::<u128>().expect("nanos") > 0,
        "the p3 system clock is not live: {body:?}"
    );
    assert_eq!(
        parts.next().expect("uuid").len(),
        36,
        "the p3 random source is not live: {body:?}"
    );

    // Same store, same rebuilt LinkerBank: the preview-2 shape still holds.
    store
        .swap_load_with_name(&p2, "probe-p2")
        .await
        .expect("a wasip2 probe still loads from the shared bank");
    let time = store
        .handle_request("probe-p2", &get("/time"))
        .await
        .expect("the p2 clock exports still answer");
    let chrono_ms: i64 = String::from_utf8(time.body)
        .expect("UTF-8")
        .split_once('|')
        .expect("`unix|chrono`")
        .1
        .parse()
        .expect("chrono ms");
    assert!(
        chrono_ms > 1_600_000_000_000,
        "the p2 wall clock regressed: {chrono_ms}"
    );

    let _ = std::fs::remove_dir_all(&worlds);
}

/// (e) The same store path without a mounted world refuses the p3 guest before
/// it can serve anything: no filesystem import is linked, so instantiation
/// fails and nothing is published.
#[tokio::test]
async fn the_store_refuses_the_p3_guest_without_a_world() {
    let Some(p3) = probe_p3() else {
        return;
    };
    let store = store(None).await;
    let error = store
        .swap_load_with_name(&p3, "probe-p3")
        .await
        .expect_err("without a world the p3 filesystem must stay unlinked");
    assert!(
        format!("{error:?}").contains("wasi:filesystem"),
        "unexpected error: {error:?}"
    );
    assert!(
        store.get("probe-p3").is_none(),
        "a refused component must not be published"
    );
}
