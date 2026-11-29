//! The style catalogue: the builtin layouts offered as selectable presets.
//!
//! This is metadata, not a renderer. A preset carries the same Typst source
//! `ferris generate templates` writes, and choosing it copies that source into
//! the `Print Format` row; the row stays the only thing the engine renders.

use ferris_core::Value;
use serde_json::json;

use crate::templates;

/// The presets as the wire shape the Desk consumes.
#[must_use]
pub fn catalog() -> Vec<Value> {
    templates::PRESETS
        .iter()
        .map(|preset| {
            json!({
                "id": preset.id,
                "name": preset.name,
                "description": preset.description,
                "engine": "typst",
                "source": preset.source,
            })
            .into()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalog_carries_every_preset_with_its_source() {
        let catalog = catalog();
        assert_eq!(catalog.len(), templates::PRESETS.len());
        for (entry, preset) in catalog.iter().zip(templates::PRESETS) {
            assert_eq!(entry.get("id").and_then(Value::as_str), Some(preset.id));
            assert_eq!(entry.get("name").and_then(Value::as_str), Some(preset.name));
            assert_eq!(
                entry.get("description").and_then(Value::as_str),
                Some(preset.description)
            );
            assert_eq!(
                entry.get("source").and_then(Value::as_str),
                Some(preset.source)
            );
            assert_eq!(entry.get("engine").and_then(Value::as_str), Some("typst"));
        }
    }

    #[test]
    fn the_catalog_names_the_shipped_layouts() {
        let ids: Vec<String> = catalog()
            .iter()
            .filter_map(|entry| entry.get("id").and_then(Value::as_str))
            .map(str::to_string)
            .collect();
        for expected in ["invoice", "standard_letter", "payment_receipt"] {
            assert!(ids.iter().any(|id| id == expected), "{ids:?}");
        }
    }
}
