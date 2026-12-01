//! The one UI extension: `form.view`.

use crate::descriptor::{DESK_MOUNTED_SLOT, form_view_spec};
use crate::ferris::framework::descriptor_ui::FormView;

fn form_view(component: &str, doctype: Option<&str>) -> FormView {
    FormView {
        doctype: doctype.map(str::to_string),
        component: component.to_string(),
        label: None,
        props: Vec::new(),
        requires: None,
    }
}

/// The declaration is published under the one slot the Solid Desk mounts.
#[test]
fn a_form_view_reaches_the_registry_under_form_view() {
    let declared = form_view("nota-vista", Some("Nota"));
    let spec = form_view_spec(&declared);
    assert_eq!(spec.slot, DESK_MOUNTED_SLOT);
    assert_eq!(spec.slot, "form.view");
    assert_eq!(spec.component, "nota-vista");
    assert_eq!(spec.doctype.as_deref(), Some("Nota"));
}
