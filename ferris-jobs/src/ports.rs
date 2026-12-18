//! The `ferris_core::ports::QueuePort` adapter for the real job queue.

use std::sync::Arc;

use ferris_core::error::JobError;
use ferris_core::ports::{BoxResultFuture, JobRequest, JobRuntime, QueuePort, QueueSnapshot};
use ferris_core::{Error, Result};
use tokio::runtime::Handle;

use crate::{Job, JobDispatcher, JobQueue};

/// Enqueue through the host's durable queue without exposing its concrete type.
#[derive(Clone)]
pub struct JobQueuePort {
    queue: Arc<JobQueue>,
    handle: Handle,
}

impl JobQueuePort {
    /// # Panics
    ///
    /// Panics when called outside a Tokio runtime: the adapter enqueues by
    /// spawning, and a caller without a runtime has nowhere to put the future.
    /// Use [`Self::try_new`] when the caller cannot guarantee a runtime.
    #[must_use]
    pub fn new(queue: Arc<JobQueue>) -> Self {
        Self {
            queue,
            handle: Handle::current(),
        }
    }

    /// Build the adapter, or say why the current thread has no runtime.
    ///
    /// # Errors
    ///
    /// [`Error::Job`] when called outside a Tokio runtime.
    // `ferris_core::Error` is the shared taxonomy; see `QueuePort`.
    #[allow(clippy::result_large_err)]
    pub fn try_new(queue: Arc<JobQueue>) -> Result<Self> {
        let handle = Handle::try_current().map_err(|error| {
            Error::Job(JobError::Failed(format!(
                "job queue port needs a Tokio runtime: {error}"
            )))
        })?;
        Ok(Self { queue, handle })
    }
}

impl QueuePort for JobQueuePort {
    fn enqueue(&self, request: &JobRequest) -> Result<()> {
        // `None` means the host's default queue, which is the queue the app
        // worker consumes; `Job::new` would otherwise hardcode `default` and a
        // deployment with a renamed queue would never claim the job.
        let queue_name = request
            .queue
            .clone()
            .unwrap_or_else(|| self.queue.default_queue().to_string());
        let mut job = Job::new(request.job_type.clone(), request.payload.clone())
            .with_queue(queue_name)
            .with_priority(request.priority);
        if let Some(max_retries) = request.max_retries {
            job.max_retries = max_retries;
        }
        if let Some(timeout) = request.timeout {
            job.timeout = timeout;
        }
        if let Some(created_by) = &request.created_by {
            job.created_by = Some(created_by.clone());
        }
        job.tags = request.tags.clone();
        job.metadata = request.metadata.clone();
        let run_at = request.scheduled_at;
        let queue = self.queue.clone();
        self.handle.spawn(async move {
            let result = match run_at {
                Some(instant) => queue.enqueue_at(job, instant).await,
                None => queue.enqueue(job).await,
            };
            if let Err(error) = result {
                tracing::error!(%error, "job queue port: enqueue failed");
            }
        });
        Ok(())
    }
}

impl JobRuntime for JobQueuePort {
    fn enqueue<'a>(&'a self, request: &'a JobRequest) -> BoxResultFuture<'a, String> {
        Box::pin(async move {
            let queue_name = request
                .queue
                .clone()
                .unwrap_or_else(|| self.queue.default_queue().to_string());
            let mut job = Job::new(request.job_type.clone(), request.payload.clone())
                .with_queue(queue_name)
                .with_priority(request.priority);
            if let Some(max_retries) = request.max_retries {
                job.max_retries = max_retries;
            }
            if let Some(timeout) = request.timeout {
                job.timeout = timeout;
            }
            if let Some(created_by) = &request.created_by {
                job.created_by = Some(created_by.clone());
            }
            job.tags = request.tags.clone();
            job.metadata = request.metadata.clone();
            match request.scheduled_at {
                Some(instant) => self.queue.enqueue_at(job, instant).await,
                None => self.queue.enqueue(job).await,
            }
        })
    }

    fn snapshot<'a>(&'a self, queue: &'a str) -> BoxResultFuture<'a, QueueSnapshot> {
        Box::pin(async move {
            let stats = self.queue.get_queue_stats(queue).await?;
            Ok(QueueSnapshot {
                queue: stats.queue_name,
                queued: stats.queued,
                processing: stats.processing,
                completed: stats.completed,
                failed: stats.failed,
                dead_letter: stats.dead_letter,
            })
        })
    }

    fn default_queue(&self) -> &str {
        self.queue.default_queue()
    }

    fn purge_terminal<'a>(
        &'a self,
        before: chrono::DateTime<chrono::Utc>,
    ) -> BoxResultFuture<'a, usize> {
        Box::pin(async move { self.queue.purge_terminal_jobs(before).await })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{JobQueue, QueueConfig};

    /// A request without a queue lands on the queue the worker consumes, even
    /// when the operator renamed it.
    #[tokio::test]
    async fn a_request_without_a_queue_uses_the_configured_default() {
        let db = ferris_db::memory_db().await.expect("in-memory db");
        let config = QueueConfig {
            name: "custom".to_string(),
            ..QueueConfig::default()
        };
        let queue = Arc::new(JobQueue::new_db(config, db));
        queue.init().await.expect("queue schema");
        let port = JobQueuePort::new(queue.clone());

        QueuePort::enqueue(&port, &JobRequest::new("sample", ferris_core::Value::Null))
            .expect("accepted");

        // The adapter enqueues on a spawned task; yield until it lands.
        for _ in 0..100 {
            if let Some(job) = queue
                .pop_job("test-worker", Some("custom"))
                .await
                .expect("claim")
            {
                assert_eq!(job.name, "sample");
                return;
            }
            tokio::task::yield_now().await;
        }
        panic!("the request never landed on the configured queue");
    }
}

/// The composition root's registration slot: modules register their handlers
/// through it and the worker starts from the snapshot afterwards.
#[derive(Clone)]
pub struct DispatcherRegistry {
    inner: Arc<std::sync::Mutex<JobDispatcher>>,
}

impl DispatcherRegistry {
    /// Wrap a dispatcher whose handlers are registered during module boot.
    #[must_use]
    pub fn new(dispatcher: JobDispatcher) -> Self {
        Self {
            inner: Arc::new(std::sync::Mutex::new(dispatcher)),
        }
    }

    /// The dispatcher with every handler registered so far.
    ///
    /// # Panics
    ///
    /// Panics if a previous registration panicked and poisoned the lock; the
    /// host treats that as fatal, because the handler set is then unknown.
    #[must_use]
    pub fn snapshot(&self) -> JobDispatcher {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

impl ferris_core::ports::JobRegistry for DispatcherRegistry {
    fn register(&self, handler: ferris_core::ports::ValueHandler) {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .register_boxed(handler);
    }

    fn set_fallback(&self, handler: ferris_core::ports::ValueHandler) {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .set_fallback_boxed(handler);
    }
}
