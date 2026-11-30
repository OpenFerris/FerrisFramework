//! The host-side slot policy: only `form.view` reaches the Desk.

use crate::descriptor::{DESK_MOUNTED_SLOT, mounted_ui_extensions};
use crate::ferris::framework::descriptor::UiExtension;

fn extension(slot: &str, component: &str, doctype: Option<&str>) -> UiExtension {
    UiExtension {
        slot: slot.to_string(),
        doctype: doctype.map(str::to_string),
        component: component.to_string(),
        label: None,
        props: Vec::new(),
        requires: None,
    }
}

/// The one supported slot is published untouched; every other `form.*`,
/// `list.*` or `shell.*` declaration is dropped with a warning that names the
/// slot and the component, so a reload cannot promise a mount point the Solid
/// Desk never renders.
#[test]
fn only_form_view_reaches_the_registry() {
    let declared = vec![
        extension(DESK_MOUNTED_SLOT, "nota-vista", Some("Nota")),
        extension("form.toolbar.right", "nota-actions", Some("Nota")),
        extension("list.before_table", "nota-columns", Some("Nota")),
        extension("shell.sidebar.bottom", "nota-panel", None),
        extension("some.future.slot", "nota-extra", None),
    ];

    let (mounted, warnings) = mounted_ui_extensions(&declared);

    assert_eq!(mounted.len(), 1);
    assert_eq!(mounted[0].slot, "form.view");
    assert_eq!(mounted[0].component, "nota-vista");
    assert_eq!(warnings.len(), 4);
    for (slot, warning) in [
        "form.toolbar.right",
        "list.before_table",
        "shell.sidebar.bottom",
        "some.future.slot",
    ]
    .iter()
    .zip(&warnings)
    {
        assert!(warning.contains(slot), "warning misses `{slot}`: {warning}");
        assert!(warning.contains("only `form.view`"), "{warning}");
    }
    assert!(
        warnings[0].contains("component `nota-actions`"),
        "{}",
        warnings[0]
    );
}

/// No declaration means no warning: an app that never used slots stays silent.
#[test]
fn no_declarations_produce_no_warnings() {
    let (mounted, warnings) = mounted_ui_extensions(&[]);
    assert_eq!(mounted, Vec::new());
    assert_eq!(warnings, Vec::<String>::new());
}
