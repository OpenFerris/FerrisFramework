//! Regression tests for lifecycle dispatch and the durable outbox.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use super::{PluginStore, dispatching};
use crate::runtime::{RuntimeConfig, SharedRuntime};
use crate::store::outbox::NewEvent;

fn runtime(config: RuntimeConfig) -> Arc<SharedRuntime> {
    Arc::new(SharedRuntime::new(config).expect("SharedRuntime"))
}

async fn store() -> Arc<PluginStore> {
    Arc::new(PluginStore::new(
        runtime(RuntimeConfig {
            enable_epoch_interrupts: false,
            ..Default::default()
        }),
        ferris_db::memory_db().await.expect("memory db"),
    ))
}

/// A store whose retry schedule is fast enough for a test.
async fn fast_retry_store(max_attempts: u32) -> Arc<PluginStore> {
    Arc::new(PluginStore::new(
        runtime(RuntimeConfig {
            enable_epoch_interrupts: false,
            event_outbox_max_attempts: max_attempts,
            event_outbox_retry_base_ms: 1,
            event_outbox_retry_max_ms: 4,
            ..Default::default()
        }),
        ferris_db::memory_db().await.expect("memory db"),
    ))
}

/// A built fixture, or `None` on a fresh clone (the suite skips loudly).
fn fixture(dir: &str, file: &str) -> Option<PathBuf> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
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

fn declare(store: &PluginStore, app: &str, doctype: &str) {
    store
        .synced
        .lock()
        .expect("synced")
        .insert((app.to_string(), doctype.to_string()), "fp".to_string());
}

/// Persist one event directly, without the immediate delivery the public
/// hook path attempts. Tests drive the drainer deterministically.
async fn queue(store: &PluginStore, app: &str, event: &str, doctype: &str, docname: &str) {
    store
        .enqueue_event(NewEvent {
            app,
            event,
            doctype,
            docname,
            payload: "{}",
            user: None,
            request_id: None,
        })
        .await
        .expect("the outbox accepts every event");
}

/// Drain until every row is settled, with a real (short) wait between
/// passes for the retry schedule. Returns the number of delivered rows.
async fn drain_until_settled(store: &PluginStore) -> usize {
    let mut delivered = 0;
    for _ in 0..2_000 {
        delivered += store.drain_event_outbox().await.expect("drain");
        let snapshot = store.event_outbox_snapshot().await.expect("snapshot");
        if snapshot.pending == 0 && snapshot.delivering == 0 {
            return delivered;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!(
        "outbox did not settle: {:?}",
        store.event_outbox_snapshot().await
    );
}

/// P0.5: a burst against a slow guest loses nothing. Every row is either
/// delivered or still durable in the outbox.
#[tokio::test(flavor = "multi_thread")]
async fn a_burst_of_two_thousand_events_is_never_lost() {
    let Some(events) = fixture("probe-events", "probe_events") else {
        return;
    };
    let store = store().await;
    store
        .swap_load_with_name(&events, "a")
        .await
        .expect("load probe-events");
    declare(&store, "a", "Burst");

    for i in 0..2_000 {
        queue(&store, "a", "slow", "Burst", &format!("B-{i}")).await;
    }
    let before = store.event_outbox_snapshot().await.expect("snapshot");
    assert_eq!(before.pending, 2_000, "the whole burst is durable first");

    let delivered = drain_until_settled(&store).await;
    let after = store.event_outbox_snapshot().await.expect("snapshot");
    assert_eq!(after.pending, 0);
    assert_eq!(after.delivering, 0);
    assert_eq!(after.dead, 0);
    assert_eq!(after.failed, 0);
    assert_eq!(after.delivered, 2_000);
    assert_eq!(delivered, 2_000);
}

/// A trapping guest is retried and ends `dead` after the configured budget.
#[tokio::test(flavor = "multi_thread")]
async fn a_trapping_guest_is_retried_and_ends_dead() {
    let Some(events) = fixture("probe-events", "probe_events") else {
        return;
    };
    let store = fast_retry_store(3).await;
    store
        .swap_load_with_name(&events, "a")
        .await
        .expect("load probe-events");
    declare(&store, "a", "Trap");
    queue(&store, "a", "trap", "Trap", "T-1").await;

    drain_until_settled(&store).await;
    let dead = store.list_dead_events(10).await.expect("dead letters");
    assert_eq!(dead.len(), 1, "the event is visible, not discarded");
    assert_eq!(dead[0].status, "dead");
    assert_eq!(dead[0].attempts, 3, "the retry budget was spent");
    assert!(dead[0].last_error.is_some(), "the failure keeps its reason");
    let snapshot = store.event_outbox_snapshot().await.expect("snapshot");
    assert_eq!(snapshot.dead, 1);
    assert_eq!(snapshot.delivered, 0);
}

/// The noisy app's backlog cannot consume the quiet app's turn: one drain
/// pass delivers the quiet app's event while the noisy backlog stays
/// pending.
#[tokio::test(flavor = "multi_thread")]
async fn one_apps_backlog_does_not_starve_another() {
    let Some(noisy_bytes) = fixture("probe-events", "probe_events") else {
        return;
    };
    let Some(quiet_bytes) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let store = Arc::new(PluginStore::new(
        runtime(RuntimeConfig {
            enable_epoch_interrupts: false,
            event_outbox_batch_per_app: 1,
            event_outbox_inflight_per_app: 1,
            ..Default::default()
        }),
        ferris_db::memory_db().await.expect("memory db"),
    ));
    store
        .swap_load_with_name(&noisy_bytes, "noisy")
        .await
        .expect("load noisy");
    store
        .swap_load_with_name(&quiet_bytes, "quiet")
        .await
        .expect("load quiet");
    declare(&store, "noisy", "Noisy");
    declare(&store, "quiet", "Quiet");

    for i in 0..50 {
        queue(&store, "noisy", "slow", "Noisy", &format!("N-{i}")).await;
    }
    queue(&store, "quiet", "created", "Quiet", "Q-1").await;

    store
        .drain_event_outbox_pass()
        .await
        .expect("one fair pass");

    let snapshot = store.event_outbox_snapshot().await.expect("snapshot");
    let quiet = snapshot
        .apps
        .iter()
        .find(|app| app.app == "quiet")
        .expect("quiet counts");
    let noisy = snapshot
        .apps
        .iter()
        .find(|app| app.app == "noisy")
        .expect("noisy counts");
    assert_eq!(quiet.delivered, 1, "the quiet app got its own turn");
    assert!(
        noisy.pending > 0,
        "the noisy backlog is still being drained"
    );
}

/// Pending rows outlive the store: a fresh store over the same database
/// drains them once the app is loaded again.
#[tokio::test(flavor = "multi_thread")]
async fn pending_events_survive_a_store_restart() {
    let Some(ok) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let db = ferris_db::memory_db().await.expect("memory db");
    let config = || RuntimeConfig {
        enable_epoch_interrupts: false,
        ..Default::default()
    };
    let first = Arc::new(PluginStore::new(runtime(config()), db.clone()));
    first.swap_load_with_name(&ok, "a").await.expect("load a");
    declare(&first, "a", "Restart");
    queue(&first, "a", "created", "Restart", "R-1").await;
    queue(&first, "a", "created", "Restart", "R-2").await;
    assert_eq!(
        first
            .event_outbox_snapshot()
            .await
            .expect("snapshot")
            .pending,
        2
    );
    drop(first);

    let second = Arc::new(PluginStore::new(runtime(config()), db));
    second
        .swap_load_with_name(&ok, "a")
        .await
        .expect("load a again");
    declare(&second, "a", "Restart");
    // The real background drainer, not a manual pass: a restart must drain
    // the rows it found without the operator doing anything.
    second.start_event_drainer();
    let mut snapshot = second.event_outbox_snapshot().await.expect("snapshot");
    for _ in 0..400 {
        snapshot = second.event_outbox_snapshot().await.expect("snapshot");
        if snapshot.pending == 0 && snapshot.delivering == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(snapshot.pending, 0);
    assert_eq!(
        snapshot.delivered, 2,
        "the restarted store delivered both rows"
    );
}

/// A dead letter is not a tombstone: reprocessing it delivers the event.
#[tokio::test(flavor = "multi_thread")]
async fn a_dead_letter_can_be_reprocessed() {
    let Some(events) = fixture("probe-events", "probe_events") else {
        return;
    };
    // One attempt: the deliberate failure goes straight to `dead`.
    let store = fast_retry_store(1).await;
    store
        .swap_load_with_name(&events, "a")
        .await
        .expect("load probe-events");
    declare(&store, "a", "Reprocess");
    queue(&store, "a", "fail-once", "Reprocess", "P-1").await;

    drain_until_settled(&store).await;
    let dead = store.list_dead_events(10).await.expect("dead letters");
    assert_eq!(dead.len(), 1);
    assert_eq!(dead[0].status, "dead");

    let requeued = store.retry_dead_events(10).await.expect("reprocess");
    assert_eq!(requeued, 1);
    drain_until_settled(&store).await;

    let snapshot = store.event_outbox_snapshot().await.expect("snapshot");
    assert_eq!(snapshot.dead, 0, "the reprocessed row left the dead set");
    assert_eq!(snapshot.delivered, 1, "and reached the guest");
}

/// A row whose app is not loaded yet waits instead of being tombstoned.
/// This is the boot/restart case: the drainer can start before a later app
/// is published, and a committed event must survive that window.
#[tokio::test(flavor = "multi_thread")]
async fn an_event_waits_for_its_app_instead_of_dying() {
    let Some(ok) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let store = store().await;
    queue(&store, "later", "created", "Later", "L-1").await;
    store.drain_event_outbox_pass().await.expect("pass");
    let waiting = store.event_outbox_snapshot().await.expect("snapshot");
    assert_eq!(waiting.pending, 1, "the row waits for its owner");
    assert_eq!(waiting.failed, 0);
    assert_eq!(waiting.dead, 0);

    store
        .swap_load_with_name(&ok, "later")
        .await
        .expect("load the owner");
    declare(&store, "later", "Later");
    drain_until_settled(&store).await;
    let delivered = store.event_outbox_snapshot().await.expect("snapshot");
    assert_eq!(delivered.pending, 0);
    assert_eq!(delivered.delivered, 1);
}

/// P0-6/SEC-05: the event goes to the owner even though another app was
/// swapped in last, and nothing is deferred for the loaded app.
#[tokio::test]
async fn a_doctype_event_addresses_the_owner_not_the_last_loaded_app() {
    let Some(ok) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let Some(trap) = fixture("probe-trap", "probe_trap") else {
        return;
    };
    let store = store().await;
    store.swap_load_with_name(&ok, "a").await.expect("load a");
    store.swap_load_with_name(&trap, "b").await.expect("load b");
    assert_eq!(store.name().as_deref(), Some("b"));
    declare(&store, "a", "Owned");

    store
        .on_doctype_event("created", "Owned", "1", "{}", None)
        .await
        .expect("the owner accepts the event");
    store
        .on_doctype_event_pre("before-save", "Owned", "1", "{}", None)
        .await
        .expect("the owner gates the write");
    let snapshot = store.event_outbox_snapshot().await.expect("snapshot");
    assert_eq!(snapshot.enqueued, 1);
    assert_eq!(snapshot.delivered, 1);
}

/// An unowned `DocType` reaches nobody: not the last-loaded app, not the
/// outbox. Fail-closed instead of broadcasting the document.
#[tokio::test]
async fn an_unowned_doctype_is_delivered_to_nobody() {
    let Some(ok) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let Some(trap) = fixture("probe-trap", "probe_trap") else {
        return;
    };
    let store = store().await;
    store.swap_load_with_name(&ok, "a").await.expect("load a");
    store.swap_load_with_name(&trap, "b").await.expect("load b");
    store
        .on_doctype_event("created", "Nobody", "1", "{}", None)
        .await
        .expect("an unowned doctype is a no-op, not an error");
    store
        .on_doctype_event_pre("before-save", "Nobody", "1", "{}", None)
        .await
        .expect("no owner means no plugin gate");
    assert_eq!(
        store
            .event_outbox_snapshot()
            .await
            .expect("snapshot")
            .enqueued,
        0
    );
}

/// A `before-*` raised while the single guest instance cannot be
/// re-entered is refused with a typed validation error; it is no longer
/// silently skipped, and the message names the explicit opt-out.
#[tokio::test]
async fn before_event_that_cannot_dispatch_is_an_error() {
    let Some(ok) = fixture("probe-ok", "probe_ok") else {
        return;
    };
    let store = store().await;
    store
        .swap_load_with_name(&ok, "probe-ok")
        .await
        .expect("load probe-ok");

    store
        .on_doctype_event_pre("before-save", "Probe", "P-1", "{}", None)
        .await
        .expect("the guest accepts the event");

    let err = super::DISPATCHING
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
}
