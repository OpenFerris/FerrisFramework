//! Delivery of claimed outbox rows: the guest call, retry, dead-letter and the
//! state transitions that record each outcome.
//!
//! The queue and claim machinery lives in the parent module; this fragment owns
//! what happens after a row is `delivering`, so the three write paths
//! (delivered, retry with backoff, dead) stay in one place.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use anyhow::Result;
use ferris_auth::User;
use ferris_core::Value;
use ferris_core::retry::Backoff;
use ferris_db::Stmt;
use tracing::{debug, info, warn};

use super::{
    EventOutboxRow, PluginStore, STATUS_DEAD, STATUS_DELIVERED, STATUS_DELIVERING, STATUS_FAILED,
    STATUS_PENDING, TAB_APP_EVENT_OUTBOX, decode_row, now_millis,
};

impl PluginStore {
    /// Try to deliver one just-enqueued row before waking the drainer.
    ///
    /// The row is already durable; this only keeps the historical low latency
    /// of the idle-instance path. Losing the claim (another drainer, a busy
    /// instance) is not an error.
    ///
    /// # Errors
    ///
    /// Database failures while reading/claiming; a guest failure is recorded on
    /// the row.
    pub(crate) async fn deliver_event_now(&self, id: &str) -> Result<()> {
        let row = self
            .pool
            .fetch_optional(&Stmt::new(
                format!(
                    "SELECT id, app, doctype, event, docname, payload, event_user, request_id, \
                            status, attempts, next_attempt_at, last_error, created_at, \
                            delivered_at \
                     FROM {TAB_APP_EVENT_OUTBOX} WHERE id = ? AND status = ?"
                ),
                vec![Value::from(id), Value::from(STATUS_PENDING)],
            ))
            .await?;
        let Some(row) = row else {
            return Ok(());
        };
        let mut row = decode_row(&row)?;
        let update = self
            .pool
            .execute(&Stmt::new(
                format!(
                    "UPDATE {TAB_APP_EVENT_OUTBOX} \
                     SET status = ?, attempts = attempts + 1, next_attempt_at = ? \
                     WHERE id = ? AND status = ?"
                ),
                vec![
                    Value::from(STATUS_DELIVERING),
                    Value::from(now_millis()),
                    Value::from(row.id.as_str()),
                    Value::from(STATUS_PENDING),
                ],
            ))
            .await?;
        if update.rows() != 1 {
            return Ok(());
        }
        row.attempts += 1;
        row.status = STATUS_DELIVERING.to_string();
        self.deliver_claimed(row).await?;
        Ok(())
    }

    /// Deliver one claimed row and persist the outcome.
    ///
    /// Returns whether the guest accepted it.
    pub(super) async fn deliver_claimed(&self, row: EventOutboxRow) -> Result<bool> {
        let Some(plugin) = self.get(&row.app) else {
            // The app is not loaded *right now* — a restart between boots, a
            // hot reload, or an uninstalled app. The row stays pending, visible
            // in the snapshot, and is retried after the owner comes back; it is
            // never tombstoned just because the owner is momentarily absent.
            if self.notice_once(format!("outbox-owner:{}:{}", row.app, row.doctype)) {
                warn!(
                    app = %row.app,
                    doctype = %row.doctype,
                    event = %row.event,
                    "doctype event waits for its owning app to be loaded"
                );
            }
            self.release_unowned(row).await?;
            return Ok(false);
        };
        if super::super::events::dispatching() {
            // A drainer must never re-enter its own dispatch. Leave the row for
            // the next pass rather than deadlocking the instance.
            self.release(row, now_millis() + self.busy_retry_ms())
                .await?;
            return Ok(false);
        }
        let user = match row.user.as_deref() {
            Some(json) => match serde_json::from_str::<User>(json) {
                Ok(user) => Some(user),
                Err(error) => {
                    self.mark_failed(&row, &format!("user JSON could not be decoded: {error}"))
                        .await?;
                    return Ok(false);
                }
            },
            None => None,
        };
        let res = super::super::events::DISPATCHING
            .scope(true, async {
                let started = Instant::now();
                let result = plugin
                    .try_on_doctype_event(
                        &row.event,
                        &row.doctype,
                        &row.docname,
                        &row.payload,
                        user,
                    )
                    .await;
                (result, started.elapsed())
            })
            .await;
        let (res, elapsed) = res;
        let duration_ms = u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX);
        match res {
            Ok(Some(())) => {
                self.mark_delivered(&row).await?;
                self.events_delivered.fetch_add(1, Ordering::Relaxed);
                info!(
                    app = %row.app,
                    event = %row.event,
                    doctype = %row.doctype,
                    name = %row.docname,
                    request_id = row.request_id.as_deref().unwrap_or("-"),
                    attempts = row.attempts,
                    duration_ms,
                    "doctype event delivered"
                );
                Ok(true)
            }
            Ok(None) => {
                // Instance busy (another thread's request holds it): not a
                // failure, just not due yet.
                debug!(
                    app = %row.app,
                    event = %row.event,
                    doctype = %row.doctype,
                    duration_ms,
                    "doctype event not delivered: every instance is busy"
                );
                self.release(row, now_millis() + self.busy_retry_ms())
                    .await?;
                Ok(false)
            }
            Err(error) => {
                let trapped = matches!(
                    error,
                    crate::WasmError::Trap { .. } | crate::WasmError::Timeout { .. }
                );
                if trapped {
                    // The store is poisoned: rebuild the app before the next
                    // attempt, exactly as the synchronous path does.
                    self.recover_after_trap(&row.app).await;
                }
                warn!(
                    app = %row.app,
                    event = %row.event,
                    doctype = %row.doctype,
                    request_id = row.request_id.as_deref().unwrap_or("-"),
                    attempts = row.attempts,
                    duration_ms,
                    error = %error,
                    "doctype event delivery failed"
                );
                self.record_failure(row, &error.to_string()).await?;
                Ok(false)
            }
        }
    }

    fn busy_retry_ms(&self) -> i64 {
        i64::try_from(self.runtime.config().event_outbox_retry_base_ms.max(25)).unwrap_or(i64::MAX)
    }

    /// Exponential backoff for `attempts` (1-based), capped by config.
    fn backoff_ms(&self, attempts: i64) -> i64 {
        let config = self.runtime.config();
        let base = config.event_outbox_retry_base_ms.max(1);
        let cap = config.event_outbox_retry_max_ms.max(base);
        // One formula, in `ferris-core`. `attempts` counts from 1 here.
        let attempt = u32::try_from(attempts.saturating_sub(1).max(0)).unwrap_or(u32::MAX);
        let delay = Backoff {
            base: Duration::from_millis(base),
            max: Duration::from_millis(cap),
            multiplier: 2.0,
            jitter: false,
        }
        .delay(attempt);
        i64::try_from(delay.as_millis()).unwrap_or(i64::MAX)
    }

    async fn mark_delivered(&self, row: &EventOutboxRow) -> Result<()> {
        self.pool
            .execute(&Stmt::new(
                format!(
                    "UPDATE {TAB_APP_EVENT_OUTBOX} \
                     SET status = ?, delivered_at = ?, last_error = NULL \
                     WHERE id = ? AND status = ?"
                ),
                vec![
                    Value::from(STATUS_DELIVERED),
                    Value::from(now_millis()),
                    Value::from(row.id.as_str()),
                    Value::from(STATUS_DELIVERING),
                ],
            ))
            .await?;
        Ok(())
    }

    async fn mark_failed(&self, row: &EventOutboxRow, reason: &str) -> Result<()> {
        self.pool
            .execute(&Stmt::new(
                format!(
                    "UPDATE {TAB_APP_EVENT_OUTBOX} \
                     SET status = ?, last_error = ? WHERE id = ? AND status = ?"
                ),
                vec![
                    Value::from(STATUS_FAILED),
                    Value::from(reason),
                    Value::from(row.id.as_str()),
                    Value::from(STATUS_DELIVERING),
                ],
            ))
            .await?;
        warn!(
            app = %row.app,
            event = %row.event,
            doctype = %row.doctype,
            name = %row.docname,
            reason,
            "doctype event moved to failed (unrecoverable)"
        );
        Ok(())
    }

    async fn release(&self, row: EventOutboxRow, next_attempt_at: i64) -> Result<()> {
        self.pool
            .execute(&Stmt::new(
                format!(
                    "UPDATE {TAB_APP_EVENT_OUTBOX} \
                     SET status = ?, next_attempt_at = ? WHERE id = ? AND status = ?"
                ),
                vec![
                    Value::from(STATUS_PENDING),
                    Value::from(next_attempt_at),
                    Value::from(row.id.as_str()),
                    Value::from(STATUS_DELIVERING),
                ],
            ))
            .await?;
        Ok(())
    }

    /// Put a row back to `pending` because its owning app is not loaded.
    ///
    /// A boot, a hot reload or a temporarily uninstalled app must not tombstone
    /// committed events: the row waits (and stays visible in the snapshot)
    /// until the app is back. The delay avoids a tight poll while the app is
    /// absent.
    async fn release_unowned(&self, row: EventOutboxRow) -> Result<()> {
        self.pool
            .execute(&Stmt::new(
                format!(
                    "UPDATE {TAB_APP_EVENT_OUTBOX} \
                     SET status = ?, next_attempt_at = ?, last_error = ? \
                     WHERE id = ? AND status = ?"
                ),
                vec![
                    Value::from(STATUS_PENDING),
                    Value::from(now_millis().saturating_add(2_000)),
                    Value::from("the owning app is not loaded"),
                    Value::from(row.id.as_str()),
                    Value::from(STATUS_DELIVERING),
                ],
            ))
            .await?;
        Ok(())
    }

    async fn record_failure(&self, row: EventOutboxRow, reason: &str) -> Result<()> {
        let max_attempts = self.runtime.config().event_outbox_max_attempts.max(1);
        if row.attempts >= i64::from(max_attempts) {
            self.pool
                .execute(&Stmt::new(
                    format!(
                        "UPDATE {TAB_APP_EVENT_OUTBOX} \
                         SET status = ?, next_attempt_at = ?, last_error = ? \
                         WHERE id = ? AND status = ?"
                    ),
                    vec![
                        Value::from(STATUS_DEAD),
                        Value::from(now_millis()),
                        Value::from(reason),
                        Value::from(row.id.as_str()),
                        Value::from(STATUS_DELIVERING),
                    ],
                ))
                .await?;
            self.events_dead.fetch_add(1, Ordering::Relaxed);
            warn!(
                app = %row.app,
                event = %row.event,
                doctype = %row.doctype,
                name = %row.docname,
                attempts = row.attempts,
                error = reason,
                "doctype event moved to dead after exhausting its attempts"
            );
            return Ok(());
        }
        let delay = self.backoff_ms(row.attempts);
        self.pool
            .execute(&Stmt::new(
                format!(
                    "UPDATE {TAB_APP_EVENT_OUTBOX} \
                     SET status = ?, next_attempt_at = ?, last_error = ? \
                     WHERE id = ? AND status = ?"
                ),
                vec![
                    Value::from(STATUS_PENDING),
                    Value::from(now_millis().saturating_add(delay)),
                    Value::from(reason),
                    Value::from(row.id.as_str()),
                    Value::from(STATUS_DELIVERING),
                ],
            ))
            .await?;
        self.events_retried.fetch_add(1, Ordering::Relaxed);
        warn!(
            app = %row.app,
            event = %row.event,
            doctype = %row.doctype,
            name = %row.docname,
            attempts = row.attempts,
            retry_in_ms = delay,
            error = reason,
            "doctype event delivery failed; retry scheduled"
        );
        Ok(())
    }
}
