//! Tests for the list reducer. Pure: no runtime, no storage, no clock.

use super::*;
use crate::effect::{Effect, Intent};
use crate::meta::{DynField, FilterOp, ListResponse};

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

fn filter(field: &str, op: FilterOp, value: &str) -> ListFilter {
    ListFilter {
        field: field.to_string(),
        op: op.into(),
        value: value.to_string(),
        or: false,
    }
}

fn meta() -> DynMeta {
    DynMeta {
        name: "Task".to_string(),
        module: "Projects".to_string(),
        label: Some("Task".to_string()),
        fields: vec![
            DynField {
                fieldname: "title".to_string(),
                fieldtype: "Data".to_string(),
                in_list_view: true,
                ..DynField::default()
            },
            DynField {
                fieldname: "status".to_string(),
                fieldtype: "Select".to_string(),
                options: Some("Open\nClosed".to_string()),
                in_list_view: true,
                in_standard_filter: true,
                ..DynField::default()
            },
            DynField {
                fieldname: "owner".to_string(),
                fieldtype: "Data".to_string(),
                in_list_view: true,
                ..DynField::default()
            },
        ],
        ..DynMeta::default()
    }
}

fn page_of(names: &[&str]) -> Vec<Value> {
    names
        .iter()
        .map(|name| serde_json::json!({ "name": name }))
        .collect()
}

/// A list bound to `Task`, initialised with metadata and no saved view.
fn initialised() -> ListState {
    let mut state = ListState::new("Task", "Projects", "list");
    reduce(
        &mut state,
        ListCommand::Initialise {
            meta: Some(meta()),
            saved: None,
        },
    );
    state
}

fn loaded(state: &mut ListState, names: &[&str], total: u64) -> u64 {
    let generation = state.generation;
    reduce(
        state,
        ListCommand::Loaded {
            rows: page_of(names),
            total,
            reset: true,
            generation,
        },
    );
    generation
}

// ────────────────────────────────────────────────────────────────────────────
// Order
// ────────────────────────────────────────────────────────────────────────────

#[test]
fn split_order_parses_field_and_direction() {
    assert_eq!(split_order("creation desc"), ("creation".to_string(), true));
    assert_eq!(split_order("creation ASC"), ("creation".to_string(), false));
    assert_eq!(split_order("name"), ("name".to_string(), false));
    assert_eq!(split_order(""), ("name".to_string(), false));
    assert_eq!(split_order("   "), ("name".to_string(), false));
    assert_eq!(
        split_order("  modified   desc  "),
        ("modified".to_string(), true)
    );
}

#[test]
fn an_unknown_direction_reads_as_ascending() {
    assert_eq!(
        split_order("creation sideways"),
        ("creation".to_string(), false)
    );
}

#[test]
fn clicking_a_column_cycles_none_asc_desc() {
    let mut state = initialised();
    assert_eq!(state.order, "creation desc");

    reduce(
        &mut state,
        ListCommand::ToggleSort {
            field: "status".to_string(),
        },
    );
    assert_eq!(state.order, "status asc");

    reduce(
        &mut state,
        ListCommand::ToggleSort {
            field: "status".to_string(),
        },
    );
    assert_eq!(state.order, "status desc");

    reduce(
        &mut state,
        ListCommand::ToggleSort {
            field: "status".to_string(),
        },
    );
    assert_eq!(state.order, "status asc");
}

#[test]
fn an_empty_order_falls_back_to_name_ascending() {
    let mut state = initialised();
    reduce(&mut state, ListCommand::SetOrder("   ".to_string()));
    assert_eq!(state.order, "name asc");
    assert_eq!(state.query.order_by.as_deref(), Some("name asc"));
    assert_eq!(split_order(&state.order), ("name".to_string(), false));
}

// ────────────────────────────────────────────────────────────────────────────
// Query → ListRequest parity
// ────────────────────────────────────────────────────────────────────────────

#[test]
fn the_query_builds_the_same_request_as_the_desk() {
    let query = ListQuery {
        fixed_filters: vec![filter("employee", FilterOp::Equals, "EMP-011")],
        filters: vec![filter("status", FilterOp::Equals, "Open")],
        quick_filters: vec![filter("owner", FilterOp::Equals, "ada")],
        search: "  invoice  ".to_string(),
        order_by: Some("modified desc".to_string()),
        limit_start: 20,
        limit_page_length: 20,
        fields: Some(vec!["name".to_string(), "status".to_string()]),
        only_liked: true,
        ..ListQuery::default()
    };

    let request = query.to_list_params();
    assert_eq!(request.limit_start, 20);
    assert_eq!(request.limit_page_length, 20);
    assert_eq!(request.order_by.as_deref(), Some("modified desc"));
    assert_eq!(request.fields, Some(vec!["name".into(), "status".into()]));
    // The term is sent as typed; only the emptiness check trims.
    assert_eq!(request.search.as_deref(), Some("  invoice  "));
    assert_eq!(request.only_liked, Some(true));

    // Fixed filters first, then advanced, then quick, each as
    // `[field, op, value, or]`.
    let filters: Value =
        serde_json::from_str(request.filters.as_deref().expect("there are filters"))
            .expect("filters are JSON");
    assert_eq!(
        filters,
        serde_json::json!([
            ["employee", "equals", "EMP-011", false],
            ["status", "equals", "Open", false],
            ["owner", "equals", "ada", false],
        ])
    );
}

#[test]
fn an_unfiltered_query_sends_no_filters_and_no_search() {
    let query = ListQuery {
        limit_page_length: 20,
        search: "   ".to_string(),
        ..ListQuery::default()
    };
    let request = query.to_list_params();
    assert_eq!(request.filters, None);
    assert_eq!(request.search, None);
    assert_eq!(request.only_liked, None);
    assert_eq!(request.order_by, None);
    assert_eq!(request.fields, None);
}

// ────────────────────────────────────────────────────────────────────────────
// Local filter mirror
// ────────────────────────────────────────────────────────────────────────────

/// `ListFilter` mirrors the contract filter; if an operator stops mapping to
/// the same wire token the engine would silently receive a different filter.
#[test]
fn every_contract_operator_maps_to_the_local_filter_op() {
    for (_, op) in crate::meta::FILTER_OPERATORS {
        let local = ListFilterOp::from(*op);
        assert_eq!(local.as_str(), op.as_str());
        assert_eq!(FilterOp::from(local), *op);
    }
}

/// The tuple and the JSON shape are the contract's, so a filter can cross the
/// boundary in either direction without rewriting what the engine parses.
#[test]
fn the_local_filter_round_trips_through_the_contract_filter() {
    let contract = Filter {
        field: "status".to_string(),
        op: FilterOp::Like,
        value: "Open".to_string(),
        or: true,
    };

    let borrowed = ListFilter::from(&contract);
    assert_eq!(borrowed.tuple(), contract.tuple());
    assert_eq!(borrowed.field, "status");
    assert_eq!(borrowed.op.as_str(), "like");
    assert!(borrowed.or);

    assert_eq!(ListFilter::from(contract.clone()).tuple(), contract.tuple());
    assert_eq!(Filter::from(borrowed), contract);
}

/// A view persisted with the contract's JSON (lowercase `op`, `or` omitted)
/// still loads into the local types; older saves must not be invalidated.
#[test]
fn a_saved_view_written_with_contract_filters_still_parses() {
    let saved: SavedViewState = serde_json::from_str(
        r#"{
            "filters": [{ "field": "status", "op": "equals", "value": "Open" }],
            "search": "",
            "extra": {
                "order_by": "modified desc",
                "quick_filters": [{ "field": "owner", "op": "like", "value": "ada" }]
            }
        }"#,
    )
    .expect("the persisted shape has not changed");

    assert_eq!(saved.filters.len(), 1);
    assert_eq!(saved.filters[0].op, ListFilterOp::Equals);
    assert!(!saved.filters[0].or, "an omitted or flag is false");
    let quick = saved
        .extra
        .quick_filters
        .as_ref()
        .expect("the quick filters are restored");
    assert_eq!(quick[0].op, ListFilterOp::Like);
}

// ────────────────────────────────────────────────────────────────────────────
// Path building
// ────────────────────────────────────────────────────────────────────────────

#[test]
fn the_request_posts_the_list_body_to_the_route() {
    let query = ListQuery {
        filters: vec![filter("status", FilterOp::Equals, "Open & closed")],
        quick_filters: vec![filter("owner", FilterOp::Equals, "ada")],
        search: "  invoice  ".to_string(),
        order_by: Some("creation desc".to_string()),
        limit_start: 0,
        limit_page_length: 20,
        fields: Some(vec!["name".to_string(), "status".to_string()]),
        only_liked: true,
        ..ListQuery::default()
    };
    let request = list_request("Sales Invoice", &query);

    assert_eq!(request.method, "POST");
    assert_eq!(
        request.path, "/api/resource/Sales%20Invoice/list",
        "the doctype is one path segment"
    );
    let body = request.body.expect("a list request carries its body");
    assert_eq!(body["limit_start"], serde_json::json!(0));
    assert_eq!(body["limit_page_length"], serde_json::json!(20));
    assert_eq!(
        body["filters"],
        serde_json::json!(
            r#"[["status","equals","Open & closed",false],["owner","equals","ada",false]]"#
        )
    );
    assert_eq!(body["order_by"], serde_json::json!("creation desc"));
    assert_eq!(body["search"], serde_json::json!("  invoice  "));
    assert_eq!(body["fields"], serde_json::json!(["name", "status"]));
    assert_eq!(body["only_liked"], serde_json::json!(true));
}

#[test]
fn optional_parameters_are_absent_when_unset() {
    let query = ListQuery {
        limit_page_length: 20,
        ..ListQuery::default()
    };
    let request = list_request("Task", &query);
    let body = request.body.expect("a list request carries its body");
    assert_eq!(body["limit_start"], serde_json::json!(0));
    assert_eq!(body["limit_page_length"], serde_json::json!(20));
    for absent in ["filters", "order_by", "search", "fields", "only_liked"] {
        assert!(
            body[absent].is_null(),
            "`{absent}` must travel as null/absent when unset: {body}"
        );
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Paging and generations
// ────────────────────────────────────────────────────────────────────────────

#[test]
fn the_first_page_starts_at_zero_and_an_append_advances_the_offset() {
    let mut state = initialised();

    // Initialise already asked for page one, at offset zero.
    assert!(state.loading);
    assert_eq!(state.query.limit_start, 0);
    let first_request = list_request(&state.doctype, &state.query);
    assert_eq!(
        first_request.body.as_ref().expect("body")["limit_start"],
        serde_json::json!(0)
    );

    let generation = loaded(&mut state, &["TASK-1", "TASK-2"], 6);
    assert_eq!(state.rows.len(), 2);
    assert!(state.has_more());
    assert!(!state.loading);

    let effects = reduce(&mut state, ListCommand::NextPage);
    assert_eq!(state.query.limit_start, 2);
    assert!(state.loading_more);
    match &effects[0] {
        Effect::Request { request, intent } => {
            assert_eq!(
                intent,
                &Intent::ListPage { reset: false },
                "an append is not a reset"
            );
            assert_eq!(
                request.body.as_ref().expect("body")["limit_start"],
                serde_json::json!(2),
                "the append must continue at the loaded length: {request:?}"
            );
        }
        other => panic!("expected a request, got {other:?}"),
    }

    let generation = generation + 1;
    reduce(
        &mut state,
        ListCommand::Loaded {
            rows: page_of(&["TASK-3", "TASK-4"]),
            total: 6,
            reset: false,
            generation,
        },
    );
    assert_eq!(state.rows.len(), 4);
    assert!(!state.loading_more);

    reduce(&mut state, ListCommand::NextPage);
    assert_eq!(state.query.limit_start, 4);
}

#[test]
fn a_stale_response_is_dropped() {
    let mut state = initialised();
    let previous = state.generation;

    // A new query claims a newer generation while page one is still in flight.
    reduce(&mut state, ListCommand::SetOrder("modified desc".into()));
    assert!(state.generation > previous);

    reduce(
        &mut state,
        ListCommand::Loaded {
            rows: page_of(&["OLD-1"]),
            total: 1,
            reset: true,
            generation: previous,
        },
    );
    assert!(state.rows.is_empty(), "a stale page must not overwrite");
    assert!(state.loading, "the newer request is still in flight");

    let current = state.generation;
    reduce(
        &mut state,
        ListCommand::Loaded {
            rows: page_of(&["NEW-1"]),
            total: 1,
            reset: true,
            generation: current,
        },
    );
    assert_eq!(state.page_names(), vec!["NEW-1".to_string()]);
    assert!(!state.loading);
}

#[test]
fn a_stale_failure_is_dropped() {
    let mut state = initialised();
    let previous = state.generation;
    reduce(&mut state, ListCommand::Reload);

    reduce(
        &mut state,
        ListCommand::Failed {
            message: "old failure".to_string(),
            generation: previous,
        },
    );
    assert_eq!(state.error, None);

    let current = state.generation;
    reduce(
        &mut state,
        ListCommand::Failed {
            message: "network".to_string(),
            generation: current,
        },
    );
    assert_eq!(state.error.as_deref(), Some("network"));
    assert!(!state.loading);
}

#[test]
fn a_failed_page_keeps_the_rows_already_on_screen() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 10);

    reduce(&mut state, ListCommand::Reload);
    let current = state.generation;
    reduce(
        &mut state,
        ListCommand::Failed {
            message: "network".to_string(),
            generation: current,
        },
    );

    assert_eq!(state.rows.len(), 2);
    assert_eq!(state.error.as_deref(), Some("network"));
    assert!(!state.loading_more);
}

#[test]
fn next_page_is_a_no_op_without_more_rows_or_with_an_error() {
    let mut state = initialised();
    assert!(
        reduce(&mut state, ListCommand::NextPage).is_empty(),
        "the first page has not landed"
    );

    loaded(&mut state, &["TASK-1"], 1);
    assert!(!state.has_more());
    assert!(reduce(&mut state, ListCommand::NextPage).is_empty());

    loaded(&mut state, &["TASK-1"], 5);
    let current = state.generation;
    reduce(
        &mut state,
        ListCommand::Failed {
            message: "network".to_string(),
            generation: current,
        },
    );
    assert!(
        reduce(&mut state, ListCommand::NextPage).is_empty(),
        "load_more refuses while an error is on screen"
    );
}

#[test]
fn set_page_requests_the_page_offset_and_clamps_to_the_total() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 6);

    reduce(&mut state, ListCommand::SetPageSize(2));
    assert_eq!(state.page, 0, "a new page size starts at the first page");
    assert_eq!(state.query.limit_start, 0);

    let effects = reduce(&mut state, ListCommand::SetPage(2));
    assert_eq!(state.page, 2);
    match &effects[0] {
        Effect::Request { request, intent } => {
            assert_eq!(intent, &Intent::ListPage { reset: true });
            assert_eq!(
                request.body.as_ref().expect("body")["limit_start"],
                serde_json::json!(4),
                "page 2 of two rows starts at row 4: {request:?}"
            );
        }
        other => panic!("expected a page request, got {other:?}"),
    }

    let generation = state.generation;
    reduce(
        &mut state,
        ListCommand::Loaded {
            rows: page_of(&["TASK-5", "TASK-6"]),
            total: 6,
            reset: true,
            generation,
        },
    );
    assert_eq!(state.view().page, 2);
    assert_eq!(state.view().page_count, 3);

    // Beyond the last page is clamped, not requested: an offset past the total
    // would only answer an empty page.
    reduce(&mut state, ListCommand::SetPage(99));
    assert_eq!(state.page, 2);
}

#[test]
fn a_query_change_returns_the_list_to_the_first_page() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 6);
    reduce(&mut state, ListCommand::SetPageSize(2));
    reduce(&mut state, ListCommand::SetPage(2));

    reduce(&mut state, ListCommand::SetSearch("invoice".to_string()));
    assert_eq!(state.page, 0);
    assert_eq!(state.query.limit_start, 0);
    assert_eq!(state.query.search, "invoice");
}

#[test]
fn a_small_json_response_sets_total_and_has_more() {
    let mut state = initialised();

    let first: ListResponse<Value> = serde_json::from_str(
        r#"{"data":[{"name":"TASK-1"},{"name":"TASK-2"}],"total":5,"page":1,"page_size":20}"#,
    )
    .expect("the list envelope parses");
    let generation = state.generation;
    reduce(
        &mut state,
        ListCommand::Loaded {
            rows: first.data,
            total: first.total,
            reset: true,
            generation,
        },
    );
    assert_eq!(state.total, 5);
    assert!(state.has_more());
    assert_eq!(state.view().selection_count, 0);

    let second: ListResponse<Value> = serde_json::from_str(
        r#"{"data":[{"name":"TASK-3"},{"name":"TASK-4"},{"name":"TASK-5"}],"total":5,"page":2,"page_size":20}"#,
    )
    .expect("the second envelope parses");
    let generation = state.generation;
    reduce(
        &mut state,
        ListCommand::Loaded {
            rows: second.data,
            total: second.total,
            reset: false,
            generation,
        },
    );
    assert_eq!(state.rows.len(), 5);
    assert!(!state.has_more());
}

#[test]
fn a_page_that_does_not_grow_the_prefix_stops_the_loop() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 10);
    assert!(state.has_more());

    reduce(&mut state, ListCommand::NextPage);
    let generation = state.generation;
    reduce(
        &mut state,
        ListCommand::Loaded {
            rows: Vec::new(),
            total: 10,
            reset: false,
            generation,
        },
    );
    assert!(!state.has_more(), "an empty page ends the loop");
}

// ────────────────────────────────────────────────────────────────────────────
// Selection
// ────────────────────────────────────────────────────────────────────────────

#[test]
fn select_all_only_selects_the_loaded_rows() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 50);

    reduce(&mut state, ListCommand::SelectAllVisible(true));
    assert_eq!(state.selection.len(), 2, "not the 50 rows of the query");
    assert!(state.all_page_checked());

    let mut names = state.selected_names();
    names.sort();
    assert_eq!(names, vec!["TASK-1".to_string(), "TASK-2".to_string()]);

    reduce(&mut state, ListCommand::SelectAllVisible(false));
    assert!(state.selection.is_empty());
    assert!(
        !state.all_page_checked(),
        "an empty page is not all checked"
    );
}

#[test]
fn fixed_filters_survive_clearing_the_user_filters() {
    let mut state = initialised();
    reduce(
        &mut state,
        ListCommand::SetFixedFilters(vec![filter("employee", FilterOp::Equals, "EMP-011")]),
    );
    reduce(
        &mut state,
        ListCommand::SetFilters(vec![filter("status", FilterOp::Equals, "Open")]),
    );
    assert_eq!(state.query.fixed_filters.len(), 1);
    assert_eq!(state.query.filters.len(), 1);

    reduce(&mut state, ListCommand::ClearFiltering);
    assert_eq!(
        state.query.fixed_filters.len(),
        1,
        "the route owns the fixed filter"
    );
    assert!(state.query.filters.is_empty());
    assert!(state.query.search.is_empty());
}

#[test]
fn a_new_query_clears_the_selection() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 2);
    reduce(
        &mut state,
        ListCommand::SelectRow {
            name: "TASK-1".to_string(),
            selected: true,
        },
    );
    assert_eq!(state.selection.len(), 1);

    reduce(
        &mut state,
        ListCommand::SetFilters(vec![filter("status", FilterOp::Equals, "Open")]),
    );
    assert!(
        state.selection.is_empty(),
        "a checked row the new query filters out must not stay armed"
    );
}

#[test]
fn a_reload_prunes_selection_to_the_new_page() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 2);
    reduce(&mut state, ListCommand::SelectAllVisible(true));

    reduce(&mut state, ListCommand::Reload);
    assert_eq!(
        state.selection.len(),
        2,
        "a reload keeps it until the answer"
    );

    let generation = state.generation;
    reduce(
        &mut state,
        ListCommand::Loaded {
            rows: page_of(&["TASK-1"]),
            total: 1,
            reset: true,
            generation,
        },
    );
    assert_eq!(state.selected_names(), vec!["TASK-1".to_string()]);
}

// ────────────────────────────────────────────────────────────────────────────
// Columns and persistence
// ────────────────────────────────────────────────────────────────────────────

#[test]
fn hiding_a_column_materialises_the_implicit_all() {
    let mut state = initialised();
    assert!(state.visible_columns.is_empty(), "a fresh view means all");

    let all = state.columns.len();
    reduce(
        &mut state,
        ListCommand::ToggleColumn {
            fieldname: "status".to_string(),
            visible: false,
        },
    );
    assert_eq!(state.visible_columns.len(), all - 1);
    assert!(
        !state
            .visible_columns()
            .iter()
            .any(|column| column.fieldname == "status")
    );
}

#[test]
fn the_last_column_cannot_be_hidden() {
    let mut state = initialised();
    let all: Vec<String> = state
        .columns
        .iter()
        .map(|column| column.fieldname.clone())
        .collect();
    assert!(all.len() > 1);

    for fieldname in &all[1..] {
        reduce(
            &mut state,
            ListCommand::ToggleColumn {
                fieldname: fieldname.clone(),
                visible: false,
            },
        );
    }
    assert_eq!(state.visible_columns().len(), 1);

    reduce(
        &mut state,
        ListCommand::ToggleColumn {
            fieldname: all[0].clone(),
            visible: false,
        },
    );
    assert_eq!(
        state.visible_columns().len(),
        1,
        "an empty table is not a view"
    );
}

#[test]
fn a_column_toggle_round_trips_through_the_saved_state() {
    let mut state = initialised();
    reduce(&mut state, ListCommand::SetOrder("modified desc".into()));
    let effects = reduce(
        &mut state,
        ListCommand::ToggleColumn {
            fieldname: "status".to_string(),
            visible: false,
        },
    );

    let persisted = effects
        .iter()
        .find_map(|effect| match effect {
            Effect::Persist { key, value } => Some((key.clone(), value.clone())),
            _ => None,
        })
        .expect("a column toggle persists the view");
    assert_eq!(persisted.0, "ferris.view.Projects.Task.list");

    let saved: SavedViewState = serde_json::from_str(&persisted.1).expect("the entry parses");
    let persisted_columns = saved
        .extra
        .visible_columns
        .as_ref()
        .expect("the extra carries the columns");
    assert!(!persisted_columns.iter().any(|name| name == "status"));
    assert_eq!(saved.extra.order_by.as_deref(), Some("modified desc"));

    // A fresh visit with that entry shows the same columns and order.
    let mut restored = ListState::new("Task", "Projects", "list");
    reduce(
        &mut restored,
        ListCommand::Initialise {
            meta: Some(meta()),
            saved: Some(saved),
        },
    );
    assert_eq!(restored.order, "modified desc");
    assert!(
        !restored
            .visible_columns()
            .iter()
            .any(|column| column.fieldname == "status")
    );
}

#[test]
fn resetting_the_columns_restores_every_declared_one() {
    let mut state = initialised();
    reduce(
        &mut state,
        ListCommand::ToggleColumn {
            fieldname: "status".to_string(),
            visible: false,
        },
    );
    let effects = reduce(&mut state, ListCommand::ResetColumns);
    assert!(state.visible_columns.is_empty());
    assert!(
        effects
            .iter()
            .any(|effect| matches!(effect, Effect::Persist { .. }))
    );
    assert_eq!(state.visible_columns().len(), state.columns.len());
}

#[test]
fn initialise_applies_the_saved_extras_and_keeps_the_restored_search() {
    let saved = SavedViewState {
        filters: vec![filter("status", FilterOp::Equals, "Open")],
        search: "invoice".to_string(),
        extra: SavedListState {
            order_by: Some("owner asc".to_string()),
            visible_columns: Some(vec!["name".to_string(), "title".to_string()]),
            quick_filters: Some(vec![filter("status", FilterOp::Equals, "Open")]),
        },
    };

    let mut state = ListState::new("Task", "Projects", "list");
    let effects = reduce(
        &mut state,
        ListCommand::Initialise {
            meta: Some(meta()),
            saved: Some(saved),
        },
    );

    assert_eq!(state.order, "owner asc");
    assert_eq!(state.query.filters.len(), 1);
    assert_eq!(state.query.quick_filters.len(), 1);
    assert!(!state.query.only_liked);
    assert_eq!(
        state.query.search, "invoice",
        "the list search box shows and clears the restored term"
    );
    assert_eq!(
        state.visible_columns,
        ["name".to_string(), "title".to_string()]
            .into_iter()
            .collect()
    );
    assert_eq!(
        state.saved.as_ref().map(|saved| saved.extra.clone()),
        Some(SavedListState {
            order_by: Some("owner asc".to_string()),
            visible_columns: Some(vec!["name".to_string(), "title".to_string()]),
            quick_filters: Some(vec![filter("status", FilterOp::Equals, "Open")]),
        })
    );

    // The persisted entry is written (now carrying the search) and then the
    // first page is requested.
    assert!(matches!(effects[0], Effect::Persist { .. }));
    assert!(matches!(
        effects[1],
        Effect::Request {
            intent: Intent::ListPage { reset: true },
            ..
        }
    ));
}

#[test]
fn an_empty_saved_extra_restores_the_defaults_instead_of_the_previous_view() {
    let mut state = initialised();
    reduce(&mut state, ListCommand::SetOrder("owner desc".into()));
    reduce(
        &mut state,
        ListCommand::ToggleColumn {
            fieldname: "status".to_string(),
            visible: false,
        },
    );

    // The router keeps the component alive; the next doctype is initialised
    // with an empty entry and must not inherit the previous one.
    SavedListState::default().apply_to(&mut state);
    assert_eq!(state.order, "creation desc");
    assert!(state.visible_columns.is_empty());
    assert!(state.query.quick_filters.is_empty());
}

#[test]
fn a_restored_quick_filter_for_a_removed_field_is_dropped() {
    let saved = SavedViewState {
        extra: SavedListState {
            quick_filters: Some(vec![
                filter("status", FilterOp::Equals, "Open"),
                filter("deleted_field", FilterOp::Equals, "x"),
            ]),
            ..SavedListState::default()
        },
        ..SavedViewState::default()
    };

    let mut state = ListState::new("Task", "Projects", "list");
    reduce(
        &mut state,
        ListCommand::Initialise {
            meta: Some(meta()),
            saved: Some(saved),
        },
    );

    assert_eq!(state.query.quick_filters.len(), 1);
    assert_eq!(state.query.quick_filters[0].field, "status");
}

// ────────────────────────────────────────────────────────────────────────────
// Projection extras
// ────────────────────────────────────────────────────────────────────────────

#[test]
fn the_view_projects_the_page_size_selection_and_like_filter() {
    let mut state = initialised();
    let view = state.view();
    assert_eq!(view.page_size, u64::from(LIST_PAGE_SIZE));
    assert!(view.selected.is_empty());
    assert!(!view.only_liked);

    loaded(&mut state, &["TASK-2", "TASK-1"], 2);
    reduce(&mut state, ListCommand::SetPageSize(50));
    assert_eq!(state.view().page_size, 50);

    reduce(&mut state, ListCommand::SetOnlyLiked(true));
    assert!(state.view().only_liked);

    reduce(
        &mut state,
        ListCommand::SelectRow {
            name: "TASK-2".to_string(),
            selected: true,
        },
    );
    reduce(
        &mut state,
        ListCommand::SelectRow {
            name: "TASK-1".to_string(),
            selected: true,
        },
    );
    assert_eq!(
        state.view().selected,
        vec!["TASK-1".to_string(), "TASK-2".to_string()],
        "the names travel sorted, not only the count"
    );
}

#[test]
fn the_view_projects_the_bulk_failure_message() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 2);
    assert_eq!(state.view().bulk_failure, None);

    reduce(&mut state, ListCommand::SelectAllVisible(true));
    reduce(&mut state, ListCommand::StartBulk);
    reduce(&mut state, ListCommand::ConfirmBulk);
    assert_eq!(
        state.view().bulk_failure,
        None,
        "nothing is reported while the loop runs"
    );

    reduce(
        &mut state,
        ListCommand::BulkFinished {
            failed: vec![("TASK-2".to_string(), "Locked".to_string())],
        },
    );
    let message = state
        .view()
        .bulk_failure
        .expect("a partial failure is projected");
    assert_eq!(message.key, "components.bulk.partial");

    // Starting another batch clears the previous report.
    reduce(&mut state, ListCommand::StartBulk);
    assert_eq!(state.view().bulk_failure, None);
}

#[test]
fn the_persisted_key_matches_the_desk_layout() {
    let state = ListState::new("Task", "Projects", "list");
    assert_eq!(state.persist_key(), "ferris.view.Projects.Task.list");
    assert_eq!(
        view_key("Projects", "Sales Invoice", "list"),
        "ferris.view.Projects.Sales Invoice.list"
    );
}

mod bulk;
