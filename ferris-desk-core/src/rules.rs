//! Metadata rules: `depends_on`, `read_only_depends_on`, `mandatory_depends_on`.
//!
//! A condition comes from a `DocType` or an app's widget descriptor and is
//! evaluated in the browser, so handing it to a JavaScript engine would turn
//! every metadata author into code execution. The parser itself lives in
//! [`ferris_schema::rules`] so the document engine runs the *same* language on
//! the server (there fail-closed; here fail-open): one grammar, two policies.
//!
//! The language supports field references (`status`, or `doc.status`), string/
//! number/boolean/null literals, `==`/`===` (and `!=`/`!==`), `&&`/`||`/`!`,
//! `in`/`not in`, `.length`/`.includes(x)` on lists and text, `parent.<field>`,
//! the `__islocal`/`__unsaved` flags when the caller supplies them,
//! parentheses and an optional `eval:` prefix. Arithmetic and function calls are
//! not part of it.
//!
//! A malformed **or unsupported** expression **shows** the field (fail-open): a
//! typo, a `parent.` reference without a parent, or an unknown member must not
//! silently hide a parameter the user needs in order to save the form.
//! [`evaluate`] therefore maps any [`ferris_schema::rules::RuleError`] — syntax
//! or context — to `true`, while the server's validation reports it as an error.

use crate::model::FieldState;

/// The document state (`is_new`, `is_dirty`, `parent`) a condition may read.
pub use ferris_schema::rules::RuleContext;
/// A resolved operand: a field's current value or an expression literal.
pub use ferris_schema::rules::RuleValue as Value;

/// The current value of one field.
#[must_use]
pub fn field_value(field: &FieldState) -> Value {
    field.rule_value()
}

/// Evaluate `expression` against `fields`.
///
/// An empty expression means "always visible". A syntax error or an unknown
/// token also means visible; an unknown *field* resolves to the empty string,
/// which is falsy, the same way an undefined value behaves in JavaScript.
#[must_use]
pub fn evaluate_fields(expression: &str, fields: &[FieldState]) -> bool {
    evaluate_fields_with(expression, fields, &RuleContext::default())
}

/// Evaluate `expression` against `fields` and an explicit [`RuleContext`].
///
/// The plain [`evaluate_fields`] passes the empty context, so `__islocal`,
/// `__unsaved` and `parent.<field>` are refused there and the fail-open policy
/// applies. A caller that knows the document's state (a form that tracks
/// `is_new`, a child-row editor with its parent) passes it here and gets a real
/// answer instead.
#[must_use]
pub fn evaluate_fields_with(
    expression: &str,
    fields: &[FieldState],
    context: &RuleContext<'_>,
) -> bool {
    ferris_schema::rules::evaluate_with(
        expression,
        &|name| {
            fields
                .iter()
                .find(|candidate| candidate.fieldname == name)
                .map(field_value)
        },
        context,
    )
    .unwrap_or(true)
}

/// Evaluate a `depends_on` expression against `lookup`.
///
/// This is the Desk's fail-open policy on top of [`ferris_schema::rules`]: an
/// expression the parser cannot understand evaluates to `true`, so a metadata
/// typo cannot hide a field the user needs to save the form. The server shares
/// the parser and reports the same error as a validation failure instead.
#[must_use]
pub fn evaluate(expression: &str, lookup: &dyn Fn(&str) -> Option<Value>) -> bool {
    ferris_schema::rules::evaluate(expression, lookup).unwrap_or(true)
}

/// Evaluate a condition where a broken expression must be distinguishable.
///
/// The fail-open policy of [`evaluate`] is right for visibility and
/// required-ness, but a guided tour's `next_condition` must not advance when
/// the metadata cannot be understood. `None` means the parser rejected the
/// expression; `Some(value)` is the result. The grammar is the same one the
/// server validates with — no `eval`/`new Function` anywhere.
#[must_use]
pub fn evaluate_strict(expression: &str, lookup: &dyn Fn(&str) -> Option<Value>) -> Option<bool> {
    ferris_schema::rules::evaluate(expression, lookup).ok()
}

/// Evaluate a condition with the document state, keeping parse failures apart.
///
/// The Desk's form knows `is_new`/`is_dirty`, so `__islocal` and `__unsaved`
/// are real answers there instead of an unsupported construct. A malformed
/// expression still returns `None`, which is what a guarded form tour needs.
#[must_use]
pub fn evaluate_strict_with(
    expression: &str,
    fields: &[FieldState],
    context: &RuleContext<'_>,
) -> Option<bool> {
    ferris_schema::rules::evaluate_with(
        expression,
        &|name| {
            fields
                .iter()
                .find(|candidate| candidate.fieldname == name)
                .map(field_value)
        },
        context,
    )
    .ok()
}

/// Whether `field` is visible in the form that holds `fields`.
///
/// The single visibility rule: the renderer and validation both ask this, so a
/// field hidden by its condition is neither drawn nor able to block the save
/// with a "required" error.
#[must_use]
pub fn is_visible(fields: &[FieldState], field: &FieldState) -> bool {
    field
        .depends_on
        .as_deref()
        .is_none_or(|expression| evaluate_fields(expression, fields))
}

/// Whether `field` is read-only right now.
///
/// `read_only` is the declared flag; `read_only_depends_on` can only make a
/// field **more** restricted, never less: a field the metadata locked cannot be
/// unlocked by an expression. That direction is deliberate — the server enforces
/// the same rule, and a client-side expression must not contradict it.
#[must_use]
pub fn is_read_only(fields: &[FieldState], field: &FieldState) -> bool {
    field.read_only
        || field
            .read_only_depends_on
            .as_deref()
            .is_some_and(|expression| evaluate_fields(expression, fields))
}

/// Whether `field` is required right now.
///
/// `reqd` is the declared flag; `mandatory_depends_on` can add the requirement
/// but never remove it, for the same reason as [`is_read_only`]: the server's
/// validation is the authority and the client must not claim less than it.
#[must_use]
pub fn is_mandatory(fields: &[FieldState], field: &FieldState) -> bool {
    field.reqd
        || field
            .mandatory_depends_on
            .as_deref()
            .is_some_and(|expression| evaluate_fields(expression, fields))
}

/// Whether a section starts collapsed.
///
/// Convention: the expression is read as **"true means collapsed"**, matching
/// the `*_depends_on` family (`read_only_depends_on` true → read-only). It is
/// only meaningful on a `Section Break` whose metadata marks it `collapsible`;
/// on any other field it is ignored. This is the single public predicate the
/// Desk's section component consumes — the value here is what the form must
/// paint on first render, not a second UI-only interpretation.
#[must_use]
pub fn is_collapsed(fields: &[FieldState], field: &FieldState) -> bool {
    field.collapsible
        && field.fieldtype == "Section Break"
        && field
            .collapsible_depends_on
            .as_deref()
            .is_some_and(|expression| evaluate_fields(expression, fields))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::FieldValue;

    fn field(name: &str, value: &str) -> FieldState {
        FieldState {
            fieldname: name.to_string(),
            fieldtype: "Data".to_string(),
            value: FieldValue::text(value),
            ..FieldState::default()
        }
    }

    fn eval(expression: &str, fields: &[(&str, &str)]) -> bool {
        let owned: Vec<FieldState> = fields
            .iter()
            .map(|(name, value)| field(name, value))
            .collect();
        evaluate_fields(expression, &owned)
    }

    #[test]
    fn empty_expression_is_always_visible() {
        assert!(eval("", &[]));
        assert!(eval("   ", &[]));
        assert!(eval("eval:", &[]));
    }

    #[test]
    fn compares_strings_like_frappe_expressions() {
        let fields = [("status", "Open")];
        assert!(eval("doc.status == 'Open'", &fields));
        assert!(eval("eval:doc.status == \"Open\"", &fields));
        assert!(!eval("doc.status == 'Closed'", &fields));
        assert!(eval("doc.status != 'Closed'", &fields));
        assert!(eval("status", &fields));
    }

    #[test]
    fn checks_are_truthy_and_compare_as_stored() {
        let checkbox = |checked| FieldState {
            fieldname: "enabled".to_string(),
            fieldtype: "Check".to_string(),
            value: FieldValue::check(checked),
            ..FieldState::default()
        };
        assert!(evaluate_fields("enabled", &[checkbox(true)]));
        assert!(!evaluate_fields("enabled", &[checkbox(false)]));
        assert!(evaluate_fields("enabled == true", &[checkbox(true)]));
        assert!(evaluate_fields("enabled == '1'", &[checkbox(true)]));
        assert!(evaluate_fields("!enabled", &[checkbox(false)]));
    }

    #[test]
    fn numbers_compare_numerically_not_lexicographically() {
        let fields = [("count", "10")];
        assert!(eval("doc.count > 3", &fields));
        assert!(eval("doc.count >= 10", &fields));
        assert!(!eval("doc.count < 9", &fields));
        assert!(eval("doc.count == 10.0", &fields));
    }

    #[test]
    fn boolean_operators_and_parentheses_compose() {
        let fields = [("a", "1"), ("b", ""), ("c", "yes")];
        assert!(eval("a && c", &fields));
        assert!(!eval("a && b", &fields));
        assert!(eval("a || b", &fields));
        assert!(eval("(a || b) && c", &fields));
        assert!(!eval("!(a && c)", &fields));
        assert!(eval("a && !b", &fields));
    }

    #[test]
    fn widget_parameter_names_may_contain_hyphens() {
        let fields = [("page-size", "25")];
        assert!(eval("page-size >= 10", &fields));
        assert!(!eval("page-size == 10", &fields));
    }

    #[test]
    fn unknown_fields_are_falsy_and_malformed_expressions_fail_open() {
        assert!(!eval("doc.missing", &[]));
        assert!(eval("!doc.missing", &[]));
        // Fail-open: a typo must not hide the control.
        assert!(eval("doc.count ==", &[("count", "10")]));
        assert!(eval("doc.count &&& 1", &[("count", "10")]));
        assert!(eval("doc.count == 'unterminated", &[("count", "10")]));
    }

    /// `===`/`!==` used to be a parse error, and the Desk's fail-open policy
    /// turned that error into "the field is visible".
    #[test]
    fn strict_equality_is_evaluated_not_failed_open() {
        let fields = [("kind", "invoice")];
        assert!(eval("doc.kind === 'invoice'", &fields));
        assert!(!eval("doc.kind === 'quote'", &fields));
        assert!(eval("doc.kind !== 'quote'", &fields));
        assert!(!eval("doc.kind !== 'invoice'", &fields));
    }

    /// Every construction the parser cannot resolve stays fail-open: the Desk
    /// must keep rendering a usable form even with metadata written for a
    /// context this screen does not have.
    #[test]
    fn unsupported_constructs_still_fail_open() {
        let fields = [("kind", "invoice")];
        for expression in [
            "parent.status == 'Open'",
            "__islocal",
            "__unsaved",
            "doc.items.size == 0",
            "items.length == 0",
        ] {
            assert!(eval(expression, &fields), "{expression} must fail open");
        }

        // The predicates the form calls are the same policy: an unsupported
        // visibility rule shows the field instead of hiding a control.
        let mut field = field("note", "x");
        field.depends_on = Some("parent.status == 'Open'".to_string());
        let fields = vec![field.clone()];
        assert!(is_visible(&fields, &field));

        let lookup = |name: &str| {
            fields
                .iter()
                .find(|candidate| candidate.fieldname == name)
                .map(field_value)
        };
        assert_eq!(evaluate_strict("parent.status == 'Open'", &lookup), None);
    }

    /// The document state is opt-in: supplying it answers `__islocal`,
    /// `__unsaved` and `parent.<field>` for real.
    #[test]
    fn the_document_state_is_optional_and_explicit() {
        let fields = [field("kind", "invoice")];

        let new = RuleContext {
            is_new: Some(true),
            is_dirty: Some(true),
            ..RuleContext::default()
        };
        assert!(evaluate_fields_with(
            "__islocal && __unsaved",
            &fields,
            &new
        ));
        let saved = RuleContext {
            is_new: Some(false),
            is_dirty: Some(false),
            ..RuleContext::default()
        };
        assert!(!evaluate_fields_with("__islocal", &fields, &saved));
        assert!(evaluate_fields_with("!__islocal", &fields, &saved));
        assert_eq!(
            evaluate_strict_with("__islocal && __unsaved", &fields, &new),
            Some(true)
        );
        assert_eq!(
            evaluate_strict_with("__islocal ==", &fields, &saved),
            None,
            "a malformed condition stays unreadable in a strict context"
        );

        let parent_status =
            |name: &str| (name == "status").then(|| Value::Text("Open".to_string()));
        let with_parent = RuleContext {
            parent: Some(&parent_status),
            ..RuleContext::default()
        };
        assert!(evaluate_fields_with(
            "parent.status == 'Open'",
            &fields,
            &with_parent
        ));
        assert!(!evaluate_fields_with(
            "parent.status == 'Closed'",
            &fields,
            &with_parent
        ));
        // Without a parent the same expression is unsupported and reads visible.
        assert!(evaluate_fields("parent.status == 'Open'", &fields));
    }

    /// A tour's `next_condition` needs the parse failure itself, not the
    /// fail-open value: an unreadable expression must stop the tour.
    #[test]
    fn strict_evaluation_distinguishes_a_broken_expression() {
        let fields = [("count", "10")];
        let owned: Vec<FieldState> = fields
            .iter()
            .map(|(name, value)| field(name, value))
            .collect();
        let lookup = |name: &str| {
            owned
                .iter()
                .find(|candidate| candidate.fieldname == name)
                .map(field_value)
        };
        assert_eq!(evaluate_strict("doc.count > 3", &lookup), Some(true));
        assert_eq!(evaluate_strict("doc.count < 3", &lookup), Some(false));
        assert_eq!(evaluate_strict("", &lookup), Some(true));
        assert_eq!(evaluate_strict("doc.count ==", &lookup), None);
    }

    #[test]
    fn visibility_is_the_declared_expression() {
        let mut status = field("status", "Open");
        let mut hidden = field("note", "x");
        hidden.depends_on = Some("doc.status == 'Closed'".to_string());
        assert!(!is_visible(std::slice::from_ref(&hidden), &hidden));
        status.value = FieldValue::text("Closed");
        assert!(is_visible(&[status, hidden.clone()], &hidden));
    }

    #[test]
    fn read_only_can_only_add_restriction() {
        let fields = vec![field("locked", "1")];
        let mut editable = field("total", "10");
        editable.read_only_depends_on = Some("doc.locked".to_string());
        assert!(is_read_only(&fields, &editable));

        let mut locked = field("total", "10");
        locked.read_only = true;
        locked.read_only_depends_on = Some("doc.locked == '0'".to_string());
        assert!(is_read_only(&fields, &locked));
    }

    #[test]
    fn mandatory_can_only_add_requirement() {
        let fields = vec![field("kind", "invoice")];
        let mut amount = field("amount", "");
        amount.mandatory_depends_on = Some("doc.kind == 'invoice'".to_string());
        assert!(is_mandatory(&fields, &amount));
        assert!(!is_mandatory(&[], &amount));
    }

    #[test]
    fn collapsible_only_applies_to_collapsible_sections() {
        let fields = vec![field("compact", "1")];
        let mut section = field("details", "");
        section.fieldtype = "Section Break".to_string();
        section.collapsible = true;
        section.collapsible_depends_on = Some("doc.compact".to_string());
        assert!(is_collapsed(&fields, &section));

        // The expression alone does not make a section collapsible.
        let mut not_collapsible = section.clone();
        not_collapsible.collapsible = false;
        assert!(!is_collapsed(&fields, &not_collapsible));

        let mut not_a_section = section;
        not_a_section.fieldtype = "Data".to_string();
        assert!(!is_collapsed(&fields, &not_a_section));
    }
}
