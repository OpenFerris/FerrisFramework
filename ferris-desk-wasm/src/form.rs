//! Form facade: one handle per open form, state kept inside the module.
//!
//! The shell calls [`form_open`] once per mounted form and then
//! [`form_dispatch`] for every user command. The answer is always the JSON
//! envelope `{ "handle", "view", "effects", "events" }`: the view is what Solid
//! renders, the effects are what the adapter executes and the events are the
//! facts the reducer observed (a field or a child row changed) for Client
//! Scripts to react to. Nothing about the form's internals leaves the module
//! except that projection.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;

use ferris_desk_core::effect::Effect;
use ferris_desk_core::form::{self, FormCommand, FormEvent, FormState};
use serde_json::Value;
use wasm_bindgen::prelude::wasm_bindgen;

thread_local! {
    static FORMS: RefCell<HashMap<u32, FormState>> = RefCell::new(HashMap::new());
    static NEXT_HANDLE: Cell<u32> = const { Cell::new(1) };
}

fn store(state: FormState) -> u32 {
    let handle = NEXT_HANDLE.with(|next| {
        let value = next.get();
        next.set(value.wrapping_add(1).max(1));
        value
    });
    FORMS.with(|forms| {
        forms.borrow_mut().insert(handle, state);
    });
    handle
}

fn error(code: &str, detail: &str) -> String {
    serde_json::json!({ "error": { "code": code, "message": detail } }).to_string()
}

fn envelope(handle: u32, view: &FormState, effects: &[Effect], events: &[FormEvent]) -> String {
    match serde_json::to_value(view.view()) {
        Ok(view) => serde_json::json!({
            "handle": handle,
            "view": view,
            "effects": effects,
            "events": events,
        })
        .to_string(),
        Err(failure) => error("serialize", &failure.to_string()),
    }
}

/// Open a form and return its handle plus the initial view.
///
/// `meta_json` empty means "metadata still loading": the shell dispatches
/// [`FormCommand::Loaded`] once the metadata arrives. When it is present, the
/// load happens here so the first paint already has the fields.
#[wasm_bindgen]
#[must_use]
pub fn form_open(
    doctype: &str,
    module: &str,
    meta_json: &str,
    doc_json: &str,
    is_new: bool,
) -> String {
    let mut state = FormState::new(doctype, module);
    let (effects, events) = if meta_json.trim().is_empty() {
        (Vec::new(), Vec::new())
    } else {
        let meta = match serde_json::from_str(meta_json) {
            Ok(meta) => meta,
            Err(failure) => return error("meta", &failure.to_string()),
        };
        let doc: Value = if doc_json.trim().is_empty() {
            Value::Null
        } else {
            match serde_json::from_str(doc_json) {
                Ok(doc) => doc,
                Err(failure) => return error("document", &failure.to_string()),
            }
        };
        let reduction =
            form::reduce_with_events(&mut state, FormCommand::Loaded { meta, doc, is_new });
        (reduction.effects, reduction.events)
    };
    let handle = store(state);
    FORMS.with(|forms| {
        forms.borrow().get(&handle).map_or_else(
            || error("handle", "the form vanished while opening"),
            |state| envelope(handle, state, &effects, &events),
        )
    })
}

/// Dispatch one command to an open form.
#[wasm_bindgen]
#[must_use]
pub fn form_dispatch(handle: u32, command_json: &str) -> String {
    let command: FormCommand = match serde_json::from_str(command_json) {
        Ok(command) => command,
        Err(failure) => return error("command", &failure.to_string()),
    };
    FORMS.with(|forms| {
        let mut forms = forms.borrow_mut();
        let Some(state) = forms.get_mut(&handle) else {
            return error("handle", "unknown form handle");
        };
        let reduction = form::reduce_with_events(state, command);
        envelope(handle, state, &reduction.effects, &reduction.events)
    })
}

/// Re-read the current view without changing the state.
#[wasm_bindgen]
#[must_use]
pub fn form_view(handle: u32) -> String {
    FORMS.with(|forms| {
        forms.borrow().get(&handle).map_or_else(
            || error("handle", "unknown form handle"),
            |state| {
                serde_json::to_string(&state.view())
                    .unwrap_or_else(|failure| error("serialize", &failure.to_string()))
            },
        )
    })
}

/// Release a form. Idempotent: closing an unknown handle is not an error.
#[wasm_bindgen]
pub fn form_close(handle: u32) {
    FORMS.with(|forms| {
        forms.borrow_mut().remove(&handle);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn meta() -> String {
        json!({
            "name": "Task",
            "module": "Projects",
            "title_field": "title",
            "search_fields": [],
            "date_field": null,
            "fields": [
                { "fieldname": "title", "fieldtype": "Data", "label": null, "options": null,
                  "reqd": true, "read_only": false, "hidden": false,
                  "in_list_view": true, "in_standard_filter": false },
                { "fieldname": "status", "fieldtype": "Data", "label": null, "options": null,
                  "reqd": false, "read_only": false, "hidden": false,
                  "in_list_view": true, "in_standard_filter": false,
                  "depends_on": "doc.title != ''" }
            ],
            "is_submittable": false,
            "allow_submit": false,
            "allow_cancel": false,
            "read_only": false,
            "is_virtual": false,
            "hidden": false,
            "is_single": false
        })
        .to_string()
    }

    #[test]
    fn open_dispatch_and_close_round_trip_through_json() {
        let opened = form_open("Task", "Projects", &meta(), "", false);
        let opened: Value =
            serde_json::from_str(&opened).unwrap_or_else(|failure| panic!("{failure}: {opened}"));
        let handle = u32::try_from(
            opened["handle"]
                .as_u64()
                .unwrap_or_else(|| panic!("no handle in {opened}")),
        )
        .expect("the handle fits in u32");
        assert_eq!(opened["view"]["doctype"], "Task");
        assert_eq!(
            opened["view"]["fields"].as_array().expect("fields").len(),
            2
        );

        let command = json!({ "SetField": { "field": "title", "value": { "text": "Ship it" } } });
        let dispatched: Value = serde_json::from_str(&form_dispatch(handle, &command.to_string()))
            .expect("an envelope");
        assert_eq!(dispatched["view"]["fields"][0]["value"]["text"], "Ship it");

        form_close(handle);
        let missing: Value =
            serde_json::from_str(&form_dispatch(handle, "\"Save\"")).expect("an error envelope");
        assert_eq!(missing["error"]["code"], "handle");
    }

    #[test]
    fn dispatch_reports_field_and_child_row_events() {
        let mut meta: Value = serde_json::from_str(&meta()).expect("meta");
        meta["fields"].as_array_mut().expect("fields").push(json!({
            "fieldname": "lines", "fieldtype": "Table", "options": "Line",
            "label": null, "reqd": false, "read_only": false, "hidden": false,
            "in_list_view": false, "in_standard_filter": false,
        }));
        let doc = json!({ "name": "TASK-1", "docstatus": 0, "title": "x", "lines": [] });
        let opened: Value = serde_json::from_str(&form_open(
            "Task",
            "Projects",
            &meta.to_string(),
            &doc.to_string(),
            false,
        ))
        .expect("envelope");
        let handle = u32::try_from(opened["handle"].as_u64().expect("handle"))
            .expect("the handle fits in u32");
        assert_eq!(opened["events"], json!([]), "a load reports no events");

        let field = json!({ "SetField": { "field": "title", "value": { "text": "Ship it" } } });
        let dispatched: Value =
            serde_json::from_str(&form_dispatch(handle, &field.to_string())).expect("an envelope");
        assert_eq!(
            dispatched["events"],
            json!([{ "kind": "field_changed", "field": "title" }])
        );

        let row = json!({ "AddChildRow": { "table": "lines", "child_meta": null } });
        let dispatched: Value =
            serde_json::from_str(&form_dispatch(handle, &row.to_string())).expect("an envelope");
        assert_eq!(
            dispatched["events"],
            json!([{ "kind": "row_added", "table": "lines", "index": 0 }])
        );

        form_close(handle);
    }

    #[test]
    fn a_bad_command_does_not_lose_the_handle() {
        let opened: Value = serde_json::from_str(&form_open("Task", "Projects", &meta(), "", true))
            .expect("envelope");
        let handle = u32::try_from(opened["handle"].as_u64().expect("handle"))
            .expect("the handle fits in u32");
        let bad: Value =
            serde_json::from_str(&form_dispatch(handle, "{not json")).expect("error envelope");
        assert_eq!(bad["error"]["code"], "command");
        assert!(form_view(handle).contains("Task"));
        form_close(handle);
    }
}
