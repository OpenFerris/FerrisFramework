//! End-to-end `%stream` WebSocket for a process-isolated app.
//!
//! The server mounts `/probe-stream`, upgrades the WebSocket, and relays each
//! frame to the worker's `handle-stream`; the probe echoes it back. This is the
//! last hop the unit tests cannot cover: the axum upgrade + the supervisor
//! queue + the worker tunnel in one process.
//!
//! The probe and `ferris-appd` must be built for wasm32-wasip2/target; a
//! checkout that only built the server skips loudly.

#![cfg(feature = "wasm")]
#![allow(unused_crate_dependencies)]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use ferris_appd::registry::ProcessApps;
use ferris_appd::supervisor::{AppQueue, DEFAULT_APP_NICE};
use ferris_core::{Config, DatabaseConfig};
use ferris_server::{Server, ServerRoles, ServerSettings};
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;

fn probe() -> Option<PathBuf> {
    let local = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(
        "../ferris-wasm/tests/fixtures/probe-unbounded/target/wasm32-wasip2/debug/probe_unbounded.wasm",
    );
    if local.exists() {
        return Some(local);
    }
    let target = std::env::var_os("CARGO_TARGET_DIR")?;
    let candidate = PathBuf::from(target)
        .join("wasm32-wasip2")
        .join("debug")
        .join("probe_unbounded.wasm");
    candidate.exists().then_some(candidate)
}

fn appd() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("FERRIS_APPD_BIN") {
        return Some(PathBuf::from(path));
    }
    let target = std::env::var_os("CARGO_TARGET_DIR")?;
    let candidate = PathBuf::from(target).join("debug").join("ferris-appd");
    candidate.exists().then_some(candidate)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_process_stream_echoes_over_a_real_websocket() {
    let Some(probe) = probe() else {
        eprintln!("SKIPPED: build the probe for wasm32-wasip2");
        return;
    };
    let Some(appd) = appd() else {
        eprintln!("SKIPPED: build ferris-appd");
        return;
    };
    let pool = ferris_db::memory_db().await.expect("memory db");
    let host_api = ferris_appd::host_rpc::host_api(pool.clone()).expect("host api");
    let queue = AppQueue::start_with(
        appd,
        probe,
        "probe",
        host_api,
        DEFAULT_APP_NICE,
        Some(Duration::from_secs(10)),
        ferris_appd::sandbox::Sandbox::None,
        None,
        ferris_appd::cgroup::CgroupLimits::default(),
        None,
    )
    .await
    .expect("queue");
    let apps = ProcessApps::new(vec![ferris_appd::registry::ProcessApp {
        name: "probe".to_string(),
        caller: Arc::new(queue),
    }]);

    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .expect("probe port")
        .local_addr()
        .expect("addr")
        .port();
    let mut settings = ServerSettings::new(
        "127.0.0.1".to_string(),
        port,
        ServerRoles::parse(&["api".to_string()]).expect("roles"),
        DatabaseConfig::default(),
        Config::default(),
    );
    settings.pool = Some(pool);
    settings.process_apps = Some(apps);
    let server = tokio::spawn(Server::new(settings).run());
    tokio::time::sleep(Duration::from_millis(400)).await;
    if server.is_finished() {
        let result = server.await.expect("join");
        panic!("the server stopped before the WebSocket test: {result:?}");
    }

    let mut connected = None;
    for _ in 0..50 {
        match tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/probe-stream")).await
        {
            Ok(pair) => {
                connected = Some(pair);
                break;
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    }
    let (mut socket, _) = connected.expect("websocket upgrade");
    socket
        .send(Message::Binary(b"hello".to_vec().into()))
        .await
        .expect("send");
    let reply = tokio::time::timeout(Duration::from_secs(5), socket.next())
        .await
        .expect("reply timeout")
        .expect("socket closed")
        .expect("frame");
    assert_eq!(reply, Message::Binary(b"hello".to_vec().into()));
    let _ = socket.close(None).await;
    server.abort();
}
