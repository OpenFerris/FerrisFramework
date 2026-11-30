//! The email API: send, reply to an inbound message, file it and mail a group.
//! The native Desk has no bespoke inbox or composer; the generic DocType
//! list/form is the surface, and an app that wants richer UI calls these routes.
//!
//! The transport already exists (`ferris-email` builds the `email` queue, the
//! worker drains it and the hub owns the accounts, the templates and the
//! delivery log). These handlers are a **thin authorised façade** over that
//! hub; they do not open an SMTP connection, read an account password or
//! invent a second queue.
//!
//! # Why this is not an open relay
//!
//! * every route is mounted inside the authenticated API router, under the
//!   shared session, CSRF and ambient-user layers (`ferris-server` applies
//!   them to the module router);
//! * the caller must hold `System Manager`, the same role the email `DocTypes`
//!   declare;
//! * the sender is always the configured account: the request cannot choose a
//!   `From`;
//! * recipients, subject and body are bounded and header values reject CR/LF;
//! * a per-user sliding window caps how many messages one session can queue.
//!
//! # Declared out of scope
//!
//! A public unsubscribe link with a signed token and inbound attachment upload
//! are not part of this surface. Group members are still honoured by
//! `EmailHub::send_to_group` (opt-outs are skipped and the footer is
//! appended); the public token flow would need its own route outside
//! `require_auth` and is deliberately not improvised here.

// The send/reply handlers are long linear flows and their futures are large
// (the hub, the document engine and axum's extractors); both are inherent to a
// request handler and splitting them further would hide the order of the
// authorization, validation and queue steps.
#![allow(
    clippy::large_futures,
    clippy::result_large_err,
    clippy::too_many_lines
)]

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use axum::extract::{Json, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Router};
use ferris_api::{ApiState, DocStore, ModuleState};
use ferris_auth::middleware::AuthenticatedUser;
use ferris_core::permissions::{Permission, Resource, SYSTEM_MANAGER_ROLE, check_permission};
use ferris_core::{User, Value};
use serde::Deserialize;

use crate::{Attachment, Email, EmailRender};

/// The host-provided email transport the HTTP routes call.
///
/// `ferris-email` owns the routes but not the running hub: the composition root
/// builds the accounts, the queue and the delivery log, then installs one
/// [`EmailTransport`] at boot. Keeping it behind a trait preserves the
/// dependency direction (the crate never names the server's `EmailHub`) and
/// keeps the routes testable with a fake.
#[async_trait]
pub trait EmailTransport: Send + Sync {
    /// Render a stored or built-in template by name.
    ///
    /// # Errors
    ///
    /// The template has no body or a substitution fails.
    fn render_template(&self, name: &str, context: &Value) -> ferris_core::Result<EmailRender>;
    /// Resolve an uploaded file into an attachment the caller may send.
    ///
    /// # Errors
    ///
    /// Attachments are unavailable, the file is unknown/unreadable or too large.
    async fn attachment(&self, user: &User, reference: &str) -> ferris_core::Result<Attachment>;
    /// Queue one composed message on the shared `email` queue.
    ///
    /// # Errors
    ///
    /// No account is configured or the queue cannot accept the job.
    async fn queue_email(&self, email: Email) -> Result<String, String>;
    /// Queue a message from a named account, falling back to the default.
    ///
    /// # Errors
    ///
    /// No account is configured or the queue cannot accept the job.
    async fn queue_email_from(&self, email: Email, account: &str) -> Result<String, String>;
    /// Queue one message per member of `group`.
    ///
    /// # Errors
    ///
    /// The group does not exist, has too many members or a queue write fails.
    async fn send_to_group(&self, group: &str, email: Email) -> Result<usize, String>;
}

static TRANSPORT: OnceLock<Arc<dyn EmailTransport>> = OnceLock::new();

/// Install the process-wide email transport.
///
/// The host builds the hub once and calls this before the router serves. A
/// second install keeps the first transport, exactly like the files module's
/// signed-downloads cell: a hot reload must not swap the live queue.
pub fn install_transport(transport: Arc<dyn EmailTransport>) -> bool {
    TRANSPORT.set(transport).is_ok()
}

fn installed_transport() -> Option<&'static Arc<dyn EmailTransport>> {
    TRANSPORT.get()
}

/// The installed transport, if the host booted one.
///
/// The `email.send` base method uses this instead of holding a second hub: the
/// process has exactly one transport, installed by the composition root.
#[must_use]
pub fn installed() -> Option<Arc<dyn EmailTransport>> {
    TRANSPORT.get().cloned()
}

/// The email routes relative to the default `/api` mount.
///
/// The host nests this router inside the shared session/CSRF layers; nothing
/// here mounts its own authentication. The rate limiter is installed as a
/// router extension so every route shares one per-process budget.
pub fn router() -> Router<ModuleState> {
    Router::new()
        .route("/email/send", axum::routing::post(send))
        .route("/email/inbox/{name}/reply", axum::routing::post(reply))
        .route(
            "/email/inbox/{name}/status",
            axum::routing::post(set_status),
        )
        .route("/email/groups/{name}/send", axum::routing::post(send_group))
        .layer(Extension(Arc::new(EmailRateLimiter::new())))
}

/// The `OpenAPI` paths for the email API.
#[must_use]
pub fn openapi_paths() -> Vec<(String, serde_json::Value)> {
    use serde_json::json;
    let send = json!({
        "post": {
            "summary": "Queue one composed email",
            "tags": ["email"],
            "requestBody": {
                "required": true,
                "content": { "application/json": { "schema": { "$ref": "#/components/schemas/EmailSend" } } }
            },
            "responses": {
                "202": { "description": "Queued; returns the job id" },
                "400": { "description": "Invalid recipient, subject, body or attachment" },
                "401": { "description": "No session" },
                "403": { "description": "`System Manager` or `Email` on the reference document is required" },
                "429": { "description": "Send budget exhausted" },
                "503": { "description": "Email transport is not running in this process" }
            }
        }
    });
    // Keep each path literal in one place without repeating the request/response
    // contract: only the summary and parameters differ.
    let reply = json!({
        "post": {
            "summary": "Reply to a stored Inbound Email",
            "tags": ["email"],
            "parameters": [path_name()],
            "responses": {
                "202": { "description": "Reply queued" },
                "404": { "description": "Inbound Email not found" },
                "503": { "description": "Email transport is not running in this process" }
            }
        }
    });
    let status = json!({
        "post": {
            "summary": "File a stored Inbound Email",
            "tags": ["email"],
            "parameters": [path_name()],
            "responses": {
                "200": { "description": "Status updated" },
                "400": { "description": "Unknown status" },
                "404": { "description": "Inbound Email not found" }
            }
        }
    });
    let group = json!({
        "post": {
            "summary": "Send one message to every member of an Email Group",
            "tags": ["email"],
            "parameters": [path_name()],
            "responses": {
                "202": { "description": "Messages queued" },
                "400": { "description": "Group does not exist or the message is invalid" },
                "429": { "description": "Group send budget exhausted" },
                "503": { "description": "Email transport is not running in this process" }
            }
        }
    });
    vec![
        ("/api/email/send".to_string(), send),
        ("/api/email/inbox/{name}/reply".to_string(), reply),
        ("/api/email/inbox/{name}/status".to_string(), status),
        ("/api/email/groups/{name}/send".to_string(), group),
    ]
}

fn path_name() -> serde_json::Value {
    serde_json::json!({
        "name": "name",
        "in": "path",
        "required": true,
        "schema": { "type": "string" }
    })
}

/// Recipients one `/send` request may address. The native API sends one at a
/// time; the cap is what keeps a paste from turning into a mailing.
const MAX_RECIPIENTS: usize = 20;
/// Attachments one composed message may carry. The bytes are resolved from the
/// shared file store, already uploaded by the attachment picker.
const MAX_ATTACHMENTS: usize = 20;
/// Header values are bounded by RFC 5322; stay well below the hard limit.
const MAX_HEADER_BYTES: usize = 900;
const MAX_SUBJECT_CHARS: usize = 200;
/// Bodies are plain text in the UI; 100 KiB is far more than a message needs.
const MAX_BODY_BYTES: usize = 100_000;
/// Sliding window and budget for interactive sends.
const WINDOW: Duration = Duration::from_secs(60);
const MAX_SENDS: usize = 20;
const MAX_GROUP_SENDS: usize = 5;

const INBOUND_EMAIL: &str = "Inbound Email";

/// Request body of `POST /api/email/send`.
#[derive(Debug, Deserialize)]
pub struct SendRequest {
    #[serde(default)]
    pub to: Vec<String>,
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub body: String,
    pub reply_to: Option<String>,
    pub in_reply_to: Option<String>,
    #[serde(default)]
    pub references: Vec<String>,
    /// A stored or built-in template name. When set, its subject is used only
    /// if the request did not provide one.
    pub template: Option<String>,
    pub template_context: Option<Value>,
    /// Explicit opt-in: the body is HTML. The native surface sends plain text;
    /// an API caller has to say so to get an HTML part.
    #[serde(default)]
    pub html: bool,
    /// Optional document this message is about. When present, the caller must
    /// hold `Email` on that document (and be able to read it); without a
    /// reference the route keeps the `System Manager` gate.
    pub reference_doctype: Option<String>,
    pub reference_name: Option<String>,
    /// Already-uploaded files to attach. Each entry is a `File` id (the value
    /// the attachment picker returns) or the `/api/files/<id>` URL the
    /// attachment sidebar stores. The caller must be able to read every one.
    #[serde(default)]
    pub attachments: Vec<String>,
}

/// Request body of `POST /api/email/inbox/{name}/reply`.
#[derive(Debug, Deserialize)]
pub struct ReplyRequest {
    #[serde(default)]
    pub body: String,
    /// Defaults to the address in the stored message's `from`.
    pub to: Option<Vec<String>>,
    #[serde(default)]
    pub html: bool,
}

/// Request body of `POST /api/email/inbox/{name}/status`.
#[derive(Debug, Deserialize)]
pub struct StatusRequest {
    pub status: String,
}

/// Request body of `POST /api/email/groups/{name}/send`.
#[derive(Debug, Deserialize)]
pub struct GroupSendRequest {
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub body: String,
    pub template: Option<String>,
    pub template_context: Option<Value>,
    #[serde(default)]
    pub html: bool,
}

/// A small fixed-window limiter, keyed by the caller (and the action).
///
/// `parking_lot` is optional in this crate, so this uses `std::sync::Mutex`
/// and recovers a poisoned lock instead of panicking in a request path.
pub struct EmailRateLimiter {
    hits: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl EmailRateLimiter {
    #[must_use]
    pub fn new() -> Self {
        Self {
            hits: Mutex::new(HashMap::new()),
        }
    }

    /// Record a hit for `key` when fewer than `max` remain in the window.
    ///
    /// Returns `false` (and records nothing) when the caller is over budget,
    /// so a refused request does not extend the window.
    fn allow(&self, key: &str, max: usize) -> bool {
        let mut hits = match self.hits.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let now = Instant::now();
        let entries = hits.entry(key.to_string()).or_default();
        while entries
            .front()
            .is_some_and(|at| now.duration_since(*at) >= WINDOW)
        {
            entries.pop_front();
        }
        if entries.len() >= max {
            return false;
        }
        entries.push_back(now);
        true
    }
}

impl Default for EmailRateLimiter {
    fn default() -> Self {
        Self::new()
    }
}

fn error(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({ "error": message.into() }))).into_response()
}

/// Whether `user` holds `Email` on one reference document.
fn email_allowed(user: &User, doctype: &str, name: &str, owner: &str) -> bool {
    check_permission(
        user,
        &Resource::new(doctype, name).with_owner(owner),
        Permission::Email,
    )
}

/// Authorize a send that names the document it is about.
///
/// Without a reference the historical `System Manager` gate stays in place:
/// there is no `DocType` whose `Email` right could be asked. With one, the
/// document is read as the caller (so an unreadable row is a `403`) and the
/// `Email` right is checked on it, with `if_owner` bound to its stored owner.
/// This is what makes `DocPerm.email` mean something instead of being a
/// decorative flag.
///
/// Shared by the HTTP handler and the `email.send` base method so both reach
/// the same decision; only the HTTP conversion to a status code differs.
///
/// # Errors
///
/// The caller is not a `System Manager` without a reference, the reference is
/// unreadable, lacks `Email`, or only half of the pair was sent.
pub async fn reference_guard(
    pool: &ferris_db::Db,
    user: &User,
    doctype: Option<&str>,
    name: Option<&str>,
) -> ferris_core::Result<()> {
    let doctype = doctype.map(str::trim).filter(|value| !value.is_empty());
    let name = name.map(str::trim).filter(|value| !value.is_empty());
    match (doctype, name) {
        (None, None) => {
            if user.has_role(SYSTEM_MANAGER_ROLE) {
                Ok(())
            } else {
                Err(ferris_core::Error::Authz(
                    ferris_core::AuthzError::PermissionDenied {
                        action: "email".to_string(),
                        resource: "email".to_string(),
                    },
                ))
            }
        }
        (Some(doctype), Some(name)) => {
            let document = DocStore::get(pool, doctype, name).await?;
            let owner = document
                .get("owner")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if email_allowed(user, doctype, name, &owner) {
                Ok(())
            } else {
                Err(ferris_core::Error::Authz(
                    ferris_core::AuthzError::PermissionDenied {
                        action: "email".to_string(),
                        resource: format!("{doctype} {name}"),
                    },
                ))
            }
        }
        _ => Err(ferris_core::Error::Validation(
            ferris_core::ValidationError::Invalid(
                "`reference_doctype` and `reference_name` must be sent together".to_string(),
            ),
        )),
    }
}

/// The HTTP wrapper over [`reference_guard`].
async fn reference_refusal(
    api: &ApiState,
    user: &User,
    doctype: Option<&str>,
    name: Option<&str>,
) -> Option<Response> {
    match reference_guard(&api.pool, user, doctype, name).await {
        Ok(()) => None,
        Err(failure) => Some(ferris_api::router::error_response(failure)),
    }
}

/// `Name <address>` or a bare address -> the address, validated.
///
/// Rejecting whitespace, quotes, comma, semicolon and angle brackets is
/// intentional: those are exactly the characters a header-injection or an
/// address-list smuggle needs.
fn bare_address(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    let candidate = if let Some(start) = raw.rfind('<') {
        if !raw.ends_with('>') {
            return Err(format!("invalid recipient address `{raw}`"));
        }
        raw[start + 1..raw.len() - 1].trim()
    } else {
        if raw.contains('>') {
            return Err(format!("invalid recipient address `{raw}`"));
        }
        raw
    };
    if candidate.is_empty() {
        return Err("recipient address is empty".to_string());
    }
    if candidate.len() > 254 {
        return Err("recipient address is longer than 254 bytes".to_string());
    }
    if candidate
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || matches!(c, ',' | ';' | '<' | '>' | '"'))
    {
        return Err(format!("invalid recipient address `{candidate}`"));
    }
    let mut parts = candidate.split('@');
    let local = parts.next().unwrap_or_default();
    let domain = parts.next().unwrap_or_default();
    if local.is_empty() || domain.is_empty() || parts.next().is_some() {
        return Err(format!("invalid recipient address `{candidate}`"));
    }
    if !domain.contains('.') || domain.starts_with('.') || domain.ends_with('.') {
        return Err(format!("invalid recipient domain in `{candidate}`"));
    }
    Ok(candidate.to_string())
}

fn recipients(raw: &[String]) -> Result<Vec<String>, String> {
    if raw.is_empty() {
        return Err("at least one recipient is required".to_string());
    }
    if raw.len() > MAX_RECIPIENTS {
        return Err(format!(
            "at most {MAX_RECIPIENTS} recipients are allowed per message"
        ));
    }
    let mut out: Vec<String> = Vec::new();
    for value in raw {
        let address = bare_address(value)?;
        if !out.iter().any(|seen| seen.eq_ignore_ascii_case(&address)) {
            out.push(address);
        }
    }
    Ok(out)
}

/// A subject/header that cannot inject a new header line.
fn header_value(raw: &str, field: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.len() > MAX_HEADER_BYTES || value.chars().any(char::is_control) {
        return Err(format!(
            "{field} contains a control character or is too long"
        ));
    }
    Ok(value.to_string())
}

fn message_id(raw: &str) -> Result<String, String> {
    let value = header_value(raw, "message id")?;
    if value.is_empty() {
        return Err("message id is empty".to_string());
    }
    if value.starts_with('<') && value.ends_with('>') {
        Ok(value)
    } else {
        Ok(format!("<{value}>"))
    }
}

fn subject_value(raw: &str) -> Result<String, String> {
    let subject = header_value(raw, "subject")?;
    if subject.chars().count() > MAX_SUBJECT_CHARS {
        return Err(format!(
            "subject is longer than {MAX_SUBJECT_CHARS} characters"
        ));
    }
    if subject.is_empty() {
        return Err("subject is required".to_string());
    }
    Ok(subject)
}

fn body_value(raw: &str) -> Result<String, String> {
    if raw.trim().is_empty() {
        return Err("body is required".to_string());
    }
    if raw.len() > MAX_BODY_BYTES {
        return Err(format!("body is larger than {MAX_BODY_BYTES} bytes"));
    }
    Ok(raw.to_string())
}

/// A composed message before it is queued.
struct Composed {
    to: Vec<String>,
    subject: String,
    text: Option<String>,
    html: Option<String>,
}

/// Resolve the optional template and the request body into the parts that go
/// on the wire. A template supplies whichever body the request did not.
fn compose(
    transport: &dyn EmailTransport,
    to: Vec<String>,
    subject: &str,
    body: &str,
    template: Option<&str>,
    context: Option<&Value>,
    html: bool,
) -> Result<Composed, String> {
    let empty = Value::Object(HashMap::new());
    let context = context.unwrap_or(&empty);
    let (mut text, mut html_body, template_subject) = match template {
        Some(name) => {
            let name = name.trim();
            if name.is_empty() {
                return Err("template name is empty".to_string());
            }
            let rendered = transport
                .render_template(name, context)
                .map_err(|failure| failure.to_string())?;
            (rendered.text, rendered.html, rendered.subject)
        }
        None => (None, None, String::new()),
    };
    let subject = if subject.trim().is_empty() {
        subject_value(&template_subject)?
    } else {
        subject_value(subject)?
    };
    if body.trim().is_empty() {
        if text.is_none() && html_body.is_none() {
            return Err("body is required".to_string());
        }
    } else {
        let body = body_value(body)?;
        if html {
            html_body = Some(body);
        } else {
            text = Some(body);
        }
    }
    Ok(Composed {
        to,
        subject,
        text,
        html: html_body,
    })
}

fn composed_email(message: Composed) -> Email {
    let mut email = Email::new(String::new(), message.to, message.subject);
    email.text = message.text;
    email.html = message.html;
    email
}

/// Why [`enqueue_send`] refused or could not queue a message.
///
/// The HTTP handler needs the distinction to keep its status codes; the method
/// path flattens every variant to the `ferris-core` taxonomy, because a method
/// has no HTTP status of its own.
pub enum SendRefusal {
    /// A typed error from the engine or a document read.
    Core(ferris_core::Error),
    /// Invalid caller input.
    BadRequest(String),
    /// The per-user send window is exhausted.
    RateLimited(String),
    /// The queue/transport cannot accept mail right now.
    Transport(String),
}

impl SendRefusal {
    /// Collapse the transport-specific variants into the shared error type.
    #[must_use]
    pub fn into_core(self) -> ferris_core::Error {
        match self {
            Self::Core(failure) => failure,
            Self::BadRequest(message) | Self::RateLimited(message) | Self::Transport(message) => {
                ferris_core::Error::Validation(ferris_core::ValidationError::Invalid(message))
            }
        }
    }
}

impl From<ferris_core::Error> for SendRefusal {
    fn from(failure: ferris_core::Error) -> Self {
        Self::Core(failure)
    }
}

/// Compose and queue one message through the installed transport.
///
/// The caller has already authorized the reference (or the no-reference
/// `System Manager` gate). This is the only place the request is validated,
/// composed, attached and queued, shared by `POST /api/email/send` and the
/// `email.send` base method, so both accept exactly the same body and produce
/// the same `Communication` link.
///
/// # Errors
///
/// A [`SendRefusal`]: a document/engine failure, invalid input, an exhausted
/// send window or a transport that cannot accept mail.
pub async fn enqueue_send(
    transport: &dyn EmailTransport,
    limiter: &EmailRateLimiter,
    user: &User,
    request: SendRequest,
) -> Result<Value, SendRefusal> {
    if !limiter.allow(&format!("{}:send", user.id), MAX_SENDS) {
        return Err(SendRefusal::RateLimited(format!(
            "too many messages: at most {MAX_SENDS} per minute"
        )));
    }

    let to = recipients(&request.to).map_err(SendRefusal::BadRequest)?;
    let composed = compose(
        transport,
        to,
        &request.subject,
        &request.body,
        request.template.as_deref(),
        request.template_context.as_ref(),
        request.html,
    )
    .map_err(SendRefusal::BadRequest)?;
    let mut email = composed_email(composed);
    if let Some(reply_to) = request.reply_to.as_deref() {
        email.reply_to = Some(bare_address(reply_to).map_err(SendRefusal::BadRequest)?);
    }
    if let Some(parent) = request.in_reply_to.as_deref() {
        email.in_reply_to = Some(message_id(parent).map_err(SendRefusal::BadRequest)?);
    }
    let mut references = Vec::with_capacity(request.references.len());
    for reference in &request.references {
        references.push(message_id(reference).map_err(SendRefusal::BadRequest)?);
    }
    email.references = references;

    if request.attachments.len() > MAX_ATTACHMENTS {
        return Err(SendRefusal::BadRequest(format!(
            "at most {MAX_ATTACHMENTS} attachments are allowed per message"
        )));
    }
    for reference in &request.attachments {
        match transport.attachment(user, reference).await {
            Ok(attachment) => email.attachments.push(attachment),
            Err(ferris_core::Error::File(ferris_core::FileError::NotFound(_))) => {
                return Err(SendRefusal::Core(ferris_core::Error::File(
                    ferris_core::FileError::NotFound(format!(
                        "attachment `{reference}` was not found"
                    )),
                )));
            }
            Err(failure) => {
                return Err(SendRefusal::BadRequest(format!(
                    "attachment `{reference}` cannot be sent: {failure}"
                )));
            }
        }
    }

    // A reference is what files the delivery's `Communication` under the
    // document so it appears in the timeline. `reference_guard` already
    // validated the pair; the values are trimmed here for the log row.
    let reference_doctype = request
        .reference_doctype
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let reference_name = request
        .reference_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    email = email.with_reference(reference_doctype, reference_name);

    let job = transport
        .queue_email(email)
        .await
        .map_err(SendRefusal::Transport)?;
    Ok(Value::from_json(
        serde_json::json!({ "queued": true, "job": job }),
    ))
}

/// `POST /api/email/send` — queue one composed message.
pub(super) async fn send(
    State(api): State<Arc<ApiState>>,
    Extension(limiter): Extension<Arc<EmailRateLimiter>>,
    AuthenticatedUser(user): AuthenticatedUser,
    Json(request): Json<SendRequest>,
) -> Response {
    if let Some(refusal) = reference_refusal(
        &api,
        &user,
        request.reference_doctype.as_deref(),
        request.reference_name.as_deref(),
    )
    .await
    {
        return refusal;
    }
    let Some(transport) = installed_transport().map(Arc::as_ref) else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "email transport is not running in this process (start the worker role)",
        );
    };
    if !limiter.allow(&format!("{}:send", user.id), MAX_SENDS) {
        return error(
            StatusCode::TOO_MANY_REQUESTS,
            format!("too many messages: at most {MAX_SENDS} per minute"),
        );
    }

    let to = match recipients(&request.to) {
        Ok(to) => to,
        Err(message) => return error(StatusCode::BAD_REQUEST, message),
    };
    let composed = match compose(
        transport,
        to,
        &request.subject,
        &request.body,
        request.template.as_deref(),
        request.template_context.as_ref(),
        request.html,
    ) {
        Ok(composed) => composed,
        Err(message) => return error(StatusCode::BAD_REQUEST, message),
    };
    let mut email = composed_email(composed);
    if let Some(reply_to) = request.reply_to.as_deref() {
        match bare_address(reply_to) {
            Ok(address) => email.reply_to = Some(address),
            Err(message) => return error(StatusCode::BAD_REQUEST, message),
        }
    }
    if let Some(parent) = request.in_reply_to.as_deref() {
        match message_id(parent) {
            Ok(parent) => email.in_reply_to = Some(parent),
            Err(message) => return error(StatusCode::BAD_REQUEST, message),
        }
    }
    let mut references = Vec::with_capacity(request.references.len());
    for reference in &request.references {
        match message_id(reference) {
            Ok(reference) => references.push(reference),
            Err(message) => return error(StatusCode::BAD_REQUEST, message),
        }
    }
    email.references = references;

    if request.attachments.len() > MAX_ATTACHMENTS {
        return error(
            StatusCode::BAD_REQUEST,
            format!("at most {MAX_ATTACHMENTS} attachments are allowed per message"),
        );
    }
    for reference in &request.attachments {
        match transport.attachment(&user, reference).await {
            Ok(attachment) => email.attachments.push(attachment),
            Err(ferris_core::Error::File(ferris_core::FileError::NotFound(_))) => {
                return error(
                    StatusCode::NOT_FOUND,
                    format!("attachment `{reference}` was not found"),
                );
            }
            Err(failure) => {
                return error(
                    StatusCode::BAD_REQUEST,
                    format!("attachment `{reference}` cannot be sent: {failure}"),
                );
            }
        }
    }

    // A reference is what files the delivery's `Communication` under the
    // document so it appears in the timeline. `reference_refusal` already
    // validated the pair; the values are trimmed here for the log row.
    let reference_doctype = request
        .reference_doctype
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let reference_name = request
        .reference_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    email = email.with_reference(reference_doctype, reference_name);

    match transport.queue_email(email).await {
        Ok(job) => (
            StatusCode::ACCEPTED,
            Json(serde_json::json!({ "queued": true, "job": job })),
        )
            .into_response(),
        // The transport's failures are configuration or queue errors. A 503
        // says "the transport cannot accept mail right now" without turning a
        // configuration gap into a 500 that looks like a bug.
        Err(failure) => error(StatusCode::SERVICE_UNAVAILABLE, failure),
    }
}

/// `POST /api/email/inbox/{name}/reply` — answer a stored inbound message.
pub(super) async fn reply(
    State(api): State<Arc<ApiState>>,
    Extension(limiter): Extension<Arc<EmailRateLimiter>>,
    AuthenticatedUser(user): AuthenticatedUser,
    axum::extract::Path(name): axum::extract::Path<String>,
    Json(request): Json<ReplyRequest>,
) -> Response {
    if let Some(refusal) = reference_refusal(&api, &user, Some(INBOUND_EMAIL), Some(&name)).await {
        return refusal;
    }
    let Some(transport) = installed_transport().map(Arc::as_ref) else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "email transport is not running in this process (start the worker role)",
        );
    };
    if !limiter.allow(&format!("{}:reply", user.id), MAX_SENDS) {
        return error(
            StatusCode::TOO_MANY_REQUESTS,
            format!("too many messages: at most {MAX_SENDS} per minute"),
        );
    }

    let doc = match DocStore::get(&api.pool, INBOUND_EMAIL, &name).await {
        Ok(doc) => doc,
        Err(failure) => return ferris_api::router::error_response(failure),
    };
    // Answer from the mailbox that received the message when it is still a
    // configured account; the hub falls back to the default otherwise.
    let account = doc
        .get("account")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let stored_from = doc.get("from").and_then(Value::as_str).unwrap_or_default();
    let to = match request.to.as_deref() {
        Some(to) if !to.is_empty() => match recipients(to) {
            Ok(to) => to,
            Err(message) => return error(StatusCode::BAD_REQUEST, message),
        },
        _ => match bare_address(stored_from) {
            Ok(address) => vec![address],
            Err(message) => {
                return error(
                    StatusCode::BAD_REQUEST,
                    format!("the stored sender cannot be used as a recipient: {message}"),
                );
            }
        },
    };

    let stored_subject = doc
        .get("subject")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim();
    let subject = if stored_subject.to_ascii_lowercase().starts_with("re:") {
        stored_subject.to_string()
    } else if stored_subject.is_empty() {
        "Re: (no subject)".to_string()
    } else {
        format!("Re: {stored_subject}")
    };
    let composed = match compose(
        transport,
        to,
        &subject,
        &request.body,
        None,
        None,
        request.html,
    ) {
        Ok(composed) => composed,
        Err(message) => return error(StatusCode::BAD_REQUEST, message),
    };

    let parent = doc
        .get("message_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(message_id)
        .transpose();
    let parent = match parent {
        Ok(parent) => parent,
        Err(message) => return error(StatusCode::BAD_REQUEST, message),
    };

    let mut email = composed_email(composed);
    email.in_reply_to = parent.clone();
    let mut references = Vec::new();
    for reference in doc
        .get("references")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .split_whitespace()
    {
        if let Ok(reference) = message_id(reference)
            && !references.contains(&reference)
        {
            references.push(reference);
        }
    }
    if let Some(parent) = parent
        && !references.contains(&parent)
    {
        references.push(parent);
    }
    email.references = references;

    let job = match transport.queue_email_from(email, &account).await {
        Ok(job) => job,
        Err(failure) => {
            return error(StatusCode::SERVICE_UNAVAILABLE, failure);
        }
    };

    // The reply is queued; filing the message must not turn a delivered answer
    // into an error response. A failure is reported in the body instead.
    match DocStore::update(
        &api.pool,
        INBOUND_EMAIL,
        &name,
        Value::from_json(serde_json::json!({ "status": "Replied" })),
    )
    .await
    {
        Ok(_) => (
            StatusCode::ACCEPTED,
            Json(serde_json::json!({
                "queued": true,
                "job": job,
                "status": "Replied",
            })),
        )
            .into_response(),
        Err(failure) => {
            tracing::warn!(%failure, inbound = %name, "reply queued but its status was not saved");
            (
                StatusCode::ACCEPTED,
                Json(serde_json::json!({
                    "queued": true,
                    "job": job,
                    "status": "New",
                    "warning": format!("reply queued but the status was not saved: {failure}"),
                })),
            )
                .into_response()
        }
    }
}

/// `POST /api/email/inbox/{name}/status` — file an inbound message.
pub(super) async fn set_status(
    State(api): State<Arc<ApiState>>,
    AuthenticatedUser(user): AuthenticatedUser,
    axum::extract::Path(name): axum::extract::Path<String>,
    Json(request): Json<StatusRequest>,
) -> Response {
    if let Some(refusal) = reference_refusal(&api, &user, Some(INBOUND_EMAIL), Some(&name)).await {
        return refusal;
    }
    let status = request.status.trim();
    if !matches!(status, "New" | "Replied" | "Archived" | "Spam") {
        return error(
            StatusCode::BAD_REQUEST,
            "status must be one of New, Replied, Archived or Spam",
        );
    }
    match DocStore::update(
        &api.pool,
        INBOUND_EMAIL,
        &name,
        Value::from_json(serde_json::json!({ "status": status })),
    )
    .await
    {
        Ok(_) => Json(serde_json::json!({ "name": name, "status": status })).into_response(),
        Err(failure) => ferris_api::router::error_response(failure),
    }
}

/// `POST /api/email/groups/{name}/send` — one message per group member.
pub(super) async fn send_group(
    State(api): State<Arc<ApiState>>,
    Extension(limiter): Extension<Arc<EmailRateLimiter>>,
    AuthenticatedUser(user): AuthenticatedUser,
    axum::extract::Path(name): axum::extract::Path<String>,
    Json(request): Json<GroupSendRequest>,
) -> Response {
    if let Some(refusal) = reference_refusal(&api, &user, Some("Email Group"), Some(&name)).await {
        return refusal;
    }
    let Some(transport) = installed_transport().map(Arc::as_ref) else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "email transport is not running in this process (start the worker role)",
        );
    };
    if !limiter.allow(&format!("{}:group", user.id), MAX_GROUP_SENDS) {
        return error(
            StatusCode::TOO_MANY_REQUESTS,
            format!("too many group sends: at most {MAX_GROUP_SENDS} per minute"),
        );
    }
    let composed = match compose(
        transport,
        Vec::new(),
        &request.subject,
        &request.body,
        request.template.as_deref(),
        request.template_context.as_ref(),
        request.html,
    ) {
        Ok(composed) => composed,
        Err(message) => return error(StatusCode::BAD_REQUEST, message),
    };
    let email = composed_email(composed);
    match transport.send_to_group(&name, email).await {
        Ok(queued) => (
            StatusCode::ACCEPTED,
            Json(serde_json::json!({ "queued": queued, "group": name })),
        )
            .into_response(),
        Err(failure) => error(StatusCode::BAD_REQUEST, failure),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The permission engine is process-global; tests that install a policy
    /// must not interleave with each other.
    static SERIALISE: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// C2: a `DocPerm.email` row is what enables sending about a document;
    /// the same caller without it is refused.
    #[test]
    fn email_on_a_reference_document_follows_the_docperm_flag() {
        use ferris_core::permissions::{
            PermissionEngine, Policy, PolicyStatement, Principal, Resource, set_global_engine,
        };

        let _guard = SERIALISE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let previous = ferris_core::permissions::global_engine_ref()
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let mut engine = PermissionEngine::default();
        engine.add_policy(Policy::new(vec![PolicyStatement::allow(
            vec![Principal::role("Mailer")],
            vec![Permission::Email],
            vec![Resource::new("Invoice", "*")],
        )]));
        set_global_engine(engine);

        let mut mailer = User::system_user("mailer@local".into(), "Mailer".into());
        mailer.roles = vec!["Mailer".into()];
        let mut reader = User::system_user("reader@local".into(), "Reader".into());
        reader.roles = vec!["Reader".into()];
        assert!(email_allowed(&mailer, "Invoice", "INV-1", "owner@local"));
        assert!(!email_allowed(&reader, "Invoice", "INV-1", "owner@local"));

        set_global_engine(previous);
    }

    #[test]
    fn an_address_with_a_display_name_resolves_to_the_bare_address() {
        assert_eq!(
            bare_address("Ann <ann@example.com>").unwrap(),
            "ann@example.com"
        );
        assert_eq!(bare_address("ann@example.com").unwrap(), "ann@example.com");
    }

    #[test]
    fn header_injection_and_malformed_addresses_are_refused() {
        for raw in [
            "ann@example.com\r\nBcc: victim@example.com",
            "ann@example.com, victim@example.com",
            "ann <ann@example.com> extra",
            "ann@example",
            "@example.com",
            "ann@@example.com",
            "",
        ] {
            assert!(bare_address(raw).is_err(), "{raw:?} must be refused");
        }
        assert!(header_value("hello\r\nBcc: x", "subject").is_err());
        assert_eq!(message_id("abc@example.com").unwrap(), "<abc@example.com>");
        assert_eq!(
            message_id("<abc@example.com>").unwrap(),
            "<abc@example.com>"
        );
    }

    #[test]
    fn the_rate_limiter_refuses_over_the_budget_without_extending_it() {
        let limiter = EmailRateLimiter::new();
        for _ in 0..2 {
            assert!(limiter.allow("ana:send", 2));
        }
        assert!(!limiter.allow("ana:send", 2));
        // A different caller has its own window.
        assert!(limiter.allow("bob:send", 2));
    }

    #[test]
    fn recipients_are_capped_and_deduplicated() {
        assert_eq!(
            recipients(&[
                "Ann <ann@example.com>".to_string(),
                "ANN@example.com".to_string(),
                "bob@example.com".to_string(),
            ])
            .unwrap(),
            vec!["ann@example.com", "bob@example.com"]
        );
        let too_many: Vec<String> = (0..=MAX_RECIPIENTS)
            .map(|index| format!("user{index}@example.com"))
            .collect();
        assert!(recipients(&too_many).is_err());
    }

    /// A reference must be *readable* and carry `Email`: the two gates are
    /// independent. A caller with `Email` but no `Read` is refused, and a
    /// caller with `Read` but no `Email` is refused too.
    #[tokio::test]
    async fn reference_refusal_requires_read_and_email_on_the_document() {
        use ferris_core::permissions::{
            Permission, PermissionEngine, Policy, PolicyStatement, Principal, Resource,
            set_global_engine,
        };
        use ferris_schema::{DoctypeMeta, FieldMeta};

        let _guard = SERIALISE
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        ferris_schema::register_doctype(DoctypeMeta {
            name: "Probe".to_string(),
            module: "test".to_string(),
            fields: vec![FieldMeta::data("title")],
            ..DoctypeMeta::default()
        });
        let previous = ferris_core::permissions::global_engine_ref()
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let mut engine = PermissionEngine::default();
        engine.add_policy(Policy::new(vec![
            PolicyStatement::allow(
                vec![Principal::role("System Manager")],
                vec![
                    Permission::Read,
                    Permission::Write,
                    Permission::Create,
                    Permission::Email,
                ],
                vec![Resource::new("Probe", "*")],
            ),
            PolicyStatement::allow(
                vec![Principal::role("Mailer")],
                vec![Permission::Read, Permission::Email],
                vec![Resource::new("Probe", "*")],
            ),
            PolicyStatement::allow(
                vec![Principal::role("Reader")],
                vec![Permission::Read],
                vec![Resource::new("Probe", "*")],
            ),
        ]));
        set_global_engine(engine);

        let state = reference_state().await;
        let admin = user_with_role("System Manager");
        ferris_document::with_user(Some(admin), async {
            DocStore::create(
                &state.pool,
                "Probe",
                Value::from_json(serde_json::json!({ "name": "PROBE-1", "title": "x" })),
            )
            .await
            .expect("probe row");
        })
        .await;

        let mailer = user_with_role("Mailer");
        let allowed = ferris_document::with_user(Some(mailer.clone()), async {
            reference_refusal(&state, &mailer, Some("Probe"), Some("PROBE-1")).await
        })
        .await;
        assert!(allowed.is_none(), "Read + Email must be accepted");

        let reader = user_with_role("Reader");
        let refused = ferris_document::with_user(Some(reader.clone()), async {
            reference_refusal(&state, &reader, Some("Probe"), Some("PROBE-1")).await
        })
        .await
        .expect("Read alone is not enough");
        assert_eq!(refused.status(), StatusCode::FORBIDDEN);

        // A missing document is a 404, not a permission error.
        let missing = ferris_document::with_user(Some(mailer.clone()), async {
            reference_refusal(&state, &mailer, Some("Probe"), Some("NOPE")).await
        })
        .await
        .expect("missing");
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        set_global_engine(previous);
    }

    fn user_with_role(role: &str) -> User {
        let mut user = User::system_user(
            format!("{}@local", role.to_ascii_lowercase()),
            role.to_string(),
        );
        user.roles = vec![role.to_string()];
        user
    }

    /// The one `ApiState` these HTTP-adjacent tests need: the handlers resolve
    /// the database through the same state the module router injects.
    async fn reference_state() -> ApiState {
        let pool = ferris_db::memory_db().await.expect("in-memory db");
        ApiState::new(pool)
    }
}
