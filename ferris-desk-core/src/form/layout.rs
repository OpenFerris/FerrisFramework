//! Field model, layout derivation and validation.
//!
//! This is the pure half of what `ferris-web`'s `form_service` kept in
//! `layout.rs`: the same field-type coercion on load, the same tabs → sections →
//! columns derivation and the same validation rules, with the reactive signals
//! replaced by [`FieldState`] data and translated prose replaced by catalogue
//! keys ([`FieldError::key`]).
//!
//! Nothing here reads a clock, the network or the locale; a caller supplies the
//! metadata and the document and gets plain data back.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::effect::MessageKey;
use crate::meta::{DynMeta, NamingType, docstatus_rank, form_fields, label_of};
use crate::model::{FieldError, FieldState, FieldValue};

/// A rendered section: one grid of fields, optionally split by columns.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FormSection {
    /// The tab this section belongs to (`""` is the implicit "General" tab).
    pub tab: String,
    /// The `Section Break` label, empty for the implicit first section.
    pub heading: String,
    /// How many columns the section's items flow into.
    pub cols: u32,
    /// The `Section Break` declared the section collapsible.
    pub collapsible: bool,
    /// The section starts collapsed. Computed with
    /// [`crate::rules::is_collapsed`] on the current field values, so the
    /// renderer paints the state the core decided instead of re-evaluating the
    /// expression itself.
    pub collapsed: bool,
    pub items: Vec<FormSectionItem>,
}

/// One item inside a section.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub enum FormSectionItem {
    /// Index into the field list.
    Field(usize),
    /// Index into the field list of a `Table` field.
    Table(usize),
}

/// Fieldtypes that carry no editable value of their own.
///
/// Neither validation nor the payload may touch them: a required `Button` must
/// not block a save the user has no way to satisfy, and an empty `Widget` must
/// not create (or clear) a column the widget never edits.
pub(super) const VALUELESS_TYPES: &[&str] = &[
    "Tab Break",
    "Section Break",
    "Column Break",
    "HTML",
    "Button",
    "Attachment Gallery",
    "Heading",
    "Widget",
    // `Image` displays the file the field named in `options` owns; it stores
    // no value of its own (Frappe's no-value field).
    "Image",
];

/// Whether `fieldtype` is one of [`VALUELESS_TYPES`].
#[must_use]
pub(super) fn is_valueless(fieldtype: &str) -> bool {
    VALUELESS_TYPES.contains(&fieldtype)
}

/// Turn the flat field list into tabs → sections → columns.
///
/// The rules, in order:
///
/// - a `Section Break` opens a section and names it;
/// - a `Column Break` widens the current section by one column;
/// - a `Tab Break` closes the current section and starts a tab; fields that
///   came *before* the first `Tab Break` join that tab (in `new` mode the form
///   leads with the synthetic `ID` field, and giving it a tab of its own
///   produced a duplicate "General" tab whose hidden panel held every declared
///   field);
/// - a `Table` becomes [`FormSectionItem::Table`]; every other field — `HTML`
///   included, because it is content the renderer draws from `options` — becomes
///   [`FormSectionItem::Field`].
#[must_use]
pub fn build_form_layout(fields: &[FieldState]) -> (Vec<String>, Vec<FormSection>) {
    let mut tab_order: Vec<String> = Vec::new();
    let mut sections: Vec<FormSection> = Vec::new();
    let mut cur_tab = String::new();
    let mut section_idx: Option<usize> = None;
    let mut col_count: u32 = 1;

    macro_rules! ensure_section {
        () => {{
            if section_idx.is_none() {
                sections.push(FormSection {
                    tab: cur_tab.clone(),
                    heading: String::new(),
                    cols: 1,
                    collapsible: false,
                    collapsed: false,
                    items: Vec::new(),
                });
                section_idx = Some(sections.len() - 1);
                col_count = 1;
            }
        }};
    }

    let close_section =
        |sections: &mut Vec<FormSection>, section_idx: &mut Option<usize>, col_count: &mut u32| {
            if let Some(k) = *section_idx {
                sections[k].cols = (*col_count).max(1);
            }
        };

    for (i, f) in fields.iter().enumerate() {
        match f.fieldtype.as_str() {
            "Tab Break" => {
                close_section(&mut sections, &mut section_idx, &mut col_count);
                let label = f.fieldname.trim().to_owned();
                if !label.is_empty() {
                    // Fields before the first `Tab Break` belong to it.
                    if tab_order.is_empty() {
                        for section in &mut sections {
                            if section.tab.is_empty() {
                                section.tab.clone_from(&label);
                            }
                        }
                    }
                    if !tab_order.contains(&label) {
                        tab_order.push(label.clone());
                    }
                    cur_tab = label;
                }
                section_idx = None;
            }
            "Section Break" => {
                close_section(&mut sections, &mut section_idx, &mut col_count);
                sections.push(FormSection {
                    tab: cur_tab.clone(),
                    heading: f.label.clone(),
                    cols: 1,
                    collapsible: f.collapsible,
                    collapsed: crate::rules::is_collapsed(fields, f),
                    items: Vec::new(),
                });
                section_idx = Some(sections.len() - 1);
                col_count = 1;
            }
            "Column Break" => {
                col_count += 1;
            }
            "Table" => {
                ensure_section!();
                if let Some(index) = section_idx {
                    sections[index].items.push(FormSectionItem::Table(i));
                }
            }
            _ => {
                ensure_section!();
                if let Some(index) = section_idx {
                    sections[index].items.push(FormSectionItem::Field(i));
                }
            }
        }
    }
    if let Some(idx) = section_idx {
        sections[idx].cols = col_count.max(1);
    }
    if tab_order.is_empty() {
        tab_order.push(String::new());
    }
    (tab_order, sections)
}

/// The three shapes a field list renders as: the tabs to paint (value + human
/// label, empty value = the default "General" tab), the tab selected first, and
/// the sections themselves.
///
/// A tab with no fields is dropped, because an empty tab is a dead end for the
/// user. A `Tab Break`'s `label` names the tab when it has one; its `fieldname`
/// is the fallback, which is how `DocType`s have always declared tabs.
#[must_use]
pub fn form_layout(fields: &[FieldState]) -> (Vec<(String, String)>, String, Vec<FormSection>) {
    let (tabs, sections) = build_form_layout(fields);
    let tab_labels: Vec<(String, String)> = tabs
        .into_iter()
        .filter(|tab| {
            sections
                .iter()
                .any(|section| &section.tab == tab && !section.items.is_empty())
        })
        .map(|tab| {
            let declared = fields
                .iter()
                .find(|field| field.fieldtype == "Tab Break" && field.fieldname.trim() == tab)
                .map(|field| field.label.trim())
                .filter(|label| !label.is_empty())
                .map(str::to_owned);
            let label = declared.unwrap_or_else(|| {
                if tab.is_empty() {
                    "General".to_owned()
                } else {
                    tab.clone()
                }
            });
            (tab, label)
        })
        .collect();
    let default_tab = tab_labels
        .first()
        .map(|(value, _)| value.clone())
        .unwrap_or_default();
    (tab_labels, default_tab, sections)
}

/// Build the initial field list from metadata and document data.
///
/// In `new` mode the form leads with a synthetic `ID` field, because a document
/// that does not exist yet has no name to show — and the naming strategy is
/// exactly what the user needs to see. Its shape is the doctype's
/// [`NamingType`]: `Series` is editable and prefilled with the template,
/// `Prompt` is editable and required, and every engine-owned strategy is shown
/// read-only.
///
/// `Field` is the exception: the id **is** the value of `naming_field`, which
/// the form already paints as an ordinary field. A synthetic `ID` would show
/// the same identifier twice, so it is omitted and the source field is the one
/// the user fills.
#[must_use]
#[allow(clippy::too_many_lines)] // One flat arm per fieldtype is the clearest form.
pub fn build_fields(meta: &DynMeta, doc: &Value, is_new: bool) -> Vec<FieldState> {
    let mut fields_out = Vec::new();
    if is_new && !meta.is_single && meta.naming() != NamingType::Field {
        fields_out.push(synthetic_name_field(meta));
    }
    // Frappe's post-submit lock (`allow_on_submit`) and the Virtual DocField
    // read-only rule are both decided here, where the loaded document is in
    // hand. A cancelled document is fully locked; a submitted one keeps only
    // its `allow_on_submit` fields editable; a virtual field is never editable.
    let docstatus = doc.get("docstatus").map_or(0, docstatus_rank);
    for fm in form_fields(meta) {
        let raw = doc.get(&fm.fieldname).unwrap_or(&Value::Null);
        // Canonicalize once: every later match — the coercion, the layout
        // branches and the renderer — is keyed on the wire spelling, so a field
        // persisted with a legacy camelCase alias still routes to its own
        // component.
        let fieldtype = legacy_alias(&fm.fieldtype)
            .unwrap_or(fm.fieldtype.as_str())
            .to_owned();
        // A declared default is painted only on a **new** document, and only
        // when it is a static value. On an existing document the absence of a
        // value is the truth: painting the default showed a value the record
        // does not have, and sent it back on the next save. A dynamic token
        // (`Today`, `Now`, `__user`, `:Token`) is never painted either: only the
        // server knows the clock and the context, so the Desk leaves the field
        // empty and the engine resolves it. `defaulted` lets the payload drop a
        // static default the user never touched.
        let static_default = fm
            .default
            .as_deref()
            .filter(|default| !default.is_empty() && !is_dynamic_default(default));
        let paint_default = is_new && static_default.is_some();
        let defaulted = paint_default && raw.is_null();
        let (text, checked) = match (fieldtype.as_str(), raw) {
            // A new document has no value for the flag, so the declared
            // default applies. Without this, a Check declared `default = "1"`
            // opened unchecked and sent `false` on the first save.
            ("Check", Value::Null) => (
                String::new(),
                paint_default && matches!(static_default, Some("1" | "true")),
            ),
            ("Check", _) => (
                String::new(),
                raw.as_bool().unwrap_or(false) || raw.as_i64() == Some(1),
            ),
            // A `JSON` field stores an object/array and the widget edits text:
            // the document has to come back as formatted JSON or the textarea
            // reopened empty on every load.
            ("JSON", value @ (Value::Object(_) | Value::Array(_))) => (
                serde_json::to_string_pretty(value).unwrap_or_default(),
                false,
            ),
            // An `Int`/`Duration` never shows a fractional part, even when an
            // older save stored it as `12.0`.
            ("Int" | "Duration", Value::Number(n)) => (
                integral_number(n).map_or_else(|| n.to_string(), |value| value.to_string()),
                false,
            ),
            // Money/percent keep the exact decimal spelling, from the canonical
            // string the server sends or a legacy JSON number read lexically.
            ("Currency" | "Percent", raw @ (Value::Number(_) | Value::String(_))) => {
                (decimal_field_text(raw, fm.precision), false)
            }
            // `Float` stays approximate: it is the JSON number it always was.
            ("Float", Value::Number(n)) => {
                let text = match (fm.precision, n.as_f64()) {
                    (Some(precision), Some(number)) => {
                        format!("{number:.precision$}", precision = precision as usize)
                    }
                    _ => n.to_string(),
                };
                (text, false)
            }
            (_, Value::Bool(flag)) => (flag.to_string(), false),
            (_, Value::String(text)) => (text.clone(), false),
            (_, Value::Number(number)) => (number.to_string(), false),
            // A child table keeps its rows as the JSON array the engine
            // stores; the child-table editor parses and rewrites it.
            ("Table", Value::Array(rows)) => (
                serde_json::to_string(rows).unwrap_or_else(|_| "[]".to_owned()),
                false,
            ),
            // A stored value that is not an array is preserved verbatim so the
            // editor can report it and the payload omits it. Turning it into
            // `[]` here would make "open a document, press Save" erase rows the
            // user never touched.
            ("Table", Value::Null) => ("[]".to_owned(), false),
            ("Table", other) => (other.to_string(), false),
            (_, Value::Null) => (
                if paint_default {
                    static_default.unwrap_or_default().to_owned()
                } else {
                    String::new()
                },
                false,
            ),
            _ => (String::new(), false),
        };
        let naming_is_the_key = !is_new
            && meta.naming() == NamingType::Field
            && meta.naming_field.as_deref() == Some(fm.fieldname.as_str())
            && raw
                .as_str()
                .filter(|value| !value.is_empty())
                .is_some_and(|value| doc.get("name").and_then(Value::as_str) == Some(value));
        let read_only = fm.read_only
            || fm.r#virtual
            || fieldtype == "Image"
            || docstatus == 2
            || (docstatus == 1 && !fm.allow_on_submit)
            || naming_is_the_key;
        fields_out.push(FieldState {
            fieldname: fm.fieldname.clone(),
            label: if fieldtype == "Tab Break" {
                fm.label.clone().unwrap_or_default()
            } else {
                label_of(fm)
            },
            fieldtype,
            options: fm.options.clone(),
            link_filters: fm.link_filters.clone(),
            reqd: fm.reqd,
            read_only,
            placeholder: fm.placeholder.clone(),
            description: fm.description.clone(),
            placeholder_key: None,
            description_key: None,
            min_value: fm.min_value.clone(),
            max_value: fm.max_value.clone(),
            bold: fm.bold,
            max_length: fm.max_length,
            precision: fm.precision,
            fetch_from: fm.fetch_from.clone(),
            fetch_if_empty: fm.fetch_if_empty,
            is_name: false,
            depends_on: fm.depends_on.clone(),
            mandatory_depends_on: fm.mandatory_depends_on.clone(),
            read_only_depends_on: fm.read_only_depends_on.clone(),
            collapsible_depends_on: fm.collapsible_depends_on.clone(),
            collapsible: fm.collapsible,
            no_copy: fm.no_copy,
            set_only_once: fm.set_only_once,
            allow_on_submit: fm.allow_on_submit,
            value: FieldValue { text, checked },
            error: None,
            defaulted,
        });
    }
    fields_out
}

/// Whether a declared default is resolved by the server at write time.
///
/// Mirrors `ferris-document`'s token set; the list is deliberately small and
/// exact, because a static default that merely starts with a colon or is titled
/// `Today` must keep working as a literal.
fn is_dynamic_default(default: &str) -> bool {
    matches!(default, "Today" | "Now" | "__user") || (default.starts_with(':') && default.len() > 1)
}

/// The synthetic `ID` field a `new` form leads with.
///
/// Its placeholder and hint come from the Desk catalogue, so they travel as
/// [`MessageKey`]s (`placeholder_key` / `description_key`) instead of prose: the
/// adapter translates them. Literal metadata text stays in
/// `placeholder`/`description`.
fn synthetic_name_field(meta: &DynMeta) -> FieldState {
    let mut field = FieldState {
        fieldname: "name".to_owned(),
        label: "ID".to_owned(),
        fieldtype: "Data".to_owned(),
        bold: true,
        is_name: true,
        ..FieldState::default()
    };
    let description = |key: &str| Some(MessageKey::new(key));
    match meta.naming() {
        NamingType::Series => {
            field.value.text.clone_from(&meta.naming_series);
            field.description_key = description("components.form.naming.series_hint");
        }
        NamingType::AutoIncrement => {
            field.read_only = true;
            field.placeholder_key =
                Some(MessageKey::new("components.form.naming.auto_placeholder"));
            field.description_key = description("components.form.naming.counter");
        }
        NamingType::Uuid => {
            field.read_only = true;
            field.placeholder_key =
                Some(MessageKey::new("components.form.naming.auto_placeholder"));
            field.description_key = description("components.form.naming.uuid");
        }
        NamingType::Field => {
            field.read_only = true;
            field.placeholder_key = meta.naming_field.as_deref().map(|source| {
                MessageKey::new("components.form.naming.field_placeholder")
                    .with_arg("field", source)
            });
            field.description_key = description("components.form.naming.field_hint");
        }
        NamingType::Prompt => {
            field.reqd = true;
            field.placeholder_key =
                Some(MessageKey::new("components.form.naming.prompt_placeholder"));
            field.description_key = description("components.form.naming.prompt_hint");
        }
        // Generated by the engine from metadata or from another field, so the
        // id is shown read-only rather than letting the user type a value the
        // engine will overwrite.
        NamingType::NamingSeries => {
            field.read_only = true;
            field.placeholder_key =
                Some(MessageKey::new("components.form.naming.auto_placeholder"));
            field.description_key = description("components.form.naming.series_format");
        }
        NamingType::Expression | NamingType::ExpressionOldStyle => {
            field.read_only = true;
            field.placeholder_key =
                Some(MessageKey::new("components.form.naming.auto_placeholder"));
            field.description_key = description("components.form.naming.expression");
        }
        NamingType::Random => {
            field.read_only = true;
            field.placeholder_key =
                Some(MessageKey::new("components.form.naming.auto_placeholder"));
            field.description_key = description("components.form.naming.random");
        }
        NamingType::Script => {
            field.read_only = true;
            field.placeholder_key =
                Some(MessageKey::new("components.form.naming.auto_placeholder"));
            field.description_key = description("components.form.naming.script");
        }
    }
    field
}

/// Validate every field, clearing the previous errors and recording the new
/// ones on the fields themselves.
///
/// The returned list is the same set that now lives in `field.error`, in field
/// order, so a caller can decide between "block and report" and "just paint".
/// The rules are the ones `ferris-web` shipped: a hidden field cannot block a
/// save, a read-only field is not the user's to fill, and a child table's
/// required-ness is about its rows rather than its JSON text.
#[must_use]
pub fn validate(fields: &mut [FieldState]) -> Vec<FieldError> {
    for field in fields.iter_mut() {
        field.error = None;
    }
    let mut errors = Vec::new();
    for index in 0..fields.len() {
        if let Some(error) = error_for(fields, index) {
            fields[index].error = Some(error.clone());
            errors.push(error);
        }
    }
    errors
}

/// Validate one field by name, clearing its previous error first.
///
/// This is what a blur runs: the same rule as [`validate`], scoped to the field
/// the user just left, so a mistake is reported without waiting for a save.
#[must_use]
pub fn validate_field(fields: &mut [FieldState], fieldname: &str) -> Option<FieldError> {
    let index = fields
        .iter()
        .position(|field| field.fieldname == fieldname)?;
    fields[index].error = None;
    let error = error_for(fields, index);
    fields[index].error.clone_from(&error);
    error
}

/// The error one field would raise right now, without touching the field.
fn error_for(fields: &[FieldState], index: usize) -> Option<FieldError> {
    let field = fields.get(index)?;
    // A field whose `depends_on` is false is not on the form, so it cannot be
    // the required field that blocks the save.
    if !crate::rules::is_visible(fields, field) {
        return None;
    }
    let fieldtype = field.fieldtype.as_str();
    // A child table's value is the serialized array, which is never empty as a
    // string; required-ness is about the rows, not the JSON text.
    if fieldtype == "Table" {
        if crate::rules::is_mandatory(fields, field) {
            let empty = serde_json::from_str::<Vec<Value>>(field.value.text.trim())
                .map_or(true, |rows| rows.is_empty());
            if empty {
                return Some(FieldError::new(
                    &field.fieldname,
                    "components.form.validation.table_rows",
                ));
            }
        }
        return None;
    }
    if is_valueless(fieldtype) {
        return None;
    }
    if crate::rules::is_read_only(fields, field) || fieldtype == "Check" {
        return None;
    }
    let trimmed = field.value.text.trim();
    if crate::rules::is_mandatory(fields, field) && trimmed.is_empty() {
        return Some(FieldError::new(
            &field.fieldname,
            "components.form.validation.required",
        ));
    }
    if trimmed.is_empty() {
        return None;
    }
    match fieldtype {
        "Int" | "Duration" | "Float" | "Currency" | "Percent" => number_error(field, trimmed),
        "Email" => (!trimmed.contains('@'))
            .then(|| FieldError::new(&field.fieldname, "components.form.validation.email")),
        "Phone" => {
            let digits = trimmed.chars().filter(char::is_ascii_digit).count();
            (digits < 10)
                .then(|| FieldError::new(&field.fieldname, "components.form.validation.phone"))
        }
        // The widget writes a JSON array of names; a bare name is a tolerated
        // legacy value, but anything that *looks* like an array and fails to
        // parse is rejected here rather than silently sent as one garbage
        // element.
        "Table MultiSelect" => {
            let malformed =
                trimmed.starts_with('[') && serde_json::from_str::<Vec<String>>(trimmed).is_err();
            malformed.then(|| FieldError::new(&field.fieldname, "components.form.validation.table"))
        }
        // The widget edits text; the wire value is JSON. Rejecting an invalid
        // document here is the difference between a server refusal after a
        // round-trip and a field-level message before saving.
        "JSON" => (!is_json_document(trimmed))
            .then(|| FieldError::new(&field.fieldname, "components.form.validation.json")),
        _ => None,
    }
}

/// A metadata bound when it parses as a decimal; an unparsable bound is
/// ignored, exactly as the approximate path ignores it, instead of inventing a
/// limit.
fn decimal_bound(bound: Option<&str>) -> Option<String> {
    let bound = bound?.trim();
    if bound.is_empty() || crate::decimal::canonical(bound).is_none() {
        return None;
    }
    Some(bound.to_owned())
}

/// The text a stored `Currency`/`Percent` cell opens with.
///
/// A JSON number is read lexically (`Number::to_string`) and never through
/// `f64`; the declared `precision` is the display scale (`100` shows as
/// `100.00`), not a stored value.
fn decimal_field_text(raw: &Value, precision: Option<u8>) -> String {
    match raw {
        Value::Number(number) => decimal_display(&number.to_string(), precision),
        Value::String(text) => decimal_display(text, precision),
        _ => String::new(),
    }
}

/// The text a `Currency`/`Percent` control shows.
///
/// With a declared `precision` the value is padded (or display-rounded) to that
/// scale; without one the canonical decimal is shown. Text that is not a
/// decimal (a malformed legacy cell) is returned untouched so the user can see
/// and fix it instead of the Desk inventing `0`.
fn decimal_display(raw: &str, precision: Option<u8>) -> String {
    precision
        .map_or_else(
            || crate::decimal::canonical(raw),
            |scale| crate::decimal::format_with_scale(raw, scale),
        )
        .unwrap_or_else(|| raw.trim().to_owned())
}

/// An `Int` stored as a JSON float (`12.0`) reads as `12`.
///
/// `Number::as_i64` only answers for the integer representation, so an older
/// save that stored `12.0` has to go through `f64` and be truncated — which is
/// safe here because the fraction is required to be zero.
fn integral_number(number: &serde_json::Number) -> Option<i64> {
    number.as_i64().or_else(|| {
        number
            .as_f64()
            .filter(|value| value.fract() == 0.0)
            .map(truncate)
    })
}

#[allow(clippy::cast_possible_truncation)] // guarded by `fract() == 0.0`
const fn truncate(value: f64) -> i64 {
    value as i64
}

/// The reason a numeric field's text is not valid, or `None`.
///
/// The widget accepts the locale's comma; the engine wants a number. Bounds
/// come from the metadata and `Int` must be integral. `Currency`/`Percent`
/// compare as exact decimals: turning money into an `f64` here would let a
/// value outside `f64`'s integer range pass the wrong bound.
fn number_error(field: &FieldState, trimmed: &str) -> Option<FieldError> {
    let text = trimmed.replace(',', ".");
    if matches!(field.fieldtype.as_str(), "Currency" | "Percent") {
        if crate::decimal::canonical(&text).is_none() {
            return Some(FieldError::new(
                &field.fieldname,
                "components.form.validation.number",
            ));
        }
        if let Some(min) = decimal_bound(field.min_value.as_deref())
            && crate::decimal::compare(&text, &min) == Some(std::cmp::Ordering::Less)
        {
            return Some(
                FieldError::new(&field.fieldname, "components.form.validation.min")
                    .with_arg("min", min),
            );
        }
        if let Some(max) = decimal_bound(field.max_value.as_deref())
            && crate::decimal::compare(&text, &max) == Some(std::cmp::Ordering::Greater)
        {
            return Some(
                FieldError::new(&field.fieldname, "components.form.validation.max")
                    .with_arg("max", max),
            );
        }
        return None;
    }
    let Ok(number) = text.parse::<f64>() else {
        return Some(FieldError::new(
            &field.fieldname,
            "components.form.validation.number",
        ));
    };
    if let Some(min) = field
        .min_value
        .as_deref()
        .and_then(|m| m.parse::<f64>().ok())
        && number < min
    {
        return Some(
            FieldError::new(&field.fieldname, "components.form.validation.min")
                .with_arg("min", min.to_string()),
        );
    }
    if let Some(max) = field
        .max_value
        .as_deref()
        .and_then(|m| m.parse::<f64>().ok())
        && number > max
    {
        return Some(
            FieldError::new(&field.fieldname, "components.form.validation.max")
                .with_arg("max", max.to_string()),
        );
    }
    // A duration is a magnitude: seconds below zero have no clock spelling.
    if field.fieldtype == "Duration" && number < 0.0 {
        return Some(
            FieldError::new(&field.fieldname, "components.form.validation.min")
                .with_arg("min", "0".to_owned()),
        );
    }
    if matches!(field.fieldtype.as_str(), "Int" | "Duration") && number.fract() != 0.0 {
        return Some(FieldError::new(
            &field.fieldname,
            "components.form.validation.integer",
        ));
    }
    None
}

/// The canonical spelling of `name`, accepting the camelCase aliases older
/// metadata carries (`SmallText` → `Small Text`).
///
/// The strict vocabulary in [`ferris_schema::fieldtype`] is the write gate; this
/// is the **read** side, where a row written before the strictness still has to
/// render instead of degrading to a plain input.
fn legacy_alias(name: &str) -> Option<&'static str> {
    if let Some(canonical) = ferris_schema::fieldtype::canonical(name) {
        return Some(canonical);
    }
    match name.trim() {
        "SmallText" => Some("Small Text"),
        "LongText" => Some("Long Text"),
        "TextEditor" => Some("Text Editor"),
        "MarkdownEditor" => Some("Markdown Editor"),
        "DynamicLink" => Some("Dynamic Link"),
        "AttachImage" => Some("Attach Image"),
        _ => None,
    }
}

/// A `JSON` field's wire value must be an object or an array.
fn is_json_document(raw: &str) -> bool {
    matches!(
        serde_json::from_str::<Value>(raw),
        Ok(Value::Object(_) | Value::Array(_))
    )
}

/// A metadata field with a value, for tests that do not need a whole `DocType`.
#[cfg(test)]
pub(super) fn test_field(fieldname: &str, fieldtype: &str, value: &str) -> FieldState {
    FieldState {
        fieldname: fieldname.to_owned(),
        label: fieldname.to_owned(),
        fieldtype: fieldtype.to_owned(),
        value: FieldValue::text(value),
        ..FieldState::default()
    }
}

/// A metadata field with its fieldtype and label, for layout tests.
#[cfg(test)]
pub(super) fn test_meta_field(fieldname: &str, fieldtype: &str) -> crate::meta::DynField {
    crate::meta::DynField {
        fieldname: fieldname.to_owned(),
        fieldtype: fieldtype.to_owned(),
        ..crate::meta::DynField::default()
    }
}

#[cfg(test)]
mod tests;
