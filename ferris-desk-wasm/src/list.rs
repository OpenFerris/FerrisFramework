//! List facade: one handle per open list, state kept inside the module.
//!
//! The envelope carries `generation` as well as the view and the effects: the
//! adapter must echo it in [`ListCommand::Loaded`] so a slow page cannot
//! overwrite a newer one. That token is the only piece of the state the shell
//! needs, and it is cheaper to send it than to make the shell read the state.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;

use ferris_desk_core::effect::Effect;
use ferris_desk_core::list::{self, ListCommand, ListState, SavedViewState};
use wasm_bindgen::prelude::wasm_bindgen;

thread_local! {
    static LISTS: RefCell<HashMap<u32, ListState>> = RefCell::new(HashMap::new());
    static NEXT_HANDLE: Cell<u32> = const { Cell::new(1) };
}

fn store(state: ListState) -> u32 {
    let handle = NEXT_HANDLE.with(|next| {
        let value = next.get();
        next.set(value.wrapping_add(1).max(1));
        value
    });
    LISTS.with(|lists| {
        lists.borrow_mut().insert(handle, state);
    });
    handle
}

fn error(code: &str, detail: &str) -> String {
    serde_json::json!({ "error": { "code": code, "message": detail } }).to_string()
}

fn envelope(handle: u32, state: &ListState, effects: &[Effect]) -> String {
    match serde_json::to_value(state.view()) {
        Ok(view) => serde_json::json!({
            "handle": handle,
            "view": view,
            "effects": effects,
            "generation": state.generation,
            "persist_key": state.persist_key(),
        })
        .to_string(),
        Err(failure) => error("serialize", &failure.to_string()),
    }
}

/// Open a list, bind its metadata and persisted view, and ask for page one.
///
/// Empty `meta_json` / `saved_json` mean "not available yet"; the shell can
/// dispatch an `Initialise` later with what it has.
#[wasm_bindgen]
#[must_use]
pub fn list_open(
    doctype: &str,
    module: &str,
    view_id: &str,
    meta_json: &str,
    saved_json: &str,
) -> String {
    let mut state = ListState::new(doctype, module, view_id);

    let meta = if meta_json.trim().is_empty() {
        None
    } else {
        match serde_json::from_str(meta_json) {
            Ok(meta) => Some(meta),
            Err(failure) => return error("meta", &failure.to_string()),
        }
    };
    let saved: Option<SavedViewState> = if saved_json.trim().is_empty() {
        None
    } else {
        match serde_json::from_str(saved_json) {
            Ok(saved) => Some(saved),
            Err(failure) => return error("saved", &failure.to_string()),
        }
    };

    let effects = list::reduce(&mut state, ListCommand::Initialise { meta, saved });
    let handle = store(state);
    LISTS.with(|lists| {
        lists.borrow().get(&handle).map_or_else(
            || error("handle", "the list vanished while opening"),
            |state| envelope(handle, state, &effects),
        )
    })
}

/// Dispatch one command to an open list.
#[wasm_bindgen]
#[must_use]
pub fn list_dispatch(handle: u32, command_json: &str) -> String {
    let command: ListCommand = match serde_json::from_str(command_json) {
        Ok(command) => command,
        Err(failure) => return error("command", &failure.to_string()),
    };
    LISTS.with(|lists| {
        let mut lists = lists.borrow_mut();
        let Some(state) = lists.get_mut(&handle) else {
            return error("handle", "unknown list handle");
        };
        let effects = list::reduce(state, command);
        envelope(handle, state, &effects)
    })
}

/// Re-read the current view without changing the state.
#[wasm_bindgen]
#[must_use]
pub fn list_view(handle: u32) -> String {
    LISTS.with(|lists| {
        lists.borrow().get(&handle).map_or_else(
            || error("handle", "unknown list handle"),
            |state| {
                serde_json::to_string(&state.view())
                    .unwrap_or_else(|failure| error("serialize", &failure.to_string()))
            },
        )
    })
}

/// Release a list. Idempotent.
#[wasm_bindgen]
pub fn list_close(handle: u32) {
    LISTS.with(|lists| {
        lists.borrow_mut().remove(&handle);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn meta() -> String {
        json!({
            "name": "Task",
            "module": "Projects",
            "title_field": "title",
            "search_fields": [],
            "date_field": null,
            "fields": [
                { "fieldname": "title", "fieldtype": "Data", "label": null, "options": null,
                  "reqd": false, "read_only": false, "hidden": false,
                  "in_list_view": true, "in_standard_filter": false },
                { "fieldname": "status", "fieldtype": "Select", "label": null, "options": null,
                  "reqd": false, "read_only": false, "hidden": false,
                  "in_list_view": true, "in_standard_filter": false }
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
    fn opening_asks_for_page_one_and_search_reaches_the_body() {
        let opened: Value =
            serde_json::from_str(&list_open("Task", "Projects", "list", &meta(), ""))
                .expect("envelope");
        let handle = u32::try_from(opened["handle"].as_u64().expect("handle"))
            .expect("the handle fits in u32");
        assert_eq!(opened["view"]["doctype"], "Task");
        let request = opened["effects"]
            .as_array()
            .expect("effects")
            .iter()
            .find(|effect| effect["type"] == "request")
            .unwrap_or_else(|| panic!("no request in {opened}"));
        assert_eq!(request["request"]["body"]["limit_start"], json!(0));

        let searched: Value =
            serde_json::from_str(&list_dispatch(handle, "{\"SetSearch\":\"invoice\"}"))
                .expect("envelope");
        let request = searched["effects"]
            .as_array()
            .expect("effects")
            .iter()
            .find(|effect| effect["type"] == "request")
            .unwrap_or_else(|| panic!("no request in {searched}"));
        assert_eq!(request["request"]["body"]["search"], json!("invoice"));
        assert!(searched["generation"].as_u64().expect("generation") > 0);

        list_close(handle);
        let missing: Value = serde_json::from_str(&list_view(handle)).expect("an error envelope");
        assert_eq!(missing["error"]["code"], "handle");
    }
}
