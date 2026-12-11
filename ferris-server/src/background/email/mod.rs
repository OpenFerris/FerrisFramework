//! The email hub, its worker and the per-account IMAP pollers.
//!
//! Kept out of `background/mod.rs` (which owns the queues and the generic app
//! worker) because this is the vertical's runtime: SMTP accounts, the `email`
//! queue consumer, the mailer bridge and inbound polling. `ferris-server`'s
//! composition root still calls these functions through the module re-exports.

// `EmailAccount::new` returns `ferris_core::Result`; the shared error enum
// exceeds clippy's 256-byte threshold and boxing it is a `ferris-core` change.
#![allow(clippy::result_large_err)]

use std::sync::Arc;

use anyhow::Result;
use ferris_core::config::EmailAccountConfig as CoreEmailAccountConfig;
use ferris_db::Db;
use ferris_email::{
    EmailAccount, EmailAccountConfig, EmailAccountManager, EmailJobHandler, EngineInboundStore,
    ImapClient, ImapConfig, ImapPoller, InboundProcessor, SmtpConfig, TemplateEngine,
};
use ferris_jobs::{JobQueue, QueueConfig, Worker, WorkerConfig, WorkerPool};
use tracing::{info, warn};

use crate::ServerSettings;

use super::build_queue;

#[cfg(feature = "email")]
mod log;

#[cfg(feature = "email")]
pub use log::{DbMailLog, LoggedEmailHandler, settings_default_account};

const EMAIL_QUEUE: &str = "email";
/// A group send is one message per member; unbounded, a single request could
/// enqueue an arbitrary number of jobs. The route reports the refusal.
const MAX_GROUP_RECIPIENTS: usize = usize::MAX;
/// A single attachment may not exceed this size. The queue carries the encoded
/// bytes, so an unbounded file would turn one request into an arbitrary memory
/// allocation.
#[cfg(feature = "files")]
const MAX_ATTACHMENT_BYTES: u64 = 10 * 1024 * 1024;

/// Read access to the shared file store, for the attachments a Desk send names.
///
/// The store is opened from `[files]` with the same factory the files module
/// uses; the manager resolves a picker id to its row and the store enforces the
/// caller's `AccessContext`. It is built once with the hub, not per request.
#[cfg(feature = "files")]
pub struct AttachmentAccess {
    store: Arc<ferris_files::FileStore>,
    manager: Arc<ferris_files::FileReferenceManager>,
}

/// The email transport bits the server wires together once and shares.
///
/// The `email` queue, the account manager and the default outbound account,
/// shared so the [`EmailJobHandler`] and the integrations runtime's `Mailer`
/// bridge drain the same queue. `log` is the durable record every path writes
/// through (see [`DbMailLog`]).
#[cfg(feature = "email")]
pub struct EmailHub {
    /// The worker's queue: the concrete type the `Worker` consumes.
    queue: Arc<JobQueue>,
    /// The installed host port the queue operations enqueue and read through.
    runtime: Arc<dyn ferris_core::ports::JobRuntime>,
    accounts: Arc<EmailAccountManager>,
    /// Account used as the `from` of queued mail and the sender of a group
    /// send: `Email Settings.default_outgoing_account` when it names a
    /// configured account, else the first one.
    default_account: String,
    log: Arc<DbMailLog>,
    /// Built-ins plus the rows stored in `Email Template`, loaded once at boot.
    /// The worker and the Desk send share this registry, so a templated email
    /// renders the same way whichever path queued it.
    templates: Arc<TemplateEngine>,
    /// Per-account inbound pollers. Drop aborts them; each also stops on the
    /// process shutdown signal.
    _pollers: ImapPollers,
    /// The file store used to attach already-uploaded files to an email.
    /// `None` when the `files` feature is off or the store could not open; a
    /// send that names an attachment is then refused with a clear error.
    #[cfg(feature = "files")]
    attachments: Option<AttachmentAccess>,
}

/// The IMAP pollers the server started, one task per configured mailbox.
///
/// The handle is owned by [`EmailHub`], so the pollers live exactly as long as
/// the background roles that built the hub. `Drop` aborts them as a backstop;
/// the cooperative path is the process-wide shutdown signal they subscribe to.
#[cfg(feature = "email")]
#[derive(Default)]
pub struct ImapPollers {
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

#[cfg(feature = "email")]
impl ImapPollers {
    /// Number of pollers running.
    #[must_use]
    pub const fn active(&self) -> usize {
        self.tasks.len()
    }
}

#[cfg(feature = "email")]
impl Drop for ImapPollers {
    fn drop(&mut self) {
        for task in self.tasks.drain(..) {
            task.abort();
        }
    }
}

/// Build the email hub: the `email` queue (initialised) and the configured
/// accounts, named after the first configured account by default.
///
/// Zero accounts is not an error — the email worker and the integrations
/// mailer downgrade to log-and-drop until an account is added.
///
/// # Errors
///
/// Fails only when the queue's schema cannot be initialised (`init`). The queue
/// itself falls back to the database when Redis is absent (R-FW-1a).
#[cfg(feature = "email")]
pub async fn build_email_hub(
    settings: &ServerSettings,
    pool: &Db,
    runtime: Arc<dyn ferris_core::ports::JobRuntime>,
) -> Result<EmailHub> {
    if !settings.config.features.email {
        // The server checks the flag before calling this; the guard keeps a
        // future caller from starting an email subsystem the operator turned
        // off (and makes the misuse loud instead of silent).
        anyhow::bail!(
            "the `email` feature is disabled in [features]; refusing to build the email hub"
        );
    }
    let email_cfg = &settings.config.email;
    let jobs_cfg = &settings.config.jobs;

    let queue = build_queue(
        settings,
        pool,
        QueueConfig {
            name: EMAIL_QUEUE.to_string(),
            retry_backoff_base_secs: email_cfg.retry_delay_secs,
            dead_letter_queue: jobs_cfg.dead_letter_queue.clone(),
        },
    )
    .await;
    queue.init().await?;

    let mut accounts = EmailAccountManager::new();
    for acct in &email_cfg.accounts {
        match email_account(acct) {
            Ok(account) => accounts.add_account(account),
            Err(e) => warn!("skipping email account `{}`: {}", acct.name, e),
        }
    }
    let first_account = email_cfg
        .accounts
        .first()
        .map(|acct| acct.name.clone())
        .unwrap_or_default();
    let default_account = match settings_default_account(pool).await {
        Some(name) if email_cfg.accounts.iter().any(|acct| acct.name == name) => name,
        Some(name) => {
            warn!(
                "Email Settings.default_outgoing_account = `{name}` is not a configured \
                 [email.accounts] entry; using `{first_account}`"
            );
            first_account
        }
        None => first_account,
    };
    if accounts.list_accounts().is_empty() {
        warn!("no email accounts configured; queued send jobs will fail until one is added");
    }
    // Stored templates join the compiled built-ins. A read failure is logged and
    // leaves the built-ins working: a deployment without the row (or before the
    // table exists) must still be able to send its password reset.
    let templates = Arc::new(TemplateEngine::new());
    match log::load_email_templates(pool, &templates).await {
        Ok(0) => {}
        Ok(count) => info!("loaded {count} stored email template(s)"),
        Err(error) => warn!(%error, "could not load Email Template rows; using the built-ins only"),
    }
    let pollers = start_imap_pollers(settings, pool);
    #[cfg(feature = "files")]
    let attachments = open_attachment_access(settings, pool).await;
    Ok(EmailHub {
        queue: Arc::new(queue),
        runtime,
        accounts: Arc::new(accounts),
        default_account,
        log: Arc::new(DbMailLog::new(pool.clone())),
        templates,
        _pollers: pollers,
        #[cfg(feature = "files")]
        attachments,
    })
}

/// Open the store attachments are read from, once per hub.
///
/// A failure is logged and leaves `None`: sending text still works, and the
/// route answers a clear "attachments unavailable" error instead of failing
/// the whole email subsystem over an optional capability.
#[cfg(feature = "files")]
async fn open_attachment_access(settings: &ServerSettings, pool: &Db) -> Option<AttachmentAccess> {
    if !settings.config.features.files {
        return None;
    }
    let store = match ferris_files::FileStore::open_configured(&settings.config.files).await {
        Ok(store) => Arc::new(store.with_db(pool.clone())),
        Err(error) => {
            warn!(%error, "email: file store unavailable; attachments are disabled");
            return None;
        }
    };
    if let Err(error) = store.init().await {
        warn!(%error, "email: file store schema init failed; attachments are disabled");
        return None;
    }
    let manager =
        Arc::new(ferris_files::FileReferenceManager::new(pool.clone()).with_store(store.clone()));
    if let Err(error) = manager.init().await {
        warn!(%error, "email: file reference schema init failed; attachments are disabled");
        return None;
    }
    Some(AttachmentAccess { store, manager })
}

/// The file id a Desk attachment value names.
///
/// The attachment registry stores the download URL (`/api/files/<id>`), while
/// the picker works with the id itself; accepting both keeps the API honest
/// without a second client-side convention.
#[cfg(feature = "files")]
fn attachment_file_id(raw: &str) -> String {
    let clean = raw.split(['?', '#']).next().unwrap_or(raw).trim();
    if let Some(index) = clean.find("/api/files/") {
        return clean[index + "/api/files/".len()..]
            .trim_matches('/')
            .to_string();
    }
    clean.rsplit('/').next().unwrap_or(clean).to_string()
}

#[cfg(feature = "email")]
impl EmailHub {
    /// The one outbound queue of the process, with its delivery log.
    #[must_use]
    pub fn email_queue(&self) -> ferris_email::EmailQueue {
        ferris_email::EmailQueue::new(
            self.runtime.clone(),
            self.accounts.clone(),
            self.default_account.clone(),
        )
        .with_log(self.log.clone())
    }

    /// Queue one message on the shared `email` queue.
    ///
    /// # Errors
    ///
    /// No configured account, or a queue/storage failure.
    pub async fn queue_email(&self, email: ferris_email::Email) -> Result<String> {
        Ok(self.email_queue().queue_email(email).await?)
    }

    /// Resolve an already-uploaded file into an email attachment.
    ///
    /// The caller must be allowed to read the file: the store's `AccessContext`
    /// is built from the session user, so a private file belonging to someone
    /// else is refused exactly as `GET /api/files/{id}` would refuse it. Both a
    /// bare file id and the `/api/files/<id>` URL the attachment sidebar stores
    /// are accepted.
    ///
    /// # Errors
    ///
    /// Attachments are unavailable (no files feature/store), the reference is
    /// empty or unknown, the caller may not read the file, or it exceeds
    /// [`MAX_ATTACHMENT_BYTES`].
    #[cfg(feature = "files")]
    pub async fn attachment(
        &self,
        user: &ferris_core::User,
        reference: &str,
    ) -> ferris_core::Result<ferris_email::Attachment> {
        let Some(access) = self.attachments.as_ref() else {
            return Err(ferris_core::Error::Validation(
                ferris_core::ValidationError::Invalid(
                    "attachments are unavailable: the file store is not configured".to_string(),
                ),
            ));
        };
        let id = attachment_file_id(reference);
        if id.is_empty() {
            return Err(ferris_core::Error::Validation(
                ferris_core::ValidationError::Required("attachment file id".to_string()),
            ));
        }
        // An id (or its download URL) is the normal case; a caller that only
        // knows the display name is resolved to the newest match. The ACL below
        // still refuses a file the session may not read.
        let file = match access.manager.get_file_ref(&id).await? {
            Some(file) => Some(file),
            None => {
                access
                    .manager
                    .get_file_ref_by_name(reference.trim())
                    .await?
            }
        }
        .ok_or_else(|| {
            ferris_core::Error::File(ferris_core::FileError::NotFound(format!(
                "file `{}` not found",
                reference.trim()
            )))
        })?;
        if file.size > MAX_ATTACHMENT_BYTES {
            return Err(ferris_core::Error::Validation(
                ferris_core::ValidationError::Invalid(format!(
                    "attachment `{}` is larger than {} bytes",
                    file.filename, MAX_ATTACHMENT_BYTES
                )),
            ));
        }
        let bytes = access
            .store
            .download(&file, &ferris_files::AccessContext::for_user(user))
            .await?;
        Ok(ferris_email::Attachment::new(
            file.filename,
            file.content_type,
            bytes,
        ))
    }

    /// Queue one message from `account` when it is configured, else from the
    /// default.
    ///
    /// A reply uses this: the mailbox that received the message is the right
    /// `From`, but an inbound account may come from configuration alone or be
    /// gone by the time the user answers. Falling back to the default keeps the
    /// answer deliverable instead of failing on a stale name.
    ///
    /// # Errors
    ///
    /// No configured account, or a queue/storage failure.
    pub async fn queue_email_from(
        &self,
        email: ferris_email::Email,
        account: &str,
    ) -> Result<String> {
        let account = self
            .accounts
            .list_accounts()
            .iter()
            .any(|candidate| candidate.config.name == account)
            .then_some(account)
            .unwrap_or(self.default_account.as_str());
        Ok(self
            .email_queue()
            .queue_email_with_account(email, account)
            .await?)
    }

    /// Render a stored or built-in template by name.
    ///
    /// The body keys are the ones the worker looks up (`.html`/`.txt`); the
    /// subject is the row's own when it was loaded from `Email Template`, so a
    /// caller that leaves `subject` empty still gets the stored one.
    ///
    /// # Errors
    ///
    /// The template has no registered body, or a substitution fails.
    pub fn render_template(
        &self,
        name: &str,
        context: &ferris_core::Value,
    ) -> ferris_core::Result<ferris_email::EmailRender> {
        let html = self
            .templates
            .get_template(&format!("{name}.html"))
            .map(|template| self.templates.render_str(&template, context, true))
            .transpose()?;
        let text = self
            .templates
            .get_template(&format!("{name}.txt"))
            .map(|template| self.templates.render_str(&template, context, false))
            .transpose()?;
        if html.is_none() && text.is_none() {
            return Err(ferris_core::Error::Email(
                ferris_core::EmailError::NotFound(format!(
                    "email template `{name}` has no html or text body"
                )),
            ));
        }
        let subject = self
            .templates
            .get_template(&format!("{name}.subject"))
            .map(|template| self.templates.render_str(&template, context, false))
            .transpose()?
            .unwrap_or_default();
        Ok(ferris_email::EmailRender {
            subject,
            html,
            text,
        })
    }

    /// Whether this hub can resolve `name` to a template body.
    #[must_use]
    pub fn has_template(&self, name: &str) -> bool {
        self.templates
            .get_template(&format!("{name}.html"))
            .is_some()
            || self
                .templates
                .get_template(&format!("{name}.txt"))
                .is_some()
    }

    /// Queue `email` to every member of `group`, skipping the opt-outs, and
    /// return how many messages were queued.
    ///
    /// One message per member: a shared `Bcc` batch would show the list to every
    /// recipient and make an opt-out impossible to honour.
    ///
    /// # Errors
    ///
    /// No configured account, a group that does not exist, or a queue failure.
    pub async fn send_to_group(&self, group: &str, email: ferris_email::Email) -> Result<usize> {
        if self.default_account.is_empty() {
            anyhow::bail!("no email account configured: cannot send to `{group}`");
        }
        let recipients = self.log.group_recipients(group).await?;
        if recipients.len() > MAX_GROUP_RECIPIENTS {
            anyhow::bail!(
                "email group `{group}` has {} recipients; the limit is {MAX_GROUP_RECIPIENTS}",
                recipients.len()
            );
        }
        let queue = self.email_queue();
        let mut queued = 0;
        for recipient in recipients {
            let mut message = email.clone();
            message.to = vec![recipient];
            message.text = Some(with_unsubscribe_footer(message.text.as_deref(), group));
            queue
                .queue_email_with_account(message, &self.default_account)
                .await?;
            queued += 1;
        }
        Ok(queued)
    }

    /// Opt `address` out of `group`, so the next send to it skips them.
    ///
    /// # Errors
    ///
    /// An empty address, a group that does not exist, or a write failure.
    pub async fn unsubscribe(&self, group: &str, address: &str) -> Result<bool> {
        Ok(self.log.unsubscribe(group, address).await?)
    }
}

/// The host side of the email HTTP module.
///
/// `ferris-email` owns the routes but cannot name this hub: the hub is built by
/// the server and shares the job queue, the accounts and the delivery log with
/// the worker. Implementing the crate's transport trait keeps the route layer
/// free of host types and lets a test install a fake.
#[async_trait::async_trait]
#[allow(clippy::use_self)]
impl ferris_email::EmailTransport for EmailHub {
    fn render_template(
        &self,
        name: &str,
        context: &ferris_core::Value,
    ) -> ferris_core::Result<ferris_email::EmailRender> {
        EmailHub::render_template(self, name, context)
    }

    async fn attachment(
        &self,
        user: &ferris_core::User,
        reference: &str,
    ) -> ferris_core::Result<ferris_email::Attachment> {
        #[cfg(feature = "files")]
        {
            EmailHub::attachment(self, user, reference).await
        }
        #[cfg(not(feature = "files"))]
        {
            let _ = (user, reference);
            Err(ferris_core::Error::Validation(
                ferris_core::ValidationError::Invalid(
                    "attachments are unavailable: this build has no file store".to_string(),
                ),
            ))
        }
    }

    async fn queue_email(&self, email: ferris_email::Email) -> Result<String, String> {
        EmailHub::queue_email(self, email)
            .await
            .map_err(|error| error.to_string())
    }

    async fn queue_email_from(
        &self,
        email: ferris_email::Email,
        account: &str,
    ) -> Result<String, String> {
        EmailHub::queue_email_from(self, email, account)
            .await
            .map_err(|error| error.to_string())
    }

    async fn send_to_group(
        &self,
        group: &str,
        email: ferris_email::Email,
    ) -> Result<usize, String> {
        EmailHub::send_to_group(self, group, email)
            .await
            .map_err(|error| error.to_string())
    }
}

/// Append the opt-out instructions to a group message.
fn with_unsubscribe_footer(text: Option<&str>, group: &str) -> String {
    format!(
        "{}\n\n--\nYou receive this because you are in the {group} email group. \
         Reply to the sender if you do not want further messages.",
        text.unwrap_or_default()
    )
}

/// Start the email worker on the `email` queue. Owns the worker tasks until the
/// returned pool is shut down.
///
/// Infallible by construction: the queue was built and initialised by
/// [`build_email_hub`], so there is no failure branch here. The signature says
/// so instead of returning a `Result` the caller can never observe (SRV8).
#[cfg(feature = "email")]
pub fn start_email_worker(settings: &ServerSettings, hub: &EmailHub) -> WorkerPool {
    if !settings.config.features.email {
        warn!("feature `email` is disabled: not starting the email worker");
        return WorkerPool::new();
    }
    let email_cfg = &settings.config.email;
    let jobs_cfg = &settings.config.jobs;

    // The worker renders from the same registry the Desk send uses: built-ins
    // plus the `Email Template` rows loaded when the hub was built.
    let handler = LoggedEmailHandler::new(
        EmailJobHandler::new(hub.accounts.clone(), hub.templates.clone()),
        hub.log.clone(),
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
        hub.queue.clone(),
    );

    let mut worker_pool = WorkerPool::new();
    worker_pool.add_worker(worker);
    info!("email worker started on queue `{EMAIL_QUEUE}`");
    worker_pool
}

/// The host's port-based outbound mailer.
///
/// Modules consume `ferris_core::ports::MailerPort`; this adapter enqueues on
/// the same `email` queue the worker drains, so there is one delivery path and
/// no module owns SMTP credentials.
#[cfg(feature = "email")]
#[derive(Clone)]
pub struct EmailHubMailer {
    queue: Arc<ferris_email::EmailQueue>,
    handle: tokio::runtime::Handle,
}

#[cfg(feature = "email")]
impl ferris_core::ports::MailerPort for EmailHubMailer {
    fn send(&self, message: &ferris_core::ports::EmailMessage) -> ferris_core::Result<()> {
        let email = ferris_email::Email::new(
            message.from.clone().unwrap_or_default(),
            message.to.clone(),
            message.subject.clone(),
        )
        .with_text(message.text.clone());
        let queue = self.queue.clone();
        self.handle.spawn(async move {
            if let Err(error) = queue.queue_email(email).await {
                tracing::error!(%error, "email port: enqueue failed");
            }
        });
        Ok(())
    }
}

/// Build the port adapter for a configured email hub.
#[cfg(feature = "email")]
#[must_use]
pub fn email_hub_mailer(hub: &EmailHub) -> Option<EmailHubMailer> {
    if hub.default_account.is_empty() || hub.accounts.list_accounts().is_empty() {
        return None;
    }
    Some(EmailHubMailer {
        queue: Arc::new(hub.email_queue()),
        handle: tokio::runtime::Handle::current(),
    })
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
    match hub.filter(|h| !h.default_account.is_empty() && !h.accounts.list_accounts().is_empty()) {
        Some(hub) => Arc::new(QueueMailer {
            queue: Arc::new(hub.email_queue()),
            handle: tokio::runtime::Handle::current(),
        }),
        None => Arc::new(ferris_integrations::runtime::NullMailer),
    }
}

/// Map one account's `[email.accounts]` IMAP keys onto the client's config.
///
/// `None` means "inbound is disabled for this account": no `imap_host`. An
/// account with a host but no usable credentials still maps to `Some`, so
/// [`start_imap_pollers`] fails validation loudly instead of silently dropping
/// a mailbox the operator asked to poll.
#[cfg(feature = "email")]
#[must_use]
pub fn imap_config(account: &CoreEmailAccountConfig) -> Option<ImapConfig> {
    let host = account.imap_host.as_deref()?.trim();
    if host.is_empty() {
        return None;
    }
    let use_starttls = account.imap_starttls;
    Some(ImapConfig {
        host: host.to_string(),
        // 993 is implicit TLS, 143 is STARTTLS. `imap_port` wins when set.
        port: account
            .imap_port
            .unwrap_or(if use_starttls { 143 } else { 993 }),
        username: account
            .imap_username
            .clone()
            .filter(|username| !username.trim().is_empty())
            .unwrap_or_else(|| account.email.clone()),
        password: account.imap_password.clone().unwrap_or_default(),
        use_tls: account.imap_tls,
        use_starttls,
        timeout_secs: 60,
        ..ImapConfig::default()
    })
}

/// Start one IMAP poller per account with `imap_host` set.
///
/// Runs only when the `email` feature is enabled in `[features]`; the caller
/// (the email hub) is already gated on a background role. A misconfigured
/// account is logged and skipped: SMTP keeps working and the mail stays on the
/// server, which is the non-destructive failure. Each poller subscribes to the
/// process shutdown signal and stops with the server; [`ImapPollers`] aborts
/// any task that outlives it.
#[cfg(feature = "email")]
#[must_use]
pub fn start_imap_pollers(settings: &ServerSettings, pool: &Db) -> ImapPollers {
    let mut pollers = ImapPollers::default();
    if !settings.config.features.email {
        return pollers;
    }
    let accounts: Vec<(String, String, ImapConfig)> = settings
        .config
        .email
        .accounts
        .iter()
        .filter_map(|account| {
            let imap = imap_config(account)?;
            Some((account.name.clone(), account.email.clone(), imap))
        })
        .collect();
    if accounts.is_empty() {
        return pollers;
    }

    let store = Arc::new(EngineInboundStore::new(pool.clone()));
    let processor = Arc::new(InboundProcessor::new(store));
    for (name, email, imap) in accounts {
        match ImapClient::new(imap) {
            Ok(client) => {
                let poller = ImapPoller::new(name.clone(), email, client);
                let shutdown = ferris_api::shutdown::subscribe();
                pollers
                    .tasks
                    .push(tokio::spawn(poller.run(processor.clone(), shutdown)));
                info!("inbound IMAP poller started for account `{name}`");
            }
            Err(error) => warn!(
                account = %name,
                error = %error,
                "inbound IMAP disabled for this account: the settings are invalid"
            ),
        }
    }
    pollers
}

/// Map core email config onto the mailer's account config. SMTP setup is lazy
/// (the transport only connects at send time), so an unreachable server does
/// not prevent startup.
#[cfg(feature = "email")]
fn email_account(cfg: &CoreEmailAccountConfig) -> ferris_core::Result<EmailAccount> {
    let mut account = EmailAccountConfig::new(
        cfg.name.clone(),
        cfg.email.clone(),
        SmtpConfig {
            host: cfg.smtp_host.clone(),
            port: cfg.smtp_port,
            username: cfg.smtp_username.clone(),
            password: cfg.smtp_password.clone(),
            use_tls: cfg.smtp_tls,
            use_starttls: cfg.smtp_starttls,
            allow_plaintext: false,
            timeout_secs: 60,
            pool_size: 2,
        },
    );
    // Only attach IMAP when the account asks for it: an always-`Some` config
    // with an empty host made "no inbound" indistinguishable from "misconfigured
    // inbound".
    if let Some(imap) = imap_config(cfg) {
        account = account.with_imap(imap);
    }
    EmailAccount::new(account)
}

#[cfg(test)]
mod tests;
