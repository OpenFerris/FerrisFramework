#![allow(unused_crate_dependencies)]

//! Per-app instance pool (P0.4).
//!
//! One `wasmtime::Store` serializes every call that lands on it. An app served
//! by N instances runs up to N calls in parallel, while the default of one
//! instance keeps the historical behaviour. These tests use real fixture
//! components; each skips loudly when its artifact has not been built.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use ferris_core::{DatabaseConfig, DatabaseType, SslMode};
use ferris_db::create_pool;
use ferris_wasm::{PluginStore, Request, RuntimeConfig, SharedRuntime, WasmError};

mod support;

/// One dev server's plugin store on in-memory SQLite, with `instances` live
/// instances per app. Epoch interrupts stay off: nothing ticks the epoch here.
async fn store_with(instances: usize) -> PluginStore {
    let runtime = Arc::new(
        SharedRuntime::new(RuntimeConfig {
            fail_fast: false,
            enable_epoch_interrupts: false,
            instances_per_app: instances,
            ..Default::default()
        })
        .expect("SharedRuntime"),
    );
    let pool = create_pool(&DatabaseConfig {
        r#type: DatabaseType::SQLite,
        host: "localhost".into(),
        port: 0,
        name: ":memory:".into(),
        user: String::new(),
        password: String::new(),
        max_connections: 5,
        min_connections: 1,
        connect_timeout_secs: 5,
        idle_timeout_secs: 300,
        max_lifetime_secs: 3600,
        ssl_mode: SslMode::Disable,
        slow_query_ms: 500,
        schema: None,
    })
    .await
    .expect("in-memory sqlite pool");
    PluginStore::new(runtime, pool)
}

fn fixture(dir: &str, file: &str) -> Option<PathBuf> {
    let path = support::resolve(&format!(
        "tests/fixtures/{dir}/target/wasm32-wasip2/debug/{file}.wasm"
    ));
    if path.exists() {
        Some(path)
    } else {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 \
             --manifest-path ferris-wasm/tests/fixtures/{dir}/Cargo.toml"
        );
        None
    }
}

fn get(path: &str) -> Request {
    Request {
        method: "GET".to_string(),
        path: path.to_string(),
        query: String::new(),
        headers: Vec::new(),
        body: Vec::new(),
        client_identity: None,
    }
}

fn body(response: ferris_wasm::Response) -> String {
    String::from_utf8(response.body).expect("fixture response body is UTF-8")
}

/// Eight `sleep(120 ms)` calls: one instance serializes them, eight overlap.
async fn eight_sleeps(instances: usize) -> Duration {
    let probe = fixture("probe-ok", "probe_ok").expect("the caller checked the probe exists");
    let store = Arc::new(store_with(instances).await);
    store
        .swap_load_with_name(&probe, "probe")
        .await
        .expect("probe-ok must instantiate");

    let started = Instant::now();
    let mut calls = Vec::with_capacity(8);
    for _ in 0..8 {
        let store = Arc::clone(&store);
        calls.push(tokio::spawn(async move {
            let response = store
                .handle_request("probe", &get("/sleep/120"))
                .await
                .expect("the sleep route answers");
            assert_eq!(body(response), "slept|120");
        }));
    }
    for call in calls {
        call.await.expect("the call task must not panic");
    }
    started.elapsed()
}

/// The default is exactly the historical single instance.
#[tokio::test]
async fn the_default_pool_is_one_instance() {
    assert_eq!(
        RuntimeConfig::default().instances_per_app,
        1,
        "one instance is the historical behaviour"
    );
    let Some(probe) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let store = store_with(1).await;
    store
        .swap_load_with_name(&probe, "probe")
        .await
        .expect("probe-ok must instantiate");
    let pool = store.get("probe").expect("the app is registered");
    assert_eq!(pool.instance_count(), 1);
    assert_eq!(pool.instance_serials().len(), 1);
    let echo = store
        .handle_request("probe", &get("/echo"))
        .await
        .expect("/echo answers");
    assert_ne!(
        echo.body,
        Vec::<u8>::new(),
        "the guest echoes the request, so the body is not empty"
    );
}

/// Eight instances really overlap: the same eight guest calls finish far faster
/// than the one-instance serial run. The threshold is deliberately wide (half),
/// so a slow CI box cannot turn a real overlap into a failure.
#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
async fn eight_instances_run_eight_calls_in_parallel() {
    if fixture("probe-ok", "probe_ok").is_none() {
        return;
    }
    let serial = eight_sleeps(1).await;
    let parallel = eight_sleeps(8).await;
    assert!(
        serial >= Duration::from_millis(8 * 120),
        "one instance must serialize eight 120 ms calls, took {serial:?}"
    );
    assert!(
        parallel < serial / 2,
        "eight instances must overlap: serial={serial:?}, parallel={parallel:?}"
    );
    assert!(
        parallel < Duration::from_millis(700),
        "eight 120 ms calls on eight instances should finish near 120 ms, took {parallel:?}"
    );
}

/// A pool size of N builds N stores, and an invalid override is refused.
#[tokio::test]
async fn the_pool_size_is_configurable_per_app() {
    assert_eq!(
        RuntimeConfig::default().instances_per_app,
        1,
        "one instance is the historical behaviour"
    );
    let Some(probe) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let store = store_with(1).await;
    store
        .set_instances_for_app("probe", 4)
        .expect("4 is inside the default ceiling");
    store
        .swap_load_with_name(&probe, "probe")
        .await
        .expect("probe-ok must instantiate");
    assert_eq!(store.get("probe").expect("registered").instance_count(), 4);
    assert_eq!(store.instances_of("probe"), 4);

    assert!(
        store.set_instances_for_app("probe", 0).is_err(),
        "zero instances is a configuration error"
    );
    assert!(
        store.set_instances_for_app("probe", 1_000).is_err(),
        "an override above the operator ceiling is refused"
    );
}

/// A trap replaces exactly the poisoned slot: every other instance keeps its
/// store (same serial) and the app never stops answering.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_trap_replaces_one_instance_and_the_others_keep_serving() {
    let Some(trap) = fixture("probe-trap", "probe_trap") else {
        return;
    };
    let store = store_with(4).await;
    store
        .swap_load_with_name(&trap, "probe")
        .await
        .expect("probe-trap must instantiate");
    let pool = store.get("probe").expect("registered");
    let before = pool.instance_serials();
    assert_eq!(before.len(), 4);

    let err = store
        .handle_request("probe", &get("/trap"))
        .await
        .expect_err("/trap must trap");
    assert!(
        matches!(
            err.downcast_ref::<WasmError>(),
            Some(WasmError::Trap { .. })
        ),
        "the failing call still returns its typed trap: {err:?}"
    );

    let after = pool.instance_serials();
    assert_eq!(after.len(), 4, "recovery does not resize the pool");
    let changed = before
        .iter()
        .zip(&after)
        .filter(|(old, new)| old != new)
        .count();
    assert_eq!(
        changed, 1,
        "recovery replaced exactly the poisoned instance"
    );

    // The other three stores and the replacement all keep serving.
    for _ in 0..8 {
        assert_eq!(
            body(
                store
                    .handle_request("probe", &get("/ping"))
                    .await
                    .expect("a healthy instance answers")
            ),
            "pong"
        );
    }
}

/// The guest is described once for the whole app, not once per instance.
#[tokio::test]
async fn describe_runs_once_for_a_pool_of_many_instances() {
    let Some(probe) = fixture("probe-describe", "probe_describe") else {
        return;
    };
    let store = store_with(4).await;
    store.set_host_definitions(
        "probe",
        ferris_wasm::HostDefinitions {
            routes: Vec::new(),
            methods: vec![ferris_wasm::MethodSpec {
                name: "probe.count".to_string(),
                params: Vec::new(),
                returns: "string".to_string(),
                description: "The describe counter".to_string(),
                overrides: false,
            }],
        },
    );
    store
        .swap_load_with_name(&probe, "probe")
        .await
        .expect("probe-describe must instantiate");
    for _ in 0..4 {
        store.methods_for("probe").await.expect("methods_for");
        store.describe_of("probe").await.expect("describe_of");
    }
    let pool = store.get("probe").expect("registered");
    assert_eq!(pool.instance_count(), 4);
    assert_eq!(
        pool.describe_entries(),
        1,
        "one guest describe() for the whole pool"
    );
}

/// Many instances must not make the outbox deliver the same row twice: the
/// claim stays atomic and the durable delivered count equals the enqueued one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_outbox_delivers_each_event_once_with_many_instances() {
    let Some(events) = fixture("probe-events", "probe_events") else {
        return;
    };
    let store = Arc::new(store_with(4).await);
    store
        .swap_load_with_name(&events, "a")
        .await
        .expect("probe-events must instantiate");

    // One app owns every unprefixed DocType, so no declaration record is
    // needed (the single-app historical addressing).
    let mut calls = Vec::with_capacity(100);
    for i in 0..100 {
        let store = Arc::clone(&store);
        calls.push(tokio::spawn(async move {
            store
                .on_doctype_event("slow", "Burst", &format!("B-{i}"), "{}", None)
                .await
                .expect("the outbox accepts every event");
        }));
    }
    for call in calls {
        call.await.expect("the enqueue task must not panic");
    }

    // A row an immediate delivery found all instances busy for waits for its
    // short retry; drain until every row is settled.
    let mut snapshot = store.event_outbox_snapshot().await.expect("snapshot");
    for _ in 0..400 {
        store.drain_event_outbox().await.expect("drain");
        snapshot = store.event_outbox_snapshot().await.expect("snapshot");
        if snapshot.pending == 0 && snapshot.delivering == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }

    assert_eq!(snapshot.enqueued, 100);
    assert_eq!(snapshot.delivered, 100, "each row delivered exactly once");
    assert_eq!(snapshot.delivered_by_process, 100);
    assert_eq!(snapshot.pending, 0);
    assert_eq!(snapshot.delivering, 0);
    assert_eq!(snapshot.dead, 0);
}

/// A pool raises the floor for an app with document hooks without lowering a
/// larger override.
#[tokio::test]
async fn the_hook_pool_floor_is_two_and_never_lowers_an_override() {
    let store = store_with(1).await;
    assert_eq!(store.instances_of("crm"), 1);
    store
        .ensure_min_instances_for_app("crm", 2)
        .expect("the default ceiling admits two instances");
    assert_eq!(store.instances_of("crm"), 2);

    store
        .set_instances_for_app("crm", 4)
        .expect("4 is inside the default ceiling");
    store
        .ensure_min_instances_for_app("crm", 2)
        .expect("the floor is already met");
    assert_eq!(store.instances_of("crm"), 4, "a larger override wins");
}

/// A document hook that re-enters the app is served by a second instance when
/// the pool has one, and refused with a typed `plugin-busy` (never a hang) when
/// the only instance is the one running the hook.
///
/// The hook is the real seam: `/write-eq` makes the guest write `Equipo`, the
/// host observer calls `handle_request` on the same app from inside that write.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reentrant_hook_uses_a_free_instance_or_fails_busy() {
    use std::sync::Mutex;

    use ferris_core::hooks::{HookPoint, HookRegistry};
    use ferris_document::engine::DocumentEngine;
    use ferris_schema::{DoctypeMeta, FieldMeta};

    let Some(probe) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    ferris_schema::register_doctype(
        DoctypeMeta::new("Equipo", "test").field(FieldMeta::new("probe", "Data")),
    );

    // One test, both phases, so the process-wide hook is never racing another
    // test in this binary.
    let observed = Arc::new(Mutex::new(None));
    let mut admin =
        ferris_auth::User::system_user("ada@ferris.local".to_string(), "Ada".to_string());
    admin.roles = vec!["System Manager".to_string()];

    for instances in [1_usize, 2_usize] {
        let store = Arc::new(store_with(instances).await);
        DocumentEngine::new(store.pool().clone())
            .ensure_table("Equipo")
            .await
            .expect("Equipo table");
        store
            .swap_load_with_name(&probe, "probe")
            .await
            .expect("probe-ok must instantiate");

        let cell = Arc::clone(&observed);
        *cell.lock().expect("observed lock") = None;
        let hook_store = Arc::clone(&store);
        HookRegistry::replace_global(
            "pool-reentry-test",
            "Equipo".to_string(),
            HookPoint::AfterInsert,
            Box::new(move |_ctx, _doc| {
                let store = Arc::clone(&hook_store);
                let cell = Arc::clone(&cell);
                Box::pin(async move {
                    // Production wraps a hook's method dispatch in this
                    // helper (`ferris-server::app_hooks`): the nested guest
                    // call must not start its event loop on the outer stack.
                    let request = get("/echo");
                    let nested_store = Arc::clone(&store);
                    let answer = ferris_wasm::dispatch_on_fresh_thread(move || {
                        let store = Arc::clone(&nested_store);
                        Box::pin(async move { store.handle_request_owned("probe", request).await })
                    })
                    .await
                    .map(|response| body(response))
                    .map_err(|error| error.to_string());
                    *cell.lock().expect("observed lock") = Some(answer);
                    Ok(())
                })
            }),
            0,
            None,
        );

        let mut request = get("/write-eq");
        request.method = "POST".to_string();
        // Loading two debug components plus the nested dispatch fits well
        // under this on a quiet host; CI runs the same test beside the rest of
        // the workspace, so 10 s was a flaky threshold rather than a product
        // deadline.
        let outer = tokio::time::timeout(
            Duration::from_secs(30),
            store.handle_request_as_owned("probe", request, Some(admin.clone())),
        )
        .await
        .expect("the hook must not hang the outer write");
        assert!(outer.is_ok(), "the outer write commits: {outer:?}");

        let answer = observed
            .lock()
            .expect("observed lock")
            .clone()
            .expect("the hook ran");
        match instances {
            1 => {
                let message = answer.expect_err("one instance must refuse the re-entry");
                assert!(
                    message.contains("re-enter") || message.contains("busy"),
                    "unexpected error: {message}"
                );
            }
            _ => {
                let echoed = answer.expect("a free instance serves the nested call");
                assert!(
                    echoed.starts_with("GET|"),
                    "the nested request reached the other instance: {echoed:?}"
                );
            }
        }
    }
}
