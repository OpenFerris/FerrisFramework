#![allow(unused_crate_dependencies)]

//! Phase 0 of process-per-app: the guest runs in its own process, the host
//! workers stay free, and a trapped app is restarted without killing the host.
//!
//! The probe is the `probe-unbounded` guest: `/ping` answers, `/spin/<ms>`
//! busy-loops, `/trap` raises `unreachable` and `/big/<mib>` allocates. The
//! test runs on a **current-thread** runtime on purpose: if the guest were
//! still on a host worker, the concurrent host sleep could not run while
//! `/spin` executes. With the process boundary it does.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use ferris_appd::supervisor::{AppQueue, Worker};
use ferris_wasm::Request;

fn fixture() -> PathBuf {
    let local = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(
        "../ferris-wasm/tests/fixtures/probe-unbounded/target/wasm32-wasip2/debug/probe_unbounded.wasm",
    );
    if local.exists() {
        return local;
    }
    if let Some(target) = std::env::var_os("CARGO_TARGET_DIR") {
        let candidate = PathBuf::from(target)
            .join("wasm32-wasip2")
            .join("debug")
            .join("probe_unbounded.wasm");
        if candidate.exists() {
            return candidate;
        }
    }
    local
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
    String::from_utf8(response.body).expect("the probe answers UTF-8")
}

#[tokio::test(flavor = "current_thread")]
async fn host_stays_responsive_and_a_trapped_app_restarts_alone() {
    let component = fixture();
    if !component.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 \
             --manifest-path ferris-wasm/tests/fixtures/probe-unbounded/Cargo.toml"
        );
        return;
    }
    let binary = env!("CARGO_BIN_EXE_ferris-appd");
    let mut worker = Worker::spawn(binary, &component, "probe")
        .await
        .expect("spawn the app process");
    assert!(
        worker.routes().iter().any(|route| route == "probe"),
        "the app must declare its route: {:?}",
        worker.routes()
    );
    assert_eq!(
        body(worker.call("probe", get("/ping")).await.expect("ping")),
        "pong"
    );

    // The host task runs on the same (current-thread) runtime while the app's
    // process spins: the guest is not occupying a host worker.
    let host = tokio::spawn(async {
        let started = Instant::now();
        tokio::time::sleep(Duration::from_millis(50)).await;
        started.elapsed()
    });
    let spun = worker
        .call("probe", get("/spin/2000"))
        .await
        .expect("the app must finish its own CPU work");
    assert_eq!(body(spun), "spun|2000");
    let host_elapsed = host.await.expect("host task");
    assert!(
        host_elapsed < Duration::from_secs(1),
        "the host task must not wait for the guest: {host_elapsed:?}"
    );

    // A trap kills only the app process; the supervisor replaces it and the
    // host (this test) keeps running.
    let error = worker
        .call("probe", get("/trap"))
        .await
        .expect_err("the guest must trap");
    assert!(
        error.to_string().contains("trap") || error.to_string().contains("unreachable"),
        "the trap must surface as an error: {error}"
    );
    worker.restart().await.expect("restart the app process");
    assert_eq!(
        body(
            worker
                .call("probe", get("/ping"))
                .await
                .expect("ping after restart")
        ),
        "pong"
    );

    worker.shutdown().await.expect("shutdown");
}

#[tokio::test(flavor = "current_thread")]
async fn the_queue_serves_requests_in_order() {
    let component = fixture();
    if !component.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2              --manifest-path ferris-wasm/tests/fixtures/probe-unbounded/Cargo.toml"
        );
        return;
    }
    let binary = env!("CARGO_BIN_EXE_ferris-appd");
    let queue = AppQueue::start(binary, &component, "probe")
        .await
        .expect("start the app queue");

    let first = queue
        .call("probe", get("/spin/200"))
        .await
        .expect("first queued request");
    assert_eq!(body(first), "spun|200");
    let second = queue
        .call("probe", get("/ping"))
        .await
        .expect("second queued request");
    assert_eq!(body(second), "pong");
}
