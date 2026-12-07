#![allow(unused_crate_dependencies)]

//! Per-app observability (P1.14): duration, errors, traps, lock wait, memory
//! and the job correlation id.
//!
//! Each test uses a real fixture component and skips loudly when its artifact
//! has not been built:
//!
//! ```sh
//! cargo build --target wasm32-wasip2 \
//!   --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml
//! cargo build --target wasm32-wasip2 \
//!   --manifest-path ferris-wasm/tests/fixtures/probe-trap/Cargo.toml
//! ```

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use ferris_wasm::{PluginStore, Request, RuntimeConfig, SharedRuntime};
use tracing::field::{Field, Visit};
use tracing::span::{Attributes, Id, Record};
use tracing::{Event, Subscriber};

mod support;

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
    PluginStore::new(runtime, ferris_db::memory_db().await.expect("memory db"))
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

/// A call produces a duration, a call count and a memory gauge for its app.
#[tokio::test]
async fn a_call_is_reflected_in_the_snapshot() {
    let Some(probe) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let store = store_with(1).await;
    store
        .swap_load_with_name(&probe, "crm")
        .await
        .expect("probe-ok instantiates");

    store
        .handle_request("crm", &get("/sleep/20"))
        .await
        .expect("the sleep route answers");

    let snapshot = store.metrics_snapshot().await.expect("snapshot");
    let app = snapshot
        .apps
        .iter()
        .find(|app| app.app == "crm")
        .expect("crm is in the snapshot");
    assert_eq!(app.pool_size, 1);
    // The unbounded runtime installs no `StoreLimits` limiter, so there is no
    // in-process memory gauge; the process supervisor reads the OS RSS instead.
    assert_eq!(app.memory_bytes, 0);

    let request = app
        .exports
        .iter()
        .find(|row| row.export == "handle-request")
        .expect("handle-request is recorded");
    assert_eq!(request.calls, 1);
    assert!(
        request.duration_ms_total >= 15,
        "the 20 ms call was timed: {request:?}"
    );
    assert_eq!(request.errors, 0);
    assert_eq!(request.traps, 0);
    assert!(snapshot.totals.calls >= 1, "the aggregate counts the call");
}

/// A trap increments the trapping app only; another app stays at zero.
#[tokio::test]
async fn a_trap_is_counted_for_its_app_only() {
    let (Some(ok), Some(trap)) = (
        fixture("probe-ok", "probe_ok"),
        fixture("probe-trap", "probe_trap"),
    ) else {
        return;
    };
    let store = store_with(1).await;
    store
        .swap_load_with_name(&ok, "crm")
        .await
        .expect("probe-ok instantiates");
    store
        .swap_load_with_name(&trap, "broken")
        .await
        .expect("probe-trap instantiates");
    store
        .handle_request("crm", &get("/echo"))
        .await
        .expect("crm answers");

    let _ = store.handle_request("broken", &get("/trap")).await;

    let snapshot = store.metrics_snapshot().await.expect("snapshot");
    let broken = snapshot
        .apps
        .iter()
        .find(|app| app.app == "broken")
        .expect("broken is in the snapshot");
    let crm = snapshot
        .apps
        .iter()
        .find(|app| app.app == "crm")
        .expect("crm is in the snapshot");
    assert_eq!(broken.traps, 1, "the trap belongs to broken");
    assert_eq!(crm.traps, 0, "a healthy app is not charged for it");
    assert!(
        broken
            .exports
            .iter()
            .any(|row| row.export == "handle-request" && row.traps == 1 && row.errors == 1),
        "{broken:?}"
    );
}

/// Two calls against one instance: the first holds the lock, the second waits,
/// and the wait is attributed to `handle-request` of that app.
#[tokio::test]
async fn lock_wait_is_measured_with_two_calls_to_one_instance() {
    let Some(probe) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let store = Arc::new(store_with(1).await);
    store
        .swap_load_with_name(&probe, "crm")
        .await
        .expect("probe-ok instantiates");

    let started = Instant::now();
    let mut calls = Vec::new();
    for _ in 0..2 {
        let store = Arc::clone(&store);
        calls.push(tokio::spawn(async move {
            store
                .handle_request("crm", &get("/sleep/150"))
                .await
                .expect("the sleep route answers");
        }));
    }
    for call in calls {
        call.await.expect("no panic");
    }
    assert!(
        started.elapsed() >= std::time::Duration::from_millis(250),
        "the two calls serialized on one instance"
    );

    let snapshot = store.metrics_snapshot().await.expect("snapshot");
    let app = snapshot
        .apps
        .iter()
        .find(|app| app.app == "crm")
        .expect("crm is in the snapshot");
    let request = app
        .exports
        .iter()
        .find(|row| row.export == "handle-request")
        .expect("handle-request is recorded");
    assert_eq!(request.calls, 2);
    assert!(
        request.lock_wait_ms_total >= 100,
        "the second call waited for the first: {request:?}"
    );
    assert!(
        request.lock_wait_ms_max >= 100,
        "the longest wait is reported: {request:?}"
    );
}

/// The guest sees the claimed job's id in `platform.context` and the host logs
/// it on the job's own line.
#[tokio::test]
async fn a_job_reaches_the_guest_with_its_id_and_logs_it() {
    let Some(probe) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let store = store_with(1).await;
    store
        .swap_load_with_name(&probe, "probe")
        .await
        .expect("probe-ok instantiates");

    let lines = Arc::new(Mutex::new(Vec::new()));
    let subscriber = Capture {
        lines: Arc::clone(&lines),
    };
    let guard = tracing::subscriber::set_default(subscriber);
    let answer = store
        .handle_job_bounded("context", "{}", None, None, Some("job-42"))
        .await
        .expect("the context job answers");
    drop(guard);

    assert!(
        answer.ends_with("|job-42"),
        "the guest read job_id from platform.context: {answer}"
    );
    assert!(
        answer.split('|').nth(3) == Some("-"),
        "a job carries no request id: {answer}"
    );
    let lines = lines.lock().expect("capture").clone();
    assert!(
        lines
            .iter()
            .any(|line| line.contains("job_id=job-42") && line.contains("job finished")),
        "the job log line names the id: {lines:?}"
    );
}

// -- tracing capture -------------------------------------------------------

/// A minimal subscriber that records every event's message and string fields.
struct Capture {
    lines: Arc<Mutex<Vec<String>>>,
}

impl Subscriber for Capture {
    fn enabled(&self, _metadata: &tracing::Metadata<'_>) -> bool {
        true
    }

    fn new_span(&self, _span: &Attributes<'_>) -> Id {
        Id::from_u64(1)
    }

    fn record(&self, _span: &Id, _values: &Record<'_>) {}

    fn record_follows_from(&self, _span: &Id, _follows: &Id) {}

    fn event(&self, event: &Event<'_>) {
        let mut visitor = Line::default();
        event.record(&mut visitor);
        self.lines.lock().expect("capture").push(format!(
            "{} {}",
            visitor.message,
            visitor.fields.join(" ")
        ));
    }

    fn enter(&self, _span: &Id) {}

    fn exit(&self, _span: &Id) {}
}

#[derive(Default)]
struct Line {
    message: String,
    fields: Vec<String>,
}

impl Visit for Line {
    fn record_debug(&mut self, field: &Field, value: &dyn std::fmt::Debug) {
        if field.name() == "message" {
            self.message = format!("{value:?}");
        } else {
            self.fields.push(format!("{}={value:?}", field.name()));
        }
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "message" {
            self.message = value.to_string();
        } else {
            self.fields.push(format!("{}={value}", field.name()));
        }
    }
}
