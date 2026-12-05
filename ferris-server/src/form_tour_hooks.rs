//! Server-side validation for `Form Tour` metadata.
//!
//! A tour is site-authored data: its steps name fields on another `DocType`, so
//! a typo silently produces an overlay that highlights nothing. The schema only
//! knows the fields `Form Tour` itself declares, hence the check lives here as a
//! global `Validate` hook over [`ferris_api::form_tours::validate_tour`], which
//! resolves the target `DocType` (and a table step's child) through the same
//! effective metadata the Desk renders from.
//!
//! The tag is stable, so every boot and hot reload replaces the same entry
//! instead of stacking another copy of it.

use ferris_core::Value;
use ferris_core::hooks::{HookFn, HookPoint, HookRegistry};
use ferris_db::Db;

/// The `DocType` whose rows this hook validates.
const TOUR_DOCTYPE: &str = "Form Tour";

/// Owner tag: re-installing replaces the previous hook instead of stacking.
const TAG: &str = "ferris.form-tour-validation";

/// Install (or replace) the `Form Tour` validation hook for `pool`.
///
/// The pool is captured because the validator reads the target `DocType`
/// metadata; the hook belongs to this install, not to a caller.
pub fn install(pool: &Db) {
    let pool = pool.clone();
    let validate: HookFn = Box::new(move |_context, doc| {
        // Copy the two facts out of the in-flight document: the validator
        // awaits, and the document must not stay borrowed across it. A missing
        // reference is left to the schema's `required` rule.
        let reference = doc
            .get_field("reference_doctype")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let steps = doc
            .get_field("steps")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let pool = pool.clone();
        Box::pin(async move {
            if reference.trim().is_empty() {
                return Ok(());
            }
            ferris_api::form_tours::validate_tour(&pool, &reference, &steps).await
        })
    });
    HookRegistry::replace_global(
        TAG,
        TOUR_DOCTYPE.to_string(),
        HookPoint::Validate,
        validate,
        0,
        None,
    );
}
