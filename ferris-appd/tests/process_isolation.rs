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

use ferris_appd::host_rpc::host_api;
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
    let api = host_api(ferris_db::memory_db().await.expect("memory db")).expect("host api");
    let mut worker = Worker::spawn(binary, &component, "probe", api)
        .await
        .expect("spawn the app process");
    assert!(
        worker
            .descriptor()
            .routes
            .iter()
            .any(|route| route.id == "probe" && route.path == "/probe"),
        "the app must declare its route: {:?}",
        worker.descriptor().routes
    );
    assert!(
        worker
            .descriptor()
            .methods
            .iter()
            .any(|method| method.name == "probe.echo"),
        "the app must declare its method: {:?}",
        worker.descriptor().methods
    );
    assert_eq!(
        body(
            worker
                .call("probe", get("/ping"), None)
                .await
                .expect("ping")
        ),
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
        .call("probe", get("/spin/2000"), None)
        .await
        .expect("the app must finish its own CPU work");
    assert_eq!(body(spun), "spun|2000");
    let host_elapsed = host.await.expect("host task");
    assert!(
        host_elapsed < Duration::from_secs(1),
        "the host task must not wait for the guest: {host_elapsed:?}"
    );

    // The host is the only one with the network and the grant table: the
    // worker's `http.send` goes over RPC and the host answers permission-denied.
    assert_eq!(
        body(
            worker
                .call("probe", get("/http-denied"), None)
                .await
                .expect("rpc")
        ),
        "denied",
        "the host must enforce capabilities over RPC"
    );

    // A trap kills only the app process; the supervisor replaces it and the
    // host (this test) keeps running.
    let error = worker
        .call("probe", get("/trap"), None)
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
                .call("probe", get("/ping"), None)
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
    let api = host_api(ferris_db::memory_db().await.expect("memory db")).expect("host api");
    let queue = AppQueue::start(binary, &component, "probe", api)
        .await
        .expect("start the app queue");

    let first = queue
        .call("probe", get("/spin/200"), None)
        .await
        .expect("first queued request");
    assert_eq!(body(first), "spun|200");
    let second = queue
        .call("probe", get("/ping"), None)
        .await
        .expect("second queued request");
    assert_eq!(body(second), "pong");
}

/// Phase 2: the app runs at a lower OS priority than the host, and a liveness
/// deadline turns a hung call into a restart of **this** app.
#[tokio::test(flavor = "current_thread")]
async fn app_runs_at_lower_priority_and_a_hung_call_restarts_it() {
    let component = fixture();
    if !component.exists() {
        eprintln!(
            "SKIPPED: cargo build --target wasm32-wasip2 \
             --manifest-path ferris-wasm/tests/fixtures/probe-unbounded/Cargo.toml"
        );
        return;
    }
    let binary = env!("CARGO_BIN_EXE_ferris-appd");
    let api = host_api(ferris_db::memory_db().await.expect("memory db")).expect("host api");
    let mut worker = Worker::spawn_with(
        binary,
        &component,
        "probe",
        api,
        ferris_appd::supervisor::DEFAULT_APP_NICE,
        Some(Duration::from_millis(500)),
    )
    .await
    .expect("spawn the app process");

    if let Some(pid) = worker.pid() {
        let app_nice = nice_of(&format!("/proc/{pid}/stat"));
        let host_nice = nice_of("/proc/self/stat");
        assert!(
            app_nice > host_nice,
            "the app must run below the host: app={app_nice}, host={host_nice}"
        );
    }

    // The app is paused and resumed between calls; the host process is never
    // stopped.
    worker.pause().await.expect("pause the app");
    worker.resume().await.expect("resume the app");
    assert_eq!(
        body(
            worker
                .call("probe", get("/ping"), None)
                .await
                .expect("ping")
        ),
        "pong"
    );

    // A call that never returns is the liveness deadline: the supervisor kills
    // and replaces this app, and the host keeps running.
    let error = worker
        .call("probe", get("/spin/2000"), None)
        .await
        .expect_err("the liveness deadline must fire");
    assert!(
        error.to_string().contains("did not answer"),
        "the timeout must name the liveness deadline: {error}"
    );
    assert_eq!(
        body(
            worker
                .call("probe", get("/ping"), None)
                .await
                .expect("ping after liveness restart")
        ),
        "pong"
    );

    worker.shutdown().await.expect("shutdown");
}

/// The `nice` field (19) of a `/proc/<pid>/stat` line.
fn nice_of(path: &str) -> i32 {
    let stat = std::fs::read_to_string(path).expect("read proc stat");
    let after_comm = stat.rsplit_once(')').expect("comm").1;
    after_comm
        .split_whitespace()
        .nth(16)
        .expect("nice field")
        .parse()
        .expect("numeric nice")
}

#[tokio::test(flavor = "current_thread")]
async fn a_bubblewrap_worker_still_serves_requests() {
    let component = fixture();
    if !component.exists() {
        eprintln!("SKIPPED: build the probe for wasm32-wasip2");
        return;
    }
    if std::process::Command::new("bwrap")
        .arg("--version")
        .output()
        .is_err()
    {
        eprintln!("SKIPPED: bwrap is not installed");
        return;
    }
    let binary = env!("CARGO_BIN_EXE_ferris-appd");
    let api = host_api(ferris_db::memory_db().await.expect("memory db")).expect("host api");
    let root = std::env::temp_dir().join(format!("ferris-bwrap-{}", std::process::id()));
    let worlds = root.join("plugins");
    let world = worlds.join("probe");
    std::fs::create_dir_all(&world).expect("world");
    let sandbox = ferris_appd::sandbox::Sandbox::Bubblewrap {
        world: world.clone(),
        ro_binds: Vec::new(),
        unshare_net: true,
    };
    let mut worker = Worker::spawn_in(
        binary,
        &component,
        "probe",
        api,
        ferris_appd::supervisor::DEFAULT_APP_NICE,
        Some(Duration::from_secs(10)),
        sandbox,
        None,
        ferris_appd::cgroup::CgroupLimits::default(),
        Some(worlds),
    )
    .await
    .expect("spawn under bwrap");
    assert_eq!(
        body(
            worker
                .call("probe", get("/ping"), None)
                .await
                .expect("ping")
        ),
        "pong"
    );
    worker.shutdown().await.expect("shutdown");
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn a_worker_is_attached_to_its_cgroup() {
    let component = fixture();
    if !component.exists() {
        eprintln!("SKIPPED: build the probe for wasm32-wasip2");
        return;
    }
    let binary = env!("CARGO_BIN_EXE_ferris-appd");
    let api = host_api(ferris_db::memory_db().await.expect("memory db")).expect("host api");
    let root = std::env::temp_dir().join(format!("ferris-cgroup-worker-{}", std::process::id()));
    let cgroup = ferris_appd::cgroup::Cgroup::new(&root, "probe").expect("cgroup");
    let worker = Worker::spawn_in(
        binary,
        &component,
        "probe",
        api,
        ferris_appd::supervisor::DEFAULT_APP_NICE,
        Some(Duration::from_secs(10)),
        ferris_appd::sandbox::Sandbox::None,
        Some(cgroup.clone()),
        ferris_appd::cgroup::CgroupLimits {
            cpu_weight: 50,
            cpu_max: Some("50000 100000".to_string()),
            memory_max: Some("268435456".to_string()),
            pids_max: Some("64".to_string()),
        },
        None,
    )
    .await
    .expect("spawn with cgroup");
    let pid = worker.pid().expect("pid").to_string();
    assert_eq!(
        std::fs::read_to_string(cgroup.path().join("cgroup.procs")).expect("procs"),
        pid
    );
    assert_eq!(
        std::fs::read_to_string(cgroup.path().join("cpu.weight")).expect("weight"),
        "50"
    );
    worker.shutdown().await.expect("shutdown");
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn stream_chunks_cross_the_worker_boundary() {
    let component = fixture();
    if !component.exists() {
        eprintln!("SKIPPED: build the probe for wasm32-wasip2");
        return;
    }
    let binary = env!("CARGO_BIN_EXE_ferris-appd");
    let api = host_api(ferris_db::memory_db().await.expect("memory db")).expect("host api");
    let mut worker = Worker::spawn(binary, &component, "probe", api)
        .await
        .expect("spawn");
    worker.stream_event("s-1", "opened").await.expect("opened");
    assert_eq!(
        worker.stream_chunk("s-1", b"hello").await.expect("chunk"),
        b"hello"
    );
    // Datagrams need an operator-approved `udp`/`raw-sockets` grant, which
    // this fixture's world does not carry; the tunnel is compiled but covered
    // by the capability tests, not this one.
    worker.stream_event("s-1", "closed").await.expect("closed");
    worker.shutdown().await.expect("shutdown");
}
