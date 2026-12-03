//! Durable outbox for `after-*` (`doctype_event`) delivery.
//!
//! The event a document write raises after it committed must not be lost when
//! the app instance is busy, slow or traps. The old path kept those events in
//! an in-memory `VecDeque` and, once it was full, dropped the newest one with a
//! warning and returned `Ok` — a silent loss the write could no longer undo.
//!
//! Every after-point now writes one row to `app_event_outbox` **before** any
//! delivery attempt. A row survives a restart, a hot reload and a trap. The
//! drainer claims rows atomically (`pending` → `delivering`), delivers them to
//! the owning app and records the outcome:
//!
//! | status | meaning |
//! |---|---|
//! | `pending` | durable, waiting for its `next_attempt_at` |
//! | `delivering` | claimed by one drainer |
//! | `delivered` | the guest accepted it |
//! | `dead` | delivery attempts exhausted (reprocessable) |
//! | `failed` | unrecoverable: the stored identity on the row cannot be decoded |
//!
//! ## Backpressure
//!
//! Acceptance is **unbounded**: an enqueue never drops or rejects a confirmed
//! write's event, because the write cannot be rolled back. The per-app limits
//! are delivery quotas, not admission control:
//!
//! * [`crate::RuntimeConfig::event_outbox_batch_per_app`] is how many rows one app may
//!   deliver per drainer pass. Every app with a due row gets its own batch, so
//!   a noisy app cannot consume a quiet app's turn.
//! * [`crate::RuntimeConfig::event_outbox_inflight_per_app`] caps how many rows of one
//!   app are `delivering` at once.
//! * [`crate::RuntimeConfig::event_outbox_pending_warn_per_app`] is a soft backlog that
//!   logs one throttled warning per app and is reported by
//!   [`PluginStore::event_outbox_snapshot`]; the rows stay pending.
//!
//! A failing delivery is retried with exponential backoff and, after
//! [`crate::RuntimeConfig::event_outbox_max_attempts`], moved to `dead`. It is never
//! ignored: the row and its `last_error` stay queryable through
//! [`PluginStore::list_dead_events`] and can be re-queued with
//! [`PluginStore::retry_dead_events`].
//!
//! ## Many instances
//!
//! An app may be served by several instances, but a row is still claimed
//! exactly once: the guarded `pending → delivering` update is the decision, not
//! the candidate read. Delivery then picks **an** instance (the outbox prefers
//! an idle one), so two instances never deliver the same row twice. The price is
//! ordering: events of one app may be delivered out of the order they were
//! raised. A guest that needs per-document order keys its own rows; the outbox
//! guarantees exactly-once, not per-app FIFO.

mod admin;
mod delivery;

use std::sync::atomic::Ordering;
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::Result;
use ferris_auth::User;
use ferris_core::Value;
use ferris_db::{Stmt, sql::Column};
use serde::Serialize;
use tracing::{debug, warn};

use super::registry::PluginStore;

/// The outbox table. One row per after-point event.
pub const TAB_APP_EVENT_OUTBOX: &str = "app_event_outbox";

pub const STATUS_PENDING: &str = "pending";
pub const STATUS_DELIVERING: &str = "delivering";
pub const STATUS_DELIVERED: &str = "delivered";
pub const STATUS_DEAD: &str = "dead";
pub const STATUS_FAILED: &str = "failed";

/// One durable event row, as read back by the operator helpers.
#[derive(Debug, Clone)]
pub struct EventOutboxRow {
    pub id: String,
    pub app: String,
    pub doctype: String,
    pub event: String,
    pub docname: String,
    pub payload: String,
    pub user: Option<String>,
    pub request_id: Option<String>,
    pub status: String,
    pub attempts: i64,
    pub next_attempt_at: i64,
    pub last_error: Option<String>,
    pub created_at: i64,
    pub delivered_at: Option<i64>,
}

/// Per-app counts of one status, from the database (the durable truth).
#[derive(Debug, Clone, Default, Serialize)]
pub struct AppEventOutboxStats {
    pub app: String,
    pub pending: u64,
    pub delivering: u64,
    pub delivered: u64,
    pub dead: u64,
    pub failed: u64,
}

/// A point-in-time view of the outbox: durable counts plus process counters.
#[derive(Debug, Clone, Default, Serialize)]
pub struct EventOutboxSnapshot {
    pub apps: Vec<AppEventOutboxStats>,
    pub pending: u64,
    pub delivering: u64,
    pub delivered: u64,
    pub dead: u64,
    pub failed: u64,
    /// Events accepted by this process since boot.
    pub enqueued: u64,
    /// Deliveries accepted by the guest since boot.
    pub delivered_by_process: u64,
    /// Failed deliveries scheduled for another attempt.
    pub retried: u64,
    /// Rows moved to `dead` since boot.
    pub died: u64,
    /// Enqueues that could not be persisted (a write error, never a quota).
    pub enqueue_failures: u64,
}

impl EventOutboxSnapshot {
    fn account(&mut self, stats: AppEventOutboxStats) {
        self.pending += stats.pending;
        self.delivering += stats.delivering;
        self.delivered += stats.delivered;
        self.dead += stats.dead;
        self.failed += stats.failed;
        self.apps.push(stats);
    }
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// A process-unique id. No new dependency: the timestamp keeps rows roughly
/// ordered and the counter makes ids unique inside one clock tick.
fn next_event_id() -> String {
    use std::sync::atomic::AtomicU64;
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let tick = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}-{tick}", std::process::id(), now_millis())
}

fn outbox_columns() -> Vec<Column> {
    vec![
        Column::new("id", "VARCHAR(255)").not_null().primary_key(),
        Column::new("app", "VARCHAR(255)").not_null(),
        Column::new("doctype", "VARCHAR(255)").not_null(),
        Column::new("event", "VARCHAR(128)").not_null(),
        Column::new("docname", "VARCHAR(255)").not_null(),
        Column::new("payload", "TEXT").not_null(),
        Column::new("event_user", "TEXT"),
        Column::new("request_id", "VARCHAR(255)"),
        Column::new("status", "VARCHAR(32)")
            .not_null()
            .default("'pending'"),
        Column::new("attempts", "INTEGER").not_null().default("0"),
        Column::new("next_attempt_at", "BIGINT")
            .not_null()
            .default("0"),
        Column::new("last_error", "TEXT"),
        Column::new("created_at", "BIGINT").not_null().default("0"),
        Column::new("delivered_at", "BIGINT"),
    ]
}

fn decode_row(row: &ferris_db::Row) -> Result<EventOutboxRow> {
    Ok(EventOutboxRow {
        id: row.str("id")?,
        app: row.str("app")?,
        doctype: row.str("doctype")?,
        event: row.str("event")?,
        docname: row.str("docname")?,
        payload: row.str("payload")?,
        user: row.opt_str("event_user"),
        request_id: row.opt_str("request_id"),
        status: row.str("status")?,
        attempts: row.i64("attempts")?,
        next_attempt_at: row.i64("next_attempt_at")?,
        last_error: row.opt_str("last_error"),
        created_at: row.i64("created_at")?,
        delivered_at: row.opt_i64("delivered_at"),
    })
}

/// One queued after-point event, before it is persisted.
pub(super) struct NewEvent<'a> {
    pub app: &'a str,
    pub event: &'a str,
    pub doctype: &'a str,
    pub docname: &'a str,
    pub payload: &'a str,
    pub user: Option<&'a User>,
    pub request_id: Option<&'a str>,
}

impl PluginStore {
    /// Create the outbox table and the indexes the claim uses.
    ///
    /// Idempotent and cheap after the first call: a process-local flag short
    /// circuits it, and `ensure_table`/`ensure_index` tolerate an existing
    /// object on every backend. A failure here is a real error — the caller
    /// must not pretend an event was recorded.
    async fn ensure_event_outbox(&self) -> Result<()> {
        if self.outbox_ready.load(Ordering::Acquire) {
            return Ok(());
        }
        self.pool
            .ensure_table(TAB_APP_EVENT_OUTBOX, &outbox_columns())
            .await?;
        // The drainer reads due rows of one app; both indexes keep the claim
        // from scanning a long backlog.
        self.pool
            .ensure_index(
                "idx_app_event_outbox_app",
                TAB_APP_EVENT_OUTBOX,
                &["app", "status", "next_attempt_at"],
                false,
            )
            .await?;
        self.pool
            .ensure_index(
                "idx_app_event_outbox_due",
                TAB_APP_EVENT_OUTBOX,
                &["status", "next_attempt_at"],
                false,
            )
            .await?;
        self.outbox_ready.store(true, Ordering::Release);
        Ok(())
    }

    /// Persist one after-point event for `app`.
    ///
    /// Returns the id of the durable row. A database failure is returned (and
    /// counted) instead of being swallowed: the caller may then decide to fail
    /// loudly, but it can never lose the event silently.
    pub(super) async fn enqueue_event(&self, new: NewEvent<'_>) -> Result<String> {
        let NewEvent {
            app,
            event,
            doctype,
            docname,
            payload,
            user,
            request_id,
        } = new;
        if let Err(error) = self.ensure_event_outbox().await {
            self.events_enqueue_failed.fetch_add(1, Ordering::Relaxed);
            return Err(error);
        }
        let id = next_event_id();
        let now = now_millis();
        let user = user
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| anyhow::anyhow!("doctype event user could not be encoded: {e}"))?;
        let stmt = Stmt::new(
            format!(
                "INSERT INTO {TAB_APP_EVENT_OUTBOX} \
                 (id, app, doctype, event, docname, payload, event_user, request_id, status, \
                  attempts, next_attempt_at, last_error, created_at, delivered_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            ),
            vec![
                Value::from(id.as_str()),
                Value::from(app),
                Value::from(doctype),
                Value::from(event),
                Value::from(docname),
                Value::from(payload),
                user.map_or(Value::Null, Value::from),
                request_id.map_or(Value::Null, Value::from),
                Value::from(STATUS_PENDING),
                Value::from(0_i64),
                Value::from(now),
                Value::Null,
                Value::from(now),
                Value::Null,
            ],
        );
        if let Err(error) = self.pool.execute(&stmt).await {
            self.events_enqueue_failed.fetch_add(1, Ordering::Relaxed);
            return Err(error.into());
        }
        self.events_enqueued.fetch_add(1, Ordering::Relaxed);
        debug!(
            app,
            event,
            doctype,
            docname,
            id = %id,
            "doctype event persisted to the outbox"
        );
        Ok(id)
    }

    /// Wake the background drainer without requiring a durable row.
    pub(super) fn wake_event_drainer(&self) {
        if let Some(tx) = self.wake.get() {
            let _ = tx.send(());
        }
    }

    /// Deliver every due row once, app by app, until nothing is claimable.
    ///
    /// Each pass claims at most [`crate::RuntimeConfig::event_outbox_batch_per_app`]
    /// rows per app, visiting every app with a due row, so a backlog on one app
    /// never starves another. A busy instance leaves its row pending with a
    /// short delay; a failing one gets exponential backoff.
    ///
    /// Returns how many rows the guest accepted.
    ///
    /// # Errors
    ///
    /// Queries that cannot reach the database. Delivery failures are recorded
    /// on the row, not returned.
    pub async fn drain_event_outbox(&self) -> Result<usize> {
        self.ensure_event_outbox().await?;
        let mut accepted = 0;
        loop {
            let delivered = self.drain_event_outbox_pass().await?;
            if delivered == 0 {
                break;
            }
            accepted += delivered;
        }
        Ok(accepted)
    }

    /// One drain pass: one batch per app with a due row.
    ///
    /// Exposed for tests and operators that want deterministic, bounded work.
    /// Returns how many rows the guest accepted. A pass that leaves rows due
    /// only because they are busy/retrying returns fewer than the backlog, which
    /// is what [`Self::drain_event_outbox`] uses to stop.
    ///
    /// # Errors
    ///
    /// Queries that cannot reach the database.
    pub async fn drain_event_outbox_pass(&self) -> Result<usize> {
        self.ensure_event_outbox().await?;
        let config = self.runtime.config();
        let batch = config.event_outbox_batch_per_app.max(1);
        let inflight = if config.event_outbox_inflight_per_app == 0 {
            batch
        } else {
            config.event_outbox_inflight_per_app
        };
        let now = now_millis();
        let apps = self.pending_apps(now).await?;
        let mut accepted = 0;
        for app in apps {
            self.warn_if_backlogged(&app, config.event_outbox_pending_warn_per_app)
                .await;
            let rows = self.claim_batch(&app, batch, inflight, now).await?;
            for row in rows {
                if self.deliver_claimed(row).await? {
                    accepted += 1;
                }
            }
        }
        Ok(accepted)
    }

    /// How long the drainer may sleep before the next pending row is due.
    ///
    /// `None` when the outbox has no pending row. Clamped so a stalled or very
    /// distant retry never blocks a wake, and a busy release is retried soon.
    pub(super) async fn next_event_retry_delay(&self) -> Result<Option<std::time::Duration>> {
        self.ensure_event_outbox().await?;
        let row = self
            .pool
            .fetch_one(&Stmt::new(
                format!(
                    "SELECT MIN(next_attempt_at) AS next_at FROM {TAB_APP_EVENT_OUTBOX} \
                     WHERE status = ?"
                ),
                vec![Value::from(STATUS_PENDING)],
            ))
            .await?;
        let Some(next_at) = row.opt_i64("next_at") else {
            return Ok(None);
        };
        let wait = next_at.saturating_sub(now_millis()).max(10);
        let wait = u64::try_from(wait).unwrap_or(u64::MAX).clamp(10, 60_000);
        Ok(Some(std::time::Duration::from_millis(wait)))
    }

    /// Apps with at least one due `pending` row, stable-ordered.
    async fn pending_apps(&self, now: i64) -> Result<Vec<String>> {
        let rows = self
            .pool
            .fetch_all(&Stmt::new(
                format!(
                    "SELECT DISTINCT app FROM {TAB_APP_EVENT_OUTBOX} \
                     WHERE status = ? AND next_attempt_at <= ? ORDER BY app"
                ),
                vec![Value::from(STATUS_PENDING), Value::from(now)],
            ))
            .await?;
        rows.iter().map(|row| Ok(row.str("app")?)).collect()
    }

    async fn count_status(&self, app: &str, status: &str) -> Result<u64> {
        let row = self
            .pool
            .fetch_one(&Stmt::new(
                format!(
                    "SELECT COUNT(*) AS count FROM {TAB_APP_EVENT_OUTBOX} \
                     WHERE app = ? AND status = ?"
                ),
                vec![Value::from(app), Value::from(status)],
            ))
            .await?;
        Ok(row.count("count"))
    }

    async fn warn_if_backlogged(&self, app: &str, warn_at: usize) {
        if warn_at == 0 {
            return;
        }
        let Ok(pending) = self.count_status(app, STATUS_PENDING).await else {
            return;
        };
        if pending >= u64::try_from(warn_at).unwrap_or(u64::MAX)
            && self.notice_once(format!("outbox-pressure:{app}"))
        {
            warn!(
                app,
                pending,
                soft_limit = warn_at,
                "doctype event outbox backlog above the per-app soft limit; rows stay durable and delivery is throttled per app"
            );
        }
    }

    /// Claim up to `batch` due rows of `app`, honouring its in-flight cap.
    ///
    /// The candidate read is not the decision: the guarded `UPDATE` is. Two
    /// drainers may read the same candidate and only the one whose update still
    /// matches `status = 'pending'` walks away with it, which is the portable
    /// equivalent of `UPDATE … WHERE id IN (SELECT … LIMIT n)`.
    async fn claim_batch(
        &self,
        app: &str,
        batch: usize,
        inflight: usize,
        now: i64,
    ) -> Result<Vec<EventOutboxRow>> {
        let delivering = self.count_status(app, STATUS_DELIVERING).await?;
        let allowance = inflight
            .saturating_sub(usize::try_from(delivering).unwrap_or(usize::MAX))
            .min(batch);
        if allowance == 0 {
            return Ok(Vec::new());
        }
        let rows = self
            .pool
            .fetch_all(&Stmt::new(
                format!(
                    "SELECT id, app, doctype, event, docname, payload, event_user, request_id, \
                            status, attempts, next_attempt_at, last_error, created_at, \
                            delivered_at \
                     FROM {TAB_APP_EVENT_OUTBOX} \
                     WHERE app = ? AND status = ? AND next_attempt_at <= ? \
                     ORDER BY id LIMIT ?"
                ),
                vec![
                    Value::from(app),
                    Value::from(STATUS_PENDING),
                    Value::from(now),
                    Value::from(i64::try_from(allowance).unwrap_or(i64::MAX)),
                ],
            ))
            .await?;
        let mut claimed = Vec::with_capacity(rows.len());
        for row in rows {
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
                        Value::from(now),
                        Value::from(row.id.as_str()),
                        Value::from(STATUS_PENDING),
                    ],
                ))
                .await?;
            if update.rows() == 1 {
                row.attempts += 1;
                row.status = STATUS_DELIVERING.to_string();
                claimed.push(row);
            }
        }
        Ok(claimed)
    }
}
