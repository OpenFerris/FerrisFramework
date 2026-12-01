#![allow(unused_crate_dependencies)]

//! Runtime benchmark harness for `ferris-wasm`.
//!
//! Ignored by default so the normal suite stays fast and deterministic. Run it
//! explicitly against a **release** build:
//!
//! ```sh
//! cargo test -p ferris-wasm --test bench_runtime --release -- --ignored --nocapture
//! ```
//!
//! The mode is selected with `FERRIS_BENCH_MODE` (`all` when unset): `load`
//! (engine/compile/full load/unchanged reload), `warm` (compile cache, new
//! `Engine`), `call` (request, method, doctype event), `stream` (chunk echo),
//! `trap` (trap + recovery), `conc` (1×1, 1×4, 4×4) and `rss` (`VmHWM`/`VmRSS`
//! for `FERRIS_BENCH_APPS` apps, one N per process).
//!
//! Every case prints one JSON object per line on stdout, so the run can be
//! saved and compared. See `benchmarks/wasm/README.md` for the schema, the
//! fixture build and the pristine-baseline recipe.
//!
//! The fixtures are separate guest crates and are **not** built by a normal
//! checkout: a missing release artifact fails the run (with the build command),
//! it is never a silent pass. The harness resolves **release** guests by
//! default; a debug guest at `opt-level = 0` pays ~3–4 ns/byte in the async
//! lift's allocator/copy path, which is not the cost of the host. When only a
//! debug artifact exists the run fails instead of measuring it. No new
//! dependency is added; nothing here touches `src/`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use ferris_wasm::{PluginStore, Request, RuntimeConfig, SharedRuntime};

/// Selects the case group (`all` when unset).
const MODE_ENV: &str = "FERRIS_BENCH_MODE";
/// Apps loaded by `rss` (default 4, one value per process).
const APPS_ENV: &str = "FERRIS_BENCH_APPS";
/// Directory that holds the built release `probe_*.wasm` artifacts, when they
/// are not in each fixture crate's own `target/`.
const FIXTURES_ENV: &str = "FERRIS_BENCH_FIXTURES";

/// Probe guest that answers every route this harness drives.
const PROBE_OK: &str = "probe_ok";
/// Probe guest whose `/trap` executes `unreachable` (deterministic trap).
const PROBE_TRAP: &str = "probe_trap";

/// Iterations of one measured call for the cheap cases.
const CALL_ITERS: usize = 500;
/// Iterations for cases that move ≥64 KiB per call.
const BULK_ITERS: usize = 100;

fn mode() -> String {
    std::env::var(MODE_ENV)
        .ok()
        .filter(|mode| !mode.trim().is_empty())
        .unwrap_or_else(|| "all".to_string())
}

fn apps_to_load() -> usize {
    std::env::var(APPS_ENV)
        .ok()
        .and_then(|value| value.parse().ok())
        .filter(|n| *n > 0)
        .unwrap_or(4)
}

/// Where the built release `probe_*.wasm` artifacts live, when not in each
/// fixture's own `target/`.
fn fixtures_dir() -> Option<PathBuf> {
    std::env::var_os(FIXTURES_ENV).map(PathBuf::from)
}

/// The targets a fixture may have been built for, in preference order. Every
/// probe used here is `wasm32-wasip2`; the p3 probe is kept as a candidate so a
/// future case can point at a `wasm32-wasip3` release guest.
const FIXTURE_TARGETS: [&str; 2] = ["wasm32-wasip2", "wasm32-wasip3"];

/// The fixture crate's `target/` directory.
fn fixture_target(stem: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(stem.replace('_', "-"))
        .join("target")
}

/// Path of one built **release** component. `FERRIS_BENCH_FIXTURES` still wins
/// and names a flat directory of `probe_*.wasm` files.
fn artifact(stem: &str) -> PathBuf {
    if let Some(dir) = fixtures_dir() {
        return dir.join(format!("{stem}.wasm"));
    }
    let target = fixture_target(stem);
    FIXTURE_TARGETS
        .iter()
        .map(|triple| {
            target
                .join(triple)
                .join("release")
                .join(format!("{stem}.wasm"))
        })
        .find(|path| path.exists())
        .unwrap_or_else(|| {
            target
                .join(FIXTURE_TARGETS[0])
                .join("release")
                .join(format!("{stem}.wasm"))
        })
}

/// The debug artifact for `stem`, when one exists. It is only used to explain
/// the failure: the harness never measures it.
fn debug_artifact(stem: &str) -> Option<PathBuf> {
    let target = fixture_target(stem);
    FIXTURE_TARGETS
        .iter()
        .map(|triple| {
            target
                .join(triple)
                .join("debug")
                .join(format!("{stem}.wasm"))
        })
        .find(|path| path.exists())
}

/// Read a fixture component, or fail with the command that builds it. This
/// test is `#[ignore]`d, so reaching here means a measurement was requested: a
/// missing release artifact is an error, never a skip.
fn fixture(stem: &str) -> Vec<u8> {
    let path = artifact(stem);
    match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) => {
            let crate_dir = stem.replace('_', "-");
            let debug = debug_artifact(stem);
            let debug_note = debug.map_or_else(String::new, |debug| {
                format!(
                    "\nA debug artifact exists at {}, but the harness refuses to measure it: \
                     an opt-level 0 guest spends ~3–4 ns/byte in the async lift's allocator path, \
                     so the result would describe the build profile, not the runtime.\n",
                    debug.display()
                )
            });
            panic!(
                "benchmark fixture `{stem}` has no release artifact at {}: {error}\n\
                 build it with:\n  \
                 cargo build --release --target wasm32-wasip2 \
                 --manifest-path ferris-wasm/tests/fixtures/{crate_dir}/Cargo.toml\n\
                 {debug_note}\
                 or point {FIXTURES_ENV} at the directory holding the release probe_*.wasm files.",
                path.display()
            )
        }
    }
}

/// The default artifact path must resolve to a **release** guest. Reading
/// `target/.../debug` is exactly the regression that made an `opt-level = 0`
/// guest look like a runtime regression (`async-perf/RESULTS.md`).
#[test]
fn release_artifacts_are_the_default() {
    if fixtures_dir().is_some() {
        return;
    }
    let path = artifact(PROBE_OK);
    assert!(
        path.to_string_lossy().contains("release"),
        "the default fixture path must be a release artifact: {path:?}"
    );
    assert!(
        !path.to_string_lossy().contains("debug"),
        "the harness must never default to a debug guest: {path:?}"
    );
}

// -- reporting --------------------------------------------------------------

/// One case's latency distribution, in nanoseconds.
struct Summary {
    min: u64,
    p50: u64,
    p95: u64,
    mean: u64,
}

impl Summary {
    /// Nearest-rank percentiles, as `ferris-cli`'s `benchmark` computes them.
    fn of(mut samples: Vec<u64>) -> Self {
        assert!(
            !samples.is_empty(),
            "a case must record at least one sample"
        );
        samples.sort_unstable();
        let at = |p: f64| {
            let rank = (samples.len() as f64 * p).ceil() as usize;
            samples[rank.clamp(1, samples.len()) - 1]
        };
        Self {
            min: samples[0],
            p50: at(0.50),
            p95: at(0.95),
            mean: samples.iter().sum::<u64>() / samples.len() as u64,
        }
    }
}

/// Emit one case: `{"case":…,"op":…,"bytes":…,"iters":…,"min_ns":…,…}`.
fn publish(case: &str, op: &str, bytes: u64, samples: Vec<u64>) {
    let iters = samples.len();
    let s = Summary::of(samples);
    println!(
        "{{\"case\":\"{case}\",\"op\":\"{op}\",\"bytes\":{bytes},\"iters\":{iters},\
         \"min_ns\":{},\"p50_ns\":{},\"p95_ns\":{},\"mean_ns\":{}}}",
        s.min, s.p50, s.p95, s.mean
    );
}

/// Emit one single-shot or derived value.
fn publish_one(case: &str, op: &str, bytes: u64, nanos: u64) {
    publish(case, op, bytes, vec![nanos]);
}

/// Resident set size, in KiB (`0` when `/proc` is not readable).
fn rss_kb() -> u64 {
    proc_status_kb("VmRSS:")
}

/// Peak resident set size, in KiB.
fn peak_kb() -> u64 {
    proc_status_kb("VmHWM:")
}

fn proc_status_kb(field: &str) -> u64 {
    let Ok(status) = std::fs::read_to_string("/proc/self/status") else {
        return 0;
    };
    status
        .lines()
        .find_map(|line| line.strip_prefix(field))
        .and_then(|rest| rest.trim().trim_end_matches(" kB").trim().parse().ok())
        .unwrap_or(0)
}

/// Emit one memory snapshot.
fn publish_memory(case_op: &str, plugins: usize) {
    println!(
        "{{\"case\":\"rss\",\"op\":\"{case_op}\",\"plugins\":{plugins},\
         \"rss_kb\":{},\"peak_kb\":{}}}",
        rss_kb(),
        peak_kb()
    );
}

// -- store construction -----------------------------------------------------

/// Build the shared engine without reporting it.
fn engine(compile_cache: bool) -> Arc<SharedRuntime> {
    Arc::new(
        SharedRuntime::new(RuntimeConfig {
            compile_cache,
            ..Default::default()
        })
        .expect("the shared wasmtime engine must start"),
    )
}

/// Build the shared engine and report its construction as a load case.
fn runtime(compile_cache: bool) -> Arc<SharedRuntime> {
    let started = Instant::now();
    let runtime = engine(compile_cache);
    publish_one("load", "engine_new", 0, started.elapsed().as_nanos() as u64);
    runtime
}

/// An empty store over an in-memory SQLite pool, as the host tests build it.
async fn store(runtime: Arc<SharedRuntime>, worlds: Option<PathBuf>) -> PluginStore {
    let pool = ferris_db::create_pool(&ferris_core::DatabaseConfig {
        r#type: ferris_core::DatabaseType::SQLite,
        host: "localhost".into(),
        port: 0,
        name: ":memory:".into(),
        user: String::new(),
        password: String::new(),
        max_connections: 2,
        min_connections: 1,
        connect_timeout_secs: 5,
        idle_timeout_secs: 300,
        max_lifetime_secs: 3600,
        ssl_mode: ferris_core::SslMode::Disable,
        schema: None,
    })
    .await
    .expect("in-memory sqlite pool");
    let store = PluginStore::new(runtime, pool);
    match worlds {
        Some(root) => store.with_worlds(root),
        None => store,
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

/// A `POST /echo` whose body is `len` bytes; the guest echoes the body after a
/// `METHOD|QUERY|HEADER|` prefix (`tests/fixtures/probe-ok/src/lib.rs`).
fn echo_request(len: usize) -> Request {
    Request {
        method: "POST".to_string(),
        path: "/echo".to_string(),
        query: "a=1".to_string(),
        headers: vec![("x-probe-key".to_string(), "v".to_string())],
        body: vec![b'x'; len],
        client_identity: None,
    }
}

// -- cases ------------------------------------------------------------------

/// Compile-only, full load, and the derived link+instantiate budget.
async fn case_load(bytes: &[u8]) {
    let runtime = runtime(false);

    let mut compile_samples = Vec::new();
    for _ in 0..5 {
        let started = Instant::now();
        let component = wasmtime::component::Component::from_binary(runtime.engine(), bytes)
            .expect("the probe fixture must compile");
        compile_samples.push(started.elapsed().as_nanos() as u64);
        drop(component);
    }
    let compile = Summary::of(compile_samples.clone());
    publish(
        "load",
        "component_from_binary",
        bytes.len() as u64,
        compile_samples,
    );

    let loaded = store(runtime.clone(), None).await;
    let mut full_samples = Vec::new();
    for i in 0..5 {
        let started = Instant::now();
        loaded
            .swap_load_bytes(bytes, &format!("probe{i}"))
            .await
            .expect("the probe fixture must instantiate");
        full_samples.push(started.elapsed().as_nanos() as u64);
    }
    let full = Summary::of(full_samples.clone());
    publish(
        "load",
        "plugin_from_bytes",
        bytes.len() as u64,
        full_samples,
    );
    // Everything that is not cranelift: limits, grants, world mount, the
    // shared linker, `instantiate` and `_start`.
    if full.p50 > compile.p50 {
        publish_one(
            "load",
            "link_instantiate_derived",
            bytes.len() as u64,
            full.p50 - compile.p50,
        );
    }

    // The unchanged-reload path: the same bytes under the same app name. The
    // first load compiles and prepares the component; the second must only
    // build a fresh store and instance. Before the prepared-component cache
    // both samples were a full compile, so the pair isolates the reuse win.
    let reload = store(runtime.clone(), None).await;
    for label in ["reload_first_bytes", "reload_same_bytes_cached"] {
        let started = Instant::now();
        reload
            .swap_load_bytes(bytes, "probe-reload")
            .await
            .expect("the probe fixture must instantiate");
        let nanos = started.elapsed().as_nanos() as u64;
        publish_one("load", label, bytes.len() as u64, nanos);
    }
}

/// First and second boot of the same component with the compile cache on.
/// Both boot a **new** `Engine`, so only the on-disk cache can make the second
/// faster. Set and delete `WASMTIME_CACHE_DIR` for a real cold boot; the
/// directory in effect is recorded.
async fn case_warm(bytes: &[u8]) {
    // wasmtime reads `WASMTIME_CACHE_DIR`; this crate's `RuntimeConfig` can also
    // pin one from `FERRIS_WASM_CACHE_DIR`. Print both so a saved run says which
    // directory was actually in play on the tree that produced it.
    for var in ["WASMTIME_CACHE_DIR", "FERRIS_WASM_CACHE_DIR"] {
        let value = std::env::var(var).unwrap_or_else(|_| "<unset>".to_string());
        println!(
            "{{\"case\":\"meta\",\"op\":\"cache_env\",\"var\":\"{var}\",\"value\":\"{value}\"}}"
        );
    }

    let first = runtime(true);
    let store_first = store(first.clone(), None).await;
    let started = Instant::now();
    store_first
        .swap_load_bytes(bytes, "cold")
        .await
        .expect("the probe fixture must instantiate");
    let cold = started.elapsed().as_nanos() as u64;
    drop(store_first);
    drop(first);

    let second = runtime(true);
    let store_second = store(second.clone(), None).await;
    let started = Instant::now();
    store_second
        .swap_load_bytes(bytes, "warm")
        .await
        .expect("the probe fixture must instantiate");
    let warm = started.elapsed().as_nanos() as u64;

    publish_one("warm", "first_boot", bytes.len() as u64, cold);
    publish_one("warm", "second_boot_new_engine", bytes.len() as u64, warm);
    if warm > 0 {
        println!(
            "{{\"case\":\"warm\",\"op\":\"second_over_first\",\"ratio\":{:.3}}}",
            cold as f64 / warm as f64
        );
    }
}

/// Per-call latency: request, method and doctype event.
async fn case_call(bytes: &[u8]) {
    let store = store(runtime(false), None).await;
    store
        .swap_load_bytes(bytes, "probe")
        .await
        .expect("the probe fixture must instantiate");
    let plugin = store.loaded().expect("the probe must be loaded");

    let empty = get("/echo");
    publish(
        "call",
        "handle_request",
        0,
        time_n(20, CALL_ITERS, async || {
            let response = store
                .handle_request("probe", &empty)
                .await
                .expect("GET /echo must answer");
            assert!(!response.body.is_empty(), "the echo body must not be empty");
        })
        .await,
    );

    let body = echo_request(64 * 1024);
    publish(
        "call",
        "handle_request_64k_body",
        64 * 1024,
        time_n(10, BULK_ITERS, async || {
            let response = store
                .handle_request("probe", &body)
                .await
                .expect("POST /echo must answer");
            assert!(
                response.body.len() >= 64 * 1024,
                "the echo must return the body"
            );
        })
        .await,
    );

    // The owned entry point moves the request into the guest call. Prebuild one
    // request per warmup + measured call so the timed section contains only the
    // dispatch, never a body copy (that copy is what `handle_request_64k_body`
    // above still pays for its borrowed API).
    let mut owned = (0..10 + BULK_ITERS).map(|_| echo_request(64 * 1024));
    publish(
        "call",
        "handle_request_owned_64k_body",
        64 * 1024,
        time_n(10, BULK_ITERS, async || {
            let request = owned
                .next()
                .expect("the owned pool is sized for warmup + iters");
            let response = store
                .handle_request_owned("probe", request)
                .await
                .expect("POST /echo must answer");
            assert!(
                response.body.len() >= 64 * 1024,
                "the echo must return the body"
            );
        })
        .await,
    );

    publish(
        "call",
        "handle_method",
        0,
        time_n(20, CALL_ITERS, async || {
            let response = store
                .handle_method("probe", "probe.context", &empty, None)
                .await
                .expect("the declared method must answer");
            assert!(!response.body.is_empty());
        })
        .await,
    );

    publish(
        "call",
        "doctype_event",
        0,
        time_n(20, CALL_ITERS, async || {
            plugin
                .on_doctype_event("after_insert", "Equipo", "BENCH-1", "{}", None)
                .await
                .expect("the guest's doctype-event export is a no-op Ok(())");
        })
        .await,
    );
}

/// Stream chunk round-trips at three sizes (the guest echoes the chunk, so
/// twice `len` bytes cross the boundary).
async fn case_stream(bytes: &[u8]) {
    let store = store(runtime(false), None).await;
    store
        .swap_load_bytes(bytes, "probe")
        .await
        .expect("the probe fixture must instantiate");

    for len in [1024usize, 64 * 1024, 512 * 1024] {
        let chunk = vec![b's'; len];
        let iters = if len >= 64 * 1024 {
            BULK_ITERS
        } else {
            CALL_ITERS
        };
        publish(
            "stream",
            "handle_stream",
            len as u64,
            time_n(10, iters, async || {
                let reply = store
                    .handle_stream("probe", "bench-stream", &chunk)
                    .await
                    .expect("the guest echoes the chunk");
                assert_eq!(reply.len(), len, "the echo must be the whole chunk");
            })
            .await,
        );
    }
}

/// Trap on the request path and measure what recovery costs: the store rebuilds
/// the poisoned instance from its remembered bytes before the error surfaces.
/// After every round the instance must be new and must serve again.
async fn case_trap(bytes: &[u8]) {
    let store = store(runtime(false), None).await;
    store
        .swap_load_bytes(bytes, "probe")
        .await
        .expect("probe-trap must instantiate");

    let ping = get("/ping");
    let trap = get("/trap");
    let pong = async |store: &PluginStore| {
        let response = store.handle_request("probe", &ping).await.expect("ping");
        assert_eq!(
            String::from_utf8_lossy(&response.body),
            "pong",
            "the guest answers `pong` on /ping"
        );
    };
    pong(&store).await;

    let mut samples = Vec::new();
    for _ in 0..5 {
        let before = store.loaded().expect("a plugin is loaded");
        let started = Instant::now();
        let trapped = store.handle_request("probe", &trap).await;
        samples.push(started.elapsed().as_nanos() as u64);
        assert!(trapped.is_err(), "GET /trap must trap");
        let after = store.loaded().expect("recovery publishes a fresh instance");
        assert!(
            !Arc::ptr_eq(&before, &after),
            "trap recovery must replace the poisoned instance"
        );
        pong(&store).await;
    }
    publish("trap", "trap_plus_recovery", bytes.len() as u64, samples);
}

/// One app serializes its calls on the store lock; different apps run in
/// parallel. All three cells (1×1, 1×4, 4×4) are needed to read that.
async fn case_concurrency(bytes: &[u8]) {
    let store = std::sync::Arc::new(store(runtime(false), None).await);

    for (apps, threads) in [(1usize, 1usize), (1, 4), (4, 4)] {
        for k in 0..apps {
            store
                .swap_load_bytes(bytes, &format!("probe{k}"))
                .await
                .expect("the probe fixture must instantiate");
        }
        let per_thread = 300usize;
        let started = Instant::now();
        let mut tasks = Vec::with_capacity(threads);
        for thread in 0..threads {
            let store = std::sync::Arc::clone(&store);
            tasks.push(tokio::spawn(async move {
                let name = if apps == 1 {
                    "probe0".to_string()
                } else {
                    format!("probe{thread}")
                };
                let request = get("/echo");
                for _ in 0..per_thread {
                    let response = store
                        .handle_request(&name, &request)
                        .await
                        .expect("concurrent GET /echo must answer");
                    assert!(!response.body.is_empty());
                }
            }));
        }
        for task in tasks {
            task.await.expect("concurrent request task");
        }
        let total = started.elapsed().as_nanos() as u64;
        let calls = (threads * per_thread) as u64;
        println!(
            "{{\"case\":\"conc\",\"op\":\"handle_request\",\"apps\":{apps},\
             \"threads\":{threads},\"calls\":{calls},\"total_ns\":{total},\
             \"per_call_ns\":{}}}",
            total / calls
        );
    }
}

/// Load `FERRIS_BENCH_APPS` copies of the probe and report `VmRSS`/`VmHWM`.
/// One N per process: differencing `VmRSS` across identical loads is not
/// monotonic (pages are reclaimed), so the peak is what can be compared.
async fn case_rss(bytes: &[u8]) {
    let count = apps_to_load();
    let store = store(engine(false), None).await;
    publish_memory("after_engine", 0);
    for k in 0..count {
        store
            .swap_load_bytes(bytes, &format!("probe{k}"))
            .await
            .expect("the probe fixture must instantiate");
        publish_memory("after_load", k + 1);
    }
    drop(store);
    publish_memory("after_drop_store", 0);
}

async fn time_n(warmup: usize, iters: usize, mut body: impl AsyncFnMut()) -> Vec<u64> {
    for _ in 0..warmup {
        body().await;
    }
    let mut samples = Vec::with_capacity(iters);
    for _ in 0..iters {
        let started = Instant::now();
        body().await;
        samples.push(started.elapsed().as_nanos() as u64);
    }
    samples
}

// -- entry point ------------------------------------------------------------

/// The one benchmark test. `#[ignore]` keeps it out of `cargo test`; running it
/// (with `--ignored`) is an explicit request for measurements, so every case
/// asserts that work happened and a missing fixture fails the run.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "benchmark harness: run with `-- --ignored --nocapture` (release build)"]
async fn runtime_benchmark() {
    let mode = mode();
    println!(
        "{{\"case\":\"meta\",\"op\":\"start\",\"mode\":\"{mode}\",\
         \"ferris_wasm\":\"{}\",\"apps\":{},\"fixtures\":\"{}\"}}",
        env!("CARGO_PKG_VERSION"),
        apps_to_load(),
        fixtures_dir().map_or_else(
            || "<repo fixture targets>".to_string(),
            |d| d.display().to_string()
        )
    );

    match mode.as_str() {
        "load" => case_load(&fixture(PROBE_OK)).await,
        "warm" => case_warm(&fixture(PROBE_OK)).await,
        "call" => case_call(&fixture(PROBE_OK)).await,
        "stream" => case_stream(&fixture(PROBE_OK)).await,
        "trap" => case_trap(&fixture(PROBE_TRAP)).await,
        "conc" => case_concurrency(&fixture(PROBE_OK)).await,
        "rss" => case_rss(&fixture(PROBE_OK)).await,
        "all" => {
            let ok = fixture(PROBE_OK);
            case_load(&ok).await;
            case_warm(&ok).await;
            case_call(&ok).await;
            case_stream(&ok).await;
            case_concurrency(&ok).await;
            case_trap(&fixture(PROBE_TRAP)).await;
            println!(
                "{{\"case\":\"meta\",\"op\":\"note\",\
                 \"value\":\"rss needs its own process (FERRIS_BENCH_MODE=rss)\"}}"
            );
        }
        other => {
            panic!("unknown {MODE_ENV}=`{other}`: expected load|warm|call|stream|trap|conc|rss|all")
        }
    }

    println!(
        "{{\"case\":\"meta\",\"op\":\"end\",\"mode\":\"{mode}\",\"rss_kb\":{},\"peak_kb\":{}}}",
        rss_kb(),
        peak_kb()
    );
}
