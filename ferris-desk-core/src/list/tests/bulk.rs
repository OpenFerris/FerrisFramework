//! Bulk delete semantics: confirmation, the second gate, progress and failure
//! keys.

use std::collections::HashMap;

use crate::effect::{Effect, Intent};
use crate::list::{BulkProgress, ListCommand, reduce};

use super::{initialised, loaded};

#[test]
fn bulk_delete_only_touches_the_loaded_selection_in_a_stable_order() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-2", "TASK-1"], 2);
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
    // A name that left the page is still in the set; the second gate drops it.
    reduce(
        &mut state,
        ListCommand::SelectRow {
            name: "TASK-GONE".to_string(),
            selected: true,
        },
    );

    reduce(&mut state, ListCommand::StartBulk);
    assert!(state.bulk_confirm);

    let effects = reduce(&mut state, ListCommand::ConfirmBulk);
    assert!(!state.bulk_confirm);
    assert!(state.bulk.running);
    assert_eq!(state.bulk.total, 2);
    assert_eq!(
        state.bulk.batch,
        vec!["TASK-1".to_string(), "TASK-2".to_string()],
        "HashSet order must not decide the deletion order"
    );

    let paths: Vec<(&str, &str)> = effects
        .iter()
        .map(|effect| match effect {
            Effect::Request { request, intent } => {
                assert_eq!(
                    intent,
                    &Intent::BulkDelete {
                        names: vec!["TASK-1".to_string(), "TASK-2".to_string()]
                    }
                );
                assert_eq!(
                    request.body.as_ref().expect("body")["names"],
                    serde_json::json!(["TASK-1", "TASK-2"])
                );
                (request.method.as_str(), request.path.as_str())
            }
            other => panic!("expected a delete request, got {other:?}"),
        })
        .collect();
    assert_eq!(
        paths,
        vec![("POST", "/api/data/bulk-delete/Task")],
        "the batch is one server-side request, not one DELETE per document"
    );

    reduce(&mut state, ListCommand::BulkProgressed { done: 2 });
    assert_eq!(state.bulk.done, 2);

    let effects = reduce(
        &mut state,
        ListCommand::BulkFinished {
            failed: vec![("TASK-2".to_string(), "Locked".to_string())],
        },
    );
    assert!(!state.bulk.running);
    assert_eq!(
        state.selected_names(),
        vec!["TASK-2".to_string()],
        "only what failed stays selected for the retry"
    );
    assert!(matches!(
        effects[0],
        Effect::Request {
            intent: Intent::ListPage { reset: true },
            ..
        }
    ));
}

#[test]
fn a_partial_failure_reports_keys_with_the_failed_documents() {
    let progress = BulkProgress {
        total: 3,
        done: 3,
        failed: vec![
            ("TASK-1".to_string(), "No permission".to_string()),
            ("TASK-2".to_string(), "Locked".to_string()),
        ],
        running: false,
        fatal: None,
        batch: Vec::new(),
    };

    let message = progress
        .failure_key()
        .expect("there is something to report");
    assert_eq!(message.key, "components.bulk.partial");
    let args: HashMap<&str, &str> = message
        .args
        .iter()
        .map(|(name, value)| (name.as_str(), value.as_str()))
        .collect();
    assert_eq!(args.get("failed"), Some(&"2"));
    assert_eq!(args.get("total"), Some(&"3"));
    let lines = args.get("lines").copied().unwrap_or_default();
    assert!(lines.contains("TASK-1: No permission"), "{lines}");
    assert!(lines.contains("TASK-2: Locked"), "{lines}");
}

#[test]
fn bulk_progress_reports_nothing_while_running_or_when_all_succeeded() {
    let running = BulkProgress {
        total: 2,
        done: 1,
        failed: vec![("TASK-1".to_string(), "Locked".to_string())],
        running: true,
        fatal: None,
        batch: Vec::new(),
    };
    assert_eq!(running.failure_key(), None);

    let clean = BulkProgress {
        total: 2,
        done: 2,
        running: false,
        ..BulkProgress::default()
    };
    assert_eq!(clean.failure_key(), None);
}

#[test]
fn a_fatal_stop_is_not_reported_as_a_failed_document() {
    let progress = BulkProgress {
        total: 4,
        done: 0,
        failed: Vec::new(),
        running: false,
        fatal: Some("no runtime".to_string()),
        batch: Vec::new(),
    };

    let message = progress
        .failure_key()
        .expect("there is something to report");
    assert_eq!(message.key, "components.bulk.fatal");
    assert_eq!(
        message.args,
        vec![("reason".to_string(), "no runtime".to_string())]
    );
}

#[test]
fn bulk_cannot_start_without_a_selection_or_while_running() {
    let mut state = initialised();
    reduce(&mut state, ListCommand::StartBulk);
    assert!(!state.bulk_confirm, "nothing selected, nothing to confirm");

    loaded(&mut state, &["TASK-1"], 1);
    reduce(
        &mut state,
        ListCommand::SelectRow {
            name: "TASK-1".to_string(),
            selected: true,
        },
    );
    reduce(&mut state, ListCommand::StartBulk);
    assert!(state.bulk_confirm);

    reduce(&mut state, ListCommand::ConfirmBulk);
    assert!(state.bulk.running);

    // A second confirm while the loop runs is ignored.
    assert!(reduce(&mut state, ListCommand::ConfirmBulk).is_empty());

    // Start is ignored while running too.
    reduce(&mut state, ListCommand::StartBulk);
    assert!(!state.bulk_confirm);
}

#[test]
fn an_empty_page_has_nothing_to_bulk_delete() {
    let mut state = initialised();
    loaded(&mut state, &[], 0);
    reduce(
        &mut state,
        ListCommand::SelectRow {
            name: "TASK-GONE".to_string(),
            selected: true,
        },
    );
    reduce(&mut state, ListCommand::StartBulk);
    let effects = reduce(&mut state, ListCommand::ConfirmBulk);
    assert!(effects.is_empty());
    assert!(!state.bulk.running);
}

/// The banner needs progress, not only the final report: `done`/`total` while
/// the loop runs, the failures when it stops, and the fatal stop it must not
/// confuse with a document that failed.
#[test]
fn the_view_projects_the_whole_bulk_progress() {
    let mut state = initialised();
    loaded(&mut state, &["TASK-1", "TASK-2"], 2);
    let idle = state.view().bulk_progress;
    assert!(!idle.running);
    assert_eq!(idle.total, 0);
    assert!(idle.failed.is_empty());
    assert!(idle.fatal.is_none());

    reduce(&mut state, ListCommand::SelectAllVisible(true));
    reduce(&mut state, ListCommand::StartBulk);
    reduce(&mut state, ListCommand::ConfirmBulk);
    let running = state.view().bulk_progress;
    assert!(running.running);
    assert_eq!(running.total, 2);
    assert_eq!(running.done, 0);
    assert_eq!(
        running.batch,
        vec!["TASK-1".to_string(), "TASK-2".to_string()],
        "the batch travels with the progress the adapter reads"
    );

    reduce(&mut state, ListCommand::BulkProgressed { done: 1 });
    let halfway = state.view().bulk_progress;
    assert!(halfway.running);
    assert_eq!(halfway.done, 1, "the banner can say `Deleting 1 of 2…`");
    assert_eq!(halfway.total, 2);

    reduce(
        &mut state,
        ListCommand::BulkFinished {
            failed: vec![("TASK-2".to_string(), "Locked".to_string())],
        },
    );
    let finished = state.view().bulk_progress;
    assert!(!finished.running);
    assert_eq!(finished.done, finished.total);
    assert_eq!(
        finished.failed,
        vec![("TASK-2".to_string(), "Locked".to_string())]
    );

    // A fatal stop is projected as itself, not as a failed document.
    reduce(&mut state, ListCommand::StartBulk);
    reduce(&mut state, ListCommand::ConfirmBulk);
    reduce(
        &mut state,
        ListCommand::BulkFailed {
            message: "no runtime".to_string(),
        },
    );
    let fatal = state.view().bulk_progress;
    assert!(!fatal.running);
    assert_eq!(fatal.fatal.as_deref(), Some("no runtime"));
    assert_eq!(fatal.done, 0);
    assert!(fatal.failed.is_empty(), "no document was attempted");
}
