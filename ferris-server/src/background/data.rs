//! The bulk export/import job handlers.
//!
//! The API stages a job and queues `data.export` / `data.import`; this module is
//! the worker side. It impersonates the caller who asked for the work — loaded
//! from the principal the API put in the payload — and re-checks the same
//! `Export`/`Import` right the route checked, so a job queued by an account that
//! lost the role cannot keep reading or writing the table.
//!
//! The runner itself lives in `ferris_api::data`: it owns the checkpoint, the
//! staging table and the keyset walk. This type only connects the queue to it.
// The shared `Error` taxonomy is not boxed, and the runner is one large future
// per claimed job — exactly one per worker slot.
#![allow(clippy::result_large_err, clippy::large_futures)]

use std::time::Duration;

use async_trait::async_trait;
use ferris_api::data::{self, DataJobState, EXPORT_JOB, IMPORT_JOB};
use ferris_auth::UserStore;
use ferris_core::permissions::Permission;
use ferris_core::{Result, ValidationError, Value};
use ferris_db::Db;
use ferris_jobs::{JobContext, JobHandler};
use serde_json::json;

/// Which direction a registered handler runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DataJobKind {
    Export,
    Import,
}

/// One registered direction of the bulk runner.
pub struct DataJob {
    db: Db,
    kind: DataJobKind,
}

impl DataJob {
    #[must_use]
    pub const fn new(db: Db, kind: DataJobKind) -> Self {
        Self { db, kind }
    }

    /// Run or resume the stored job.
    ///
    /// A job whose checkpoint is already terminal is a no-op: the duplicate
    /// delivery of a finished job must not walk the table again.
    async fn execute(&self, job_id: &str, user_id: Option<&str>) -> Result<Value> {
        let Some(job) = data::job_status(&self.db, job_id).await? else {
            // Cancelled and swept between the claim and the run.
            return Ok(Value::from_json(json!({ "cancelled": true })));
        };
        if job.state.is_terminal() {
            return Ok(Value::from_json(json!({
                "state": job.state.as_str(),
                "processed": job.processed,
            })));
        }

        let user = match user_id {
            Some(id) => UserStore::new(self.db.clone())
                .find_by_id(id)
                .await?
                .map(|stored| stored.to_user()),
            None => None,
        };
        let Some(user) = user else {
            // The principal no longer exists; retrying cannot fix that. The
            // checkpoint says `failed` instead of leaving the job `queued`.
            data::set_job_state(&self.db, job_id, DataJobState::Failed).await?;
            return Ok(Value::from_json(
                json!({ "failed": "the requesting account no longer exists" }),
            ));
        };

        let action = match self.kind {
            DataJobKind::Export => Permission::Export,
            DataJobKind::Import => Permission::Import,
        };
        if let Err(error) = data::authorize_data_action(&self.db, &user, &job.doctype, action).await
        {
            data::set_job_state(&self.db, job_id, DataJobState::Failed).await?;
            return Err(error);
        }

        let progress = ferris_document::with_user(Some(user), async {
            match self.kind {
                DataJobKind::Export => data::run_export_job(&self.db, job_id).await,
                DataJobKind::Import => data::run_import_job(&self.db, job_id).await,
            }
        })
        .await?;

        Ok(Value::from_json(json!({
            "state": progress.state.as_str(),
            "processed": progress.processed,
            "failed": progress.failed,
        })))
    }
}

#[async_trait]
impl JobHandler for DataJob {
    type Payload = Value;
    type Output = Value;

    fn job_name(&self) -> &'static str {
        match self.kind {
            DataJobKind::Export => EXPORT_JOB,
            DataJobKind::Import => IMPORT_JOB,
        }
    }

    fn max_retries(&self) -> u32 {
        // The checkpoint makes a retry cheap and safe; a transient storage
        // failure should not dead-letter a migration.
        3
    }

    fn timeout(&self) -> Duration {
        // A page is bounded, but a large export walks many of them. The runner
        // commits per page, so stopping at the ceiling is resumable.
        Duration::from_secs(3_600)
    }

    async fn handle(&self, payload: Value, ctx: JobContext) -> Result<Value> {
        let job_id = payload
            .get("job_id")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                ferris_core::Error::Validation(ValidationError::Required("job_id".to_string()))
            })?;
        let user_id = payload
            .get("user_id")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or(ctx.user_id);
        self.execute(job_id, user_id.as_deref()).await
    }
}
