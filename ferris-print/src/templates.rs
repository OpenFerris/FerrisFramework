//! Built-in Typst layouts shipped with the framework.
//!
//! These are seeds, not a second format registry: a `Print Format` row is the
//! unit the engine renders. `ferris generate templates` writes these files to a
//! project so they can be copied into a row and edited.

/// The generic layout used when a `DocType` has no `Print Format`: a two-column
/// table of the document's fields.
///
/// It reads `_ferris_data` (the wrapper the engine synthesises) instead of
/// top-level variables, so it works for any document shape.
pub const GENERIC_TEMPLATE: &str = r#"#set text(size: 9pt)
#table(
  columns: (auto, 1fr),
  stroke: 0.5pt,
  .._ferris_data.pairs().map(((key, value)) => (
    text(weight: "bold")[#key],
    repr(value),
  )).flatten(),
)
"#;

/// Built-in print templates, as `(file stem, readable name, Typst source)`.
/// Used by `ferris generate templates` and by the benchmark.
pub const BUILTIN_TEMPLATES: &[(&str, &str, &str)] = &[
    ("invoice", "Invoice", include_str!("templates/invoice.typ")),
    (
        "purchase_order",
        "Purchase Order",
        include_str!("templates/purchase_order.typ"),
    ),
    (
        "standard_letter",
        "Standard Letter",
        include_str!("templates/standard_letter.typ"),
    ),
    (
        "delivery_note",
        "Delivery Note",
        include_str!("templates/delivery_note.typ"),
    ),
    (
        "payment_receipt",
        "Payment Receipt",
        include_str!("templates/payment_receipt.typ"),
    ),
    (
        "salary_slip",
        "Salary Slip",
        include_str!("templates/salary_slip.typ"),
    ),
];

/// A selectable style preset: one builtin layout offered verbatim.
///
/// A preset is a *catalogue* entry, not a second format registry: choosing it
/// writes its `source` into the `Print Format` row, and the row stays the only
/// thing the engine renders. That is why `source` is inlined here instead of a
/// separate reference the builder would have to resolve.
#[derive(Debug, Clone, Copy)]
pub struct TemplatePreset {
    /// Stable id the API and the Desk use to select the preset.
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    /// Typst source, copied into the format when the preset is chosen.
    pub source: &'static str,
}

/// The builtin layouts as presets, in catalogue order.
///
/// Derived from [`BUILTIN_TEMPLATES`] so a new shipped layout becomes a preset
/// on the same commit that adds it.
pub const PRESETS: &[TemplatePreset] = &[
    TemplatePreset {
        id: "invoice",
        name: "Invoice",
        description: "Invoice with a customer, line items and a total.",
        source: BUILTIN_TEMPLATES[0].2,
    },
    TemplatePreset {
        id: "purchase_order",
        name: "Purchase Order",
        description: "Purchase order with a supplier, line items and a total.",
        source: BUILTIN_TEMPLATES[1].2,
    },
    TemplatePreset {
        id: "standard_letter",
        name: "Standard Letter",
        description: "Letter with a sender, recipient, subject and body.",
        source: BUILTIN_TEMPLATES[2].2,
    },
    TemplatePreset {
        id: "delivery_note",
        name: "Delivery Note",
        description: "Delivery note with a customer and the delivered items.",
        source: BUILTIN_TEMPLATES[3].2,
    },
    TemplatePreset {
        id: "payment_receipt",
        name: "Payment Receipt",
        description: "Receipt with the payer, the amount and its reference.",
        source: BUILTIN_TEMPLATES[4].2,
    },
    TemplatePreset {
        id: "salary_slip",
        name: "Salary Slip",
        description: "Salary slip with the employee, earnings and net pay.",
        source: BUILTIN_TEMPLATES[5].2,
    },
];

/// The preset with `id`, if the catalogue offers it.
#[must_use]
pub fn preset(id: &str) -> Option<&'static TemplatePreset> {
    let id = id.trim();
    PRESETS.iter().find(|preset| preset.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_builtin_layout_is_a_preset() {
        assert_eq!(PRESETS.len(), BUILTIN_TEMPLATES.len());
        for (index, (stem, _name, source)) in BUILTIN_TEMPLATES.iter().enumerate() {
            let preset = &PRESETS[index];
            assert_eq!(preset.id, *stem);
            assert_eq!(preset.source, *source);
            assert!(!preset.name.is_empty(), "{}", preset.id);
            assert!(!preset.description.is_empty(), "{}", preset.id);
        }
    }

    #[test]
    fn preset_ids_are_unique_and_addressable() {
        let mut ids: Vec<&str> = PRESETS.iter().map(|preset| preset.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), PRESETS.len());
        assert_eq!(preset(" invoice ").map(|p| p.name), Some("Invoice"));
        assert!(preset("missing").is_none());
        assert!(preset("").is_none());
    }
}
