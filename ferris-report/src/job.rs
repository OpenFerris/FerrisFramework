//! The prepared-report job.
//!
//! `POST /api/report/{name}/prepare` stores a `Queued` run and enqueues this
//! handler; the worker is the only place that executes it, so the request that
//! asked for it returns immediately. The job runs as the account that created
//! the run (the stored `created_by`), never as the system user, and writes its
//! answer through the same [`run_prepared_report`] gates the interactive route
//! uses.
//!
//! A failed report is a result, not a worker fault: the row is marked `Failed`
//! with the message and the job succeeds, so the queue does not retry a query
//! whose definition is wrong. A missing row means the run was cancelled between
//! the claim and the execution and is a no-op.

use std::time::Duration;

use ferris_auth::UserStore;
use ferris_core::ports::{JobContext, JobHandler};
use ferris_core::{Error, Result, ValidationError, Value};
use ferris_db::Db;
use serde_json::json;

use crate::http::run_prepared_report;
use crate::query::{DEFAULT_QUERY_TIMEOUT, PreparedReportStatus, PreparedStore};

/// The job name the dispatcher routes to [`PreparedReportJob`].
pub const PREPARED_REPORT_JOB: &str = "report.prepare";

/// Executes one stored prepared report.
pub struct PreparedReportJob {
    db: Db,
}

impl PreparedReportJob {
    #[must_use]
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    /// Run the stored report and persist its outcome.
    ///
    /// # Errors
    ///
    /// Database errors from the run row or the pages. A report that fails while
    /// executing is stored as `Failed` and reported through the row, not as a
    /// job error.
    pub async fn execute(&self, id: &str) -> Result<Value> {
        let store = PreparedStore::new(self.db.clone());
        store.init().await?;
        let Some(prepared) = store.get(id).await? else {
            return Ok(Value::from_json(json!({ "cancelled": true })));
        };
        if prepared.status.is_terminal() {
            return Ok(Value::from_json(
                json!({ "status": prepared.status.as_str() }),
            ));
        }
        if !store.claim(id).await? {
            // Cancelled after the job was claimed.
            return Ok(Value::from_json(json!({ "cancelled": true })));
        }

        let user = match UserStore::new(self.db.clone())
            .find_by_id(&prepared.created_by)
            .await?
        {
            Some(stored) => stored.to_user(),
            None => {
                let message = format!(
                    "the account that requested this report ({}) no longer exists",
                    prepared.created_by
                );
                store.fail(id, &message).await?;
                return Ok(Value::from_json(json!({ "failed": message })));
            }
        };

        match run_prepared_report(&self.db, &user, &prepared.report, &prepared.filters).await {
            Ok(result) => {
                let rows = result.rows.len();
                store.complete(id, &result).await?;
                Ok(Value::from_json(
                    json!({ "status": PreparedReportStatus::Completed.as_str(), "rows": rows }),
                ))
            }
            Err(error) => {
                let message = error.to_string();
                store.fail(id, &message).await?;
                Ok(Value::from_json(
                    json!({ "status": PreparedReportStatus::Failed.as_str(), "error": message }),
                ))
            }
        }
    }
}

#[async_trait::async_trait]
impl JobHandler for PreparedReportJob {
    type Payload = Value;
    type Output = Value;

    fn job_name(&self) -> &'static str {
        PREPARED_REPORT_JOB
    }

    fn max_retries(&self) -> u32 {
        // Retrying a report whose definition or data made it fail only burns a
        // worker slot; the user re-prepares after fixing the filter.
        0
    }

    fn timeout(&self) -> Duration {
        // The engine's query deadline is the real bound; this leaves room for
        // paging the rows after it, so the worker does not cut a 30 s query at
        // exactly 30 s.
        DEFAULT_QUERY_TIMEOUT + Duration::from_secs(5)
    }

    async fn handle(&self, payload: Value, _ctx: JobContext) -> Result<Value> {
        let id = payload
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| Error::Validation(ValidationError::Required("id".to_string())))?;
        self.execute(id).await
    }
}
