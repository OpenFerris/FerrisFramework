//! The form state machine: fields, layout, validation, payload and the reducer.
//!
//! This module is the pure port of `ferris-web`'s `form_service`. It owns the
//! business rules and nothing else: no `RwSignal`, no `fetch`, no router and no
//! translated prose. A caller dispatches a [`FormCommand`], [`reduce`] mutates
//! the [`FormState`] and returns the [`Effect`]s the adapter must execute, and
//! [`view`] projects the state into the shapes a renderer paints.
//!
//! Three rules shape the design:
//!
//! 1. **Messages are keys.** Validation errors are [`FieldError`]s and user
//!    feedback is a [`MessageKey`]; the adapter resolves them against
//!    `/api/i18n`. The core therefore has no locale.
//! 2. **The core decides, the adapter stores.** Save, submit, cancel, amend,
//!    duplicate, delete, rename and restore all return an
//!    [`Effect::Request`]; the reducer never performs the request and never
//!    guesses its result.
//! 3. **Permissions are projected, not decided.** `read_only` is derived from
//!    the metadata and the loaded document; the `allow_*` flags only hide
//!    affordances. The server remains the authority.
//!
//! # The reads around a document
//!
//! A stored document also has context the document body does not carry: the
//! neighbours it has in the list the user came from, and its engagement
//! counters. The form asks for both instead of letting the page do it:
//! [`FormCommand::Loaded`] on a stored, non-new document returns
//! [`Effect::Neighbours`] and then [`Effect::Engagement`] (after any load
//! effect, so the order is "everything the document needs first"). The adapter
//! resolves them as
//!
//! - `GET /api/resource/{doctype}/{name}/neighbors` →
//!   [`FormCommand::NeighboursLoaded`]
//! - `POST /api/engagement/{doctype}` with `{ "names": [name] }` →
//!   [`FormCommand::EngagementLoaded`]
//!
//! A new document has no name to read against and asks for neither. A stored
//! `Single` has engagement but no list, so it asks only for the second.
//!
//! Child-table metadata follows the opposite direction: the adapter fetches it
//! (it is a second `/api/doctype/meta/{child}` read, not the form's own load)
//! and reports it with [`FormCommand::ChildMetaLoaded`]; the state keeps it per
//! `Table` field name and [`FormView::child_metas`] projects it. A document
//! load clears the map, because the tables it described are gone.
//!
//! The field model, the layout derivation, [`validate`] and the payload builders
//! live in the sibling submodules and are re-exported here.

mod layout;
mod payload;
mod write;

pub use layout::{
    FormSection, FormSectionItem, build_fields, build_form_layout, form_layout, validate,
    validate_field,
};
pub use payload::{build_payload, duplicate_payload, parse_name_list, strip_virtual_fields};

use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use crate::effect::{Effect, Level, MessageKey, WriteVerb};
use crate::meta::{DynField, DynMeta, docstatus_rank};
use crate::model::{FieldState, FieldValue};

use payload::fingerprint;

/// Whether the form is creating or editing.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(rename_all = "snake_case")]
pub enum FormMode {
    /// No stored document yet: `new` mode, with the synthetic id field.
    #[default]
    Create,
    /// A stored document is loaded.
    Edit,
}

/// The write a request started.
///
/// [`WriteVerb`] names the lifecycle transitions the form shares with the rest
/// of the Desk, but it has no `Rename` or `Restore`. Those two still need their
/// own outcome (a rename's toast names the new id; a restore is an undo), so the
/// in-flight write is tracked here and the verb is only the transport hint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PendingWrite {
    Save,
    Submit,
    Cancel,
    Amend,
    Duplicate,
    Delete,
    Rename { to: String },
    Restore { token: String },
    WorkflowAction { action: String },
}

impl PendingWrite {
    /// Which [`WriteVerb`] describes this write on the wire.
    ///
    /// A rename is a document write (`Save`); a restore is the inverse of a
    /// delete (`Undo`). Neither verb names the action correctly, which is why
    /// [`FormState::pending_write`] travels alongside the intent.
    #[must_use]
    pub const fn verb(&self) -> WriteVerb {
        match self {
            Self::Save | Self::Rename { .. } => WriteVerb::Save,
            Self::Submit => WriteVerb::Submit,
            Self::Cancel => WriteVerb::Cancel,
            Self::Amend => WriteVerb::Amend,
            Self::Duplicate => WriteVerb::Duplicate,
            Self::Delete => WriteVerb::Delete,
            Self::Restore { .. } => WriteVerb::Undo,
            Self::WorkflowAction { .. } => WriteVerb::Submit,
        }
    }
}

/// The result of the last write, waiting to be announced.
///
/// The adapter consumes it (and clears it) to raise exactly one toast per write.
/// A failure carries the server's detail verbatim; the catalogue key on
/// [`FormState::error`] is what names it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum WriteOutcome {
    Succeeded {
        verb: WriteVerb,
    },
    Failed {
        verb: WriteVerb,
        detail: Option<String>,
    },
}

/// The list neighbours of the open document.
///
/// `prev` and `next` are the document names that precede and follow the open
/// one in the list the user came from. `None` on either side means the document
/// is the first (or last) of that list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FormNeighbours {
    pub prev: Option<String>,
    pub next: Option<String>,
}

/// The form state: the only source of truth about what the form holds.
// The `allow_*` flags mirror the wire contract one-for-one: grouping them into
// an enum would invent a second vocabulary the metadata does not have.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct FormState {
    pub mode: FormMode,
    pub doctype: String,
    /// The module segment of the document's route, so navigation can be built
    /// without asking the router.
    pub module: String,
    /// The stored document's name; empty in `new` mode.
    pub name: String,
    pub is_new: bool,
    pub is_single: bool,
    pub meta: Option<DynMeta>,
    /// The raw document as the API returned it. The sidebar and the engagement
    /// panel read it; the editable values live in [`Self::fields`].
    pub doc: Value,
    /// Metadata of each child `DocType`, keyed by the `Table` field name that
    /// owns it. The adapter fills it with [`FormCommand::ChildMetaLoaded`]; the
    /// grid reads it to know a child's columns instead of deriving them from
    /// the rows.
    pub child_metas: HashMap<String, Value>,
    pub docstatus: i64,
    /// The list neighbours of the open document; `None` until the adapter has
    /// loaded them.
    pub neighbours: Option<FormNeighbours>,
    /// The current user liked the open document.
    pub liked: bool,
    /// How many users liked it.
    pub like_count: u32,
    pub fields: Vec<FieldState>,
    /// Fingerprint of the fields at the last load or successful save.
    pub baseline: String,
    pub loading: bool,
    pub saving: bool,
    pub error: Option<MessageKey>,
    /// A server message shown verbatim, next to [`Self::error`]. Server prose is
    /// passed through, never translated by the core.
    pub error_detail: Option<String>,
    pub notice: Option<MessageKey>,
    pub pending_write: Option<PendingWrite>,
    pub last_write: Option<WriteOutcome>,
    pub allow_write: bool,
    pub allow_create: bool,
    pub allow_submit: bool,
    pub allow_cancel: bool,
    pub allow_amend: bool,
    pub allow_delete: bool,
    pub allow_copy: bool,
    pub allow_print: bool,
    pub allow_rename: bool,
}

impl FormState {
    /// A fresh state for `doctype`, with the load still in flight.
    #[must_use]
    pub fn new(doctype: impl Into<String>, module: impl Into<String>) -> Self {
        Self {
            doctype: doctype.into(),
            module: module.into(),
            loading: true,
            ..Self::default()
        }
    }

    /// Whether the form holds changes that have not been saved.
    ///
    /// Both sides are the payload a save would send, so retyping a value back to
    /// what it was reads as pristine again.
    #[must_use]
    pub fn dirty(&self) -> bool {
        fingerprint(&self.fields) != self.baseline
    }

    /// The projection the UI renders.
    #[must_use]
    pub fn view(&self) -> FormView {
        view(self)
    }
}

/// A command the UI dispatches. [`reduce`] is the only mutation entry point.
///
/// Exported to TypeScript as an externally tagged union, so the Solid app's
/// `dispatch()` autocompletes the tags and type-checks every payload.
///
/// Metadata arrives as raw JSON: `DynMeta` belongs to Core and has no `TS`
/// derive, so the three fields that carry it are declared `unknown` and the
/// generated union stays self-contained. The adapter forwards the object
/// `form_open` loaded, unmodified — the form rebuilds its fields from it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum FormCommand {
    /// A document and its metadata finished loading.
    Loaded {
        #[ts(type = "unknown")]
        meta: DynMeta,
        doc: Value,
        is_new: bool,
    },
    /// Only the metadata arrived (or changed).
    MetaLoaded {
        #[ts(type = "unknown")]
        meta: DynMeta,
    },
    /// The load failed; the server's message is shown verbatim.
    LoadFailed {
        message: String,
    },
    /// The list neighbours of the open document arrived. `prev`/`next` are the
    /// adjacent document names, `None` at either end of the list.
    NeighboursLoaded {
        prev: Option<String>,
        next: Option<String>,
    },
    /// The open document's engagement counters arrived. No I/O: the adapter
    /// already knows both values when it dispatches this.
    EngagementLoaded {
        liked: bool,
        like_count: u32,
    },
    /// Metadata of one child `DocType` arrived, fetched by the adapter for the
    /// `Table` field named `field`. Kept as raw JSON for the same reason
    /// [`FormCommand::Loaded`]'s metadata is: `DynMeta` has no `TS` derive.
    ChildMetaLoaded {
        field: String,
        meta: Value,
    },
    /// Write one field's value.
    SetField {
        field: String,
        value: FieldValue,
    },
    /// Flip a `Check` without touching its text half.
    SetCheck {
        field: String,
        checked: bool,
    },
    /// Write one cell of a child row.
    SetChildField {
        table: String,
        row: usize,
        field: String,
        value: Value,
    },
    /// Append a row; `child_meta` supplies the defaults when the adapter has
    /// the child `DocType`'s metadata, and an empty object is used otherwise.
    AddChildRow {
        table: String,
        #[ts(type = "unknown")]
        child_meta: Option<DynMeta>,
    },
    RemoveChildRow {
        table: String,
        row: usize,
    },
    MoveChildRow {
        table: String,
        from: usize,
        to: usize,
    },
    /// The user left one field: validate it on its own.
    Blur {
        field: String,
    },
    /// Validate every field without saving.
    Validate,
    Save,
    Submit,
    Cancel,
    Amend,
    Duplicate,
    Delete,
    Restore {
        token: String,
    },
    Rename {
        to: String,
    },
    WorkflowAction {
        action: String,
    },
    /// The request landed and the engine returned the stored document.
    WriteSucceeded {
        verb: WriteVerb,
        doc: Value,
    },
    /// The request failed; `message` is the server's detail.
    WriteFailed {
        verb: WriteVerb,
        message: String,
        /// The server answered `409` to a write that carried an
        /// `expected_version`: the document changed since this form loaded it.
        /// The reducer raises the conflict message and asks for a reload.
        conflict: bool,
    },
}

/// A fact the reducer observed while applying a command.
///
/// Events are not [`Effect`]s: an effect is something the adapter must *do*; an
/// event is something that already *happened* and a subscriber may react to.
/// The reducer emits them in the order the writes were applied and only when a
/// command really changes the document:
///
/// * [`Self::FieldChanged`] — a top-level field took a new value.
/// * [`Self::RowAdded`] / [`Self::RowRemoved`] / [`Self::RowChanged`] — a child
///   row was appended, removed or had one cell written.
///
/// A `MoveChildRow` is a reorder, not a cell edit, and emits nothing; writing
/// the value a field already holds emits nothing either. `Loaded` rebuilds the
/// whole form and emits nothing: there is no previous value to compare against.
///
/// The adapter delivers these **after** it has applied the view, so a listener
/// never observes a half-applied form, and before the listener's own writes can
/// run — that is what lets the browser keep a single causal pass without a
/// second rule engine (`ferris-desk-web/src/lib/client-scripts.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FormEvent {
    /// A top-level field took a different value.
    FieldChanged { field: String },
    /// A child row was appended at `index` (0-based).
    RowAdded { table: String, index: usize },
    /// The child row at `index` was removed.
    RowRemoved { table: String, index: usize },
    /// One cell of the child row at `index` took a different value.
    RowChanged {
        table: String,
        index: usize,
        field: String,
    },
}

/// What one command produced: the effects to execute and the events observed.
///
/// [`reduce`] keeps returning only the effects, which is what every existing
/// caller and test expect; [`reduce_with_events`] is the same reduction with the
/// events kept, and is what the wasm envelope publishes.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct FormReduction {
    pub effects: Vec<Effect>,
    pub events: Vec<FormEvent>,
}

/// One action the top bar may offer, derived from the state.
// Each flag is an independent affordance of the wire contract; an enum per
// action would only move the booleans one level down.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FormActions {
    pub can_save: bool,
    pub can_submit: bool,
    pub can_cancel: bool,
    pub can_amend: bool,
    pub can_delete: bool,
    pub can_duplicate: bool,
    pub can_rename: bool,
}

/// The projection of a workflow bound to the form's doctype.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkflowView {
    pub name: String,
    pub state: String,
    pub label: String,
    pub doc_status: String,
    pub style: String,
    pub color: Option<String>,
    pub capabilities: Vec<String>,
    pub states: Vec<WorkflowStateView>,
    pub transitions: Vec<WorkflowTransitionView>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkflowStateView {
    pub state: String,
    pub label: String,
    pub doc_status: String,
    pub style: String,
    pub color: Option<String>,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct WorkflowTransitionView {
    pub action: String,
    pub label: Option<String>,
    pub from_state: String,
    pub to_state: String,
    pub allowed_roles: Vec<String>,
    pub capability: Option<String>,
    pub condition: Option<String>,
    pub required_fields: Vec<String>,
    pub notify: bool,
}

/// The projection the UI renders.
///
/// It borrows nothing: a renderer can hold it while the state changes, which is
/// what the wasm boundary serialises. The flags are independent facets of the
/// form, not a mode: a form can be dirty *and* saving *and* a new Single at
/// once.
// `child_metas` are JSON: `serde_json::Value` carries floats and cannot be `Eq`.
#[allow(clippy::struct_excessive_bools, clippy::derive_partial_eq_without_eq)]
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FormView {
    pub mode: FormMode,
    pub doctype: String,
    /// The stored document's name, or the doctype's name while it has none.
    pub title: String,
    pub name: String,
    pub docstatus: i64,
    pub is_new: bool,
    pub is_single: bool,
    /// The `DocType` declares a submit/cancel/amend lifecycle.
    ///
    /// A non-submittable document is always a draft (`docstatus == 0`), so the
    /// renderer must not paint a "Draft" badge for it. The lifecycle *actions*
    /// are not the same fact: they collapse by permission and by document
    /// state, so the badge reads this declaration instead.
    pub submittable: bool,
    /// The list neighbours of the open document; `None` until they are loaded.
    pub neighbors: Option<FormNeighbours>,
    /// The current user liked the open document.
    pub liked: bool,
    /// How many users liked it.
    pub like_count: u32,
    /// Metadata of each child `DocType`, keyed by the `Table` field name that
    /// owns it. Empty until the adapter reports a child read.
    pub child_metas: HashMap<String, Value>,
    pub fields: Vec<FieldState>,
    /// `(tab value, human label)`, empty tab value = "General".
    pub tabs: Vec<(String, String)>,
    pub default_tab: String,
    pub sections: Vec<FormSection>,
    pub dirty: bool,
    pub loading: bool,
    pub saving: bool,
    pub error: Option<MessageKey>,
    pub error_detail: Option<String>,
    pub notice: Option<MessageKey>,
    /// The metadata allows printing this doctype.
    pub allow_print: bool,
    #[serde(default)]
    pub workflow_state: Option<String>,
    #[serde(default)]
    pub workflow: Option<WorkflowView>,
    pub actions: FormActions,
}

/// Project a state into the shapes a renderer paints.
#[must_use]
pub fn view(state: &FormState) -> FormView {
    let (tabs, default_tab, sections) = form_layout(&state.fields);
    FormView {
        mode: state.mode,
        doctype: state.doctype.clone(),
        title: title_of(state),
        name: state.name.clone(),
        docstatus: state.docstatus,
        is_new: state.is_new,
        is_single: state.is_single,
        submittable: state.meta.as_ref().is_some_and(|meta| meta.is_submittable),
        neighbors: state.neighbours.clone(),
        liked: state.liked,
        like_count: state.like_count,
        child_metas: state.child_metas.clone(),
        fields: state.fields.clone(),
        tabs,
        default_tab,
        sections,
        dirty: state.dirty(),
        loading: state.loading,
        saving: state.saving,
        error: state.error.clone(),
        error_detail: state.error_detail.clone(),
        notice: state.notice.clone(),
        allow_print: state.allow_print,
        workflow_state: workflow_state_of(state),
        workflow: workflow_of(state),
        actions: actions_of(state),
    }
}

fn workflow_state_of(state: &FormState) -> Option<String> {
    let spec = state
        .meta
        .as_ref()
        .and_then(|meta| meta.workflow_spec.as_ref())?;
    let current = state
        .doc
        .get("workflow_state")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| spec.initial_state.clone());
    Some(current)
}

fn workflow_of(state: &FormState) -> Option<WorkflowView> {
    let spec = state
        .meta
        .as_ref()
        .and_then(|meta| meta.workflow_spec.as_ref())?;
    let current = workflow_state_of(state).unwrap_or_else(|| spec.initial_state.clone());
    let current_spec = spec.states.iter().find(|s| s.state == current);
    let (label, doc_status, style, color, capabilities) = match current_spec {
        Some(s) => (
            if s.label.is_empty() {
                s.state.clone()
            } else {
                s.label.clone()
            },
            s.doc_status.clone(),
            s.style.clone(),
            s.color.clone(),
            s.capabilities.clone(),
        ),
        None => (
            current.clone(),
            String::new(),
            String::new(),
            None,
            Vec::new(),
        ),
    };
    let states = spec
        .states
        .iter()
        .map(|s| WorkflowStateView {
            state: s.state.clone(),
            label: if s.label.is_empty() {
                s.state.clone()
            } else {
                s.label.clone()
            },
            doc_status: s.doc_status.clone(),
            style: s.style.clone(),
            color: s.color.clone(),
            capabilities: s.capabilities.clone(),
        })
        .collect();
    let transitions = spec
        .transitions
        .iter()
        .filter(|t| t.from_state == current)
        .map(|t| WorkflowTransitionView {
            action: t.action.clone(),
            label: t.label.clone(),
            from_state: t.from_state.clone(),
            to_state: t.to_state.clone(),
            allowed_roles: t.allowed_roles.clone(),
            capability: t.capability.clone(),
            condition: t.condition.clone(),
            required_fields: t.required_fields.clone(),
            notify: t.notify,
        })
        .collect();
    Some(WorkflowView {
        name: spec.name.clone(),
        state: current,
        label,
        doc_status,
        style,
        color,
        capabilities,
        states,
        transitions,
    })
}

fn title_of(state: &FormState) -> String {
    state
        .doc
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| !name.is_empty())
        .map_or_else(|| state.doctype.clone(), str::to_owned)
}

const fn actions_of(state: &FormState) -> FormActions {
    // `meta.is_some()` is what says the form has a shape at all; loading and
    // saving disable every transition for the duration of the request.
    let ready = state.meta.is_some() && !state.loading && !state.saving;
    FormActions {
        can_save: ready
            && if state.is_new {
                state.allow_create
            } else {
                state.allow_write
            },
        can_submit: ready
            && !state.is_new
            && !state.is_single
            && state.docstatus == 0
            && state.allow_submit,
        can_cancel: ready && !state.is_new && state.docstatus == 1 && state.allow_cancel,
        can_amend: ready && state.docstatus == 2 && state.allow_amend,
        can_delete: ready && !state.is_new && !state.is_single && state.allow_delete,
        can_duplicate: ready
            && !state.is_new
            && !state.is_single
            && state.docstatus == 0
            && state.allow_copy,
        // A rename is refused on a submitted document by the engine, so the
        // affordance follows the same rule.
        can_rename: ready
            && !state.is_new
            && !state.is_single
            && state.docstatus == 0
            && state.allow_rename,
    }
}

/// Reduce one command into the next state plus the effects to execute.
///
/// This is the only function that mutates a [`FormState`]. It is synchronous and
/// side-effect free: every request, navigation and toast is returned as an
/// [`Effect`] for the adapter. The events the reduction observed are dropped
/// here; callers that publish them use [`reduce_with_events`].
pub fn reduce(state: &mut FormState, command: FormCommand) -> Vec<Effect> {
    reduce_with_events(state, command).effects
}

/// Reduce one command, keeping both the effects and the observed events.
///
/// The two halves come from the same pass over the state: an event is only
/// pushed after its write landed, so the order is the order the document
/// changed. Emitting a `FieldChanged` for a value that did not change would
/// make a listener run on every keystroke of an unchanged cell and is
/// deliberately avoided.
pub fn reduce_with_events(state: &mut FormState, command: FormCommand) -> FormReduction {
    let mut events = Vec::new();
    let effects = match command {
        FormCommand::Loaded { meta, doc, is_new } => loaded(state, meta, doc, is_new),
        FormCommand::MetaLoaded { meta } => meta_loaded(state, meta),
        FormCommand::LoadFailed { message } => load_failed(state, message),
        FormCommand::NeighboursLoaded { prev, next } => {
            state.neighbours = Some(FormNeighbours { prev, next });
            Vec::new()
        }
        FormCommand::EngagementLoaded { liked, like_count } => {
            state.liked = liked;
            state.like_count = like_count;
            Vec::new()
        }
        FormCommand::ChildMetaLoaded { field, meta } => {
            // Stored even when the table field is not in `fields` yet: the
            // adapter may have asked for it before the document landed, and
            // dropping it would make the grid derive columns from rows again.
            if !field.is_empty() {
                state.child_metas.insert(field, meta);
            }
            Vec::new()
        }
        FormCommand::SetField { field, value } => {
            if set_field_value(state, &field, value) {
                events.push(FormEvent::FieldChanged { field });
            }
            Vec::new()
        }
        FormCommand::SetCheck { field, checked } => {
            if set_check_value(state, &field, checked) {
                events.push(FormEvent::FieldChanged { field });
            }
            Vec::new()
        }
        FormCommand::SetChildField {
            table,
            row,
            field,
            value,
        } => {
            if let Some(event) = set_child_field(state, &table, row, &field, value) {
                events.push(event);
            }
            Vec::new()
        }
        FormCommand::AddChildRow { table, child_meta } => {
            if let Some(event) = add_child_row(state, &table, child_meta.as_ref()) {
                events.push(event);
            }
            Vec::new()
        }
        FormCommand::RemoveChildRow { table, row } => {
            if let Some(event) = remove_child_row(state, &table, row) {
                events.push(event);
            }
            Vec::new()
        }
        FormCommand::MoveChildRow { table, from, to } => move_child_row(state, &table, from, to),
        FormCommand::Blur { field } => {
            let _ = validate_field(&mut state.fields, &field);
            Vec::new()
        }
        FormCommand::Validate => {
            let _ = validate(&mut state.fields);
            Vec::new()
        }
        FormCommand::Save => write::save(state),
        FormCommand::Submit => write::lifecycle(state, &PendingWrite::Submit),
        FormCommand::Cancel => write::lifecycle(state, &PendingWrite::Cancel),
        FormCommand::Amend => write::lifecycle(state, &PendingWrite::Amend),
        FormCommand::Duplicate => write::duplicate(state),
        FormCommand::Delete => write::delete(state),
        FormCommand::Restore { token } => write::restore(state, &token),
        FormCommand::Rename { to } => write::rename(state, &to),
        FormCommand::WorkflowAction { action } => write::workflow_action(state, &action),
        FormCommand::WriteSucceeded { verb, doc } => write::write_succeeded(state, verb, &doc),
        FormCommand::WriteFailed {
            verb,
            message,
            conflict,
        } => write::write_failed(state, verb, message, conflict),
    };
    FormReduction { effects, events }
}

/// Write a top-level field, reporting whether it actually changed.
fn set_field_value(state: &mut FormState, field: &str, value: FieldValue) -> bool {
    match state
        .fields
        .iter_mut()
        .find(|candidate| candidate.fieldname == field)
    {
        Some(target) if target.value != value => {
            target.value = value;
            target.defaulted = false;
            true
        }
        _ => false,
    }
}

/// Flip a `Check`'s flag, reporting whether it actually changed.
fn set_check_value(state: &mut FormState, field: &str, checked: bool) -> bool {
    match state
        .fields
        .iter_mut()
        .find(|candidate| candidate.fieldname == field)
    {
        Some(target) if target.value.checked != checked => {
            target.value.checked = checked;
            target.defaulted = false;
            true
        }
        _ => false,
    }
}

const fn apply_meta(state: &mut FormState, meta: &DynMeta) {
    state.is_single = meta.is_single;
    // `is_submittable` is the DocType declaration: a stale or wrong wire flag
    // must never offer a transition the doctype does not have. The engine still
    // authorizes the actual permission on the write.
    state.allow_write = meta.allow_write;
    state.allow_create = meta.allow_create;
    state.allow_submit = meta.is_submittable && meta.allow_submit;
    state.allow_cancel = meta.is_submittable && meta.allow_cancel;
    state.allow_amend = meta.is_submittable && meta.allow_amend;
    state.allow_delete = meta.allow_delete;
    state.allow_copy = meta.allow_copy;
    state.allow_print = meta.allow_print;
    state.allow_rename = meta.allow_rename;
}

fn loaded(state: &mut FormState, meta: DynMeta, doc: Value, is_new: bool) -> Vec<Effect> {
    if !meta.name.is_empty() {
        state.doctype.clone_from(&meta.name);
    }
    state.mode = if is_new {
        FormMode::Create
    } else {
        FormMode::Edit
    };
    state.is_new = is_new;
    state.name = doc
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    state.docstatus = doc.get("docstatus").map_or(0, docstatus_rank);
    // A load replaces the document, so the previous document's neighbours and
    // engagement must not survive it; the adapter dispatches the new values.
    state.neighbours = None;
    state.liked = false;
    state.like_count = 0;
    // The child tables are rebuilt below, so the metadata that described them
    // is stale: the adapter asks again for whatever tables it still shows.
    state.child_metas.clear();
    state.fields = build_fields(&meta, &doc, is_new);
    state.baseline = fingerprint(&state.fields);
    state.doc = doc;
    state.loading = false;
    state.saving = false;
    state.error = None;
    state.error_detail = None;
    state.notice = None;
    state.pending_write = None;
    // A fresh load must not replay the previous write's toast.
    state.last_write = None;
    apply_meta(state, &meta);
    state.meta = Some(meta);
    // The document has no load request of its own — the adapter already
    // performed it — so these are the only effects, and they come last.
    read_effects(state)
}

/// The context reads a loaded document still needs.
///
/// Emitted in a fixed order: neighbours first, then engagement. A new document
/// has no name to read against and asks for neither. A stored `Single` has no
/// list to be a neighbour in, so it asks only for engagement.
fn read_effects(state: &FormState) -> Vec<Effect> {
    if state.is_new || state.name.is_empty() || state.doctype.is_empty() {
        return Vec::new();
    }
    let doctype = state.doctype.clone();
    let name = state.name.clone();
    let engagement = Effect::Engagement {
        doctype: doctype.clone(),
        name: name.clone(),
    };
    if state.is_single {
        return vec![engagement];
    }
    vec![Effect::Neighbours { doctype, name }, engagement]
}

fn meta_loaded(state: &mut FormState, meta: DynMeta) -> Vec<Effect> {
    if !meta.name.is_empty() {
        state.doctype.clone_from(&meta.name);
    }
    apply_meta(state, &meta);
    state.meta = Some(meta);
    Vec::new()
}

fn load_failed(state: &mut FormState, message: String) -> Vec<Effect> {
    state.loading = false;
    state.saving = false;
    state.error = None;
    state.error_detail = Some(message.clone());
    state.pending_write = None;
    // The Desk has no console an operator can read: an error that only reaches
    // it disappears when the tab closes. The adapter turns this into a server
    // log line.
    vec![Effect::Report {
        level: Level::Error,
        message,
    }]
}

/// Parse a table field's stored JSON array; `None` when the value is not one.
fn table_rows(field: &FieldState) -> Option<Vec<Value>> {
    let trimmed = field.value.text.trim();
    if trimmed.is_empty() {
        return Some(Vec::new());
    }
    serde_json::from_str(trimmed).ok()
}

/// Stamp `idx` from the current order, matching Frappe's child-row contract.
///
/// Adding or removing a row leaves a gap otherwise, and the engine's
/// renumbering on read would disagree with what the form just sent.
fn renumber(rows: &mut [Value]) {
    for (index, row) in rows.iter_mut().enumerate() {
        if let Value::Object(map) = row {
            let idx = i64::try_from(index + 1).unwrap_or(i64::MAX);
            map.insert("idx".to_owned(), Value::from(idx));
        }
    }
}

fn write_table_rows(field: &mut FieldState, mut rows: Vec<Value>) {
    renumber(&mut rows);
    field.value.text = serde_json::to_string(&rows).unwrap_or_else(|_| "[]".to_owned());
}

fn child_field_mut<'a>(state: &'a mut FormState, table: &str) -> Option<&'a mut FieldState> {
    state
        .fields
        .iter_mut()
        .find(|field| field.fieldname == table && field.fieldtype == "Table")
}

fn set_child_field(
    state: &mut FormState,
    table: &str,
    row: usize,
    fieldname: &str,
    value: Value,
) -> Option<FormEvent> {
    let field = child_field_mut(state, table)?;
    let mut rows = table_rows(field)?;
    let updated = match rows.get_mut(row) {
        // Only a different value is a change: retyping the same cell must not
        // wake a row listener.
        Some(Value::Object(map)) if map.get(fieldname) != Some(&value) => {
            map.insert(fieldname.to_owned(), value);
            true
        }
        _ => false,
    };
    if !updated {
        return None;
    }
    write_table_rows(field, rows);
    Some(FormEvent::RowChanged {
        table: table.to_owned(),
        index: row,
        field: fieldname.to_owned(),
    })
}

/// The child grid's bookkeeping columns: never edited, never defaulted.
fn is_bookkeeping(fieldname: &str) -> bool {
    matches!(
        fieldname,
        "name"
            | "owner"
            | "creation"
            | "modified"
            | "modified_by"
            | "docstatus"
            | "parent"
            | "parentfield"
            | "parenttype"
            | "idx"
    )
}

fn is_child_layout(fieldtype: &str) -> bool {
    matches!(
        fieldtype,
        "Tab Break" | "Section Break" | "Column Break" | "Heading" | "HTML" | "Button"
    )
}

/// The value a new child cell starts with, from the child field's default.
fn default_cell(field: &DynField) -> Value {
    let default = field.default.clone().unwrap_or_default();
    match field.fieldtype.as_str() {
        "Check" => Value::Bool(default == "1" || default.eq_ignore_ascii_case("true")),
        "Int" => default
            .trim()
            .replace(['.', ','], "")
            .parse::<i64>()
            .map(Value::from)
            .ok()
            .unwrap_or(Value::Null),
        "Float" | "Currency" | "Percent" => default
            .parse::<f64>()
            .map(Value::from)
            .ok()
            .unwrap_or(Value::Null),
        _ if default.is_empty() => Value::Null,
        _ => Value::String(default),
    }
}

fn default_child_row(meta: &DynMeta) -> Value {
    let mut row = Map::new();
    for field in &meta.fields {
        if is_child_layout(&field.fieldtype)
            || is_bookkeeping(&field.fieldname)
            || field.fieldname == "tags"
        {
            continue;
        }
        row.insert(field.fieldname.clone(), default_cell(field));
    }
    Value::Object(row)
}

fn add_child_row(
    state: &mut FormState,
    table: &str,
    child_meta: Option<&DynMeta>,
) -> Option<FormEvent> {
    let field = child_field_mut(state, table)?;
    // A value that does not parse is the document's data, not ours: the editor
    // refuses to mirror anything into it, so adding a row is a no-op.
    let mut rows = table_rows(field)?;
    let index = rows.len();
    rows.push(child_meta.map_or_else(|| Value::Object(Map::new()), default_child_row));
    write_table_rows(field, rows);
    Some(FormEvent::RowAdded {
        table: table.to_owned(),
        index,
    })
}

fn remove_child_row(state: &mut FormState, table: &str, row: usize) -> Option<FormEvent> {
    let field = child_field_mut(state, table)?;
    let mut rows = table_rows(field)?;
    if row >= rows.len() {
        return None;
    }
    rows.remove(row);
    write_table_rows(field, rows);
    Some(FormEvent::RowRemoved {
        table: table.to_owned(),
        index: row,
    })
}

fn move_child_row(state: &mut FormState, table: &str, from: usize, to: usize) -> Vec<Effect> {
    if from == to {
        return Vec::new();
    }
    let Some(field) = child_field_mut(state, table) else {
        return Vec::new();
    };
    let Some(mut rows) = table_rows(field) else {
        return Vec::new();
    };
    if from >= rows.len() || to >= rows.len() {
        return Vec::new();
    }
    let row = rows.remove(from);
    rows.insert(to, row);
    write_table_rows(field, rows);
    Vec::new()
}

#[cfg(test)]
mod tests;
