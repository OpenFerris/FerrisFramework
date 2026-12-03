//! Payload builders for the form.
//!
//! Everything here turns [`FieldState`] data into the JSON body the engine
//! stores. The rules are the ones `ferris-web`'s `payload.rs` shipped, moved out
//! of the signal world: the same functions feed save, duplicate and the "dirty"
//! fingerprint, so "changed" and "would write something different" stay the same
//! notion.

use serde_json::{Map, Value};

use crate::meta::DynMeta;
use crate::model::FieldState;

use super::layout::is_valueless;

/// Parse a `Table MultiSelect` value into the list of names it holds.
///
/// The **single** policy for that fieldtype's stored shape, shared by
/// validation, payload building and the `MultiLinkField` widget: a JSON array of
/// names, or — for a value that predates the first edit — one bare name.
/// Anything non-empty that is not an array degrades to that single element
/// instead of vanishing.
#[must_use]
pub fn parse_name_list(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    serde_json::from_str::<Vec<String>>(trimmed).unwrap_or_else(|_| vec![trimmed.to_owned()])
}

/// Build the payload for create/update from the form fields.
///
/// A field is omitted when it carries nothing: an empty string is not sent, so
/// clearing a value is `""` in the form but absence on the wire is what the
/// engine reads as "no value". The exceptions are the ones the engine itself
/// distinguishes: a `Check` always travels (its false is a value), an empty
/// child table travels as `[]` (clearing every row has to reach the engine) and
/// an unparsable child table is omitted rather than turned into `[]` (that would
/// delete rows the user never touched).
#[must_use]
pub fn build_payload(fields: &[FieldState]) -> Value {
    let mut map = Map::new();
    for f in fields {
        if is_valueless(&f.fieldtype) {
            continue;
        }
        // A static default the user never touched is not part of the payload:
        // the server resolves the same default (and a dynamic one it alone can
        // resolve). Sending it would freeze the value the Desk happened to show.
        if f.defaulted {
            continue;
        }
        // The synthetic id field: an untouched naming-series template (`#`) or
        // an empty engine-owned id must not reach the payload, or the engine
        // would use the literal template as the primary key instead of minting
        // one. A value the user actually typed is sent as-is.
        if f.is_name && (f.value.text.trim().is_empty() || f.value.text.contains('#')) {
            continue;
        }
        match f.fieldtype.as_str() {
            "Check" => map.insert(f.fieldname.clone(), Value::Bool(f.value.checked)),
            // An `Int` is an integer on the wire. Sending the parsed `f64` wrote
            // `7.0`, which the engine rejects ("must be an integer"). A
            // `Duration` keeps the same canonical unit: integer seconds.
            "Int" | "Duration" => number_text(&f.value.text)
                .filter(|n| n.fract() == 0.0)
                .map(truncate)
                .and_then(|n| map.insert(f.fieldname.clone(), Value::from(n))),
            // Money and percentages travel as their canonical decimal string.
            // A JSON number would be re-read as an `f64` by any client and
            // `0.1 + 0.2` would stop being `0.3`; the server binds the string
            // as `NUMERIC`/`DECIMAL` (or stores it as canonical text on
            // SQLite). The declared display scale is not part of the wire
            // value: the server validates it and the Desk paints it.
            "Currency" | "Percent" => decimal_text(&f.value.text)
                .and_then(|text| map.insert(f.fieldname.clone(), Value::String(text))),
            "Float" => number_text(&f.value.text)
                .and_then(|n| map.insert(f.fieldname.clone(), Value::from(n))),
            // The one list policy (see [`parse_name_list`]): the wire value is
            // the JSON array the engine expects, never the widget's raw text.
            "Table MultiSelect" => {
                let names = parse_name_list(&f.value.text);
                if names.is_empty() {
                    None
                } else {
                    map.insert(
                        f.fieldname.clone(),
                        Value::Array(names.into_iter().map(Value::String).collect()),
                    )
                }
            }
            // Child rows: the editor stores the array as JSON. An empty table is
            // sent as `[]` so clearing every row reaches the engine. A value
            // that does not parse as an array is omitted, never turned into
            // `[]`: claiming "no rows" would delete the document's children.
            "Table" => match serde_json::from_str::<Value>(&f.value.text) {
                Ok(Value::Array(rows)) => map.insert(f.fieldname.clone(), Value::Array(rows)),
                _ => None,
            },
            // A `JSON` field is stored as JSON, not as the text the editor
            // shows: sending the string made the engine reject the save.
            "JSON" => match serde_json::from_str::<Value>(&f.value.text) {
                Ok(value @ (Value::Object(_) | Value::Array(_))) => {
                    map.insert(f.fieldname.clone(), value)
                }
                _ => None,
            },
            // The native control writes `YYYY-MM-DDTHH:MM[:SS]`; the engine
            // accepts RFC 3339 or `YYYY-MM-DD HH:MM:SS`.
            "Datetime" => {
                let wire = datetime_wire(&f.value.text);
                if wire.is_empty() {
                    None
                } else {
                    map.insert(f.fieldname.clone(), Value::String(wire))
                }
            }
            _ => {
                if f.value.text.is_empty() {
                    None
                } else {
                    map.insert(f.fieldname.clone(), Value::String(f.value.text.clone()))
                }
            }
        };
    }
    Value::Object(map)
}

/// A numeric field's text as a number. The widget keeps the separator the user
/// typed (`.` or the locale's `,`); both are accepted here, so the wire value is
/// the same number either way.
fn number_text(raw: &str) -> Option<f64> {
    raw.trim().replace(',', ".").parse::<f64>().ok()
}

/// A `Currency`/`Percent` text as the canonical decimal string the engine
/// stores. Empty or malformed text is omitted, never coerced to `0` or sent as
/// a float.
fn decimal_text(raw: &str) -> Option<String> {
    let text = raw.trim().replace(',', ".");
    if text.is_empty() {
        return None;
    }
    crate::decimal::canonical(&text)
}

#[allow(clippy::cast_possible_truncation)] // guarded by `fract() == 0.0`
const fn truncate(value: f64) -> i64 {
    value as i64
}

/// Normalize the native `datetime-local` value (`YYYY-MM-DDTHH:MM[:SS]`) to the
/// naive form the engine accepts (`YYYY-MM-DD HH:MM:SS`).
fn datetime_wire(raw: &str) -> String {
    let text = raw.trim();
    if text.is_empty() {
        return String::new();
    }
    let text = text.replace('T', " ");
    let (date, time) = text.split_once(' ').unwrap_or((text.as_str(), ""));
    if time.is_empty() {
        return date.to_owned();
    }
    let time = time.trim_end_matches('Z');
    let time = time.split(['+', '-']).next().unwrap_or_default();
    if time.matches(':').count() >= 2 {
        format!("{date} {time}")
    } else {
        format!("{date} {time}:00")
    }
}

/// Drop virtual fields from a payload about to be written.
///
/// A Virtual `DocField` is computed on read and has no storage: sending the value
/// the form displays would make the engine reject the whole save with
/// `VirtualFieldReadOnly`. The metadata, not the rendered field, is the source
/// of truth, so the strip happens here even if the form still shows the value.
#[must_use]
pub fn strip_virtual_fields(payload: Value, meta: Option<&DynMeta>) -> Value {
    let Some(meta) = meta else {
        return payload;
    };
    let Value::Object(mut map) = payload else {
        return payload;
    };
    for field in meta.fields.iter().filter(|field| field.r#virtual) {
        map.remove(&field.fieldname);
    }
    Value::Object(map)
}

/// Body for a duplicate of the document currently in the form.
///
/// Starts from what the form shows, reusing [`build_payload`] — the same builder
/// the save uses, so a copy cannot contain anything the user could not have
/// written themselves — and then drops the two keys that would tie the copy to
/// its source: `name` identifies a document, and `docstatus` is that document's
/// place in the workflow. `owner`, `creation`, `modified`, `modified_by`, `idx`
/// and `_user_tags` need no explicit strip: none of them is a form field, so
/// [`build_payload`] never emits them.
///
/// Fields declared `no_copy` are omitted entirely: a serial number, a hash or a
/// one-off approval token describes *that* record, and carrying it into a new
/// document is a data-integrity bug, not a convenience.
#[must_use]
pub fn duplicate_payload(fields: &[FieldState]) -> Value {
    let copyable: Vec<FieldState> = fields
        .iter()
        .filter(|field| !field.no_copy)
        .cloned()
        .collect();
    let mut payload = build_payload(&copyable);
    if let Value::Object(map) = &mut payload {
        map.remove("name");
        map.remove("docstatus");
    }
    payload
}

/// A stable fingerprint of what the form holds.
///
/// Used to tell "edited" from "pristine": serialising the same payload the save
/// would send keeps "changed" identical to "would write something different", so
/// a field the user typed into and then cleared is not dirty.
#[must_use]
pub(super) fn fingerprint(fields: &[FieldState]) -> String {
    serde_json::to_string(&build_payload(fields)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::meta::DynField;
    use crate::model::FieldValue;

    fn field(fieldname: &str, fieldtype: &str, value: &str) -> FieldState {
        FieldState {
            fieldname: fieldname.to_owned(),
            label: fieldname.to_owned(),
            fieldtype: fieldtype.to_owned(),
            value: FieldValue::text(value),
            ..FieldState::default()
        }
    }

    fn objects(payload: &Value) -> &Map<String, Value> {
        payload.as_object().expect("the payload is an object")
    }

    /// The copy must not be the document it came from, nor sit in the same
    /// place in its workflow: `name` and `docstatus` are the two keys that would
    /// do either.
    #[test]
    fn duplicate_payload_detaches_identity_and_docstatus() {
        let fields = vec![
            field("name", "Data", "TASK00001"),
            field("status", "Select", "Open"),
            field("priority", "Select", "Low"),
        ];
        let map = objects(&duplicate_payload(&fields)).clone();
        assert!(!map.contains_key("name"), "the copy drags the name along");
        assert!(
            !map.contains_key("docstatus"),
            "the copy drags docstatus along"
        );
        assert_eq!(map.get("status").and_then(Value::as_str), Some("Open"));
        assert_eq!(map.get("priority").and_then(Value::as_str), Some("Low"));
    }

    /// The fields the engine sets by itself are absent because they are not form
    /// fields. Asserted explicitly because "absent by construction" stops being
    /// true when someone adds a field to the meta.
    #[test]
    fn duplicate_payload_carries_no_system_fields() {
        let fields = vec![field("subject", "Data", "Tarea")];
        let map = objects(&duplicate_payload(&fields)).clone();
        for key in [
            "name",
            "docstatus",
            "owner",
            "creation",
            "modified",
            "modified_by",
            "idx",
            "_user_tags",
            "amended_from",
        ] {
            assert!(!map.contains_key(key), "{key} must not travel in the copy");
        }
        assert_eq!(map.get("subject").and_then(Value::as_str), Some("Tarea"));
    }

    /// A `no_copy` field describes the source record (a serial number, a
    /// one-off token); the duplicate must not inherit it.
    #[test]
    fn duplicate_payload_omits_no_copy_fields() {
        let mut serial = field("serial", "Data", "SN-0001");
        serial.no_copy = true;
        let fields = vec![field("subject", "Data", "Tarea"), serial];
        let map = objects(&duplicate_payload(&fields)).clone();
        assert!(!map.contains_key("serial"), "no_copy must not be copied");
        assert_eq!(map.get("subject").and_then(Value::as_str), Some("Tarea"));
    }

    #[test]
    fn fingerprint_is_stable_across_equal_payloads() {
        let original = vec![field("status", "Select", "Open")];
        let baseline = fingerprint(&original);
        let retyped = vec![field("status", "Select", "Open")];
        assert_eq!(fingerprint(&retyped), baseline);
        let changed = vec![field("status", "Select", "Closed")];
        assert_ne!(fingerprint(&changed), baseline);
    }

    /// The untouched series template must not travel in the payload; a value the
    /// user typed is sent as-is.
    #[test]
    fn an_untouched_series_template_is_omitted_from_the_payload() {
        let mut id = field("name", "Data", "TASK-.#####");
        id.is_name = true;
        let mut fields = vec![id];
        assert!(build_payload(&fields).get("name").is_none());

        fields[0].value.text = "TASK-CUSTOM".to_owned();
        assert_eq!(
            build_payload(&fields).get("name").and_then(Value::as_str),
            Some("TASK-CUSTOM")
        );

        // An empty engine-owned id is omitted too.
        fields[0].value.text = String::new();
        assert!(build_payload(&fields).get("name").is_none());
    }

    #[test]
    fn a_json_field_travels_as_json_not_as_text() {
        let payload = build_payload(&[field("meta", "JSON", "{\"a\":1,\"b\":[2]}")]);
        assert_eq!(
            payload
                .get("meta")
                .and_then(|value| value.get("a"))
                .and_then(Value::as_i64),
            Some(1),
            "the object must travel as an object"
        );
        assert!(
            build_payload(&[field("meta", "JSON", "42")])
                .get("meta")
                .is_none()
        );
        assert!(
            build_payload(&[field("meta", "JSON", "{oops}")])
                .get("meta")
                .is_none()
        );
    }

    #[test]
    fn a_datetime_is_normalized_to_the_wire_format() {
        for (raw, wire) in [
            ("2026-12-24T10:30", "2026-12-24 10:30:00"),
            ("2026-12-24T10:30:15", "2026-12-24 10:30:15"),
            ("2026-12-24T10:30:00Z", "2026-12-24 10:30:00"),
            ("2026-12-24T10:30:00+02:00", "2026-12-24 10:30:00"),
            ("2026-12-24", "2026-12-24"),
            ("", ""),
        ] {
            let payload = build_payload(&[field("when", "Datetime", raw)]);
            assert_eq!(
                payload.get("when").and_then(Value::as_str),
                (!wire.is_empty()).then_some(wire),
                "{raw}"
            );
        }
        assert!(
            build_payload(&[field("when", "Datetime", "")])
                .get("when")
                .is_none()
        );
    }

    #[test]
    fn an_int_field_is_sent_as_an_integer() {
        let payload = build_payload(&[field("count", "Int", "7")]);
        let value = payload.get("count").expect("the field is in the payload");
        assert!(value.is_i64(), "expected an integer, got {value}");
        assert_eq!(value.as_i64(), Some(7));

        // An integral float is still an integer on the wire.
        let integral = build_payload(&[field("count", "Int", "7.0")]);
        assert_eq!(integral.get("count").and_then(Value::as_i64), Some(7));

        // A fractional Int is omitted: the field's validation reports it.
        let fraction = build_payload(&[field("count", "Int", "7.5")]);
        assert!(fraction.get("count").is_none());

        let float = build_payload(&[field("ratio", "Float", "2.5")]);
        assert_eq!(float.get("ratio").and_then(Value::as_f64), Some(2.5));
        let comma = build_payload(&[field("ratio", "Float", "2,5")]);
        assert_eq!(comma.get("ratio").and_then(Value::as_f64), Some(2.5));

        let duration = build_payload(&[field("elapsed", "Duration", "3661")]);
        let seconds = duration
            .get("elapsed")
            .expect("the duration is in the payload");
        assert!(
            seconds.is_i64(),
            "expected seconds as an integer, got {seconds}"
        );
        assert_eq!(seconds.as_i64(), Some(3661));
    }

    /// Money is a canonical decimal string on the wire, never a JSON number.
    /// The display scale the user sees (`100.00`) is not stored; the value is
    /// `100`, which is what the server's exact decimal binder expects.
    #[test]
    fn currency_and_percent_travel_as_canonical_decimal_strings() {
        let payload = build_payload(&[
            field("amount", "Currency", "100.00"),
            field("rate", "Percent", "0,10"),
            field("ratio", "Float", "2.5"),
            field("zero", "Currency", "0.00"),
        ]);
        assert_eq!(
            payload.get("amount"),
            Some(&Value::String("100".to_owned()))
        );
        assert_eq!(payload.get("rate"), Some(&Value::String("0.1".to_owned())));
        assert_eq!(payload.get("zero"), Some(&Value::String("0".to_owned())));
        assert_eq!(
            payload.get("ratio").and_then(Value::as_f64),
            Some(2.5),
            "Float stays the approximate JSON number it always was"
        );

        for malformed in ["", "abc", "1.2.3"] {
            let payload = build_payload(&[field("amount", "Currency", malformed)]);
            assert!(
                payload.get("amount").is_none(),
                "{malformed:?} must be omitted, got {payload}"
            );
        }
    }

    #[test]
    fn valueless_widgets_are_skipped_by_the_payload() {
        let fields = vec![
            field("accion", "Button", ""),
            field("galeria", "Attachment Gallery", ""),
            field("foto", "Image", "/api/files/abc#photo.png"),
            field("titulo", "Heading", "Encabezado"),
            field("tablero", "Widget", ""),
            field("nota", "Data", "valor"),
        ];
        let payload = build_payload(&fields);
        let map = objects(&payload);
        assert_eq!(map.len(), 1, "only the Data field carries a value");
        assert!(map.contains_key("nota"));
    }

    #[test]
    fn table_multiselect_serializes_as_a_json_name_array() {
        let ok = field(
            "etiquetas",
            "Table MultiSelect",
            r#"["urgente","revisado"]"#,
        );
        assert_eq!(
            objects(&build_payload(std::slice::from_ref(&ok))).get("etiquetas"),
            Some(&Value::Array(vec![
                Value::String("urgente".to_owned()),
                Value::String("revisado".to_owned()),
            ]))
        );

        let bare = field("etiquetas", "Table MultiSelect", "LEGACY-1");
        assert_eq!(
            objects(&build_payload(std::slice::from_ref(&bare))).get("etiquetas"),
            Some(&Value::Array(vec![Value::String("LEGACY-1".to_owned())]))
        );

        let empty = field("etiquetas", "Table MultiSelect", "");
        assert!(
            build_payload(&[empty]).get("etiquetas").is_none(),
            "an empty multiselect is omitted"
        );
    }

    #[test]
    fn a_child_table_round_trips_including_the_empty_case() {
        let filled = field("lines", "Table", r#"[{"label":"a","amount":2}]"#);
        assert_eq!(
            build_payload(&[filled]).get("lines"),
            Some(&serde_json::json!([{"label": "a", "amount": 2}]))
        );

        // An empty table reaches the engine so "delete every row" is not a
        // no-op.
        let empty = field("lines", "Table", "[]");
        assert_eq!(
            build_payload(&[empty]).get("lines"),
            Some(&serde_json::json!([]))
        );
    }

    #[test]
    fn a_malformed_child_table_is_never_sent_as_empty() {
        let broken = field("lines", "Table", "not-a-list");
        let payload = build_payload(&[broken]);
        assert!(
            payload.get("lines").is_none(),
            "a malformed child table must be omitted, not sent as []: {payload}"
        );
    }

    #[test]
    fn empty_strings_are_omitted_and_checks_always_travel() {
        let payload = build_payload(&[
            field("subject", "Data", ""),
            field("status", "Select", ""),
            FieldState {
                fieldname: "flag".to_owned(),
                fieldtype: "Check".to_owned(),
                value: FieldValue::check(false),
                ..FieldState::default()
            },
        ]);
        let map = objects(&payload);
        assert!(!map.contains_key("subject"));
        assert!(!map.contains_key("status"));
        assert_eq!(map.get("flag"), Some(&Value::Bool(false)));
    }

    #[test]
    fn virtual_fields_are_stripped_from_the_payload() {
        let meta = DynMeta {
            name: "Task".to_owned(),
            fields: vec![DynField {
                fieldname: "computed".to_owned(),
                fieldtype: "Data".to_owned(),
                r#virtual: true,
                ..DynField::default()
            }],
            ..DynMeta::default()
        };
        let payload = serde_json::json!({ "computed": "x", "subject": "y" });
        let stripped = strip_virtual_fields(payload, Some(&meta));
        assert!(stripped.get("computed").is_none());
        assert_eq!(stripped.get("subject").and_then(Value::as_str), Some("y"));

        // Without metadata there is nothing to strip.
        let untouched = serde_json::json!({ "computed": "x" });
        assert_eq!(strip_virtual_fields(untouched.clone(), None), untouched);
    }

    #[test]
    fn parse_name_list_is_the_single_list_policy() {
        assert_eq!(parse_name_list(""), Vec::<String>::new());
        assert_eq!(parse_name_list("  "), Vec::<String>::new());
        assert_eq!(
            parse_name_list(r#"["a","b"]"#),
            vec!["a".to_owned(), "b".to_owned()]
        );
        assert_eq!(parse_name_list("LEGACY"), vec!["LEGACY".to_owned()]);
        // Anything that is not an array of strings degrades to one element.
        assert_eq!(parse_name_list(r#"["a",1]"#), vec![r#"["a",1]"#.to_owned()]);
    }
}
