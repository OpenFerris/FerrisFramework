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

use std::path::{Path, PathBuf};
use std::sync::Arc;

use ferris_wasm::plugin::add_selective_wasi_p3;
use ferris_wasm::{
    Capability, FerrisApp, GrantSet, HostState, NullHost, Request, RuntimeConfig, SharedRuntime,
};
use wasmtime::component::{Component, HasSelf, Linker};

/// The built fixture, relative to `ferris-wasm/`.
const PROBE: &str = "tests/fixtures/probe-p3/target/wasm32-wasip3/debug/probe_p3.wasm";

fn fixture(rel: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join(rel)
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
    let mut linker = Linker::new(runtime.engine());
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
    // The ferris contract is still the 0.5.0 one: the probe implements the same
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
    let bytes = std::fs::read(&path).expect("read the probe");
    let component = Component::from_binary(runtime.engine(), &bytes).expect("the probe compiles");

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

    let mut store = wasmtime::Store::new(runtime.engine(), host);
    let linker = linker(&runtime, true);
    let instance = FerrisApp::instantiate_async(&mut store, &component, &linker)
        .await
        .expect("a p3 guest instantiates against the mounted-world linker");

    // Three wasmtime layers: the event loop, the call, and the guest's own
    // `result<response, error>`.
    let outcome = store
        .run_concurrent(async |accessor| {
            instance
                .call_handle_request(accessor, "probe-p3".to_string(), get("/read"))
                .await
        })
        .await
        .expect("the concurrent event loop runs");
    let response = outcome
        .expect("the call itself succeeds")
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
    let bytes = std::fs::read(&path).expect("read the probe");
    let component = Component::from_binary(runtime.engine(), &bytes).expect("the probe compiles");

    let mut store = wasmtime::Store::new(runtime.engine(), state());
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
