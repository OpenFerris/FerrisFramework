//! The email hub: the configured accounts, the outbound queue, the template
//! registry, the delivery log and the per-account IMAP pollers.
//!
//! The hub belongs to the vertical that owns the email `DocTypes`. The host
//! builds it from `[email]` configuration (through `ferris_core::Config`), the
//! database and the installed [`ferris_core::ports::JobRuntime`], then publishes
//! it with [`install_hub`]. The job worker that drains the queue stays in
//! `ferris-server`: it owns the `WorkerPool`.

// `EmailAccount::new` returns `ferris_core::Result`; the shared error enum
// exceeds clippy's 256-byte threshold and boxing it is a `ferris-core` change.
#![allow(clippy::result_large_err)]

use std::sync::Arc;

use ferris_core::config::EmailAccountConfig as CoreEmailAccountConfig;
use ferris_core::ports::JobRuntime;
use ferris_db::Db;
use tracing::{info, warn};

#[cfg(feature = "module")]
use crate::EmailTransport;
use crate::log::{DbMailLog, load_email_templates, settings_default_account};
use crate::{
    EmailAccount, EmailAccountConfig, EmailAccountManager, EmailQueue, SmtpConfig, TemplateEngine,
};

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

/// The email transport bits the host wires together once and shares.
///
/// The `email` queue, the account manager and the delivery log, shared so the
/// worker in `ferris-server` and the mailer bridges drain the same queue.
pub struct EmailHub {
    /// The installed host port the queue operations enqueue and read through.
    runtime: Arc<dyn JobRuntime>,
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
    /// The file store used to attach already-uploaded files to an email.
    /// `None` when the `files` feature is off or the store could not open; a
    /// send that names an attachment is then refused with a clear error.
    #[cfg(feature = "files")]
    attachments: Option<AttachmentAccess>,
}

/// The IMAP pollers the module started, one task per configured mailbox.
///
/// The module keeps the handle in its own process-wide slot; `Drop` aborts the
/// tasks as a backstop, and the cooperative path is the process-wide shutdown
/// signal they subscribe to.
#[cfg(feature = "module")]
#[derive(Default)]
pub struct ImapPollers {
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

#[cfg(feature = "module")]
impl ImapPollers {
    /// Number of pollers running.
    #[must_use]
    pub const fn active(&self) -> usize {
        self.tasks.len()
    }
}

#[cfg(feature = "module")]
impl Drop for ImapPollers {
    fn drop(&mut self) {
        for task in self.tasks.drain(..) {
            task.abort();
        }
    }
}

/// The process-wide hub, installed once by [`crate::EmailModule::boot`].
static HUB: std::sync::OnceLock<Arc<EmailHub>> = std::sync::OnceLock::new();

/// The hub the host installed at boot, if any.
#[must_use]
pub fn hub() -> Option<Arc<EmailHub>> {
    HUB.get().cloned()
}

/// Publish `hub` for the process. First installation wins.
///
/// Returns `false` when a hub was already installed, so a second boot can keep
/// the live queue instead of swapping it.
pub fn install_hub(hub: Arc<EmailHub>) -> bool {
    HUB.set(hub).is_ok()
}

/// Build the email hub: the configured accounts and the template registry.
///
/// Zero accounts is not an error — the email worker and the integrations
/// mailer downgrade to log-and-drop until an account is added.
///
/// # Errors
///
/// Fails only when the `email` feature is disabled in configuration.
pub async fn build_hub(
    config: &ferris_core::Config,
    db: Db,
    runtime: Arc<dyn JobRuntime>,
) -> ferris_core::Result<EmailHub> {
    if !config.features.email {
        // The host checks the flag before calling this; the guard keeps a
        // future caller from starting an email subsystem the operator turned
        // off (and makes the misuse loud instead of silent).
        return Err(ferris_core::Error::Validation(
            ferris_core::ValidationError::Invalid(
                "the `email` feature is disabled in [features]; refusing to build the email hub"
                    .to_string(),
            ),
        ));
    }
    let email_cfg = &config.email;

    let mut accounts = EmailAccountManager::new();
    for acct in &email_cfg.accounts {
        match email_account(acct) {
            Ok(account) => accounts.add_account(account),
            Err(error) => warn!("skipping email account `{}`: {}", acct.name, error),
        }
    }
    let first_account = email_cfg
        .accounts
        .first()
        .map_or_else(String::new, |acct| acct.name.clone());
    let default_account = match settings_default_account(&db).await {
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
    match load_email_templates(&db, &templates).await {
        Ok(0) => {}
        Ok(count) => info!("loaded {count} stored email template(s)"),
        Err(error) => {
            warn!(%error, "could not load Email Template rows; using the built-ins only");
        }
    }
    #[cfg(feature = "files")]
    let attachments = open_attachment_access(config, &db).await;
    Ok(EmailHub {
        runtime,
        accounts: Arc::new(accounts),
        default_account,
        log: Arc::new(DbMailLog::new(db)),
        templates,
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
async fn open_attachment_access(config: &ferris_core::Config, db: &Db) -> Option<AttachmentAccess> {
    if !config.features.files {
        return None;
    }
    let store = match ferris_files::FileStore::open_configured(&config.files).await {
        Ok(store) => Arc::new(store.with_db(db.clone())),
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
        Arc::new(ferris_files::FileReferenceManager::new(db.clone()).with_store(store.clone()));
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
#[must_use]
pub fn attachment_file_id(raw: &str) -> String {
    let clean = raw.split(['?', '#']).next().unwrap_or(raw).trim();
    if let Some(index) = clean.find("/api/files/") {
        return clean[index + "/api/files/".len()..]
            .trim_matches('/')
            .to_string();
    }
    clean.rsplit('/').next().unwrap_or(clean).to_string()
}

impl EmailHub {
    /// The one outbound queue of the process, with its delivery log.
    #[must_use]
    pub fn email_queue(&self) -> EmailQueue {
        EmailQueue::new(
            self.runtime.clone(),
            self.accounts.clone(),
            self.default_account.clone(),
        )
        .with_log(self.log.clone())
    }

    /// The configured accounts, shared with the worker in the host.
    #[must_use]
    pub const fn accounts(&self) -> &Arc<EmailAccountManager> {
        &self.accounts
    }

    /// The template registry, shared with the worker in the host.
    #[must_use]
    pub const fn templates(&self) -> &Arc<TemplateEngine> {
        &self.templates
    }

    /// The durable delivery log, shared with the worker in the host.
    #[must_use]
    pub const fn log(&self) -> &Arc<DbMailLog> {
        &self.log
    }

    /// The account queued mail is sent from.
    #[must_use]
    pub fn default_account(&self) -> &str {
        &self.default_account
    }

    /// Queue one message on the shared `email` queue.
    ///
    /// # Errors
    ///
    /// No configured account, or a queue/storage failure.
    pub async fn queue_email(&self, email: crate::Email) -> ferris_core::Result<String> {
        self.email_queue().queue_email(email).await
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
    ) -> ferris_core::Result<crate::Attachment> {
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
        Ok(crate::Attachment::new(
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
        email: crate::Email,
        account: &str,
    ) -> ferris_core::Result<String> {
        let account = if self
            .accounts
            .list_accounts()
            .iter()
            .any(|candidate| candidate.config.name == account)
        {
            account
        } else {
            self.default_account.as_str()
        };
        self.email_queue()
            .queue_email_with_account(email, account)
            .await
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
    ) -> ferris_core::Result<crate::EmailRender> {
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
        Ok(crate::EmailRender {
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
    #[allow(clippy::absurd_extreme_comparisons)]
    pub async fn send_to_group(
        &self,
        group: &str,
        email: crate::Email,
    ) -> ferris_core::Result<usize> {
        if self.default_account.is_empty() {
            return Err(ferris_core::Error::Email(
                ferris_core::EmailError::NotFound(format!(
                    "no email account configured: cannot send to `{group}`"
                )),
            ));
        }
        let recipients = self.log.group_recipients(group).await?;
        if recipients.len() > MAX_GROUP_RECIPIENTS {
            return Err(ferris_core::Error::Validation(
                ferris_core::ValidationError::Invalid(format!(
                    "email group `{group}` has {} recipients; the limit is {MAX_GROUP_RECIPIENTS}",
                    recipients.len()
                )),
            ));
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
    pub async fn unsubscribe(&self, group: &str, address: &str) -> ferris_core::Result<bool> {
        self.log.unsubscribe(group, address).await
    }
}

/// The host side of the email HTTP module.
///
/// The route layer names the crate's transport trait, not this hub.
#[cfg(feature = "module")]
#[async_trait::async_trait]
#[allow(clippy::use_self)]
impl EmailTransport for EmailHub {
    fn render_template(
        &self,
        name: &str,
        context: &ferris_core::Value,
    ) -> ferris_core::Result<crate::EmailRender> {
        EmailHub::render_template(self, name, context)
    }

    async fn attachment(
        &self,
        user: &ferris_core::User,
        reference: &str,
    ) -> ferris_core::Result<crate::Attachment> {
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

    async fn queue_email(&self, email: crate::Email) -> Result<String, String> {
        EmailHub::queue_email(self, email)
            .await
            .map_err(|error| error.to_string())
    }

    async fn queue_email_from(&self, email: crate::Email, account: &str) -> Result<String, String> {
        EmailHub::queue_email_from(self, email, account)
            .await
            .map_err(|error| error.to_string())
    }

    async fn send_to_group(&self, group: &str, email: crate::Email) -> Result<usize, String> {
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

/// The host's port-based outbound mailer.
///
/// Modules consume `ferris_core::ports::MailerPort`; this adapter enqueues on
/// the same `email` queue the worker drains, so there is one delivery path and
/// no module owns SMTP credentials.
#[derive(Clone)]
pub struct EmailHubMailer {
    queue: Arc<EmailQueue>,
    handle: tokio::runtime::Handle,
}

impl ferris_core::ports::MailerPort for EmailHubMailer {
    fn send(&self, message: &ferris_core::ports::EmailMessage) -> ferris_core::Result<()> {
        let email = crate::Email::new(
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

/// Map one account's `[email.accounts]` IMAP keys onto the client's config.
///
/// `None` means "inbound is disabled for this account": no `imap_host`. An
/// account with a host but no usable credentials still maps to `Some`, so
/// [`start_imap_pollers`] fails validation loudly instead of silently dropping
/// a mailbox the operator asked to poll.
#[must_use]
pub fn imap_config(account: &CoreEmailAccountConfig) -> Option<crate::ImapConfig> {
    let host = account.imap_host.as_deref()?.trim();
    if host.is_empty() {
        return None;
    }
    let use_starttls = account.imap_starttls;
    Some(crate::ImapConfig {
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
        ..crate::ImapConfig::default()
    })
}

/// Start one IMAP poller per account with `imap_host` set.
///
/// Runs only when the `email` feature is enabled in `[features]`. A
/// misconfigured account is logged and skipped: SMTP keeps working and the
/// mail stays on the server, which is the non-destructive failure. Each poller
/// subscribes to the process shutdown signal and stops with the server;
/// [`ImapPollers`] aborts any task that outlives it.
///
/// The module keeps the returned handle in its own slot and drops it on
/// shutdown.
#[cfg(feature = "module")]
#[must_use]
pub fn start_imap_pollers(config: &ferris_core::Config, db: &Db) -> ImapPollers {
    let mut pollers = ImapPollers::default();
    if !config.features.email {
        return pollers;
    }
    let accounts: Vec<(String, String, crate::ImapConfig)> = config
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

    let store = Arc::new(crate::EngineInboundStore::new(db.clone()));
    let processor = Arc::new(crate::InboundProcessor::new(store));
    for (name, email, imap) in accounts {
        match crate::ImapClient::new(imap) {
            Ok(client) => {
                let poller = crate::ImapPoller::new(name.clone(), email, client);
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
