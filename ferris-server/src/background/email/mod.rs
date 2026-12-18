//! The email worker and the host mailer bridges.
//!
//! The domain half of the vertical (accounts, queue, delivery log, templates
//! and inbound IMAP pollers) lives in `ferris-email` and is booted by
//! [`ferris_email::EmailModule`]. What stays here is the piece that owns a
//! `WorkerPool` and the integrations runtime's own `Mailer` contract.

// `EmailAccount::new` returns `ferris_core::Result`; the shared error enum
// exceeds clippy's 256-byte threshold and boxing it is a `ferris-core` change.
#![allow(clippy::result_large_err)]

use std::sync::Arc;

use anyhow::Result;
use ferris_db::Db;
use ferris_email::{EmailHub, EmailJobHandler};
use ferris_jobs::{JobQueue, QueueConfig, Worker, WorkerConfig, WorkerPool};
use tracing::{info, warn};

use crate::ServerSettings;

use super::build_queue;

#[cfg(feature = "email")]
mod log;

#[cfg(feature = "email")]
pub use log::LoggedEmailHandler;

const EMAIL_QUEUE: &str = "email";

/// Build the durable queue the email worker claims from.
///
/// The hub enqueues through the host's `JobRuntime`, so it does not need the
/// concrete client. The worker does: it pops by queue name and settles retries,
/// so it keeps the `email` queue's own retry backoff and dead-letter target
/// instead of borrowing the default queue's knobs.
///
/// # Errors
///
/// Fails only when the queue's schema cannot be initialised.
#[cfg(feature = "email")]
pub async fn build_email_queue(settings: &ServerSettings, db: &Db) -> Result<Arc<JobQueue>> {
    let email_cfg = &settings.config.email;
    let jobs_cfg = &settings.config.jobs;
    let queue = build_queue(
        settings,
        db,
        QueueConfig {
            name: EMAIL_QUEUE.to_string(),
            retry_backoff_base_secs: email_cfg.retry_delay_secs,
            dead_letter_queue: jobs_cfg.dead_letter_queue.clone(),
        },
    )
    .await;
    queue.init().await?;
    Ok(Arc::new(queue))
}

/// Start the email worker on the `email` queue. Owns the worker tasks until the
/// returned pool is shut down.
///
/// Infallible by construction: the hub was built and published by the email
/// module's boot, so there is no failure branch here. The signature says so
/// instead of returning a `Result` the caller can never observe (SRV8).
///
/// `queue` is the host's durable queue client: the email jobs are claimed by
/// name (`email`), so the same client serves the default and email queues.
#[cfg(feature = "email")]
pub fn start_email_worker(
    settings: &ServerSettings,
    hub: &EmailHub,
    queue: Arc<JobQueue>,
) -> WorkerPool {
    if !settings.config.features.email {
        warn!("feature `email` is disabled: not starting the email worker");
        return WorkerPool::new();
    }
    let email_cfg = &settings.config.email;
    let jobs_cfg = &settings.config.jobs;

    // The worker renders from the same registry the Desk send uses: built-ins
    // plus the `Email Template` rows loaded when the hub was built.
    let handler = LoggedEmailHandler::new(
        EmailJobHandler::new(hub.accounts().clone(), hub.templates().clone()),
        hub.log().clone(),
    );

    let worker = Worker::new(
        WorkerConfig {
            worker_id: format!("email-{}", uuid::Uuid::new_v4()),
            queues: vec![EMAIL_QUEUE.to_string()],
            concurrency: email_cfg.queue_concurrency.max(1),
            poll_interval_ms: jobs_cfg.poll_interval_ms,
            shutdown_timeout_secs: 30,
        },
        handler,
        queue,
    );

    let mut worker_pool = WorkerPool::new();
    worker_pool.add_worker(worker);
    info!("email worker started on queue `{EMAIL_QUEUE}`");
    worker_pool
}

/// The [`Mailer`] the server installs into the integrations runtime.
///
/// Each `send` enqueues an email job on the shared `email` queue, so an auto
/// email report or email reminder the sweeps produce is delivered by the same
/// worker that sends the rest of the server's mail.
///
/// `Mailer::send` is sync by contract, so the async enqueue is handed to the
/// runtime handle; the message counts as accepted once it reaches the queue.
#[cfg(all(feature = "email", feature = "integrations"))]
#[derive(Clone)]
pub struct QueueMailer {
    queue: Arc<ferris_email::EmailQueue>,
    handle: tokio::runtime::Handle,
}

#[cfg(all(feature = "email", feature = "integrations"))]
impl ferris_integrations::runtime::Mailer for QueueMailer {
    fn send(
        &self,
        message: &ferris_integrations::runtime::EmailMessage,
    ) -> ferris_core::Result<()> {
        let email = ferris_email::Email::new(
            message.from.clone().unwrap_or_default(),
            message.to.clone(),
            message.subject.clone(),
        )
        .with_text(message.text.clone());
        let queue = self.queue.clone();
        self.handle.spawn(async move {
            if let Err(e) = queue.queue_email(email).await {
                tracing::error!(error = %e, "integrations email enqueue failed");
            }
        });
        Ok(())
    }
}

/// The mailer the integrations runtime should use given the email hub.
///
/// The [`QueueMailer`] when there is an account to send from, otherwise the
/// crate's `NullMailer` (which logs the drop instead of failing the run).
#[cfg(all(feature = "email", feature = "integrations"))]
#[must_use]
pub fn integrations_mailer(
    hub: Option<&EmailHub>,
) -> Arc<dyn ferris_integrations::runtime::Mailer> {
    match hub.filter(|hub| {
        !hub.default_account().is_empty() && !hub.accounts().list_accounts().is_empty()
    }) {
        Some(hub) => Arc::new(QueueMailer {
            queue: Arc::new(hub.email_queue()),
            handle: tokio::runtime::Handle::current(),
        }),
        None => Arc::new(ferris_integrations::runtime::NullMailer),
    }
}

#[cfg(test)]
mod tests;
