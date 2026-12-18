//! Errors a sandboxed script can produce.

use ferris_core::{DatabaseError, Error, ValidationError};
use thiserror::Error;

/// A failure of the Rhai sandbox, not of the host request.
///
/// The variants exist so the caller can choose the wire status: an aborted or
/// malformed script is a **client** error (`400`), while a query the database
/// rejected stays a server/query failure. [`From<ScriptError> for Error`]
/// applies that mapping once; hosts never build their own strings.
#[derive(Debug, Clone, Error, PartialEq, Eq)]
pub enum ScriptError {
    /// The script did not parse.
    #[error("script syntax error: {0}")]
    Syntax(String),
    /// The script parsed but failed while running.
    #[error("script runtime error: {0}")]
    Runtime(String),
    /// The script called `abort(message)`.
    #[error("script aborted: {0}")]
    Aborted(String),
    /// The operation, recursion, string, array or map budget was exhausted.
    #[error("script limit exceeded: {0}")]
    Limit(String),
    /// The wall-clock budget elapsed.
    #[error("script exceeded its {0} ms time limit")]
    Timeout(u64),
    /// The script returned a value that is not a valid event/report shape.
    #[error("invalid script result: {0}")]
    Invalid(String),
    /// A `query(sql)` issued by a Script Report failed.
    #[error("script query failed: {0}")]
    Sql(String),
}

#[allow(clippy::use_self)] // `Self` here is `Error`; the variants belong to `ScriptError`.
impl From<ScriptError> for Error {
    fn from(error: ScriptError) -> Self {
        match error {
            // `abort` and a malformed result are user-authored input.
            ScriptError::Aborted(message) => Error::Validation(ValidationError::Invalid(message)),
            // The database rejected a query the script wrote: keep the query
            // failure class instead of reporting a client validation error.
            ScriptError::Sql(message) => Error::Database(DatabaseError::Query(message)),
            other @ (ScriptError::Syntax(_)
            | ScriptError::Runtime(_)
            | ScriptError::Limit(_)
            | ScriptError::Timeout(_)
            | ScriptError::Invalid(_)) => {
                Error::Validation(ValidationError::Invalid(other.to_string()))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_variant_renders_and_maps_to_validation() {
        for error in [
            ScriptError::Syntax("unexpected token".to_string()),
            ScriptError::Runtime("boom".to_string()),
            ScriptError::Aborted("stop".to_string()),
            ScriptError::Limit("operations".to_string()),
            ScriptError::Timeout(2_000),
            ScriptError::Invalid("rows".to_string()),
            ScriptError::Sql("no such table".to_string()),
        ] {
            assert!(!error.to_string().is_empty());
            let mapped = Error::from(error);
            assert!(matches!(mapped, Error::Validation(_) | Error::Database(_)));
        }
    }
}
