//! The wasm boundary of the Desk core.
//!
//! One crate, one artifact per feature. The web app imports only the artifact
//! its route needs (`desk_form.wasm`, `desk_list.wasm`, `desk_rules.wasm`), so
//! opening a form never downloads the list engine.
//!
//! The boundary is **JSON**, not `wasm_bindgen` structs: the same envelope is
//! what Tauri IPC and the loopback sidecar speak, so the native adapters reuse
//! the core without a second set of bindings. `ts-rs` generates the TypeScript
//! side of that envelope (`bindings/`), which is what gives the `SolidJS` app
//! autocompletion for `ViewState`, commands and errors.
//!
//! State lives inside the module, behind a `u32` handle. Passing the whole form
//! on every keystroke would be slower than the problem it solves; the handle
//! keeps the core authoritative and the UI with a projection it can render.
//! `close` releases it.

#![forbid(unsafe_code)]

use ferris_desk_core::model::FieldState;
use ferris_desk_core::rules;

/// Evaluate one metadata expression against a JSON array of [`FieldState`].
///
/// Exported under every feature: the shell asks the same question when it
/// decides whether to mount a widget that has no form state of its own.
///
/// Returns `true` on a malformed expression, matching the core's fail-open
/// policy: a typo in metadata must not hide a control.
#[wasm_bindgen::prelude::wasm_bindgen]
#[must_use]
pub fn eval_rule(expression: &str, fields_json: &str) -> bool {
    let fields: Vec<FieldState> = serde_json::from_str(fields_json).unwrap_or_default();
    rules::evaluate_fields(expression, &fields)
}

/// Evaluate one metadata expression with the document's `is_new`/`is_dirty`.
///
/// [`eval_rule`] has no context, so `__islocal` and `__unsaved` are refused and
/// the fail-open policy shows the field. The form knows both facts, so it calls
/// this variant and an app can hide a field for a new document (`__islocal`)
/// or reveal it only after the first save (`!__islocal`). The policy stays the
/// same: a malformed expression is visible.
#[wasm_bindgen::prelude::wasm_bindgen]
#[must_use]
pub fn eval_rule_ctx(expression: &str, fields_json: &str, is_new: bool, is_dirty: bool) -> bool {
    let fields: Vec<FieldState> = serde_json::from_str(fields_json).unwrap_or_default();
    let context = rules::RuleContext {
        is_new: Some(is_new),
        is_dirty: Some(is_dirty),
        ..rules::RuleContext::default()
    };
    rules::evaluate_fields_with(expression, &fields, &context)
}

/// Evaluate one metadata expression and report a parse failure distinctly.
///
/// [`eval_rule`] applies the Desk's fail-open policy (a malformed expression is
/// `true`), which is right for visibility and required-ness. A guided tour's
/// `next_condition` has the opposite need: when the expression cannot be
/// understood the tour must not advance, and the UI should say why. `None`
/// means "the parser rejected this expression"; `Some(value)` is the evaluated
/// result. `new Function`/`eval` are never used: this is the same pure grammar
/// the server validates with.
#[wasm_bindgen::prelude::wasm_bindgen]
#[must_use]
pub fn eval_rule_strict(expression: &str, fields_json: &str) -> Option<bool> {
    let fields: Vec<FieldState> = serde_json::from_str(fields_json).unwrap_or_default();
    ferris_desk_core::rules::evaluate_strict(expression, &|name| {
        fields
            .iter()
            .find(|candidate| candidate.fieldname == name)
            .map(FieldState::rule_value)
    })
}

/// [`eval_rule_ctx`] with the parse failure kept apart, for a tour's guard.
#[wasm_bindgen::prelude::wasm_bindgen]
#[must_use]
pub fn eval_rule_strict_ctx(
    expression: &str,
    fields_json: &str,
    is_new: bool,
    is_dirty: bool,
) -> Option<bool> {
    let fields: Vec<FieldState> = serde_json::from_str(fields_json).unwrap_or_default();
    let context = rules::RuleContext {
        is_new: Some(is_new),
        is_dirty: Some(is_dirty),
        ..rules::RuleContext::default()
    };
    rules::evaluate_strict_with(expression, &fields, &context)
}

/// The crate's version, so the shell can assert the artifact it loaded matches
/// the app it runs.
#[wasm_bindgen::prelude::wasm_bindgen]
#[must_use]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[cfg(feature = "form")]
mod form;
#[cfg(feature = "list")]
mod list;
