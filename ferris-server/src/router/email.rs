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
//!   shared session, CSRF and ambient-user layers (`router/build.rs`);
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
#![allow(clippy::large_future, clippy::result_large_err, clippy::too_many_lines)]

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::{Json, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use ferris_api::DocStore;
use ferris_auth::middleware::AuthenticatedUser;
use ferris_core::permissions::SYSTEM_MANAGER_ROLE;
use ferris_core::{User, Value};
use serde::Deserialize;

use crate::background::EmailHub;
use crate::router::AppState;

/// Recipients one `/send` request may address. The native API sends one at a
/// time; the cap is what keeps a paste from turning into a mailing.
const MAX_RECIPIENTS: usize = 20;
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

/// `System Manager` is the role the email `DocTypes` already grant; a route
/// that queues mail must not be reachable by a lesser role.
fn manager_refusal(user: &User) -> Option<Response> {
    if user.has_role(SYSTEM_MANAGER_ROLE) {
        return None;
    }
    Some(error(
        StatusCode::FORBIDDEN,
        format!("`{SYSTEM_MANAGER_ROLE}` is required to use the email routes"),
    ))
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
    hub: &EmailHub,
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
            let rendered = hub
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

fn composed_email(message: Composed) -> ferris_email::Email {
    let mut email = ferris_email::Email::new(String::new(), message.to, message.subject);
    email.text = message.text;
    email.html = message.html;
    email
}

/// `POST /api/email/send` — queue one composed message.
pub(super) async fn send(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Json(request): Json<SendRequest>,
) -> Response {
    if let Some(refusal) = manager_refusal(&user) {
        return refusal;
    }
    let Some(hub) = state.email.as_deref() else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "email transport is not running in this process (start the worker role)",
        );
    };
    if !state
        .email_limiter
        .allow(&format!("{}:send", user.id), MAX_SENDS)
    {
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
        hub,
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

    match hub.queue_email(email).await {
        Ok(job) => (
            StatusCode::ACCEPTED,
            Json(serde_json::json!({ "queued": true, "job": job })),
        )
            .into_response(),
        // The hub's failures are `anyhow` (no configured account, queue error).
        // A 503 says "the transport cannot accept mail right now" without
        // turning a configuration gap into a 500 that looks like a bug.
        Err(failure) => error(StatusCode::SERVICE_UNAVAILABLE, failure.to_string()),
    }
}

/// `POST /api/email/inbox/{name}/reply` — answer a stored inbound message.
pub(super) async fn reply(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    axum::extract::Path(name): axum::extract::Path<String>,
    Json(request): Json<ReplyRequest>,
) -> Response {
    if let Some(refusal) = manager_refusal(&user) {
        return refusal;
    }
    let Some(hub) = state.email.as_deref() else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "email transport is not running in this process (start the worker role)",
        );
    };
    if !state
        .email_limiter
        .allow(&format!("{}:reply", user.id), MAX_SENDS)
    {
        return error(
            StatusCode::TOO_MANY_REQUESTS,
            format!("too many messages: at most {MAX_SENDS} per minute"),
        );
    }

    let doc = match DocStore::get(&state.api.pool, INBOUND_EMAIL, &name).await {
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
    let composed = match compose(hub, to, &subject, &request.body, None, None, request.html) {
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

    let job = match hub.queue_email_from(email, &account).await {
        Ok(job) => job,
        Err(failure) => {
            return error(StatusCode::SERVICE_UNAVAILABLE, failure.to_string());
        }
    };

    // The reply is queued; filing the message must not turn a delivered answer
    // into an error response. A failure is reported in the body instead.
    match DocStore::update(
        &state.api.pool,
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
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    axum::extract::Path(name): axum::extract::Path<String>,
    Json(request): Json<StatusRequest>,
) -> Response {
    if let Some(refusal) = manager_refusal(&user) {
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
        &state.api.pool,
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
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    axum::extract::Path(name): axum::extract::Path<String>,
    Json(request): Json<GroupSendRequest>,
) -> Response {
    if let Some(refusal) = manager_refusal(&user) {
        return refusal;
    }
    let Some(hub) = state.email.as_deref() else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "email transport is not running in this process (start the worker role)",
        );
    };
    if !state
        .email_limiter
        .allow(&format!("{}:group", user.id), MAX_GROUP_SENDS)
    {
        return error(
            StatusCode::TOO_MANY_REQUESTS,
            format!("too many group sends: at most {MAX_GROUP_SENDS} per minute"),
        );
    }
    let composed = match compose(
        hub,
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
    match hub.send_to_group(&name, email).await {
        Ok(queued) => (
            StatusCode::ACCEPTED,
            Json(serde_json::json!({ "queued": queued, "group": name })),
        )
            .into_response(),
        Err(failure) => error(StatusCode::BAD_REQUEST, failure.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
