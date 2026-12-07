use std::sync::Arc;

use ferris_core::hooks::HookPoint;

use super::events::{DISPATCHING, dispatching};
use super::hooks::{EVENT_POINTS, aborts_on_error};
use super::registry::PluginStore;
use crate::LifecycleHook;
use crate::runtime::{RuntimeConfig, SharedRuntime};

// `#[tokio::test]`, not `Handle::current().block_on(...)` in a plain `#[test]`:
// there is no reactor in a plain test, so that call panicked before it could
// assert anything, which is presumably why the test was ignored instead of
// fixed.
#[tokio::test]
async fn empty_store_has_no_plugin() {
    let runtime = Arc::new(SharedRuntime::default());
    let pool = ferris_db::create_pool(&ferris_core::DatabaseConfig {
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
    .unwrap();
    let store = PluginStore::new(runtime, pool);
    assert!(store.loaded().is_none());
    assert!(store.name().is_none());
    assert!(store.describe().await.is_err());
}

/// The Fase 1 asset channel guards its store access the same way the
/// request handlers do: no plugin loaded → typed errors, not panics.
#[tokio::test]
async fn empty_store_cannot_serve_ui_assets_or_widgets() {
    let store = PluginStore::new(Arc::new(SharedRuntime::default()), memory_pool().await);
    assert!(store.ui_asset("test", "ui/app.js").await.is_err());
    assert!(store.ui_widget("test", "open-tasks", &[]).await.is_err());
}

/// §C4 regression: the store starts the clock when it is built, so the boot
/// path (CLI compile/instantiate/describe) is covered before `Server::run`
/// exists. The host arms a finite epoch deadline around every plugin call, and
/// this clock is what fires those deadlines.
#[tokio::test]
async fn c4_a_started_epoch_clock_interrupts_a_runaway_guest() {
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            fail_fast: false,
            enable_epoch_interrupts: true,
            // A 1 ms tick keeps the trap fast without racing the guest.
            epoch_increment_ms: 1,
            ..Default::default()
        })
        .unwrap(),
    );
    // `PluginStore::new` is the one seam that starts the clock.
    let store = PluginStore::new(runtime.clone(), memory_pool().await);
    assert!(
        store.start_epoch_clock().is_none(),
        "a store already has its clock: a second one would double the tick rate"
    );

    // A guest that never returns, under the same deadline the host arms on
    // every plugin call (`Plugin::invoke`).
    let spin = wat::parse_str(
        r#"(module
            (func $busy nop)
            (func (export "spin")
                (loop (call $busy) (br 0))))"#,
    )
    .expect("sample wat");
    let module = wasmtime::Module::new(runtime.engine(), spin).expect("compile spin");

    let engine = runtime.engine().clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::spawn(move || {
        let mut store = wasmtime::Store::new(&engine, ());
        store.set_epoch_deadline(1);
        let linker = wasmtime::Linker::new(&engine);
        let instance = linker
            .instantiate(&mut store, &module)
            .expect("instantiate spin");
        let spin = instance
            .get_typed_func::<(), ()>(&mut store, "spin")
            .expect("typed func");
        // The deadline only fires because the clock keeps bumping the
        // engine's epoch from the tokio runtime this test drives.
        let _ = tx.send(spin.call(&mut store, ()));
    });

    match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
        Ok(Ok(Err(_))) => {}
        Ok(Ok(Ok(()))) => {
            panic!("C4 regression: the runaway guest completed without being interrupted")
        }
        Ok(Err(_)) => panic!("spin thread ended without reporting"),
        Err(e) => {
            panic!("C4 regression: the runaway guest is still running — no live epoch clock ({e})")
        }
    }
}

/// The flip side of the same seam: no interrupts, no clock.
#[tokio::test]
async fn c4_a_store_with_interrupts_disabled_starts_no_clock() {
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            fail_fast: false,
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .unwrap(),
    );
    let store = PluginStore::new(runtime, memory_pool().await);
    assert!(store.start_epoch_clock().is_none());
}

/// R5: a guest import bridges back to the host as a real future, so a
/// current-thread runtime (every default `#[tokio::test]`, an embedded host)
/// needs no `block_in_place` at all: the call is simply awaited and
/// `/context` (which calls `platform.context`) answers.
#[tokio::test]
async fn a_guest_import_runs_on_a_current_thread_runtime() {
    let Some(path) = probe_ok() else {
        return;
    };
    let store = fixture_store().await;
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("load probe-ok");

    let response = store
        .handle_request(
            "probe",
            &crate::Request {
                method: "GET".to_string(),
                path: "/context".to_string(),
                query: String::new(),
                headers: vec![],
                body: vec![],
                client_identity: None,
            },
        )
        .await
        .expect("/context answers");

    assert_eq!(
        String::from_utf8_lossy(&response.body),
        "en|UTC|-|false",
        "the guest import must run without a reactor to block"
    );
}

/// An in-memory pool for tests that need a `PluginStore` but no schema.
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
    .unwrap()
}

/// The `probe-ok` component, when the fixture has been built. Tests skip
/// loudly otherwise, matching the integration suites.
fn probe_ok() -> Option<std::path::PathBuf> {
    let path = crate::test_support::resolve(
        "tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm",
    );
    if path.exists() {
        Some(path)
    } else {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 \
             --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
        );
        None
    }
}

async fn fixture_store() -> PluginStore {
    // No clock ticks the epoch in a test, so leave interrupts off: the
    // fixture never traps and a deadline would only add flakiness.
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            fail_fast: false,
            enable_epoch_interrupts: false,
            ..Default::default()
        })
        .expect("SharedRuntime"),
    );
    PluginStore::new(runtime, memory_pool().await)
}

/// A store whose runtime opted into the threaded engine. The fixture tests
/// still exercise ordinary components, but the scan has somewhere to route a
/// threaded one.
async fn threads_store(cap: usize) -> PluginStore {
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            fail_fast: false,
            enable_epoch_interrupts: false,
            wasm_threads: true,
            max_shared_memory_bytes: cap,
            ..Default::default()
        })
        .expect("SharedRuntime"),
    );
    PluginStore::new(runtime, memory_pool().await)
}

/// The scanner is the engine selector. With threads off, the same artifact is
/// refused **before compilation** with a typed error, and nothing is published.
#[tokio::test]
async fn a_shared_component_is_rejected_when_threads_are_off() {
    let store = fixture_store().await;
    let bytes = wat::parse_str("(component (core module (memory 1 1 shared)))").expect("wat");
    let error = store
        .swap_load_bytes(&bytes, "shared-app")
        .await
        .expect_err("threads are off");
    assert!(
        matches!(
            error.downcast_ref::<crate::WasmError>(),
            Some(crate::WasmError::ThreadsDisabled { .. })
        ),
        "expected ThreadsDisabled, got {error:?}"
    );
    assert!(store.get("shared-app").is_none(), "nothing is published");
    assert_eq!(store.compilations(), 0, "the artifact was never compiled");
}

/// The declared shared-memory bound is enforced before compilation. The cap is
/// one 64 KiB page and the artifact declares a two-page maximum.
#[tokio::test]
async fn shared_memory_above_the_cap_is_rejected() {
    let store = threads_store(65_536).await;
    let bytes = wat::parse_str("(component (core module (memory 1 2 shared)))").expect("wat");
    let error = store
        .swap_load_bytes(&bytes, "over-cap")
        .await
        .expect_err("the declared maximum exceeds the cap");
    assert!(
        matches!(
            error.downcast_ref::<crate::WasmError>(),
            Some(crate::WasmError::SharedMemoryLimit { .. })
        ),
        "expected SharedMemoryLimit, got {error:?}"
    );
    assert!(store.get("over-cap").is_none());
    assert_eq!(store.compilations(), 0, "rejection precedes compilation");
}

/// A shared memory without a declared maximum cannot be bounded, so the scan
/// fails closed and the component never reaches the engine.
#[tokio::test]
async fn unbounded_shared_memory_is_rejected() {
    let store = threads_store(64 * 1024 * 1024).await;
    // Memory section: one entry, shared with no maximum, minimum one page.
    let bytes = b"\0asm\x01\0\0\0\x05\x03\x01\x02\x01";
    let error = store
        .swap_load_bytes(bytes, "unbounded")
        .await
        .expect_err("an unbounded shared memory must be refused");
    match error.downcast_ref::<crate::WasmError>() {
        Some(crate::WasmError::SharedMemoryScan { source, .. }) => assert!(matches!(
            source,
            crate::sandbox::SharedMemoryScanError::SharedWithoutMaximum
        )),
        other => panic!("expected SharedMemoryScan, got {other:?}"),
    }
    assert_eq!(store.compilations(), 0);
}

/// The post-instantiation gate: forcing the threaded engine on an ordinary
/// fixture makes `compile` treat it as shared-memory, and its descriptor (which
/// declares no `threads`) fails the load. This is the closest a test can get to
/// a real threaded component: no pinned Rust target emits the two-memory layout
/// the component validator requires.
#[tokio::test]
async fn a_forced_threaded_descriptor_without_threads_is_rejected() {
    let Some(path) = probe_ok() else {
        return;
    };
    let bytes = std::fs::read(&path).expect("read probe-ok");
    let store = threads_store(64 * 1024 * 1024).await;
    let error = store
        .compile_forced_threaded(&bytes, "forced")
        .await
        .expect_err("the probe does not declare `threads`");
    assert!(
        matches!(
            error.downcast_ref::<crate::WasmError>(),
            Some(crate::WasmError::ThreadsNotDeclared { .. })
        ),
        "expected ThreadsNotDeclared, got {error:?}"
    );
    assert!(store.get("forced").is_none(), "rejection is not published");
}

/// The base engine is unaffected by the operator's global threads switch: an
/// ordinary fixture still loads, reports no `threads` capability and serves on
/// the base engine.
#[tokio::test]
async fn a_normal_component_stays_on_the_base_engine_with_threads_enabled() {
    let Some(path) = probe_ok() else {
        return;
    };
    let bytes = std::fs::read(&path).expect("read probe-ok");
    let store = threads_store(64 * 1024 * 1024).await;
    let plugin = store
        .swap_load_bytes(&bytes, "normal")
        .await
        .expect("an ordinary component must still load");
    assert!(
        !plugin.grants().await.contains(crate::Capability::Threads),
        "a base-engine app must not advertise `threads` just because the runtime enabled it"
    );
    assert!(
        store
            .handle_request("normal", &get("/echo"))
            .await
            .expect("/echo answers")
            .body
            .len()
            > 0
    );
}

/// M: registration walks `plugins()`, so its order must not depend on
/// `HashMap` iteration. Two loads in the "wrong" order must still come back
/// sorted, or a name collision depends on process luck.
#[tokio::test]
async fn plugins_are_stable_ordered_by_name() {
    let Some(path) = probe_ok() else {
        return;
    };
    let store = fixture_store().await;
    store
        .swap_load_with_name(&path, "b-app")
        .await
        .expect("load b-app");
    store
        .swap_load_with_name(&path, "a-app")
        .await
        .expect("load a-app");
    let names: Vec<String> = store
        .plugins()
        .iter()
        .map(|p| p.name().to_string())
        .collect();
    assert_eq!(names, vec!["a-app", "b-app"]);
}

/// M: a `before-*` raised while the single guest instance cannot be
/// re-entered is refused with a typed validation error; it is no longer
/// silently skipped, and the message names the explicit opt-out.
#[tokio::test]
async fn before_event_that_cannot_dispatch_is_an_error() {
    let Some(path) = probe_ok() else {
        return;
    };
    let store = fixture_store().await;
    store
        .swap_load_with_name(&path, "probe-ok")
        .await
        .expect("load probe-ok");

    // The normal path still reaches the guest.
    store
        .on_doctype_event_pre("before-save", "Probe", "P-1", "{}", None)
        .await
        .expect("the guest accepts the event");

    // Model the reentrant path: the dispatcher runs inside
    // `DISPATCHING::scope(true, …)`, so a nested `before-*` cannot run.
    let err = DISPATCHING
        .scope(true, async {
            store
                .on_doctype_event_pre("before-save", "Probe", "P-1", "{}", None)
                .await
        })
        .await
        .expect_err("a before-* that cannot run must not succeed");
    assert!(!dispatching(), "the scope must not leak");
    assert!(
        matches!(
            err,
            crate::WasmError::PluginError {
                kind: crate::PluginErrorKind::ValidationFailed,
                ..
            }
        ),
        "expected validation-failed, got {err:?}"
    );
    assert!(
        err.to_string().contains("write-no-events"),
        "the refusal must name the opt-out: {err}"
    );
}

/// R-3 / R-9: the exact lifecycle contract the WIT world documents. Every
/// `HookPoint` the engine knows is forwarded exactly once, under the event
/// name the WIT table lists; insert still emits `created` (never
/// `after-save`), and every pre-write point aborts on a guest error.
#[test]
fn lifecycle_points_match_the_documented_contract() {
    let events: Vec<&str> = EVENT_POINTS.iter().map(|(_, event)| *event).collect();
    assert_eq!(
        events,
        vec![
            "before-naming",
            "before-validate",
            "validate",
            "before-insert",
            "created",
            "before-save",
            "after-save",
            "on-update",
            "before-submit",
            "submitted",
            "before-cancel",
            "cancelled",
            "before-update-after-submit",
            "on-update-after-submit",
            "on-change",
            "before-delete",
            "trashed",
            "after-delete",
            "before-rename",
            "after-rename",
        ]
    );
    assert_eq!(
        EVENT_POINTS
            .iter()
            .find(|(point, _)| *point == HookPoint::AfterInsert)
            .map(|(_, event)| *event),
        Some("created"),
        "insert must emit `created`, not `after-save`"
    );
    // Every engine point is forwarded once, and the abortive set is exactly
    // the pre-write set (including `validate`, which has no `before-` name).
    assert_eq!(
        EVENT_POINTS.len(),
        20,
        "all `HookPoint` variants must reach the guest"
    );
    assert_eq!(
        EVENT_POINTS
            .iter()
            .filter(|(point, _)| aborts_on_error(*point))
            .map(|(_, event)| *event)
            .collect::<Vec<_>>(),
        vec![
            "before-naming",
            "before-validate",
            "validate",
            "before-insert",
            "before-save",
            "before-submit",
            "before-cancel",
            "before-update-after-submit",
            "before-delete",
            "before-rename",
        ],
        "the abortive points are exactly the pre-write ones"
    );
}

/// The lifecycle hooks ride on `handle-request` under the reserved ids. The
/// probe echoes the path and the envelope, so the test pins both halves: the
/// id the guest actually received and the versions the CLI sent.
#[tokio::test]
async fn lifecycle_hooks_use_their_reserved_ids_and_carry_the_versions() {
    let Some(path) = probe_ok() else {
        return;
    };
    let store = fixture_store().await;
    store
        .swap_load_with_name(&path, "probe")
        .await
        .expect("load probe");

    let response = store
        .lifecycle_hook(
            "probe",
            LifecycleHook::Install,
            Some("0.1.0"),
            Some("0.2.0"),
            None,
        )
        .await
        .expect("the hook is dispatched")
        .expect("the probe implements it");
    assert_eq!(response.status, 200);
    let body = String::from_utf8(response.body).expect("UTF-8");
    assert!(body.starts_with("/app-install|"), "{body}");
    assert!(body.contains("\"app\":\"probe\""), "{body}");
    assert!(body.contains("\"from_version\":\"0.1.0\""), "{body}");
    assert!(body.contains("\"to_version\":\"0.2.0\""), "{body}");

    // A non-2xx answer is returned verbatim; the CLI is what turns it into a
    // failed command. The probe answers 500 when `from_version` is `fail`.
    let failed = store
        .lifecycle_hook(
            "probe",
            LifecycleHook::Migrate,
            Some("fail"),
            Some("0.2.0"),
            None,
        )
        .await
        .expect("the call itself succeeds")
        .expect("the probe implements it");
    assert_eq!(failed.status, 500);
    assert_eq!(
        String::from_utf8_lossy(&failed.body),
        "migration failed",
        "the guest's message must reach the caller"
    );
}

/// An app that does not implement the id is "no hook", not an error: an older
/// component keeps installing because its `handle-request` answers the typed
/// `not-found` for an id it never learned.
#[tokio::test]
async fn an_app_without_a_lifecycle_hook_answers_not_found() {
    let Some(ok) = probe_ok() else {
        return;
    };
    let legacy = crate::test_support::resolve(
        "tests/fixtures/probe-trap/target/wasm32-wasip2/debug/probe_trap.wasm",
    );
    if !legacy.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 \
             --manifest-path ferris-wasm/tests/fixtures/probe-trap/Cargo.toml"
        );
        return;
    }
    let store = fixture_store().await;
    // A store holds one plugin at a time, so install first, then replace it with
    // the probe that returns the typed not-found for unknown paths.
    store
        .swap_load_with_name(&ok, "probe")
        .await
        .expect("load probe");
    store
        .swap_load_with_name(&legacy, "legacy")
        .await
        .expect("load legacy");
    assert!(
        store
            .lifecycle_hook("legacy", LifecycleHook::Install, None, Some("0.2.0"), None)
            .await
            .expect("not-found is not an error")
            .is_none(),
        "the typed not-found must mean 'this app declares no hook'"
    );
}

/// R12: the retained component is one `Arc<[u8]>` — the CLI hands its read
/// buffer over without a copy — and trap recovery clones that `Arc` instead of
/// rebuilding from the file. The fixture traps on `/trap` and answers `/ping`.
#[tokio::test]
async fn trap_recovery_rebuilds_from_the_shared_source() {
    let path = crate::test_support::resolve(
        "tests/fixtures/probe-trap/target/wasm32-wasip2/debug/probe_trap.wasm",
    );
    if !path.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 \
             --manifest-path ferris-wasm/tests/fixtures/probe-trap/Cargo.toml"
        );
        return;
    }

    let store = fixture_store().await;
    let bytes = std::fs::read(&path).expect("read probe-trap");
    let length = bytes.len();
    store
        .swap_load_bytes_owned(bytes, "probe")
        .await
        .expect("probe-trap must instantiate");
    assert_eq!(
        store.compilations(),
        1,
        "a first load compiles the component once"
    );

    let remembered = store.source_of("probe").expect("the source is retained");
    assert_eq!(remembered.len(), length, "the whole component is kept");

    let err = store
        .handle_request("probe", &get("/trap"))
        .await
        .expect_err("/trap must trap");
    assert!(format!("{err}").contains("trap"), "expected a trap: {err}");

    assert_eq!(
        store.compilations(),
        1,
        "trap recovery must instantiate the prepared component, not recompile it"
    );
    let after = store.source_of("probe").expect("recovery keeps the source");
    assert!(
        Arc::ptr_eq(&remembered, &after),
        "recovery must clone the retained Arc, not re-read or re-copy the bytes"
    );
    assert_eq!(
        String::from_utf8(
            store
                .handle_request("probe", &get("/ping"))
                .await
                .expect("ping after recovery")
                .body
        )
        .expect("UTF-8"),
        "pong",
        "the instance rebuilt from the shared source must serve"
    );
}

/// The prepared cache is keyed by the app name and validated by the bytes, the
/// linker shape and the engine: identical bytes reuse the compiled component
/// (and its resolved imports), anything else replaces the entry. `ptr_eq` is
/// the observable that the store handed back the same `Arc`, not a rebuilt
/// equivalent.
#[tokio::test]
async fn prepared_components_are_reused_and_replaced() {
    let store = fixture_store().await;
    let prepare = |bytes: &[u8], name: &str, mounted_world: bool, threaded: bool| {
        let scanned = store.scan_artifact(bytes, name).expect("scan");
        store.prepared(
            bytes,
            name,
            mounted_world,
            threaded,
            scanned.sha256,
            scanned.threads,
        )
    };
    let bytes = wat::parse_str("(component)").expect("an empty component");
    let first = prepare(&bytes, "app", false, false).expect("an empty component has no imports");
    let same = prepare(&bytes, "app", false, false).expect("reuse");
    assert!(
        Arc::ptr_eq(&first, &same),
        "identical bytes reuse the entry"
    );
    assert_eq!(store.compilations(), 1, "reuse must not compile again");

    // Different bytes are a different component: compile and replace.
    let changed = wat::parse_str("(component (core module))").expect("component wat");
    let replaced = prepare(&changed, "app", false, false).expect("prepare");
    assert!(
        !Arc::ptr_eq(&first, &replaced),
        "changed bytes replace the entry"
    );
    assert_eq!(store.compilations(), 2);

    // A second app gets its own entry, even for the same bytes.
    let other = prepare(&changed, "other-app", false, false).expect("prepare");
    assert!(!Arc::ptr_eq(&replaced, &other));
    assert_eq!(store.compilations(), 3);

    // A world appearing changes the WASI surface the imports were resolved
    // against, so the prepared entry cannot be reused either.
    let world = prepare(&changed, "app", true, false).expect("prepare");
    assert!(
        !Arc::ptr_eq(&replaced, &world),
        "a linker shape change replaces the entry"
    );
    assert_eq!(store.compilations(), 4);

    // The threaded flag is part of the key: the same bytes resolved on the
    // other engine cannot reuse the base entry.
    let threaded_store = threads_store(64 * 1024 * 1024).await;
    let prepare_threaded = |bytes: &[u8], name: &str, mounted_world: bool, threaded: bool| {
        let scanned = threaded_store.scan_artifact(bytes, name).expect("scan");
        threaded_store.prepared(
            bytes,
            name,
            mounted_world,
            threaded,
            scanned.sha256,
            scanned.threads,
        )
    };
    let base = prepare_threaded(&changed, "app", false, false).expect("prepare on the base engine");
    let threaded =
        prepare_threaded(&changed, "app", false, true).expect("prepare on the threaded engine");
    assert!(
        !Arc::ptr_eq(&base, &threaded),
        "a different engine replaces the entry"
    );
    assert_eq!(threaded_store.compilations(), 2);
}

/// A reload of the same bytes — the hot-reload and `dev` path — instantiates a
/// fresh plugin from the prepared component. [`PluginStore::unload`] is the one
/// operation that evicts it.
#[tokio::test]
async fn an_unchanged_reload_reuses_the_compiled_component() {
    let Some(path) = probe_ok() else {
        return;
    };
    let store = fixture_store().await;
    let bytes = std::fs::read(&path).expect("read probe-ok");

    let first = store
        .swap_load_bytes(&bytes, "probe")
        .await
        .expect("first load");
    assert_eq!(store.compilations(), 1, "a first load compiles once");

    let second = store
        .swap_load_bytes(&bytes, "probe")
        .await
        .expect("reload");
    assert!(
        !Arc::ptr_eq(&first, &second),
        "a reload is a fresh instance"
    );
    assert_eq!(
        store.compilations(),
        1,
        "identical bytes must not be recompiled"
    );
    assert!(
        !store
            .handle_request("probe", &get("/echo"))
            .await
            .expect("/echo answers")
            .body
            .is_empty(),
        "the reloaded instance still serves"
    );

    // An app that declared a `DocType` owns it until it is unloaded.
    declare(&store, "probe", "Unloaded");
    assert_eq!(store.owner_of_doctype("Unloaded").as_deref(), Some("probe"));

    assert!(store.unload("probe"), "the app was registered");
    assert!(store.get("probe").is_none());
    assert!(
        store.loaded().is_none(),
        "unloading the current app clears it"
    );
    assert!(
        store.source_of("probe").is_none(),
        "the retained bytes go too"
    );
    assert!(
        store.owner_of_doctype("Unloaded").is_none(),
        "an unloaded app keeps no surface ownership"
    );

    store
        .swap_load_bytes(&bytes, "probe")
        .await
        .expect("load after unload");
    assert_eq!(
        store.compilations(),
        2,
        "unload evicts the prepared component"
    );
}

/// Record an app `DocType` the way the wiring path does.
fn declare(store: &PluginStore, app: &str, doctype: &str) {
    store
        .synced
        .lock()
        .expect("synced")
        .insert((app.to_string(), doctype.to_string()), "fp".to_string());
}

fn get(path: &str) -> crate::Request {
    crate::Request {
        method: "GET".to_string(),
        path: path.to_string(),
        query: String::new(),
        headers: vec![],
        body: vec![],
        client_identity: None,
    }
}
