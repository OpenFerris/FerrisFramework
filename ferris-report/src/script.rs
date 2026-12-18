//! Script Report execution and its `query(sql)` bridge.
//!
//! Rhai is synchronous, so the script runs on a blocking thread and asks the
//! report engine for rows through the synchronous [`ScriptSql`] seam. The engine
//! still validates the statement as a single read-only `SELECT`/`WITH`, applies
//! its row cap and deadline, and authorizes the `ref_doctype` through the same
//! read guard as a Query Report.

use std::collections::HashMap;
use std::sync::Arc;

use ferris_core::{Error, Result, ValidationError, Value};
use ferris_script::{ScriptEngine, ScriptError, ScriptSql, SqlRows};

use crate::{QueryReport, ReportEngine, ReportResult};

/// A configuration error in the saved report, matching the HTTP module's
/// wording so the two paths answer the same message.
fn unsupported(what: impl std::fmt::Display) -> Error {
    Error::Validation(ValidationError::Invalid(format!(
        "unsupported report: {what}"
    )))
}

/// Execute a Script Report on a blocking thread.
///
/// Rhai is synchronous, and its `query(sql)` needs the report engine's async
/// read. `spawn_blocking` gives the script a thread of its own; the bridge
/// parks that thread on `Handle::block_on` for the duration of one query. The
/// engine's row cap, deadline and read-only validation all still apply.
#[allow(clippy::result_large_err)]
pub async fn run_script_report(
    engine: ReportEngine,
    ref_doctype: String,
    script: String,
    filters: Value,
) -> Result<ReportResult> {
    if script.trim().is_empty() {
        return Err(unsupported("script report has no script"));
    }
    let handle = tokio::runtime::Handle::current();
    let sql: Arc<dyn ScriptSql> = Arc::new(EngineSql {
        engine,
        doctype: ref_doctype,
        handle,
    });
    let runner = ScriptEngine::new();
    let output = tokio::task::spawn_blocking(move || runner.run_report(&script, &filters, sql))
        .await
        .map_err(|error| {
            Error::Job(ferris_core::JobError::Failed(format!(
                "script report task failed: {error}"
            )))
        })?
        .map_err(Error::from)?;
    Ok(ReportResult {
        columns: output
            .columns
            .into_iter()
            .map(|column| crate::ReportColumn {
                fieldname: column.fieldname,
                label: column.label,
                fieldtype: column.fieldtype,
                width: None,
            })
            .collect(),
        rows: output.rows,
    })
}

/// Routes a script's `query(sql)` through the report engine.
///
/// The synthetic report has the saved report's `ref_doctype`, no filters and no
/// declared columns, so the engine validates the single statement, applies its
/// row cap/deadline, derives the columns from the result and authorizes the
/// source `DocType` through the same guard the query path uses.
struct EngineSql {
    engine: ReportEngine,
    doctype: String,
    handle: tokio::runtime::Handle,
}

impl ScriptSql for EngineSql {
    fn query(&self, sql: &str) -> std::result::Result<SqlRows, ScriptError> {
        let report = QueryReport {
            name: "script".to_string(),
            doctype: self.doctype.clone(),
            query: sql.to_string(),
            columns: Vec::new(),
            filters: Vec::new(),
            chart: None,
        };
        let result = self
            .handle
            .block_on(self.engine.run(&report, &Value::Object(HashMap::new())))
            .map_err(|error| match error {
                // A refused statement (mutation, row cap) is the script's
                // mistake and must stay a 400; a driver failure is not.
                Error::Validation(validation) => ScriptError::Invalid(validation.to_string()),
                other => ScriptError::Sql(other.to_string()),
            })?;
        Ok(SqlRows::new(
            result
                .columns
                .iter()
                .map(|column| column.fieldname.clone())
                .collect(),
            result.rows,
        ))
    }
}
