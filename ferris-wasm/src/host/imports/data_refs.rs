//! Batch-reference validation for the `data` bridge.
//!
//! `write-op.ref` is a batch-local handle and `{"$ref": "<handle>"}` is the
//! body syntax that links to it. The engine owns resolution (a handle only
//! sees rows written earlier, duplicates are errors); this module rejects the
//! malformed shapes at the bridge so the guest gets `validation-failed` with
//! the offending op named.

use super::super::{BridgeError, DocOp, DocRecord, HostApi};
use super::classify;
use crate::ferris::framework::data as wit_data;
use crate::ferris::framework::types::Error as WitError;

/// The target of an op that addresses an existing row: exactly one of `name`
/// and the batch `ref`.
pub(super) fn require_target(op: &DocOp) -> Result<(), BridgeError> {
    let has_name = !op.name.is_empty();
    match op.reference.as_deref() {
        Some("") => Err(BridgeError::Invalid(format!(
            "`{}` on `{}` has an empty `ref`",
            op.kind, op.doctype
        ))),
        Some(handle) if has_name => Err(BridgeError::Invalid(format!(
            "`{}` on `{}` sets both `name` (`{}`) and `ref` (`{handle}`); use exactly one",
            op.kind, op.doctype, op.name
        ))),
        Some(_) => Ok(()),
        None if has_name => Ok(()),
        None => Err(BridgeError::Invalid(format!(
            "`{}` on `{}` requires `name` or `ref`",
            op.kind, op.doctype
        ))),
    }
}

/// A `create`/`upsert` may register a handle; an empty one is a contract
/// error rather than an absent handle.
pub(super) fn require_reference(op: &DocOp) -> Result<(), BridgeError> {
    match op.reference.as_deref() {
        Some("") => Err(BridgeError::Invalid(format!(
            "`{}` on `{}` has an empty `ref`",
            op.kind, op.doctype
        ))),
        _ => Ok(()),
    }
}

/// Validate a `submit`/`cancel` op: the row is identified by `name` or `ref`,
/// and a `data` body is refused instead of silently ignored.
pub(super) fn require_transition(op: &DocOp) -> Result<(), BridgeError> {
    require_target(op)?;
    if op.data.is_some() {
        return Err(BridgeError::Invalid(format!(
            "`{}` on `{}` takes only `name`/`ref`; `data` must be absent",
            op.kind, op.doctype
        )));
    }
    Ok(())
}

/// Reject a malformed `$ref` directive before the engine sees the body.
///
/// Returns whether the body contains at least one directive, which the `apply`
/// dispatcher uses to keep such a batch away from the stateless `create_bulk`
/// fast path. The engine is the authority on whether a handle exists and was
/// registered earlier; this only checks the directive's shape so a typo cannot
/// travel as a plain document field. A body that is not JSON is left to the
/// engine, which reports the serialization failure.
pub(super) fn validate_body_refs(op: &DocOp) -> Result<bool, BridgeError> {
    let Some(raw) = op.data.as_deref() else {
        return Ok(false);
    };
    let Ok(value) = serde_json::from_str::<ferris_core::Value>(raw) else {
        return Ok(false);
    };
    check_ref_directives(&value).map_err(|message| {
        BridgeError::Invalid(format!("`{}` on `{}`: {message}", op.kind, op.doctype))
    })
}

/// Recursive shape check for `{"$ref": "<handle>"}` directives (objects and
/// arrays, so child-table rows are covered). The bool reports whether one was
/// found.
fn check_ref_directives(value: &ferris_core::Value) -> Result<bool, String> {
    match value {
        ferris_core::Value::Object(map) => {
            if let Some(raw) = map.get("$ref") {
                if map.len() != 1 {
                    return Err(
                        "a `$ref` directive must be exactly {\"$ref\": \"<handle>\"}".to_string(),
                    );
                }
                raw.as_str()
                    .ok_or_else(|| "a `$ref` handle must be a string".to_string())?;
                return Ok(true);
            }
            let mut found = false;
            for item in map.values() {
                found |= check_ref_directives(item)?;
            }
            Ok(found)
        }
        ferris_core::Value::Array(items) => {
            let mut found = false;
            for item in items {
                found |= check_ref_directives(item)?;
            }
            Ok(found)
        }
        _ => Ok(false),
    }
}

/// Run one op through the batch primitive. Used by `data.write` for the ops
/// that need batch semantics: transitions and any op that carries a `ref`.
pub(super) async fn apply_one(
    api: &std::sync::Arc<dyn HostApi>,
    op: &DocOp,
) -> Result<Option<wit_data::Document>, WitError> {
    let stored = classify(api.docstore_apply(std::slice::from_ref(op)).await)?;
    Ok(stored.into_iter().next().map(DocRecord::into_wit))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::WriteDisposition;

    fn op(kind: &str, name: &str, reference: Option<&str>, data: Option<&str>) -> DocOp {
        DocOp {
            kind: kind.into(),
            doctype: "Task".into(),
            name: name.into(),
            reference: reference.map(str::to_string),
            data: data.map(str::to_string),
            expected_version: None,
            disposition: WriteDisposition::EmitEvents,
        }
    }

    /// An existing-row op is addressed by `name` **or** `ref`, exactly one.
    #[test]
    fn a_target_is_a_name_or_a_ref_but_not_both() {
        assert!(require_target(&op("submit", "", None, None)).is_err());
        assert!(require_target(&op("submit", "T-1", Some("h"), None)).is_err());
        assert!(require_target(&op("submit", "T-1", None, None)).is_ok());
        assert!(require_target(&op("submit", "", Some("h"), None)).is_ok());
        assert!(require_target(&op("submit", "", Some(""), None)).is_err());
    }

    /// A transition takes no body; a malformed or extra `data` is rejected.
    #[test]
    fn a_transition_takes_no_data() {
        assert!(require_transition(&op("submit", "", Some("h"), None)).is_ok());
        assert!(require_transition(&op("submit", "T-1", None, Some("{}"))).is_err());
    }

    /// `$ref` is an object with exactly one string member, recursively; a plain
    /// string is never a reference.
    #[test]
    fn a_ref_directive_must_be_a_single_string_member() {
        assert!(
            validate_body_refs(&op(
                "create",
                "",
                None,
                Some(r#"{"invoice":{"$ref":"inv"},"lines":[{"invoice":{"$ref":"inv"}}]}"#),
            ))
            .is_ok()
        );
        assert!(
            validate_body_refs(&op("create", "", None, Some(r#"{"invoice":"inv"}"#))).is_ok(),
            "a plain string is not a reference"
        );
        assert!(
            validate_body_refs(&op("create", "", None, Some(r#"{"$ref":"inv","x":1}"#))).is_err()
        );
        assert!(validate_body_refs(&op("create", "", None, Some(r#"{"$ref":5}"#))).is_err());
    }
}
