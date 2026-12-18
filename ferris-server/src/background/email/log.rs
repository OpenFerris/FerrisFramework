//! The `email` queue handler that settles the durable delivery record.
//!
//! The record itself (`DbMailLog`) lives in `ferris-email`, next to the hub
//! that creates it. This wrapper stays in the host because it implements
//! `ferris_jobs::JobHandler`, and the host is what owns the worker.

use async_trait::async_trait;
use ferris_core::{Result, Value};
use ferris_email::{DbMailLog, EmailJobHandler, MailLog, QueuedEmailJob};
use ferris_jobs::{JobContext, JobHandler, JobPriority};
use std::sync::Arc;
use tracing::warn;

/// The `email` queue handler: delegates the delivery and settles its row.
///
/// A failure to write the record never changes the job's outcome. Once the mail
/// left, turning a bookkeeping error into a retry would deliver it twice; once
/// it failed, the row reports the failure instead of causing it.
pub struct LoggedEmailHandler {
    inner: EmailJobHandler,
    log: Arc<DbMailLog>,
}

impl LoggedEmailHandler {
    #[must_use]
    pub const fn new(inner: EmailJobHandler, log: Arc<DbMailLog>) -> Self {
        Self { inner, log }
    }
}

#[async_trait]
impl JobHandler for LoggedEmailHandler {
    type Payload = QueuedEmailJob;
    type Output = Value;

    fn job_name(&self) -> &'static str {
        self.inner.job_name()
    }

    fn queue(&self) -> &str {
        self.inner.queue()
    }

    fn priority(&self) -> JobPriority {
        self.inner.priority()
    }

    fn max_retries(&self) -> u32 {
        self.inner.max_retries()
    }

    fn timeout(&self) -> std::time::Duration {
        self.inner.timeout()
    }

    async fn handle(&self, payload: QueuedEmailJob, ctx: JobContext) -> Result<Value> {
        let row = payload.queue_row.clone();
        let job = payload.job;
        let retrying = ctx.attempt < self.inner.max_retries();
        let outcome = self.inner.handle(job.clone(), ctx.clone()).await;
        // The SMTP path in `handlers` builds its own message, so the generated
        // `Message-ID` is not surfaced here; an empty value is honest, a minted
        // one would not match the wire.
        let recorded = match &outcome {
            Ok(_) => self.log.sent(row.as_deref(), &job, "", ctx.attempt).await,
            Err(error) => {
                self.log
                    .failed(
                        row.as_deref(),
                        &job,
                        &error.to_string(),
                        ctx.attempt,
                        retrying,
                    )
                    .await
            }
        };
        if let Err(error) = recorded {
            warn!(
                subject = %job.subject,
                %error,
                "the email left the worker but its Email Queue row could not be updated"
            );
        }
        outcome
    }
}
