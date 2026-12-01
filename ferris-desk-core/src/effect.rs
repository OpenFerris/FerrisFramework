//! What the core asks the adapter to do.
//!
//! A reducer never performs I/O. It returns the next state plus the effects the
//! adapter must execute, in order. That is the whole reason the core can be
//! synchronous, deterministic and testable in milliseconds: "decided" and
//! "stored" are different events.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::wire::ApiRequest;

/// A message identified by its catalogue key.
///
/// Keys are the ones already served by `/api/i18n` (`components.form.*`,
/// `desk.*`), so the new UI reuses the existing translations instead of
/// growing a second catalogue.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct MessageKey {
    pub key: String,
    #[serde(default)]
    pub args: Vec<(String, String)>,
}

impl MessageKey {
    #[must_use]
    pub fn new(key: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            args: Vec::new(),
        }
    }

    #[must_use]
    pub fn with_arg(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.args.push((name.into(), value.into()));
        self
    }
}

/// Severity of a notification or a client log line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    Info,
    Success,
    Warning,
    Error,
}

/// Which write a form action started.
///
/// The verb travels with the outcome because the mutation channel reports one
/// generic result; without it the toast could not say "Documento enviado"
/// instead of "Documento guardado".
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum WriteVerb {
    Save,
    Submit,
    Cancel,
    Amend,
    Delete,
    Duplicate,
    Undo,
    Redo,
    /// A field moved to another position: a layout edit, not a document write.
    Move,
    /// The DocType-level settings dialog: a layout edit of the form.
    Settings,
}

impl WriteVerb {
    /// What the toast says when the write landed.
    #[must_use]
    pub const fn done_key(self) -> &'static str {
        match self {
            Self::Save => "components.form.write.done.save",
            Self::Submit => "components.form.write.done.submit",
            Self::Cancel => "components.form.write.done.cancel",
            Self::Amend => "components.form.write.done.amend",
            Self::Delete => "components.form.write.done.delete",
            Self::Duplicate => "components.form.write.done.duplicate",
            Self::Undo => "components.form.write.done.undo",
            Self::Redo => "components.form.write.done.redo",
            Self::Move => "components.form.write.done.move",
            Self::Settings => "components.form.write.done.settings",
        }
    }

    /// How the toast opens when the write failed; the server's message follows.
    #[must_use]
    pub const fn error_key(self) -> &'static str {
        match self {
            Self::Save => "components.form.write.error.save",
            Self::Submit => "components.form.write.error.submit",
            Self::Cancel => "components.form.write.error.cancel",
            Self::Amend => "components.form.write.error.amend",
            Self::Delete => "components.form.write.error.delete",
            Self::Duplicate => "components.form.write.error.duplicate",
            Self::Undo => "components.form.write.error.undo",
            Self::Redo => "components.form.write.error.redo",
            Self::Move => "components.form.write.error.move",
            Self::Settings => "components.form.write.error.settings",
        }
    }
}

/// One thing the adapter must do.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Effect {
    /// Perform an HTTP request and feed the response back as an event.
    Request { request: ApiRequest, intent: Intent },
    /// Persist a draft or a view preference through the `LocalStore` port.
    Persist { key: String, value: String },
    /// Drop a persisted entry.
    Forget { key: String },
    /// Navigate the shell (the core does not know the router).
    Navigate { to: String, replace: bool },
    /// Show a toast.
    Notify { level: Level, message: MessageKey },
    /// Report a client-side failure to the server log.
    Report { level: Level, message: String },
    /// Re-read the document/list from the server.
    Reload,
    /// Read the open document's neighbours: the names that precede and follow
    /// it in the list the user came from.
    ///
    /// The adapter turns this into
    /// `GET /api/resource/{doctype}/{name}/neighbors` and feeds the answer back
    /// as `FormCommand::NeighboursLoaded`. It is a dedicated effect rather than
    /// an [`Effect::Request`] carrying [`Intent::Neighbours`], because the
    /// endpoint's answer is a pair and not a document: routing it through the
    /// document load would make the adapter guess which response it is holding.
    Neighbours { doctype: String, name: String },
    /// Read the open document's engagement counters (likes and comments).
    ///
    /// The adapter turns this into `POST /api/engagement/{doctype}` with
    /// `{ "names": [name] }` and feeds the answer back as
    /// `FormCommand::EngagementLoaded`.
    Engagement { doctype: String, name: String },
}

/// Why a request is being made, so the adapter can route the response back.
///
/// Without this the adapter would have to guess what a response means; a
/// response for a `Save` and one for a `Load` both arrive as an
/// `ApiResponse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Intent {
    /// Load one document (`GET /api/resource/{doctype}/{name}`).
    LoadDocument,
    /// Load a Single (`GET /api/single/{doctype}`).
    LoadSingle,
    /// Load a `DocType`'s metadata (`GET /api/doctype/meta/{doctype}`).
    LoadMeta { doctype: String },
    /// Write a document; `verb` picks the toast wording.
    Write { verb: WriteVerb },
    /// Fetch one list page.
    ListPage { reset: bool },
    /// Delete a whole selection through `POST /api/data/bulk-delete/{doctype}`.
    ///
    /// The names travel with the intent because the single response reports
    /// per-document successes and failures, and the adapter needs the original
    /// order to attribute a failure that the server echoes by name.
    BulkDelete { names: Vec<String> },
    /// Read a document's neighbours (prev/next in the list).
    Neighbours,
    /// Read engagement (likes/comments) for a page of rows.
    Engagement,
    /// A call into the server's method bridge (`POST /api/method/{method}`).
    Method { name: String },
}
