//! Worker liveness rows: the `job_workers` heartbeat and its typed read.
//!
//! Orphan recovery reads the heartbeat (`super::jobs::JobStore::recover_orphaned`),
//! so the writer and the reader of that table live next to each other.

use chrono::Utc;
use ferris_core::{Result, Value};
use ferris_db::{
    Stmt,
    sql::{UpsertBuilder, UpsertSet},
};

use super::columns::json;
use super::jobs::JobStore;
use super::schema::TAB_JOB_WORKERS;

/// One live worker row from `job_workers`, as the server's observability
/// mirror reports it (`RQ Worker`).
///
/// The queue keeps this table for liveness/orphan recovery; the host does not
/// know about it, so a typed read is the only honest way to expose it rather
/// than duplicating the column list in `ferris-server` (SRV7).
#[derive(Debug, Clone)]
pub struct JobWorker {
    pub worker_id: String,
    pub status: String,
    pub queues: Vec<String>,
    pub current_jobs: i64,
    /// Unix seconds.
    pub started_at: i64,
    /// Unix seconds.
    pub last_heartbeat: i64,
}

impl JobStore {
    /// Record a worker heartbeat, replacing any previous one.
    pub async fn heartbeat(
        &self,
        worker_id: &str,
        status: &str,
        queues: &[String],
        current_jobs: usize,
    ) -> Result<()> {
        let now = Utc::now().timestamp();
        let status = Value::from(status);
        let queues = json(&queues)?;
        let current = Value::from(current_jobs as i64);
        let heartbeat = Value::from(now);

        self.db
            .upsert(
                UpsertBuilder::new(self.db.dialect(), TAB_JOB_WORKERS)
                    .values(vec![
                        ("worker_id", Value::from(worker_id)),
                        ("status", status.clone()),
                        ("queues", queues.clone()),
                        ("current_jobs", current.clone()),
                        ("started_at", heartbeat.clone()),
                        ("last_heartbeat", heartbeat.clone()),
                    ])
                    .conflict_on(["worker_id"])
                    .on_update("status", UpsertSet::Value(status))
                    .on_update("queues", UpsertSet::Value(queues))
                    .on_update("current_jobs", UpsertSet::Value(current))
                    .on_update("last_heartbeat", UpsertSet::Value(heartbeat))
                    .build()?,
            )
            .await?;

        Ok(())
    }
    /// Every worker row, including the ones whose heartbeat stopped.
    ///
    /// Kept for tests and diagnostics; the observability mirror must use
    /// [`Self::list_live_workers`] so a worker that died days ago is not
    /// presented as active.
    ///
    /// # Errors
    ///
    /// Fails when the query cannot reach the database.
    // `Error` is the crate-wide error type; boxing it only for this read would
    // leak into the caller's signature for no benefit.
    #[allow(clippy::result_large_err)]
    pub async fn list_workers(&self) -> Result<Vec<JobWorker>> {
        let rows = self
            .db
            .fetch_all(&Stmt::new(
                format!("SELECT * FROM {TAB_JOB_WORKERS} ORDER BY worker_id"),
                vec![],
            ))
            .await?;
        workers_from_rows(&rows)
    }

    /// Workers whose last heartbeat is no older than `stale_after_secs`.
    ///
    /// `heartbeat` upserts by `worker_id`, and a worker id is unique per run, so
    /// a restart leaves the previous run's row behind forever unless the read
    /// (or [`Self::prune_stale_workers`]) filters it.
    ///
    /// # Errors
    ///
    /// Fails when the query cannot reach the database.
    #[allow(clippy::result_large_err)]
    pub async fn list_live_workers(&self, stale_after_secs: i64) -> Result<Vec<JobWorker>> {
        let cutoff = Utc::now()
            .timestamp()
            .saturating_sub(stale_after_secs.max(0));
        let rows = self
            .db
            .fetch_all(&Stmt::new(
                format!(
                    "SELECT * FROM {TAB_JOB_WORKERS} \
                     WHERE last_heartbeat >= ? ORDER BY worker_id"
                ),
                vec![Value::from(cutoff)],
            ))
            .await?;
        workers_from_rows(&rows)
    }

    /// Delete worker rows whose heartbeat is older than `stale_after_secs`.
    ///
    /// Safe for orphan recovery: [`JobStore::recover_orphaned`] already treats a
    /// missing worker row as a dead owner, so removing the stale row only makes
    /// the table match reality.
    ///
    /// # Errors
    ///
    /// Fails when the delete cannot reach the database.
    pub async fn prune_stale_workers(&self, stale_after_secs: i64) -> Result<u64> {
        let cutoff = Utc::now()
            .timestamp()
            .saturating_sub(stale_after_secs.max(0));
        let affected = self
            .db
            .execute(&Stmt::new(
                format!("DELETE FROM {TAB_JOB_WORKERS} WHERE last_heartbeat < ?"),
                vec![Value::from(cutoff)],
            ))
            .await?;
        Ok(affected.rows())
    }
}

fn workers_from_rows(rows: &[ferris_db::Row]) -> Result<Vec<JobWorker>> {
    let mut workers = Vec::with_capacity(rows.len());
    for row in rows {
        let queues = row
            .json("queues")
            .ok()
            .and_then(|value| {
                value.as_array().map(|items| {
                    items
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
            })
            .unwrap_or_default();
        workers.push(JobWorker {
            worker_id: row.str("worker_id")?,
            status: row.str("status")?,
            queues,
            current_jobs: row.i64("current_jobs").unwrap_or(0),
            started_at: row.i64("started_at")?,
            last_heartbeat: row.i64("last_heartbeat")?,
        });
    }
    Ok(workers)
}
