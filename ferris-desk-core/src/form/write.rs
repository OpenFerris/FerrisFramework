//! The form's write pipeline: what a write asks for and what its answer means.
//!
//! Every action here returns [`Effect`]s instead of performing a request, so the
//! reducer stays synchronous: `begin_write` builds the [`ApiRequest`], the
//! adapter performs it, and the response comes back as
//! [`super::FormCommand::WriteSucceeded`] or `WriteFailed`.
//!
//! The in-flight action is tracked as [`super::PendingWrite`] because
//! `WriteVerb` cannot name a rename or a restore; the verb is only the transport
//! hint.

use serde_json::{Value, json};

use crate::effect::{Effect, Intent, Level, MessageKey, WriteVerb};
use crate::meta::docstatus_rank;
use crate::wire::ApiRequest;
use ferris_web_shared::route::path_segment;

use super::payload::fingerprint;
use super::{
    FormMode, FormState, PendingWrite, WriteOutcome, build_payload, duplicate_payload,
    strip_virtual_fields, validate,
};

pub(super) fn begin_write(state: &mut FormState, pending: &PendingWrite) -> Effect {
    state.saving = true;
    state.pending_write = Some(pending.clone());
    Effect::Request {
        request: pending_request(state, pending),
        intent: Intent::Write {
            verb: pending.verb(),
        },
    }
}

/// The `modified` the form loaded, percent-encoded for the query string.
///
/// A create (or a Single that was never materialised) has no stored version, so
/// it omits the precondition and the server keeps its last-write-wins path.
fn expected_version(state: &FormState) -> Option<String> {
    if state.is_new || state.name.is_empty() {
        return None;
    }
    state
        .doc
        .get("modified")
        .and_then(Value::as_str)
        .map(path_segment)
}

/// Append `?expected_version=...` to a write route, when the form holds one.
fn with_expected_version(path: String, state: &FormState) -> String {
    match expected_version(state) {
        Some(version) => format!("{path}?expected_version={version}"),
        None => path,
    }
}

fn pending_request(state: &FormState, pending: &PendingWrite) -> ApiRequest {
    let doctype = path_segment(&state.doctype);
    let name = path_segment(&state.name);
    match pending {
        PendingWrite::Save => {
            let payload = strip_virtual_fields(build_payload(&state.fields), state.meta.as_ref());
            if state.is_single {
                ApiRequest::put(
                    with_expected_version(format!("/api/single/{doctype}"), state),
                    payload,
                )
            } else if state.is_new || state.name.is_empty() {
                ApiRequest::post(format!("/api/resource/{doctype}"), payload)
            } else {
                ApiRequest::put(
                    with_expected_version(format!("/api/resource/{doctype}/{name}"), state),
                    payload,
                )
            }
        }
        PendingWrite::Submit => ApiRequest::post(
            with_expected_version(format!("/api/resource/{doctype}/{name}/submit"), state),
            json!({}),
        ),
        PendingWrite::Cancel => ApiRequest::post(
            with_expected_version(format!("/api/resource/{doctype}/{name}/cancel"), state),
            json!({}),
        ),
        PendingWrite::Amend => {
            ApiRequest::post(format!("/api/resource/{doctype}/{name}/amend"), json!({}))
        }
        PendingWrite::Delete => ApiRequest::delete(with_expected_version(
            format!("/api/resource/{doctype}/{name}"),
            state,
        )),
        PendingWrite::Duplicate => {
            let payload =
                strip_virtual_fields(duplicate_payload(&state.fields), state.meta.as_ref());
            ApiRequest::post(format!("/api/resource/{doctype}"), payload)
        }
        PendingWrite::Rename { to } => ApiRequest::post(
            format!("/api/resource/{doctype}/{name}/rename"),
            json!({ "new_name": to }),
        ),
        PendingWrite::Restore { token } => ApiRequest::post(
            format!("/api/resource/{doctype}/restore/{}", path_segment(token)),
            json!({}),
        ),
        PendingWrite::WorkflowAction { action } => ApiRequest::post(
            with_expected_version(
                format!("/api/workflow/{doctype}/{name}/{}", path_segment(action)),
                state,
            ),
            json!({}),
        ),
    }
}

/// Whether a write may start: the form is loaded, has metadata and nothing is
/// already in flight.
const fn ready(state: &FormState) -> bool {
    !state.saving && !state.loading && state.meta.is_some()
}

pub(super) fn save(state: &mut FormState) -> Vec<Effect> {
    if !ready(state) {
        return Vec::new();
    }
    state.error = None;
    state.error_detail = None;
    state.notice = None;
    let errors = validate(&mut state.fields);
    if !errors.is_empty() {
        // Name the fields that blocked the save: a required field inside a
        // non-active tab is invisible, and "check the fields" alone would not
        // say which one.
        let invalid: Vec<String> = state
            .fields
            .iter()
            .filter(|field| field.error.is_some())
            .map(|field| field.label.clone())
            .collect();
        let message = if invalid.is_empty() {
            MessageKey::new("components.form.validation.check_fields")
        } else {
            MessageKey::new("components.form.validation.summary")
                .with_arg("fields", invalid.join(", "))
        };
        state.error = Some(message.clone());
        state.last_write = Some(WriteOutcome::Failed {
            verb: WriteVerb::Save,
            detail: None,
        });
        // A failed validation is a failed save, not a silent no-op: the inline
        // banner says where, the toast says that the click did not store.
        return vec![Effect::Notify {
            level: Level::Error,
            message,
        }];
    }
    vec![begin_write(state, &PendingWrite::Save)]
}

/// A lifecycle transition against a stored document.
pub(super) fn lifecycle(state: &mut FormState, pending: &PendingWrite) -> Vec<Effect> {
    if !ready(state) || state.is_new || state.name.is_empty() {
        return Vec::new();
    }
    vec![begin_write(state, pending)]
}

pub(super) fn duplicate(state: &mut FormState) -> Vec<Effect> {
    // A form for a document that does not exist yet has nothing to copy, a
    // document that is not a draft cannot become one by being copied, and a
    // form whose load has not landed would copy an empty document.
    if !ready(state) || state.is_new || state.is_single || state.docstatus != 0 || !state.allow_copy
    {
        return Vec::new();
    }
    vec![begin_write(state, &PendingWrite::Duplicate)]
}

pub(super) fn delete(state: &mut FormState) -> Vec<Effect> {
    if !ready(state) || state.is_new || state.is_single || state.name.is_empty() {
        return Vec::new();
    }
    vec![begin_write(state, &PendingWrite::Delete)]
}

pub(super) fn restore(state: &mut FormState, token: &str) -> Vec<Effect> {
    if state.saving || token.trim().is_empty() {
        return Vec::new();
    }
    let pending = PendingWrite::Restore {
        token: token.to_owned(),
    };
    vec![begin_write(state, &pending)]
}

pub(super) fn rename(state: &mut FormState, to: &str) -> Vec<Effect> {
    let to = to.trim();
    if !ready(state)
        || state.is_new
        || state.is_single
        || state.name.is_empty()
        || to.is_empty()
        || to == state.name
    {
        return Vec::new();
    }
    let pending = PendingWrite::Rename { to: to.to_owned() };
    vec![begin_write(state, &pending)]
}

pub(super) fn workflow_action(state: &mut FormState, action: &str) -> Vec<Effect> {
    if !ready(state) || state.is_new || state.name.is_empty() {
        return Vec::new();
    }
    let pending = PendingWrite::WorkflowAction {
        action: action.to_owned(),
    };
    vec![begin_write(state, &pending)]
}

fn doc_route(state: &FormState, name: &str) -> String {
    format!(
        "/desk/{}/{}/{}",
        path_segment(&state.module),
        path_segment(&state.doctype),
        path_segment(name)
    )
}

fn list_route(state: &FormState) -> String {
    format!(
        "/desk/{}/{}/",
        path_segment(&state.module),
        path_segment(&state.doctype)
    )
}

/// Fold the engine's answer back into the form without a second read.
///
/// The mutating endpoints return the stored document, so the sidebar's edit
/// info, the status badge and the dirty baseline all update from the response.
/// The editable values are left as they are: a save persists exactly what the
/// form holds, so the current fields are the saved ones.
fn fold_stored(state: &mut FormState, doc: &Value) {
    if !doc.is_object() {
        return;
    }
    state.doc = doc.clone();
    state.docstatus = doc.get("docstatus").map_or(0, docstatus_rank);
    if let Some(name) = doc.get("name").and_then(Value::as_str) {
        name.clone_into(&mut state.name);
    }
    state.baseline = fingerprint(&state.fields);
}

fn success(verb: WriteVerb) -> Effect {
    Effect::Notify {
        level: Level::Success,
        message: MessageKey::new(verb.done_key()),
    }
}

fn navigate_to_document(state: &FormState, replace: bool) -> Option<Effect> {
    (!state.name.is_empty()).then(|| Effect::Navigate {
        to: doc_route(state, &state.name),
        replace,
    })
}

pub(super) fn write_succeeded(state: &mut FormState, verb: WriteVerb, doc: &Value) -> Vec<Effect> {
    state.saving = false;
    // The in-flight write knows what the verb cannot say (`Rename`, `Restore`).
    let pending = state.pending_write.take();
    state.last_write = Some(WriteOutcome::Succeeded { verb });
    match pending {
        Some(PendingWrite::Rename { .. }) => succeeded_rename(state, doc),
        Some(PendingWrite::Restore { .. }) => succeeded_restore(state, doc),
        Some(PendingWrite::Delete) => succeeded_delete(state),
        Some(PendingWrite::Duplicate) => succeeded_duplicate(state, doc),
        Some(PendingWrite::Amend) => succeeded_amend(state, doc),
        Some(PendingWrite::WorkflowAction { .. }) => succeeded_workflow_action(state, doc),
        Some(PendingWrite::Save | PendingWrite::Submit | PendingWrite::Cancel) => {
            succeeded_form_write(state, verb, doc)
        }
        None => {
            // A write this reducer did not start (a layout move, a settings
            // dialog, an undo): only the toast is ours to raise.
            fold_stored(state, doc);
            vec![success(verb)]
        }
    }
}

fn succeeded_rename(state: &mut FormState, doc: &Value) -> Vec<Effect> {
    fold_stored(state, doc);
    state.mode = FormMode::Edit;
    state.is_new = false;
    let mut effects = vec![Effect::Notify {
        level: Level::Success,
        message: MessageKey::new("components.form.rename.success")
            .with_arg("name", state.name.clone()),
    }];
    effects.extend(navigate_to_document(state, false));
    effects
}

fn succeeded_restore(state: &mut FormState, doc: &Value) -> Vec<Effect> {
    fold_stored(state, doc);
    // Restoring a deleted document is the inverse of the delete, so it reuses
    // the undo wording and asks for a fresh read of the restored record.
    vec![success(WriteVerb::Undo), Effect::Reload]
}

fn succeeded_delete(state: &mut FormState) -> Vec<Effect> {
    state.doc = Value::Null;
    state.fields.clear();
    state.name.clear();
    vec![
        success(WriteVerb::Delete),
        Effect::Navigate {
            to: list_route(state),
            replace: true,
        },
    ]
}

fn succeeded_duplicate(state: &mut FormState, doc: &Value) -> Vec<Effect> {
    fold_stored(state, doc);
    let mut effects = vec![success(WriteVerb::Duplicate)];
    effects.extend(navigate_to_document(state, false));
    effects
}

fn succeeded_amend(state: &mut FormState, doc: &Value) -> Vec<Effect> {
    let was_new = state.is_new;
    fold_stored(state, doc);
    // An amend clones the document into a fresh draft under a new name: the
    // route has to follow it or the form keeps describing the cancelled record.
    state.is_new = false;
    state.mode = FormMode::Edit;
    let mut effects = vec![success(WriteVerb::Amend)];
    effects.extend(navigate_to_document(state, was_new));
    effects
}

fn succeeded_workflow_action(state: &mut FormState, doc: &Value) -> Vec<Effect> {
    fold_stored(state, doc);
    state.is_new = false;
    state.mode = FormMode::Edit;
    vec![success(WriteVerb::Submit), Effect::Reload]
}

fn succeeded_form_write(state: &mut FormState, verb: WriteVerb, doc: &Value) -> Vec<Effect> {
    let created = state.is_new;
    let single = state.is_single;
    fold_stored(state, doc);
    if !single {
        state.is_new = false;
        state.mode = FormMode::Edit;
    }
    let mut effects = vec![success(verb)];
    // A create lives at a different route than `/…/new`; without the move a
    // second "Save" would create a second document.
    if created && !single {
        effects.extend(navigate_to_document(state, false));
    }
    // A lifecycle transition changes what is editable (a submitted or cancelled
    // document locks its fields), and the current fields were built for the
    // previous docstatus. Reading the document again lets the adapter rebuild
    // them from the authoritative answer.
    if state.docstatus != 0 {
        effects.push(Effect::Reload);
    }
    effects
}

pub(super) fn write_failed(
    state: &mut FormState,
    verb: WriteVerb,
    message: String,
    conflict: bool,
) -> Vec<Effect> {
    state.saving = false;
    let pending = state.pending_write.take();
    // A rename has its own catalogue entry, which interpolates the detail; the
    // generic write keys do not, so the detail travels next to the key in
    // `error_detail` and the adapter appends it. A version conflict has its own
    // wording because the write did not fail for the reason the verb names: the
    // document moved under the form, so the adapter reloads it.
    let key = if conflict {
        MessageKey::new("components.form.write.error.conflict")
    } else {
        match pending {
            Some(PendingWrite::Rename { .. }) => MessageKey::new("components.form.rename.failed")
                .with_arg("message", message.clone()),
            _ => MessageKey::new(verb.error_key()),
        }
    };
    state.error = Some(key.clone());
    state.error_detail = Some(message.clone());
    state.last_write = Some(WriteOutcome::Failed {
        verb,
        detail: Some(message),
    });
    let mut effects = vec![Effect::Notify {
        level: Level::Error,
        message: key,
    }];
    if conflict {
        // The form holds a stale document; re-read the stored one instead of
        // letting the next save overwrite it with the same stale payload.
        effects.push(Effect::Reload);
    }
    effects
}
