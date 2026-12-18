//! The read-only query seam a Script Report uses.
//!
//! The trait is deliberately synchronous: the host owns the async runtime, so
//! it can run the query on a blocking thread (`Handle::block_on`) while Rhai
//! evaluates. `ferris-script` itself never opens a connection, resolves a path
//! or spawns a task.

use std::collections::HashMap;

use ferris_core::Value;

use crate::ScriptError;

/// Rows returned by one `query(sql)` call, with their column names.
///
/// Column order is preserved because a script may read rows positionally; the
/// engine still turns each row into a map keyed by column name for scripts that
/// prefer `row.column`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SqlRows {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
}

impl SqlRows {
    #[must_use]
    pub const fn new(columns: Vec<String>, rows: Vec<Vec<Value>>) -> Self {
        Self { columns, rows }
    }

    /// One row as a name/value map, padding a short row with `null`.
    #[must_use]
    pub fn row_map(&self, row: &[Value]) -> HashMap<String, Value> {
        self.columns
            .iter()
            .enumerate()
            .map(|(index, column)| {
                (
                    column.clone(),
                    row.get(index).cloned().unwrap_or(Value::Null),
                )
            })
            .collect()
    }
}

/// Executes the SQL a Script Report asks for.
///
/// The host decides what "query" means; the framework's implementation routes
/// it through `ferris_report::ReportEngine`, so the statement is validated as a
/// single read-only `SELECT`/`WITH`, bounded by a row cap and a deadline, and
/// authorised against the report's `ref_doctype`.
pub trait ScriptSql: Send + Sync {
    /// Run one read-only statement.
    ///
    /// # Errors
    ///
    /// A rejected statement must come back as [`ScriptError::Invalid`] (the
    /// script asked for something the engine refuses) or [`ScriptError::Sql`]
    /// (the database failed).
    fn query(&self, sql: &str) -> Result<SqlRows, ScriptError>;
}
