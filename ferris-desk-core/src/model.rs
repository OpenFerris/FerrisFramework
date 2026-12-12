//! The plain field model.
//!
//! `ferris-web`'s `FormField` carries three `RwSignal`s because Leptos needs
//! them; that is a rendering detail, not part of what a field *is*. Here a
//! field is data: text, checked flag, error key. The UI layer keeps its signals
//! and maps them onto this model at the edge.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// One field's editable value.
///
/// A `Check` uses [`Self::checked`]; every other type uses [`Self::text`]. Both
/// are kept so a field can switch type without losing the other half, which is
/// what the current Desk does with its paired signals.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FieldValue {
    /// The widget's text, always a string.
    ///
    /// A `Currency`/`Percent` field keeps the decimal spelling here (the
    /// declared scale, `100.00`, is a display rule) and the payload canonicalizes
    /// it (`100`) for the wire. It is never a JSON number: parsing money into
    /// an `f64` loses cents in the browser before the server ever sees it.
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub checked: bool,
}

impl FieldValue {
    #[must_use]
    pub fn text(value: impl Into<String>) -> Self {
        Self {
            text: value.into(),
            checked: false,
        }
    }

    #[must_use]
    pub const fn check(checked: bool) -> Self {
        Self {
            text: String::new(),
            checked,
        }
    }

    /// The value a text-based rule (`depends_on`, bounds, payload) reads.
    ///
    /// A check box has no text of its own; it compares as the `"1"`/`"0"` the
    /// engine stores, the same convention `ferris-web` already used.
    #[must_use]
    pub fn as_rule_text(&self) -> String {
        if self.checked {
            "1".to_string()
        } else {
            self.text.clone()
        }
    }
}

/// A validation message, identified by its catalogue key.
///
/// The core never returns translated prose: the adapter resolves `key` against
/// `/api/i18n`. That keeps validation independent of the process locale and
/// lets a test assert on a stable identifier.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FieldError {
    pub fieldname: String,
    pub key: String,
    #[serde(default)]
    pub args: Vec<(String, String)>,
}

impl FieldError {
    #[must_use]
    pub fn new(fieldname: impl Into<String>, key: impl Into<String>) -> Self {
        Self {
            fieldname: fieldname.into(),
            key: key.into(),
            args: Vec::new(),
        }
    }

    #[must_use]
    pub fn with_arg(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.args.push((name.into(), value.into()));
        self
    }
}

/// One form field, with no rendering state.
// A form field is a bag of independent flags (`reqd`, `read_only`, `bold`, …)
// because the wire contract declares them independently; an enum per flag would
// only move the booleans one level down.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FieldState {
    #[serde(default)]
    pub fieldname: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub fieldtype: String,
    #[serde(default)]
    pub options: Option<String>,
    /// Narrowing the server applies when this `Link` searches: the
    /// `[field, operator, value, or?]` rows the picker forwards as
    /// `link_filters`. `None` offers every document the caller may read.
    #[serde(default)]
    pub link_filters: Option<String>,
    #[serde(default)]
    pub reqd: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    /// Catalogue keys for the two fields above, when the text comes from the
    /// Desk's own catalogue (the synthetic `ID` field). The adapter translates
    /// them; literal metadata text stays in `placeholder`/`description`.
    #[serde(default)]
    pub placeholder_key: Option<crate::effect::MessageKey>,
    #[serde(default)]
    pub description_key: Option<crate::effect::MessageKey>,
    #[serde(default)]
    pub min_value: Option<String>,
    #[serde(default)]
    pub max_value: Option<String>,
    /// Render the label in bold.
    #[serde(default)]
    pub bold: bool,
    /// Hard cap on the text length, forwarded as the input's `maxlength`.
    #[serde(default)]
    pub max_length: Option<u32>,
    /// Decimal places for numeric fields, used to derive the input step.
    #[serde(default)]
    pub precision: Option<u8>,
    /// `"source_field.target_field"`: copy `target_field` of the linked document.
    #[serde(default)]
    pub fetch_from: Option<String>,
    /// Apply [`Self::fetch_from`] only while this field is empty.
    #[serde(default)]
    pub fetch_if_empty: bool,
    /// The synthetic document-id field the form injects in `new` mode.
    #[serde(default)]
    pub is_name: bool,
    /// Expression that decides whether the field is shown.
    #[serde(default)]
    pub depends_on: Option<String>,
    /// Expression that decides whether a required field is still required.
    #[serde(default)]
    pub mandatory_depends_on: Option<String>,
    /// Expression that decides whether an editable field is read-only.
    #[serde(default)]
    pub read_only_depends_on: Option<String>,
    /// Expression that decides a section's collapsed state.
    #[serde(default)]
    pub collapsible_depends_on: Option<String>,
    /// The section is declared collapsible; an expression alone does not make
    /// it so (see `crate::rules::is_collapsed`).
    #[serde(default)]
    pub collapsible: bool,
    /// Frappe's `no_copy`: the field is omitted from a duplicated document.
    #[serde(default)]
    pub no_copy: bool,
    /// Frappe's `set_only_once`: the server refuses a change after creation.
    /// The Desk only uses it to explain the lock; the engine is the authority.
    #[serde(default)]
    pub set_only_once: bool,
    /// Frappe's `allow_on_submit`: even on a submitted document this field stays
    /// editable. The server is the authority; the Desk only paints the affordance.
    #[serde(default)]
    pub allow_on_submit: bool,
    #[serde(default)]
    pub value: FieldValue,
    /// The message key currently attached to this field, if any.
    #[serde(default)]
    pub error: Option<FieldError>,
    /// The value shown is the field's declared `default`, not something the
    /// user typed.
    ///
    /// A new form paints static defaults so the user sees what the document
    /// will start with, but the payload omits them until the user touches the
    /// field: the server resolves the default (including `Today`/`Now`/`__user`
    /// and `:Token`) at write time, and the Desk must not send a stale literal.
    /// Any `SetField`/`SetCheck` clears the flag.
    #[serde(default)]
    pub defaulted: bool,
}

impl FieldState {
    /// Whether the field holds nothing a payload should carry.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        match self.fieldtype.as_str() {
            "Check" => false,
            _ => self.value.text.trim().is_empty(),
        }
    }

    /// The value as the rule engine sees it.
    #[must_use]
    pub fn rule_value(&self) -> crate::rules::Value {
        if self.fieldtype == "Check" {
            crate::rules::Value::Bool(self.value.checked)
        } else {
            crate::rules::Value::Text(self.value.text.clone())
        }
    }
}
