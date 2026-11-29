//! The report shape a script returns and the framework's report types.

use ferris_core::Value;

/// One report column, as the Desk renders it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptColumn {
    pub fieldname: String,
    pub label: String,
    pub fieldtype: String,
}

impl ScriptColumn {
    #[must_use]
    pub fn new(
        fieldname: impl Into<String>,
        label: impl Into<String>,
        fieldtype: impl Into<String>,
    ) -> Self {
        Self {
            fieldname: fieldname.into(),
            label: label.into(),
            fieldtype: fieldtype.into(),
        }
    }
}

/// A script-produced report: columns plus positional rows.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ScriptReport {
    pub columns: Vec<ScriptColumn>,
    pub rows: Vec<Vec<Value>>,
    /// Messages the script emitted through `log(...)`/`print(...)`.
    pub logs: Vec<String>,
}

impl ScriptReport {
    /// Convert to the `ferris-report` column/row types.
    ///
    /// Kept as plain data here so this crate does not depend on
    /// `ferris-report` (the dependency runs the other way).
    #[must_use]
    pub fn into_parts(self) -> (Vec<ScriptColumn>, Vec<Vec<Value>>) {
        (self.columns, self.rows)
    }
}
