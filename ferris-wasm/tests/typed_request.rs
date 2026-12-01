#![allow(unused_crate_dependencies)]

//! Empirical proof for the typed `handle-request` boundary (WIT 2.0.0, P1).
//!
//! 1.0 passed `(route, body: string)`: method, query, headers and binary
//! bodies were destroyed at the host boundary, and the reply was a bare
//! `String` (always 200, always `text/plain`). These tests drive the new
//! record/response pair end to end against the `probe-ok` fixture, whose
//! `/echo` route reflects the request back verbatim and whose `/teapot`
//! answers with a status and headers of its own.
//!
//! The host-side half (axum request → record, record → axum response) is
//! covered by `ferris-server`'s `plugin_request_tests` and by
//! `ferris_wasm::http::sanitize_response_headers`'s unit tests.
//!
//! Build the fixture first (it skips — loudly — when absent):
//! ```sh
//! cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml
//! ```

use std::path::{Path, PathBuf};

use ferris_core::{DatabaseConfig, DatabaseType, SslMode};
use ferris_db::create_pool;
use ferris_wasm::{PluginStore, Request, RuntimeConfig, SharedRuntime};

/// One dev server's plugin store on in-memory SQLite. Epoch interrupts stay
/// off: nothing ticks the epoch in a test, so the call deadlines never fire.
async fn store() -> PluginStore {
    let runtime = std::sync::Arc::new(
        SharedRuntime::new(RuntimeConfig {
            enable_epoch_interrupts: false,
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
        schema: None,
    })
    .await
    .expect("in-memory sqlite pool");
    PluginStore::new(runtime, pool)
}

fn probe_ok() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm")
}

/// Load `probe-ok` or skip loudly (fresh clone without prebuilt fixtures).
async fn loaded_store() -> Option<PluginStore> {
    if !probe_ok().exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
        );
        return None;
    }
    let store = store().await;
    store
        .swap_load_with_name(probe_ok(), "probe")
        .await
        .expect("probe-ok must instantiate (no filesystem/sockets in its imports)");
    Some(store)
}

/// The full request crosses intact — method, query, header values and a
/// **binary** body (bytes that are not valid UTF-8) — and the response's
/// status, headers and body come back the same way.
#[tokio::test]
async fn request_crosses_and_response_passes_back() {
    let Some(store) = loaded_store().await else {
        return;
    };
    let raw_body = vec![0u8, 159, 146, 150, b'O', b'K', 0xff];
    let request = Request {
        method: "PATCH".to_string(),
        path: "/echo".to_string(),
        query: "a=1&b=héllo+world".to_string(),
        headers: vec![
            ("x-probe-key".to_string(), "yes".to_string()),
            ("accept".to_string(), "text/plain".to_string()),
        ],
        body: raw_body.clone(),
        client_identity: None,
    };

    let resp = store
        .handle_request("probe", &request)
        .await
        .expect("/echo answers");

    assert_eq!(resp.status, 200);
    assert!(
        resp.headers
            .contains(&("x-probe".to_string(), "echo".to_string())),
        "response headers lost: {:?}",
        resp.headers
    );

    let mut expected = "PATCH|a=1&b=héllo+world|yes|".to_string().into_bytes();
    expected.extend(raw_body);
    assert_eq!(
        resp.body, expected,
        "the request did not cross verbatim (method/query/header/body)"
    );
}

/// The request's context headers reach `platform.context`: correlation id,
/// locale and timezone are the guest-visible facts, so the host must hand
/// `Request.headers` through untouched. This is the half the server's
/// `/api/method` forwarder relies on — it now forwards those headers instead of
/// only `content-type` (see `ferris-server`'s `request_context`).
#[tokio::test(flavor = "multi_thread")]
async fn context_headers_reach_the_guest() {
    let Some(store) = loaded_store().await else {
        return;
    };
    // `platform.context` bridges back to the host as a real future, so the
    // call is awaited directly: no worker is parked.
    let resp = store
        .handle_request(
            "probe",
            &Request {
                method: "POST".to_string(),
                path: "/context".to_string(),
                query: String::new(),
                headers: vec![
                    ("x-request-id".to_string(), "req-42".to_string()),
                    ("accept-language".to_string(), "es-ES,es;q=0.9".to_string()),
                    ("x-timezone".to_string(), "Europe/Madrid".to_string()),
                ],
                body: vec![],
                client_identity: None,
            },
        )
        .await
        .expect("/context answers");

    assert_eq!(
        String::from_utf8_lossy(&resp.body),
        "es-ES|Europe/Madrid|req-42|false",
        "the request id, locale and timezone must reach `platform.context`"
    );
}

/// Off an HTTP request (no context header) the guest reports the host defaults
/// and no correlation id, never a stale one.
#[tokio::test(flavor = "multi_thread")]
async fn a_request_without_context_headers_has_no_request_id() {
    let Some(store) = loaded_store().await else {
        return;
    };
    let resp = store
        .handle_request(
            "probe",
            &Request {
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
        String::from_utf8_lossy(&resp.body),
        "en|UTC|-|false",
        "no header, no request id; locale/timezone fall back to the host defaults"
    );
}

/// The guest owns the response: an unusual status, its own content-type and
/// a binary body survive the host boundary (1.x could only ever answer
/// 200/text-plain).
#[tokio::test]
async fn guest_chooses_status_headers_and_body() {
    let Some(store) = loaded_store().await else {
        return;
    };
    let resp = store
        .handle_request(
            "probe",
            &Request {
                method: "GET".to_string(),
                path: "/teapot".to_string(),
                query: String::new(),
                headers: vec![],
                body: vec![],
                client_identity: None,
            },
        )
        .await
        .expect("/teapot answers");

    assert_eq!(resp.status, 418);
    assert_eq!(
        resp.headers,
        vec![(
            "content-type".to_string(),
            "text/teapot; charset=utf-8".to_string()
        )]
    );
    assert_eq!(resp.body, b"short and stout".to_vec());
}

/// The typed error path still maps (unknown route → `not-found`), i.e. the
/// record change did not collapse errors into 200s.
#[tokio::test]
async fn unknown_route_still_errors() {
    let Some(store) = loaded_store().await else {
        return;
    };
    let err = store
        .handle_request(
            "probe",
            &Request {
                method: "GET".to_string(),
                path: "/nope".to_string(),
                query: String::new(),
                headers: vec![],
                body: vec![],
                client_identity: None,
            },
        )
        .await
        .expect_err("/nope must not answer");
    assert!(
        format!("{err}").contains("unknown route"),
        "unexpected error: {err}"
    );
}

/// The owned entry point (`handle_request_owned`) moves the request into the
/// guest call instead of cloning it. A 64 KiB body must still cross intact in
/// **both** directions — this is the path the server's hot routes take
/// (`plugin_http`/`plugin_app`/`plugin_routes`), and both bodies go through the
/// `stream<u8>` adapter at the boundary: the host moves its byte buffer into a
/// producer, the guest's reply is drained back into one before the lock is
/// released.
#[tokio::test]
async fn owned_request_moves_a_64k_body_intact() {
    let Some(store) = loaded_store().await else {
        return;
    };
    let body = vec![0xab; 64 * 1024];
    let request = Request {
        method: "POST".to_string(),
        path: "/echo".to_string(),
        query: "a=1".to_string(),
        headers: vec![("x-probe-key".to_string(), "yes".to_string())],
        body: body.clone(),
        client_identity: None,
    };

    let resp = store
        .handle_request_owned("probe", request)
        .await
        .expect("POST /echo answers");

    let mut expected = b"POST|a=1|yes|".to_vec();
    expected.extend(body);
    assert_eq!(resp.status, 200);
    assert_eq!(
        resp.body, expected,
        "the owned path dropped or corrupted the 64 KiB body"
    );
}

/// An **empty** request body is a valid `stream<u8>` of length zero: the guest
/// reads EOF immediately and answers, rather than the body being absent or the
/// call hanging on a stream that never completes.
#[tokio::test]
async fn an_empty_body_crosses_the_stream_adapter() {
    let Some(store) = loaded_store().await else {
        return;
    };
    let resp = store
        .handle_request(
            "probe",
            &Request {
                method: "POST".to_string(),
                path: "/echo".to_string(),
                query: String::new(),
                headers: vec![],
                body: vec![],
                client_identity: None,
            },
        )
        .await
        .expect("POST /echo answers with an empty body");

    assert_eq!(resp.status, 200);
    assert_eq!(
        resp.body, b"POST||-|",
        "an empty body must be an empty stream, not a missing one"
    );
}

/// The guest's response stream is drained **before the instance lock is
/// released**: the full body is present on return and the same instance serves
/// the next call immediately. A boundary that handed the reader back, or closed
/// it early, would leave a truncated body or a poisoned writer behind.
#[tokio::test]
async fn the_response_stream_is_drained_before_the_lock_is_released() {
    let Some(store) = loaded_store().await else {
        return;
    };
    let payload = vec![0x5a; 64 * 1024];
    let echo = store
        .handle_request(
            "probe",
            &Request {
                method: "PUT".to_string(),
                path: "/echo".to_string(),
                query: String::new(),
                headers: vec![],
                body: payload.clone(),
                client_identity: None,
            },
        )
        .await
        .expect("the first request answers");
    let mut expected = b"PUT||-|".to_vec();
    expected.extend(&payload);
    assert_eq!(
        echo.body, expected,
        "the response was not drained to its end before returning"
    );

    // The instance is free again: the lock was held for the drain and released
    // after it, so this call cannot observe a half-read transmit.
    let next = store
        .handle_request(
            "probe",
            &Request {
                method: "GET".to_string(),
                path: "/time".to_string(),
                query: String::new(),
                headers: vec![],
                body: vec![],
                client_identity: None,
            },
        )
        .await
        .expect("the same instance answers a second call");
    assert_eq!(next.status, 200);
    assert!(
        String::from_utf8_lossy(&next.body).contains('|'),
        "unexpected /time answer: {:?}",
        String::from_utf8_lossy(&next.body)
    );
}

/// SRV17 regression: loading a second app must not evict the first. Before the
/// registry, `PluginStore` kept one `current`, so `/plugins/{first}` and
/// `/api/method/<first method>` answered 404 as soon as another app loaded.
#[tokio::test]
async fn loading_a_second_app_keeps_the_first_addressable() {
    if !probe_ok().exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
        );
        return;
    }
    let store = store().await;
    store
        .swap_load_with_name(probe_ok(), "probe-a")
        .await
        .expect("first probe must instantiate");
    store
        .swap_load_with_name(probe_ok(), "probe-b")
        .await
        .expect("second probe must instantiate");

    assert_eq!(store.plugins().len(), 2, "both apps stay registered");
    assert!(store.get("probe-a").is_some(), "first app must stay loaded");
    assert!(store.get("probe-b").is_some(), "second app must be loaded");
    assert_eq!(
        store.name().as_deref(),
        Some("probe-b"),
        "the most recent swap stays the default"
    );

    // Dispatching to the *older* app still reaches a guest, which is the
    // behaviour multi-app installs need.
    let resp = store
        .handle_request(
            "probe-a",
            &Request {
                method: "GET".to_string(),
                path: "/echo".to_string(),
                query: String::new(),
                headers: vec![],
                body: vec![],
                client_identity: None,
            },
        )
        .await
        .expect("probe-a must still answer after probe-b loaded");
    assert_eq!(resp.status, 200);
}
