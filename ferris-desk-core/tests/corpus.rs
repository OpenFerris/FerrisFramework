#![allow(unused_crate_dependencies)]

//! The parity corpus (ADR 0002, §5).
//!
//! Every JSON file under `tests/fixtures/` is one recorded behaviour: an
//! expression, the fields it sees, and the answer the shipped Desk gave. The
//! corpus is the contract that lets the UI be rewritten without changing a
//! rule: if a refactor flips a visibility, a required field or a read-only
//! field, this test fails before the browser ever sees it.
//!
//! The files are plain data on purpose. They can be captured from a running
//! server or copied from a bug report, and they do not need Rust to be
//! reviewed.

use std::fs;
use std::path::{Path, PathBuf};

use ferris_desk_core::model::FieldState;
use ferris_desk_core::rules;

use serde::Deserialize;

/// One recorded rule evaluation.
#[derive(Debug, Deserialize)]
struct Case {
    /// What the case is about; shown when it fails.
    name: String,
    /// `depends_on`, `read_only_depends_on` or `mandatory_depends_on`.
    rule: Rule,
    /// The expression under test.
    expression: String,
    #[serde(default)]
    fields: Vec<FieldState>,
    expected: bool,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Rule {
    Visible,
    ReadOnly,
    Mandatory,
    Collapsed,
}

fn fixture_files() -> Vec<PathBuf> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut files: Vec<PathBuf> = fs::read_dir(&root)
        .unwrap_or_else(|error| panic!("fixtures directory {}: {error}", root.display()))
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .collect();
    files.sort();
    assert!(
        !files.is_empty(),
        "the parity corpus is empty: add at least one case under {}",
        root.display()
    );
    files
}

#[test]
fn the_recorded_rules_still_hold() {
    let mut failures = Vec::new();
    let mut cases = 0;
    for file in fixture_files() {
        let text = fs::read_to_string(&file).expect("fixture must be readable");
        let parsed: Vec<Case> = serde_json::from_str(&text)
            .unwrap_or_else(|error| panic!("{}: {error}", file.display()));
        for case in parsed {
            cases += 1;
            let mut field = FieldState {
                fieldname: "subject".to_string(),
                fieldtype: "Data".to_string(),
                ..FieldState::default()
            };
            match case.rule {
                Rule::Visible => field.depends_on = Some(case.expression.clone()),
                Rule::ReadOnly => field.read_only_depends_on = Some(case.expression.clone()),
                Rule::Mandatory => field.mandatory_depends_on = Some(case.expression.clone()),
                Rule::Collapsed => {
                    field.fieldtype = "Section Break".to_string();
                    // `collapsible` is the metadata flag; the expression alone
                    // does not make a section collapsible.
                    field.collapsible = true;
                    field.collapsible_depends_on = Some(case.expression.clone());
                }
            }
            let mut fields = case.fields;
            fields.push(field.clone());
            let actual = match case.rule {
                Rule::Visible => rules::is_visible(&fields, &field),
                Rule::ReadOnly => rules::is_read_only(&fields, &field),
                Rule::Mandatory => rules::is_mandatory(&fields, &field),
                Rule::Collapsed => rules::is_collapsed(&fields, &field),
            };
            if actual != case.expected {
                failures.push(format!(
                    "{}: {} -> expected {}, got {} ({:?} on {:?})",
                    file.display(),
                    case.name,
                    case.expected,
                    actual,
                    case.rule,
                    case.expression
                ));
            }
        }
    }
    assert!(cases > 0, "no cases were loaded");
    assert!(
        failures.is_empty(),
        "parity failures:\n{}",
        failures.join("\n")
    );
}
