//! Sandbox tests: mutation, abort, budgets, injected SQL and result shapes.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ferris_core::Value;

use crate::{ScriptEngine, ScriptError, ScriptLimits, ScriptSql, SqlRows};

struct MockSql {
    seen: Mutex<Vec<String>>,
    rows: SqlRows,
}

impl MockSql {
    fn new(rows: SqlRows) -> Self {
        Self {
            seen: Mutex::new(Vec::new()),
            rows,
        }
    }
}

impl ScriptSql for MockSql {
    fn query(&self, sql: &str) -> Result<SqlRows, ScriptError> {
        self.seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(sql.to_string());
        Ok(self.rows.clone())
    }
}

fn fields() -> HashMap<String, Value> {
    HashMap::from([
        ("name".to_string(), Value::from("TODO-1")),
        ("status".to_string(), Value::from("open")),
    ])
}

#[test]
fn direct_and_helper_mutations_are_both_collected() {
    let engine = ScriptEngine::new();
    let outcome = engine
        .run_event(
            r#"
            doc.status = "closed";
            set_value("title", get_value("name") + " title");
            log("done");
            "#,
            &fields(),
        )
        .expect("script runs");

    assert_eq!(
        outcome.changed_fields.get("status"),
        Some(&Value::from("closed"))
    );
    assert_eq!(
        outcome.changed_fields.get("title"),
        Some(&Value::from("TODO-1 title"))
    );
    assert!(!outcome.changed_fields.contains_key("name"));
    assert_eq!(outcome.logs, vec!["done".to_string()]);
}

#[test]
fn removing_a_field_sets_it_to_null() {
    let engine = ScriptEngine::new();
    let outcome = engine
        .run_event(r#"doc.remove("status");"#, &fields())
        .expect("script runs");
    assert_eq!(outcome.changed_fields.get("status"), Some(&Value::Null));
}

#[test]
fn a_returned_map_is_a_change_set() {
    let engine = ScriptEngine::new();
    let outcome = engine
        .run_event(r#"#{ status: "done" }"#, &fields())
        .expect("script runs");
    assert_eq!(
        outcome.changed_fields.get("status"),
        Some(&Value::from("done"))
    );
}

#[test]
fn abort_is_a_typed_error_with_the_script_message() {
    let engine = ScriptEngine::new();
    let error = engine
        .run_event(r#"abort("no stock")"#, &fields())
        .expect_err("abort fails the script");
    assert_eq!(error, ScriptError::Aborted("no stock".to_string()));
}

#[test]
fn the_operation_budget_is_enforced() {
    let engine = ScriptEngine::with_limits(ScriptLimits {
        max_operations: 1_000,
        ..ScriptLimits::default()
    });
    let error = engine
        .run_event("let i = 0; while true { i += 1; }", &fields())
        .expect_err("an endless loop hits the budget");
    assert!(
        matches!(error, ScriptError::Limit(_)),
        "expected a limit error: {error}"
    );
}

#[test]
fn the_wall_clock_budget_is_enforced() {
    let engine = ScriptEngine::with_limits(ScriptLimits {
        max_operations: 100_000_000,
        time_limit: Duration::from_millis(1),
        ..ScriptLimits::default()
    });
    let error = engine
        .run_event("let i = 0; while true { i += 1; }", &fields())
        .expect_err("an endless loop hits the deadline");
    assert!(
        matches!(error, ScriptError::Timeout(_)),
        "expected a timeout: {error}"
    );
}

#[test]
fn eval_and_import_are_disabled() {
    let engine = ScriptEngine::new();
    for script in [
        r#"eval("40 + 2")"#,
        r#"import "other" as other;"#,
        r#"let f = Fn("x");"#,
    ] {
        let error = engine
            .run_event(script, &fields())
            .expect_err("the sandbox closes dynamic evaluation");
        assert!(
            matches!(error, ScriptError::Syntax(_) | ScriptError::Runtime(_)),
            "{script}: {error}"
        );
    }
}

#[test]
fn sleep_is_refused_instead_of_blocking_the_thread() {
    let engine = ScriptEngine::new();
    for script in ["sleep(1)", "sleep(1.0)"] {
        let error = engine
            .run_event(script, &fields())
            .expect_err("the sandbox has no sleep");
        assert!(
            matches!(error, ScriptError::Runtime(_)),
            "{script}: {error}"
        );
        assert!(error.to_string().contains("sleep"), "{error}");
    }
}

#[test]
fn a_query_is_injected_and_rows_are_maps() {
    let sql = Arc::new(MockSql::new(SqlRows::new(
        vec!["name".to_string(), "status".to_string()],
        vec![vec![Value::from("a"), Value::from("open")]],
    )));
    let engine = ScriptEngine::new();
    let report = engine
        .run_report(
            r#"
            let rows = query("SELECT name, status FROM note");
            #{ columns: ["name", "status"], rows: rows }
            "#,
            &Value::Null,
            sql.clone(),
        )
        .expect("report runs");

    assert_eq!(report.columns.len(), 2);
    assert_eq!(
        report.rows,
        vec![vec![Value::from("a"), Value::from("open")]]
    );
    let seen = sql
        .seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    assert_eq!(seen, vec!["SELECT name, status FROM note"]);
}

#[test]
fn an_array_of_maps_is_a_report() {
    let engine = ScriptEngine::new();
    let report = engine
        .run_report(
            r#"[#{ name: "a", total: 2 }, #{ name: "b", total: 3 }]"#,
            &Value::Null,
            Arc::new(MockSql::new(SqlRows::default())),
        )
        .expect("report runs");
    let names: Vec<&str> = report
        .columns
        .iter()
        .map(|column| column.fieldname.as_str())
        .collect();
    assert_eq!(names, vec!["name", "total"]);
    assert_eq!(report.rows.len(), 2);
    assert_eq!(report.rows[1][1], Value::from(3));
}

#[test]
fn declared_column_maps_keep_label_and_type() {
    let engine = ScriptEngine::new();
    let report = engine
        .run_report(
            r#"
            #{
                columns: [
                    #{ fieldname: "name", label: "ID", fieldtype: "Link" },
                    #{ fieldname: "total", label: "Total", fieldtype: "Int" },
                ],
                rows: [["a", 2]],
            }
            "#,
            &Value::Null,
            Arc::new(MockSql::new(SqlRows::default())),
        )
        .expect("report runs");
    assert_eq!(report.columns[0].label, "ID");
    assert_eq!(report.columns[1].fieldtype, "Int");
}

#[test]
fn a_report_must_return_columns_and_rows() {
    let engine = ScriptEngine::new();
    let error = engine
        .run_report(
            "42",
            &Value::Null,
            Arc::new(MockSql::new(SqlRows::default())),
        )
        .expect_err("a number is not a report");
    assert!(matches!(error, ScriptError::Invalid(_)), "{error}");
}

#[test]
fn params_reach_an_api_script() {
    let engine = ScriptEngine::new();
    let outcome = engine
        .run_value(
            r#"log("called"); #{ echoed: params.value, twice: params.value * 2 }"#,
            &Value::from_json(serde_json::json!({ "value": 21 })),
        )
        .expect("value script");
    assert_eq!(
        outcome.value,
        Value::from_json(serde_json::json!({ "echoed": 21, "twice": 42 }))
    );
    assert_eq!(outcome.logs, vec!["called".to_string()]);
}

#[test]
fn validation_catches_syntax_without_running() {
    let engine = ScriptEngine::new();
    // Rhai strings are double-quoted; a single-quoted multi-character literal
    // is the common authoring mistake and must fail before a document write.
    assert!(engine.validate("set_value('description', 'x');").is_err());
    assert!(engine.validate(r#"set_value("description", "x");"#).is_ok());
    assert!(engine.validate("").is_ok());
}
