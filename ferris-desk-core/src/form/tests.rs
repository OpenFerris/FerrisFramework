use super::*;
use crate::meta::DynField;
use crate::wire::ApiRequest;
use serde_json::json;

fn meta(fields: Vec<DynField>) -> DynMeta {
    DynMeta {
        name: "Task".to_owned(),
        is_submittable: true,
        allow_write: true,
        allow_create: true,
        allow_submit: true,
        allow_cancel: true,
        allow_amend: true,
        allow_delete: true,
        allow_copy: true,
        allow_rename: true,
        fields,
        ..DynMeta::default()
    }
}

fn data_field(fieldname: &str) -> DynField {
    DynField {
        fieldname: fieldname.to_owned(),
        fieldtype: "Data".to_owned(),
        ..DynField::default()
    }
}

fn table_field(fieldname: &str) -> DynField {
    DynField {
        fieldname: fieldname.to_owned(),
        fieldtype: "Table".to_owned(),
        options: Some("Line".to_owned()),
        ..DynField::default()
    }
}

fn loaded_state() -> FormState {
    let mut state = FormState::new("Task", "desk");
    let doc = json!({ "name": "TASK-1", "docstatus": 0, "subject": "Hola", "lines": [] });
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject"), table_field("lines")]),
            doc,
            is_new: false,
        },
    );
    state
}

fn requests(effects: &[Effect]) -> Vec<&ApiRequest> {
    effects
        .iter()
        .filter_map(|effect| match effect {
            Effect::Request { request, .. } => Some(request),
            _ => None,
        })
        .collect()
}

fn table_text(state: &FormState) -> String {
    state
        .fields
        .iter()
        .find(|field| field.fieldname == "lines")
        .map(|field| field.value.text.clone())
        .expect("the table field exists")
}

#[test]
fn a_loaded_document_builds_the_fields_and_the_baseline() {
    let state = loaded_state();
    assert_eq!(state.mode, FormMode::Edit);
    assert_eq!(state.name, "TASK-1");
    assert_eq!(state.docstatus, 0);
    assert!(!state.dirty(), "a freshly loaded form is pristine");
    assert!(!state.loading);
    assert!(state.meta.is_some());
    let view = state.view();
    assert_eq!(view.title, "TASK-1");
    assert_eq!(view.tabs, vec![(String::new(), "General".to_owned())]);
    assert_eq!(view.default_tab, "");
    assert!(view.actions.can_save);
    assert!(view.actions.can_submit, "a draft may be submitted");
}

#[test]
fn save_follows_the_write_and_create_policy_of_the_caller() {
    let mut read_only = meta(vec![data_field("subject")]);
    read_only.allow_write = false;
    read_only.allow_create = false;
    let mut state = FormState::new("Task", "desk");
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: read_only,
            doc: json!({ "name": "TASK-1", "docstatus": 0, "subject": "Hola" }),
            is_new: false,
        },
    );
    assert!(
        !state.view().actions.can_save,
        "a caller without Write on an existing row must not see Save"
    );

    let mut create_only = meta(vec![data_field("subject")]);
    create_only.allow_write = false;
    create_only.allow_create = true;
    let mut state = FormState::new("Task", "desk");
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: create_only,
            doc: Value::Null,
            is_new: true,
        },
    );
    assert!(
        state.view().actions.can_save,
        "a new document follows Create, not Write"
    );
}

#[test]
fn editing_a_field_makes_the_form_dirty_and_typing_it_back_makes_it_clean() {
    let mut state = loaded_state();
    reduce(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text("Chao"),
        },
    );
    assert!(state.dirty());
    reduce(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text("Hola"),
        },
    );
    assert!(!state.dirty());
}

#[test]
fn a_field_change_is_emitted_only_when_the_value_changes() {
    let mut state = loaded_state();
    let reduction = reduce_with_events(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text("Chao"),
        },
    );
    assert_eq!(
        reduction.events,
        vec![FormEvent::FieldChanged {
            field: "subject".to_owned()
        }]
    );
    assert_eq!(reduction.effects, Vec::new(), "a field edit has no effects");

    let same = reduce_with_events(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text("Chao"),
        },
    );
    assert_eq!(
        same.events,
        Vec::new(),
        "retyping the value is not a change"
    );

    let unknown = reduce_with_events(
        &mut state,
        FormCommand::SetField {
            field: "missing".to_owned(),
            value: FieldValue::text("x"),
        },
    );
    assert_eq!(unknown.events, Vec::new(), "an unknown field is a no-op");
}

#[test]
fn flipping_a_check_emits_one_field_change() {
    let mut state = FormState::new("Task", "desk");
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![DynField {
                fieldname: "done".to_owned(),
                fieldtype: "Check".to_owned(),
                ..DynField::default()
            }]),
            doc: json!({ "name": "TASK-1", "docstatus": 0, "done": false }),
            is_new: false,
        },
    );
    let reduction = reduce_with_events(
        &mut state,
        FormCommand::SetCheck {
            field: "done".to_owned(),
            checked: true,
        },
    );
    assert_eq!(
        reduction.events,
        vec![FormEvent::FieldChanged {
            field: "done".to_owned()
        }]
    );
    let unchanged = reduce_with_events(
        &mut state,
        FormCommand::SetCheck {
            field: "done".to_owned(),
            checked: true,
        },
    );
    assert_eq!(unchanged.events, Vec::new());
}

#[test]
fn child_row_commands_emit_their_events_in_order() {
    let mut state = loaded_state();

    let added = reduce_with_events(
        &mut state,
        FormCommand::AddChildRow {
            table: "lines".to_owned(),
            child_meta: None,
        },
    );
    assert_eq!(
        added.events,
        vec![FormEvent::RowAdded {
            table: "lines".to_owned(),
            index: 0
        }]
    );

    let changed = reduce_with_events(
        &mut state,
        FormCommand::SetChildField {
            table: "lines".to_owned(),
            row: 0,
            field: "label".to_owned(),
            value: json!("a"),
        },
    );
    assert_eq!(
        changed.events,
        vec![FormEvent::RowChanged {
            table: "lines".to_owned(),
            index: 0,
            field: "label".to_owned()
        }]
    );

    let same = reduce_with_events(
        &mut state,
        FormCommand::SetChildField {
            table: "lines".to_owned(),
            row: 0,
            field: "label".to_owned(),
            value: json!("a"),
        },
    );
    assert_eq!(
        same.events,
        Vec::new(),
        "the same cell value is not a change"
    );

    let out_of_range = reduce_with_events(
        &mut state,
        FormCommand::SetChildField {
            table: "lines".to_owned(),
            row: 9,
            field: "label".to_owned(),
            value: json!("x"),
        },
    );
    assert_eq!(out_of_range.events, Vec::new());

    reduce_with_events(
        &mut state,
        FormCommand::AddChildRow {
            table: "lines".to_owned(),
            child_meta: None,
        },
    );
    let moved = reduce_with_events(
        &mut state,
        FormCommand::MoveChildRow {
            table: "lines".to_owned(),
            from: 0,
            to: 1,
        },
    );
    assert_eq!(
        moved.events,
        Vec::new(),
        "a reorder is not a cell edit, so it wakes no row listener"
    );

    let removed = reduce_with_events(
        &mut state,
        FormCommand::RemoveChildRow {
            table: "lines".to_owned(),
            row: 0,
        },
    );
    assert_eq!(
        removed.events,
        vec![FormEvent::RowRemoved {
            table: "lines".to_owned(),
            index: 0
        }]
    );

    let missing = reduce_with_events(
        &mut state,
        FormCommand::RemoveChildRow {
            table: "lines".to_owned(),
            row: 9,
        },
    );
    assert_eq!(missing.events, Vec::new());
}

#[test]
fn loads_and_validation_emit_no_field_events() {
    let mut state = FormState::new("Task", "desk");
    let loaded = reduce_with_events(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject")]),
            doc: json!({ "name": "TASK-1", "docstatus": 0, "subject": "Hola" }),
            is_new: false,
        },
    );
    assert_eq!(
        loaded.events,
        Vec::new(),
        "a load rebuilds the form; there is no earlier value to compare"
    );

    state.fields[0].reqd = true;
    for command in [
        FormCommand::Blur {
            field: "subject".to_owned(),
        },
        FormCommand::Validate,
    ] {
        assert_eq!(reduce_with_events(&mut state, command).events, Vec::new());
    }

    // Fill the required field so the save reaches the request instead of
    // stopping at validation.
    reduce_with_events(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text("Hola"),
        },
    );
    let saved = reduce_with_events(&mut state, FormCommand::Save);
    assert!(!saved.effects.is_empty(), "the save still asks the server");
    assert_eq!(saved.events, Vec::new(), "a write is not a field change");
}

#[test]
fn save_updates_an_existing_document_with_the_payload() {
    let mut state = loaded_state();
    reduce(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text("Chao"),
        },
    );
    let effects = reduce(&mut state, FormCommand::Save);
    let requests = requests(&effects);
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method, "PUT");
    assert_eq!(requests[0].path, "/api/resource/Task/TASK-1");
    assert_eq!(
        requests[0]
            .body
            .as_ref()
            .and_then(|body| body.get("subject")),
        Some(&json!("Chao"))
    );
    assert!(state.saving);
    assert_eq!(state.pending_write, Some(PendingWrite::Save));
}

/// A Client Script may unlock a field in the view, but the reducer still sends
/// the value and the server still decides: the client never authorizes a write.
#[test]
fn a_view_unlocked_field_is_still_sent_to_the_server() {
    let mut state = loaded_state();
    state
        .fields
        .iter_mut()
        .find(|field| field.fieldname == "subject")
        .expect("the subject field exists")
        .read_only = true;
    reduce_with_events(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text("Chao"),
        },
    );
    let effects = reduce(&mut state, FormCommand::Save);
    let requests = requests(&effects);
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0]
            .body
            .as_ref()
            .and_then(|body| body.get("subject")),
        Some(&json!("Chao")),
        "the request carries the value; the server validates it"
    );
}

#[test]
fn save_creates_a_new_document_and_a_single_upserts() {
    let mut state = FormState::new("Task", "desk");
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject")]),
            doc: Value::Null,
            is_new: true,
        },
    );
    let effects = reduce(&mut state, FormCommand::Save);
    assert_eq!(requests(&effects)[0].method, "POST");
    assert_eq!(requests(&effects)[0].path, "/api/resource/Task");

    let mut single = FormState::new("Settings", "desk");
    let mut single_meta = meta(vec![data_field("subject")]);
    single_meta.name = "Settings".to_owned();
    single_meta.is_single = true;
    reduce(
        &mut single,
        FormCommand::Loaded {
            meta: single_meta,
            doc: json!({ "subject": "x" }),
            is_new: true,
        },
    );
    let effects = reduce(&mut single, FormCommand::Save);
    assert_eq!(requests(&effects)[0].method, "PUT");
    assert_eq!(requests(&effects)[0].path, "/api/single/Settings");
}

#[test]
fn a_failed_validation_requests_nothing_and_names_the_fields() {
    let mut state = loaded_state();
    reduce(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text(""),
        },
    );
    state.fields[0].reqd = true;
    let effects = reduce(&mut state, FormCommand::Save);
    assert!(requests(&effects).is_empty());
    assert!(!state.saving);
    let message = state.error.expect("the banner names the failure");
    assert_eq!(message.key, "components.form.validation.summary");
    assert!(
        message
            .args
            .iter()
            .any(|(key, value)| key == "fields" && value.contains("Subject"))
    );
    assert!(matches!(
        effects.as_slice(),
        [Effect::Notify {
            level: Level::Error,
            ..
        }]
    ));
}

#[test]
fn a_create_success_navigates_to_the_assigned_name_and_marks_the_form_clean() {
    let mut state = FormState::new("Task", "desk");
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject")]),
            doc: Value::Null,
            is_new: true,
        },
    );
    reduce(&mut state, FormCommand::Save);
    let effects = reduce(
        &mut state,
        FormCommand::WriteSucceeded {
            verb: WriteVerb::Save,
            doc: json!({ "name": "TASK-2", "docstatus": 0 }),
        },
    );
    assert!(!state.is_new);
    assert_eq!(state.mode, FormMode::Edit);
    assert_eq!(state.name, "TASK-2");
    assert!(!state.dirty());
    assert!(effects.iter().any(|effect| matches!(
        effect,
        Effect::Navigate { to, .. } if to == "/desk/desk/Task/TASK-2"
    )));
}

#[test]
fn a_submitted_write_asks_for_a_reload_so_the_fields_lock() {
    let mut state = loaded_state();
    reduce(&mut state, FormCommand::Submit);
    assert_eq!(state.pending_write, Some(PendingWrite::Submit),);
    let effects = reduce(
        &mut state,
        FormCommand::WriteSucceeded {
            verb: WriteVerb::Submit,
            doc: json!({ "name": "TASK-1", "docstatus": 1 }),
        },
    );
    assert_eq!(state.docstatus, 1);
    assert!(effects.contains(&Effect::Reload));
    assert!(!state.view().actions.can_submit);
}

#[test]
fn a_lifecycle_transition_needs_a_stored_document() {
    let mut state = FormState::new("Task", "desk");
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject")]),
            doc: Value::Null,
            is_new: true,
        },
    );
    assert!(reduce(&mut state, FormCommand::Submit).is_empty());
    assert!(reduce(&mut state, FormCommand::Cancel).is_empty());
    assert!(reduce(&mut state, FormCommand::Delete).is_empty());
    assert!(!state.saving);
}

#[test]
fn delete_navigates_back_to_the_list() {
    let mut state = loaded_state();
    reduce(&mut state, FormCommand::Delete);
    let effects = reduce(
        &mut state,
        FormCommand::WriteSucceeded {
            verb: WriteVerb::Delete,
            doc: Value::Null,
        },
    );
    assert!(effects.iter().any(|effect| matches!(
        effect,
        Effect::Navigate { to, replace: true } if to == "/desk/desk/Task/"
    )));
    assert!(state.fields.is_empty());
}

#[test]
fn duplicate_requires_a_draft_and_the_copy_permission() {
    let mut state = loaded_state();
    state.allow_copy = false;
    assert!(reduce(&mut state, FormCommand::Duplicate).is_empty());
    state.allow_copy = true;

    // A submitted document cannot become a draft by being copied.
    state.docstatus = 1;
    assert!(reduce(&mut state, FormCommand::Duplicate).is_empty());

    state.docstatus = 0;
    let effects = reduce(&mut state, FormCommand::Duplicate);
    assert_eq!(requests(&effects)[0].path, "/api/resource/Task");
}

#[test]
fn rename_posts_the_new_name_and_follows_the_document() {
    let mut state = loaded_state();
    assert!(
        reduce(
            &mut state,
            FormCommand::Rename {
                to: "TASK-1".to_owned()
            }
        )
        .is_empty(),
        "renaming to the current name is a no-op"
    );
    let effects = reduce(
        &mut state,
        FormCommand::Rename {
            to: "TASK-9".to_owned(),
        },
    );
    let requests = requests(&effects);
    assert_eq!(requests[0].path, "/api/resource/Task/TASK-1/rename");
    assert_eq!(requests[0].body, Some(json!({ "new_name": "TASK-9" })));

    let effects = reduce(
        &mut state,
        FormCommand::WriteSucceeded {
            verb: WriteVerb::Save,
            doc: json!({ "name": "TASK-9", "docstatus": 0 }),
        },
    );
    assert_eq!(state.name, "TASK-9");
    assert!(effects.iter().any(|effect| matches!(
        effect,
        Effect::Navigate { to, .. } if to == "/desk/desk/Task/TASK-9"
    )));
    assert!(effects.iter().any(|effect| matches!(
        effect,
        Effect::Notify { message, .. } if message.key == "components.form.rename.success"
    )));
}

#[test]
fn restore_posts_to_the_restore_endpoint() {
    let mut state = loaded_state();
    let effects = reduce(
        &mut state,
        FormCommand::Restore {
            token: "abc/123".to_owned(),
        },
    );
    let requests = requests(&effects);
    assert_eq!(requests[0].method, "POST");
    assert_eq!(requests[0].path, "/api/resource/Task/restore/abc%2F123");
    assert_eq!(
        state.pending_write,
        Some(PendingWrite::Restore {
            token: "abc/123".to_owned()
        })
    );
}

#[test]
fn a_write_failure_reports_the_server_detail() {
    let mut state = loaded_state();
    reduce(&mut state, FormCommand::Save);
    let effects = reduce(
        &mut state,
        FormCommand::WriteFailed {
            verb: WriteVerb::Save,
            message: "boom".to_owned(),
            conflict: false,
        },
    );
    assert!(!state.saving);
    assert!(state.pending_write.is_none());
    assert_eq!(state.error_detail.as_deref(), Some("boom"));
    assert_eq!(
        state.error.as_ref().map(|error| error.key.as_str()),
        Some("components.form.write.error.save")
    );
    assert!(matches!(
        effects.as_slice(),
        [Effect::Notify {
            level: Level::Error,
            ..
        }]
    ));
}

#[test]
fn write_commands_are_ignored_while_one_is_in_flight() {
    let mut state = loaded_state();
    reduce(&mut state, FormCommand::Save);
    assert!(reduce(&mut state, FormCommand::Submit).is_empty());
    assert!(reduce(&mut state, FormCommand::Delete).is_empty());
    assert!(reduce(&mut state, FormCommand::Save).is_empty());
}

#[test]
fn a_child_row_is_added_with_defaults_removed_and_moved() {
    let mut state = loaded_state();
    let child_meta = meta(vec![
        data_field("label"),
        DynField {
            fieldname: "amount".to_owned(),
            fieldtype: "Float".to_owned(),
            default: Some("2.5".to_owned()),
            ..DynField::default()
        },
        DynField {
            fieldname: "idx".to_owned(),
            fieldtype: "Int".to_owned(),
            ..DynField::default()
        },
    ]);
    reduce(
        &mut state,
        FormCommand::AddChildRow {
            table: "lines".to_owned(),
            child_meta: Some(child_meta),
        },
    );
    let rows: Vec<Value> = serde_json::from_str(&table_text(&state)).expect("rows parse");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].get("amount"), Some(&json!(2.5)));
    assert_eq!(rows[0].get("idx"), Some(&json!(1)));
    assert!(rows[0].get("parent").is_none(), "bookkeeping is skipped");

    reduce(
        &mut state,
        FormCommand::AddChildRow {
            table: "lines".to_owned(),
            child_meta: None,
        },
    );
    let rows: Vec<Value> = serde_json::from_str(&table_text(&state)).expect("rows parse");
    assert_eq!(rows.len(), 2, "without metadata the row is empty");

    reduce(
        &mut state,
        FormCommand::MoveChildRow {
            table: "lines".to_owned(),
            from: 0,
            to: 1,
        },
    );
    let rows: Vec<Value> = serde_json::from_str(&table_text(&state)).expect("rows parse");
    assert_eq!(rows[0], json!({ "idx": 1 }));
    assert_eq!(rows[1].get("amount"), Some(&json!(2.5)));
    assert_eq!(rows[1].get("idx"), Some(&json!(2)));

    reduce(
        &mut state,
        FormCommand::RemoveChildRow {
            table: "lines".to_owned(),
            row: 0,
        },
    );
    let rows: Vec<Value> = serde_json::from_str(&table_text(&state)).expect("rows parse");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].get("idx"), Some(&json!(1)), "idx is renumbered");
}

#[test]
fn a_child_cell_is_written_into_the_row() {
    let mut state = loaded_state();
    reduce(
        &mut state,
        FormCommand::AddChildRow {
            table: "lines".to_owned(),
            child_meta: None,
        },
    );
    reduce(
        &mut state,
        FormCommand::SetChildField {
            table: "lines".to_owned(),
            row: 0,
            field: "label".to_owned(),
            value: json!("a"),
        },
    );
    let rows: Vec<Value> = serde_json::from_str(&table_text(&state)).expect("rows parse");
    assert_eq!(rows[0].get("label"), Some(&json!("a")));

    // Out-of-range and malformed tables are no-ops.
    reduce(
        &mut state,
        FormCommand::SetChildField {
            table: "lines".to_owned(),
            row: 9,
            field: "label".to_owned(),
            value: json!("x"),
        },
    );
    assert_eq!(rows.len(), 1);
}

#[test]
fn a_malformed_child_table_rejects_every_row_edit() {
    let mut state = loaded_state();
    let lines = state
        .fields
        .iter_mut()
        .find(|field| field.fieldname == "lines")
        .expect("the table field exists");
    lines.value.text = "not-a-list".to_owned();
    for command in [
        FormCommand::AddChildRow {
            table: "lines".to_owned(),
            child_meta: None,
        },
        FormCommand::RemoveChildRow {
            table: "lines".to_owned(),
            row: 0,
        },
        FormCommand::MoveChildRow {
            table: "lines".to_owned(),
            from: 0,
            to: 1,
        },
    ] {
        reduce(&mut state, command);
    }
    assert_eq!(table_text(&state), "not-a-list");
}

#[test]
fn blur_validates_only_the_field_the_user_left() {
    let mut state = loaded_state();
    state.fields[0].reqd = true;
    reduce(
        &mut state,
        FormCommand::SetField {
            field: "subject".to_owned(),
            value: FieldValue::text(""),
        },
    );
    let effects = reduce(
        &mut state,
        FormCommand::Blur {
            field: "subject".to_owned(),
        },
    );
    assert!(effects.is_empty());
    assert_eq!(
        state.fields[0]
            .error
            .as_ref()
            .map(|error| error.key.as_str()),
        Some("components.form.validation.required")
    );
}

#[test]
fn a_load_failure_reports_and_keeps_the_detail() {
    let mut state = FormState::new("Task", "desk");
    let effects = reduce(
        &mut state,
        FormCommand::LoadFailed {
            message: "404".to_owned(),
        },
    );
    assert!(!state.loading);
    assert_eq!(state.error_detail.as_deref(), Some("404"));
    assert!(state.error.is_none());
    assert!(matches!(
        effects.as_slice(),
        [Effect::Report {
            level: Level::Error,
            ..
        }]
    ));
}

#[test]
fn the_view_derives_the_sections_and_hides_actions_that_do_not_apply() {
    let mut state = loaded_state();
    state.docstatus = 1;
    state.allow_submit = false;
    let view = state.view();
    assert_eq!(view.name, "TASK-1");
    assert_eq!(view.docstatus, 1);
    assert!(view.submittable, "the fixture declares a lifecycle");
    assert_eq!(view.fields.len(), 2);
    assert_eq!(view.sections.len(), 1);
    assert_eq!(view.sections[0].items.len(), 2);
    assert!(view.actions.can_save);
    assert!(!view.actions.can_submit);
    assert!(!view.actions.can_rename, "a submitted document is locked");
    assert!(!view.dirty);
}

/// A DocType that is not submittable never offers Submit, Cancel or Amend, even
/// when a stale wire payload says the caller may. The declaration wins in the
/// client; the engine still authorizes the permission on the actual write.
#[test]
fn a_non_submittable_doctype_never_offers_the_lifecycle() {
    for (docstatus, label) in [(0, "draft"), (1, "submitted"), (2, "cancelled")] {
        let mut wrong = meta(vec![data_field("subject")]);
        wrong.is_submittable = false;
        assert!(
            wrong.allow_submit && wrong.allow_cancel && wrong.allow_amend,
            "the fixture carries the stale flags"
        );

        let mut state = FormState::new("Task", "desk");
        reduce(
            &mut state,
            FormCommand::Loaded {
                meta: wrong,
                doc: json!({ "name": "TASK-1", "docstatus": docstatus, "subject": "Hola" }),
                is_new: false,
            },
        );

        let view = state.view();
        assert!(
            !view.submittable,
            "the projection must let the renderer skip the draft badge"
        );
        assert!(
            view.actions.can_save,
            "saving a {label} is not a lifecycle transition"
        );
        assert!(
            !view.actions.can_submit,
            "a non-submittable {label} offers no Submit"
        );
        assert!(
            !view.actions.can_cancel,
            "a non-submittable {label} offers no Cancel"
        );
        assert!(
            !view.actions.can_amend,
            "a non-submittable {label} offers no Amend"
        );
    }
}

#[test]
fn a_write_waits_until_the_load_lands() {
    let mut state = FormState::new("Task", "desk");
    assert!(state.loading);
    assert!(reduce(&mut state, FormCommand::Save).is_empty());

    state.loading = false;
    assert!(
        reduce(&mut state, FormCommand::Save).is_empty(),
        "without metadata the form has no shape to save"
    );
    assert!(!state.saving);
}

// ────────────────────────────────────────────────────────────────────────────
// Projection extras
// ────────────────────────────────────────────────────────────────────────────

#[test]
fn the_neighbours_command_feeds_the_projection() {
    let mut state = loaded_state();
    assert!(
        state.view().neighbors.is_none(),
        "no list context until the adapter loads it"
    );

    let effects = reduce(
        &mut state,
        FormCommand::NeighboursLoaded {
            prev: Some("TASK-0".to_owned()),
            next: Some("TASK-2".to_owned()),
        },
    );
    assert!(effects.is_empty(), "neighbours are data, not a request");
    let neighbours = state.view().neighbors.expect("the answer is projected");
    assert_eq!(neighbours.prev.as_deref(), Some("TASK-0"));
    assert_eq!(neighbours.next.as_deref(), Some("TASK-2"));

    // A document at the end of the list keeps one side empty.
    reduce(
        &mut state,
        FormCommand::NeighboursLoaded {
            prev: None,
            next: Some("TASK-9".to_owned()),
        },
    );
    let neighbours = state.view().neighbors.expect("still loaded");
    assert!(neighbours.prev.is_none());
    assert_eq!(neighbours.next.as_deref(), Some("TASK-9"));

    // An answered empty list is still an answer, not "not loaded".
    reduce(
        &mut state,
        FormCommand::NeighboursLoaded {
            prev: None,
            next: None,
        },
    );
    let neighbours = state.view().neighbors.expect("the answer arrived");
    assert!(neighbours.prev.is_none());
    assert!(neighbours.next.is_none());
}

#[test]
fn the_engagement_command_feeds_the_projection() {
    let mut state = loaded_state();
    let view = state.view();
    assert!(!view.liked);
    assert_eq!(view.like_count, 0);

    let effects = reduce(
        &mut state,
        FormCommand::EngagementLoaded {
            liked: true,
            like_count: 7,
        },
    );
    assert!(effects.is_empty(), "engagement is data, not a request");
    assert!(state.view().liked);
    assert_eq!(state.view().like_count, 7);

    reduce(
        &mut state,
        FormCommand::EngagementLoaded {
            liked: false,
            like_count: 0,
        },
    );
    assert!(!state.view().liked);
    assert_eq!(state.view().like_count, 0);
}

#[test]
fn a_new_load_clears_the_previous_neighbours_and_engagement() {
    let mut state = loaded_state();
    reduce(
        &mut state,
        FormCommand::NeighboursLoaded {
            prev: Some("TASK-0".to_owned()),
            next: Some("TASK-2".to_owned()),
        },
    );
    reduce(
        &mut state,
        FormCommand::EngagementLoaded {
            liked: true,
            like_count: 7,
        },
    );

    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject")]),
            doc: json!({ "name": "TASK-2", "docstatus": 0 }),
            is_new: false,
        },
    );
    let view = state.view();
    assert!(view.neighbors.is_none());
    assert!(!view.liked);
    assert_eq!(view.like_count, 0);
}

#[test]
fn the_view_projects_the_print_permission_from_the_metadata() {
    let mut state = loaded_state();
    assert!(!state.view().allow_print);

    let mut printable = meta(vec![data_field("subject")]);
    printable.allow_print = true;
    reduce(&mut state, FormCommand::MetaLoaded { meta: printable });
    assert!(state.view().allow_print);
}

// ────────────────────────────────────────────────────────────────────────────
// The reads the loaded document asks for
// ────────────────────────────────────────────────────────────────────────────

/// A stored document asks for its list context: neighbours first, engagement
/// second, so the adapter can run them in a fixed order. The page no longer
/// decides either read.
#[test]
fn a_stored_document_asks_for_its_neighbours_then_its_engagement() {
    let mut state = FormState::new("Task", "desk");
    let effects = reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject")]),
            doc: json!({ "name": "TASK-1", "docstatus": 0 }),
            is_new: false,
        },
    );
    assert_eq!(
        effects,
        vec![
            Effect::Neighbours {
                doctype: "Task".to_owned(),
                name: "TASK-1".to_owned(),
            },
            Effect::Engagement {
                doctype: "Task".to_owned(),
                name: "TASK-1".to_owned(),
            },
        ],
        "neighbours come first, then engagement, and nothing else"
    );
}

#[test]
fn a_new_document_asks_for_no_context_reads() {
    let mut state = FormState::new("Task", "desk");
    let effects = reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject")]),
            doc: Value::Null,
            is_new: true,
        },
    );
    assert!(
        effects.is_empty(),
        "a new document has no name to read against, got {effects:?}"
    );

    // The same holds when a draft arrives as an object without a name.
    let mut draft = FormState::new("Task", "desk");
    let effects = reduce(
        &mut draft,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject")]),
            doc: json!({ "subject": "Hola" }),
            is_new: true,
        },
    );
    assert!(effects.is_empty());
}

/// A `Single` is stored and has engagement, but no list to be a neighbour in.
#[test]
fn a_stored_single_asks_for_engagement_but_not_neighbours() {
    let mut single_meta = meta(vec![data_field("subject")]);
    single_meta.name = "Settings".to_owned();
    single_meta.is_single = true;

    let mut state = FormState::new("Settings", "desk");
    let effects = reduce(
        &mut state,
        FormCommand::Loaded {
            meta: single_meta,
            doc: json!({ "name": "Settings", "subject": "x" }),
            is_new: false,
        },
    );
    assert_eq!(
        effects,
        vec![Effect::Engagement {
            doctype: "Settings".to_owned(),
            name: "Settings".to_owned(),
        }]
    );
}

#[test]
fn child_metadata_is_kept_per_table_and_cleared_by_the_next_load() {
    let mut state = loaded_state();
    assert!(state.view().child_metas.is_empty());

    let line = json!({ "name": "Line", "fields": [] });
    let effects = reduce(
        &mut state,
        FormCommand::ChildMetaLoaded {
            field: "lines".to_owned(),
            meta: line.clone(),
        },
    );
    assert!(effects.is_empty(), "child metadata is data, not a request");
    assert_eq!(
        state.view().child_metas.get("lines"),
        Some(&line),
        "the metadata travels keyed by the Table field name"
    );

    // Two tables keep their own metadata.
    reduce(
        &mut state,
        FormCommand::ChildMetaLoaded {
            field: "taxes".to_owned(),
            meta: json!({ "name": "Tax" }),
        },
    );
    assert_eq!(state.view().child_metas.len(), 2);

    // A blank key is not a table field and is dropped.
    reduce(
        &mut state,
        FormCommand::ChildMetaLoaded {
            field: String::new(),
            meta: json!({ "name": "Ghost" }),
        },
    );
    assert_eq!(state.child_metas.len(), 2);

    // A document load rebuilds the tables, so their metadata does not survive.
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(vec![data_field("subject"), table_field("lines")]),
            doc: json!({ "name": "TASK-2", "docstatus": 0, "lines": [] }),
            is_new: false,
        },
    );
    assert!(state.child_metas.is_empty());
    assert!(state.view().child_metas.is_empty());
}

/// A document that already exists shows what it stores: a declared default is
/// not a value the record has.
#[test]
fn an_existing_document_does_not_paint_a_default() {
    let meta = meta(vec![DynField {
        fieldname: "status".to_owned(),
        fieldtype: "Data".to_owned(),
        default: Some("open".to_owned()),
        ..DynField::default()
    }]);
    let fields = build_fields(&meta, &json!({ "name": "TASK-2" }), false);
    let status = fields
        .iter()
        .find(|field| field.fieldname == "status")
        .expect("the field exists");
    assert_eq!(
        status.value.text, "",
        "an existing doc has no default value"
    );
    assert!(!status.defaulted);
}

/// A new document paints a static default, but the payload omits it until the
/// user touches the field: the server resolves defaults at write time.
#[test]
fn a_untouched_default_is_not_sent() {
    let mut state = FormState::new("Task", "desk");
    let fields = vec![DynField {
        fieldname: "status".to_owned(),
        fieldtype: "Data".to_owned(),
        default: Some("open".to_owned()),
        ..DynField::default()
    }];
    reduce(
        &mut state,
        FormCommand::Loaded {
            meta: meta(fields),
            doc: json!({}),
            is_new: true,
        },
    );
    assert_eq!(
        state
            .fields
            .iter()
            .find(|field| field.fieldname == "status")
            .map(|field| field.value.text.as_str()),
        Some("open"),
        "a new form still shows the declared default"
    );
    assert!(!state.dirty(), "a painted default is not an edit");

    let effects = reduce(&mut state, FormCommand::Save);
    let requests = requests(&effects);
    assert_eq!(requests.len(), 1);
    let body = requests[0].body.as_ref().expect("a create carries a body");
    assert!(
        body.get("status").is_none(),
        "an untouched default must not travel: {body}"
    );

    reduce(
        &mut state,
        FormCommand::SetField {
            field: "status".to_owned(),
            value: FieldValue::text("closed"),
        },
    );
    assert!(state.dirty(), "touching the field is an edit");
    assert_eq!(
        state
            .fields
            .iter()
            .find(|field| field.fieldname == "status")
            .map(|field| field.defaulted),
        Some(false)
    );
}

/// A dynamic default (`Today`, `Now`, `__user`, `:Token`) is resolved only by
/// the server, so the Desk never paints a literal token.
#[test]
fn a_dynamic_default_is_not_painted() {
    let meta = meta(vec![DynField {
        fieldname: "posting_date".to_owned(),
        fieldtype: "Date".to_owned(),
        default: Some("Today".to_owned()),
        ..DynField::default()
    }]);
    let fields = build_fields(&meta, &json!({}), true);
    let date = fields
        .iter()
        .find(|field| field.fieldname == "posting_date")
        .expect("the field exists");
    assert_eq!(date.value.text, "");
    assert!(!date.defaulted);
}
