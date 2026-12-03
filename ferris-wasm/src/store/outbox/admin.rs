//! Operator surface for the durable outbox: stale-claim recovery, dead-letter
//! listing and reprocessing, and the metrics snapshot.

use std::sync::atomic::Ordering;

use anyhow::Result;
use ferris_core::Value;
use ferris_db::Stmt;

use super::super::registry::PluginStore;
use super::{
    AppEventOutboxStats, EventOutboxRow, EventOutboxSnapshot, STATUS_DEAD, STATUS_DELIVERED,
    STATUS_DELIVERING, STATUS_FAILED, STATUS_PENDING, TAB_APP_EVENT_OUTBOX, decode_row, now_millis,
};

impl PluginStore {
    /// Put rows left `delivering` by a crashed process back in `pending`.
    ///
    /// A claim records its time in `next_attempt_at`; a delivery that outlives
    /// the lease can no longer be alive (the lifecycle budget is far shorter),
    /// so it was interrupted by a crash. Running this once when the drainer
    /// starts is what keeps a restart from leaving committed events claimed
    /// forever. Delivery is at-least-once by design.
    pub(crate) async fn recover_stale_event_deliveries(&self) -> Result<usize> {
        self.ensure_event_outbox().await?;
        // A live delivery cannot outlast the operator's lifecycle ceiling (plus
        // a margin), so anything older was interrupted by a crash.
        let lease = self
            .runtime
            .config()
            .max_lifecycle_budget_ms
            .saturating_add(60_000)
            .max(300_000);
        let now = now_millis();
        let cutoff = now.saturating_sub(i64::try_from(lease).unwrap_or(i64::MAX));
        let affected = self
            .pool
            .execute(&Stmt::new(
                format!(
                    "UPDATE {TAB_APP_EVENT_OUTBOX} \
                     SET status = ?, next_attempt_at = ?, last_error = ? \
                     WHERE status = ? AND next_attempt_at < ?"
                ),
                vec![
                    Value::from(STATUS_PENDING),
                    Value::from(now),
                    Value::from("recovered from a stale delivery claim"),
                    Value::from(STATUS_DELIVERING),
                    Value::from(cutoff),
                ],
            ))
            .await?;
        Ok(usize::try_from(affected.rows()).unwrap_or(usize::MAX))
    }

    /// Dead letters (and unrecoverable rows), oldest first.
    ///
    /// # Errors
    ///
    /// Database failures.
    pub async fn list_dead_events(&self, limit: usize) -> Result<Vec<EventOutboxRow>> {
        self.ensure_event_outbox().await?;
        let rows = self
            .pool
            .fetch_all(&Stmt::new(
                format!(
                    "SELECT id, app, doctype, event, docname, payload, event_user, request_id, \
                            status, attempts, next_attempt_at, last_error, created_at, \
                            delivered_at \
                     FROM {TAB_APP_EVENT_OUTBOX} \
                     WHERE status IN (?, ?) ORDER BY created_at, id LIMIT ?"
                ),
                vec![
                    Value::from(STATUS_DEAD),
                    Value::from(STATUS_FAILED),
                    Value::from(i64::try_from(limit).unwrap_or(i64::MAX)),
                ],
            ))
            .await?;
        rows.iter().map(decode_row).collect()
    }

    /// Re-queue dead letters (and `failed` rows) for another delivery cycle.
    ///
    /// Resets `attempts`, clears `last_error` and puts the row back in
    /// `pending`; the running drainer (or a later
    /// [`Self::drain_event_outbox`]) delivers it. Returns how many rows were
    /// re-queued.
    ///
    /// # Errors
    ///
    /// Database failures.
    pub async fn retry_dead_events(&self, limit: usize) -> Result<usize> {
        let dead = self.list_dead_events(limit).await?;
        let mut requeued = 0;
        for row in dead {
            let affected = self
                .pool
                .execute(&Stmt::new(
                    format!(
                        "UPDATE {TAB_APP_EVENT_OUTBOX} \
                         SET status = ?, attempts = 0, next_attempt_at = ?, \
                             last_error = NULL, delivered_at = NULL \
                         WHERE id = ? AND status IN (?, ?)"
                    ),
                    vec![
                        Value::from(STATUS_PENDING),
                        Value::from(now_millis()),
                        Value::from(row.id.as_str()),
                        Value::from(STATUS_DEAD),
                        Value::from(STATUS_FAILED),
                    ],
                ))
                .await?;
            if affected.rows() == 1 {
                requeued += 1;
            }
        }
        if requeued > 0 {
            self.wake_event_drainer();
        }
        Ok(requeued)
    }

    /// Durable counts per app plus this process's counters.
    ///
    /// # Errors
    ///
    /// Database failures.
    pub async fn event_outbox_snapshot(&self) -> Result<EventOutboxSnapshot> {
        self.ensure_event_outbox().await?;
        let rows = self
            .pool
            .fetch_all(&Stmt::new(
                format!(
                    "SELECT app, status, COUNT(*) AS count FROM {TAB_APP_EVENT_OUTBOX} \
                     GROUP BY app, status ORDER BY app"
                ),
                vec![],
            ))
            .await?;
        let mut snapshot = EventOutboxSnapshot::default();
        let mut by_app: std::collections::BTreeMap<String, AppEventOutboxStats> =
            std::collections::BTreeMap::new();
        for row in rows {
            let app = row.str("app")?;
            let count = row.count("count");
            let stats = by_app
                .entry(app.clone())
                .or_insert_with(|| AppEventOutboxStats {
                    app,
                    ..Default::default()
                });
            match row.str("status")?.as_str() {
                STATUS_PENDING => stats.pending = count,
                STATUS_DELIVERING => stats.delivering = count,
                STATUS_DELIVERED => stats.delivered = count,
                STATUS_DEAD => stats.dead = count,
                STATUS_FAILED => stats.failed = count,
                _ => {}
            }
        }
        for stats in by_app.into_values() {
            snapshot.account(stats);
        }
        snapshot.enqueued = self.events_enqueued.load(Ordering::Relaxed);
        snapshot.delivered_by_process = self.events_delivered.load(Ordering::Relaxed);
        snapshot.retried = self.events_retried.load(Ordering::Relaxed);
        snapshot.died = self.events_dead.load(Ordering::Relaxed);
        snapshot.enqueue_failures = self.events_enqueue_failed.load(Ordering::Relaxed);
        Ok(snapshot)
    }
}
