use super::*;
use crate::meta::DynField;

fn field(fieldname: &str, fieldtype: &str, value: &str) -> FieldState {
    test_field(fieldname, fieldtype, value)
}

#[test]
fn html_fields_flow_into_the_layout_as_renderable_items() {
    let fields = vec![
        field("seccion", "Section Break", ""),
        field("nota", "HTML", "<b>hola</b>"),
    ];
    let (_, sections) = build_form_layout(&fields);
    assert_eq!(sections.len(), 1);
    assert!(matches!(sections[0].items[0], FormSectionItem::Field(1)));
}

#[test]
fn fields_before_the_first_tab_break_join_that_tab() {
    let mut id = field("name", "Data", "");
    id.is_name = true;
    let fields = vec![
        id,
        field("General", "Tab Break", ""),
        field("Resumen", "Section Break", ""),
        field("subject", "Data", ""),
    ];

    let (tabs, default_tab, sections) = form_layout(&fields);
    assert_eq!(tabs, vec![("General".to_owned(), "General".to_owned())]);
    assert_eq!(default_tab, "General");
    assert!(sections.iter().all(|section| section.tab == "General"));
    assert_eq!(sections.len(), 2, "ID section plus the declared section");
    assert!(matches!(sections[1].items[0], FormSectionItem::Field(3)));
}

#[test]
fn tabs_without_items_are_dropped_and_the_label_falls_back_to_the_fieldname() {
    let fields = vec![
        field("detalles", "Tab Break", ""),
        field("subject", "Data", "hola"),
        field("vacia", "Tab Break", ""),
    ];
    let (tabs, default_tab, _) = form_layout(&fields);
    assert_eq!(tabs, vec![("detalles".to_owned(), "detalles".to_owned())]);
    assert_eq!(default_tab, "detalles");
}

#[test]
fn the_declared_tab_label_wins_over_the_fieldname() {
    let mut tab = field("detalles", "Tab Break", "");
    tab.label = "Detalles".to_owned();
    let fields = vec![tab, field("subject", "Data", "hola")];
    let (tabs, _, _) = form_layout(&fields);
    assert_eq!(tabs, vec![("detalles".to_owned(), "Detalles".to_owned())]);
}

#[test]
fn columns_count_the_breaks_of_the_current_section() {
    let fields = vec![
        field("seccion", "Section Break", ""),
        field("a", "Data", ""),
        field("columna", "Column Break", ""),
        field("b", "Data", ""),
        field("columna2", "Column Break", ""),
        field("c", "Data", ""),
    ];
    let (_, sections) = build_form_layout(&fields);
    assert_eq!(sections.len(), 1);
    assert_eq!(sections[0].cols, 3);
    assert_eq!(sections[0].items.len(), 3);
}

#[test]
fn an_empty_field_list_still_offers_the_general_tab() {
    let (tabs, default_tab, sections) = form_layout(&[]);
    assert!(tabs.is_empty(), "a tab with no fields is dropped");
    assert_eq!(default_tab, "");
    assert!(sections.is_empty());
}

#[test]
fn valueless_widgets_are_skipped_by_validation() {
    let mut button = field("accion", "Button", "");
    button.reqd = true;
    let mut widget = field("tablero", "Widget", "");
    widget.reqd = true;
    let mut gallery = field("galeria", "Attachment Gallery", "");
    gallery.reqd = true;
    let mut heading = field("titulo", "Heading", "Encabezado");
    heading.reqd = true;
    let mut fields = vec![
        button,
        gallery,
        heading,
        widget,
        field("nota", "Data", "valor"),
    ];
    assert!(validate(&mut fields).is_empty());
}

#[test]
fn a_required_field_blocks_and_carries_the_required_key() {
    let mut subject = field("subject", "Data", "  ");
    subject.reqd = true;
    subject.label = "Asunto".to_owned();
    let mut fields = vec![subject];
    let errors = validate(&mut fields);
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].fieldname, "subject");
    assert_eq!(errors[0].key, "components.form.validation.required");
    assert_eq!(
        fields[0].error.as_ref().map(|error| error.key.as_str()),
        Some("components.form.validation.required")
    );
}

#[test]
fn an_invisible_required_field_does_not_block() {
    let mut subject = field("subject", "Data", "");
    subject.reqd = true;
    subject.depends_on = Some("doc.status == 'Open'".to_owned());
    let status = field("status", "Data", "Closed");
    let mut fields = vec![status, subject];
    assert!(validate(&mut fields).is_empty());
    assert!(fields[1].error.is_none());
}

#[test]
fn mandatory_depends_on_adds_the_requirement() {
    let mut amount = field("amount", "Data", "");
    amount.mandatory_depends_on = Some("doc.kind == 'invoice'".to_owned());
    let mut fields = vec![field("kind", "Data", "invoice"), amount];
    let errors = validate(&mut fields);
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].fieldname, "amount");
}

#[test]
fn a_read_only_field_is_not_validated() {
    let mut total = field("total", "Int", "not-a-number");
    total.read_only = true;
    let mut fields = vec![total];
    assert!(validate(&mut fields).is_empty());
}

#[test]
fn read_only_depends_on_also_skips_validation() {
    let mut total = field("total", "Int", "not-a-number");
    total.read_only_depends_on = Some("doc.locked == '1'".to_owned());
    let mut fields = vec![field("locked", "Data", "1"), total];
    assert!(validate(&mut fields).is_empty());
}

#[test]
fn a_check_never_blocks_a_save() {
    let mut flag = field("flag", "Check", "");
    flag.reqd = true;
    let mut fields = vec![flag];
    assert!(validate(&mut fields).is_empty());
}

#[test]
fn numbers_accept_a_comma_and_honour_bounds_and_integrality() {
    let mut amount = field("amount", "Float", "1,5");
    amount.min_value = Some("1".to_owned());
    amount.max_value = Some("2".to_owned());
    let mut fields = vec![amount];
    assert!(validate(&mut fields).is_empty());

    let mut below = field("amount", "Float", "0.5");
    below.min_value = Some("1".to_owned());
    let errors = validate(&mut [below]);
    assert_eq!(errors[0].key, "components.form.validation.min");
    assert_eq!(errors[0].args, vec![("min".to_owned(), "1".to_owned())]);

    let mut above = field("amount", "Float", "3");
    above.max_value = Some("2".to_owned());
    let errors = validate(&mut [above]);
    assert_eq!(errors[0].key, "components.form.validation.max");
    assert_eq!(errors[0].args, vec![("max".to_owned(), "2".to_owned())]);

    let errors = validate(&mut [field("count", "Int", "2.5")]);
    assert_eq!(errors[0].key, "components.form.validation.integer");

    let errors = validate(&mut [field("count", "Int", "seven")]);
    assert_eq!(errors[0].key, "components.form.validation.number");
}

#[test]
fn durations_are_non_negative_integer_seconds() {
    assert_eq!(
        validate(&mut [field("elapsed", "Duration", "3661")]),
        vec![]
    );

    let errors = validate(&mut [field("elapsed", "Duration", "-1")]);
    assert_eq!(errors[0].key, "components.form.validation.min");
    assert_eq!(errors[0].args, vec![("min".to_owned(), "0".to_owned())]);

    let errors = validate(&mut [field("elapsed", "Duration", "1.5")]);
    assert_eq!(errors[0].key, "components.form.validation.integer");

    let errors = validate(&mut [field("elapsed", "Duration", "soon")]);
    assert_eq!(errors[0].key, "components.form.validation.number");
}

#[test]
fn email_and_phone_have_their_own_keys() {
    let errors = validate(&mut [field("email", "Email", "nope")]);
    assert_eq!(errors[0].key, "components.form.validation.email");
    assert!(validate(&mut [field("email", "Email", "a@b.c")]).is_empty());

    let errors = validate(&mut [field("phone", "Phone", "123 456")]);
    assert_eq!(errors[0].key, "components.form.validation.phone");
    assert!(validate(&mut [field("phone", "Phone", "+34 600 123 456")]).is_empty());
}

#[test]
fn a_json_field_round_trips_as_json_and_rejects_invalid_text() {
    assert!(validate(&mut [field("meta", "JSON", "[1,2]")]).is_empty());
    let errors = validate(&mut [field("meta", "JSON", "{oops}")]);
    assert_eq!(errors[0].key, "components.form.validation.json");

    // A scalar is valid JSON but not a value the field accepts.
    let errors = validate(&mut [field("meta", "JSON", "42")]);
    assert_eq!(errors[0].key, "components.form.validation.json");
}

#[test]
fn table_multiselect_rejects_a_malformed_array_but_takes_a_bare_name() {
    let mut bad = field("etiquetas", "Table MultiSelect", r#"["a",1]"#);
    let errors = validate(std::slice::from_mut(&mut bad));
    assert_eq!(errors[0].key, "components.form.validation.table");
    assert!(bad.error.is_some());

    assert!(validate(&mut [field("etiquetas", "Table MultiSelect", "LEGACY-1")]).is_empty());
    assert!(
        validate(&mut [field(
            "etiquetas",
            "Table MultiSelect",
            r#"["urgente","revisado"]"#
        )])
        .is_empty()
    );
}

#[test]
fn a_required_child_table_needs_a_row() {
    let mut rows = field("lines", "Table", "[]");
    rows.reqd = true;
    let errors = validate(&mut [rows]);
    assert_eq!(errors[0].key, "components.form.validation.table_rows");

    let mut filled = field("lines", "Table", r#"[{"label":"a"}]"#);
    filled.reqd = true;
    assert!(validate(&mut [filled]).is_empty());

    // A malformed stored value has no rows either, so it blocks too.
    let mut broken = field("lines", "Table", "not-a-list");
    broken.reqd = true;
    assert_eq!(
        validate(&mut [broken])[0].key,
        "components.form.validation.table_rows"
    );
}

#[test]
fn validating_one_field_leaves_the_others_alone() {
    let mut fields = vec![
        field("subject", "Data", "hola"),
        field("count", "Int", "2.5"),
    ];
    fields[0].error = Some(FieldError::new("subject", "stale"));
    let error = validate_field(&mut fields, "count");
    assert_eq!(
        error.as_ref().map(|error| error.key.as_str()),
        Some("components.form.validation.integer")
    );
    assert!(fields[0].error.is_some(), "the other error is untouched");
    assert!(validate_field(&mut fields, "missing").is_none());
}

#[test]
fn validate_clears_the_previous_errors_first() {
    let mut fields = vec![field("subject", "Data", "")];
    fields[0].error = Some(FieldError::new("subject", "stale"));
    let errors = validate(&mut fields);
    assert!(errors.is_empty());
    assert!(fields[0].error.is_none());
}

fn meta_with(fields: Vec<DynField>) -> DynMeta {
    DynMeta {
        name: "Task".to_owned(),
        fields,
        ..DynMeta::default()
    }
}

fn find<'a>(fields: &'a [FieldState], fieldname: &str) -> &'a FieldState {
    fields
        .iter()
        .find(|field| field.fieldname == fieldname)
        .expect("the field is in the form")
}

#[test]
fn a_new_form_leads_with_an_id_prefilled_from_the_series() {
    let meta = DynMeta {
        name: "Task".to_owned(),
        naming_series: "TASK-.#####".to_owned(),
        ..DynMeta::default()
    };
    let fields = build_fields(&meta, &Value::Null, true);
    let id = &fields[0];
    assert!(id.is_name, "the first field is the ID");
    assert_eq!(id.fieldname, "name");
    assert_eq!(id.value.text, "TASK-.#####");
    assert!(!id.read_only, "a series may be overwritten by hand");
    assert_eq!(
        id.description_key.as_ref().map(|key| key.key.as_str()),
        Some("components.form.naming.series_hint")
    );
    assert!(id.placeholder.is_none() && id.description.is_none());

    // A stored document already has its name; the form must not invent one.
    let loaded = build_fields(&meta, &Value::Null, false);
    assert!(!loaded.iter().any(|field| field.is_name));
}

#[test]
fn prompt_naming_makes_the_id_required_and_engine_owned_naming_locks_it() {
    let prompt = DynMeta {
        name: "Case".to_owned(),
        naming_type: Some(NamingType::Prompt),
        ..DynMeta::default()
    };
    let mut fields = build_fields(&prompt, &Value::Null, true);
    assert!(fields[0].reqd);
    assert!(!fields[0].read_only);
    assert!(!validate(&mut fields).is_empty(), "an empty id must fail");
    fields[0].value.text = "CASE-1".to_owned();
    assert!(validate(&mut fields).is_empty());

    for naming in [NamingType::Uuid, NamingType::AutoIncrement] {
        let meta = DynMeta {
            name: "Blob".to_owned(),
            naming_type: Some(naming),
            ..DynMeta::default()
        };
        let fields = build_fields(&meta, &Value::Null, true);
        assert!(fields[0].read_only, "{naming:?} is read-only");
        assert_eq!(
            fields[0]
                .placeholder_key
                .as_ref()
                .map(|key| key.key.as_str()),
            Some("components.form.naming.auto_placeholder")
        );
    }
}

#[test]
fn field_naming_paints_the_source_field_instead_of_a_second_id() {
    let meta = DynMeta {
        name: "Item".to_owned(),
        naming_type: Some(NamingType::Field),
        naming_field: Some("code".to_owned()),
        fields: vec![DynField {
            fieldname: "code".to_owned(),
            label: Some("Code".to_owned()),
            fieldtype: "Data".to_owned(),
            ..DynField::default()
        }],
        ..DynMeta::default()
    };
    let fields = build_fields(&meta, &Value::Null, true);
    assert_eq!(
        fields.len(),
        1,
        "the source field is the identifier; no synthetic ID is added"
    );
    assert_eq!(fields[0].fieldname, "code");
    assert!(!fields[0].is_name);
}

#[test]
fn a_stored_field_naming_key_is_read_only_but_a_legacy_one_is_not() {
    let meta = DynMeta {
        name: "Client".to_owned(),
        naming_type: Some(NamingType::Field),
        naming_field: Some("code".to_owned()),
        fields: vec![DynField {
            fieldname: "code".to_owned(),
            label: Some("Code".to_owned()),
            fieldtype: "Data".to_owned(),
            ..DynField::default()
        }],
        ..DynMeta::default()
    };

    let stored = serde_json::json!({ "name": "C-001", "code": "C-001" });
    let fields = build_fields(&meta, &stored, false);
    assert!(
        fields[0].read_only,
        "the field already is the key and must not invite a divergent edit"
    );

    let legacy = serde_json::json!({ "name": "uuid-key", "code": "C-001" });
    let fields = build_fields(&meta, &legacy, false);
    assert!(
        !fields[0].read_only,
        "a legacy row's key is not the field; the code is still ordinary data"
    );
}

#[test]
fn fetch_from_is_carried_into_the_field_model() {
    let meta = meta_with(vec![
        DynField {
            fieldname: "customer".to_owned(),
            fieldtype: "Link".to_owned(),
            options: Some("Customer".to_owned()),
            ..DynField::default()
        },
        DynField {
            fieldname: "customer_name".to_owned(),
            fieldtype: "Data".to_owned(),
            fetch_from: Some("customer.customer_name".to_owned()),
            fetch_if_empty: true,
            ..DynField::default()
        },
    ]);
    let fields = build_fields(&meta, &Value::Null, false);
    let fetched = find(&fields, "customer_name");
    assert_eq!(
        fetched.fetch_from.as_deref(),
        Some("customer.customer_name")
    );
    assert!(fetched.fetch_if_empty);
}

#[test]
fn legacy_fieldtype_aliases_are_canonicalized_on_the_way_in() {
    for (legacy, canonical) in [
        ("SmallText", "Small Text"),
        ("LongText", "Long Text"),
        ("TextEditor", "Text Editor"),
        ("MarkdownEditor", "Markdown Editor"),
        ("DynamicLink", "Dynamic Link"),
        ("AttachImage", "Attach Image"),
    ] {
        let meta = meta_with(vec![test_meta_field("notes", legacy)]);
        let fields = build_fields(&meta, &Value::Null, false);
        assert_eq!(fields[0].fieldtype, canonical, "{legacy}");
    }
}

#[test]
fn a_check_starts_checked_from_its_default_and_a_stored_value_wins() {
    let meta = meta_with(vec![DynField {
        fieldname: "active".to_owned(),
        fieldtype: "Check".to_owned(),
        default: Some("1".to_owned()),
        ..DynField::default()
    }]);

    let fresh = build_fields(&meta, &Value::Null, true);
    assert!(find(&fresh, "active").value.checked);

    let existing = build_fields(&meta, &Value::Null, false);
    assert!(
        !find(&existing, "active").value.checked,
        "an existing document does not paint the default"
    );

    let stored = build_fields(&meta, &serde_json::json!({ "active": false }), false);
    assert!(!find(&stored, "active").value.checked);

    let numeric = build_fields(&meta, &serde_json::json!({ "active": 1 }), false);
    assert!(find(&numeric, "active").value.checked);
}

#[test]
fn stored_values_render_in_their_widget_shape() {
    let meta = meta_with(vec![
        DynField {
            fieldname: "meta".to_owned(),
            fieldtype: "JSON".to_owned(),
            ..DynField::default()
        },
        DynField {
            fieldname: "amount".to_owned(),
            fieldtype: "Currency".to_owned(),
            precision: Some(2),
            ..DynField::default()
        },
        DynField {
            fieldname: "count".to_owned(),
            fieldtype: "Int".to_owned(),
            ..DynField::default()
        },
        DynField {
            fieldname: "elapsed".to_owned(),
            fieldtype: "Duration".to_owned(),
            ..DynField::default()
        },
    ]);
    let doc =
        serde_json::json!({ "meta": { "a": 1 }, "amount": 10, "count": 12.0, "elapsed": 3661 });
    let fields = build_fields(&meta, &doc, false);

    let text = &find(&fields, "meta").value.text;
    assert!(
        serde_json::from_str::<Value>(text).is_ok(),
        "the editor must reopen with parseable JSON, got {text:?}"
    );
    assert_eq!(find(&fields, "amount").value.text, "10.00");
    assert_eq!(find(&fields, "count").value.text, "12");
    assert_eq!(
        find(&fields, "elapsed").value.text,
        "3661",
        "Duration keeps canonical seconds for the control to format"
    );
}

/// A decimal is shown at its declared scale, from the canonical string the
/// server sent or from a legacy JSON number, without passing through `f64`.
#[test]
fn currency_and_percent_render_at_the_declared_scale() {
    let meta = meta_with(vec![
        DynField {
            fieldname: "amount".to_owned(),
            fieldtype: "Currency".to_owned(),
            precision: Some(2),
            ..DynField::default()
        },
        DynField {
            fieldname: "rate".to_owned(),
            fieldtype: "Percent".to_owned(),
            precision: Some(2),
            ..DynField::default()
        },
        DynField {
            fieldname: "legacy".to_owned(),
            fieldtype: "Currency".to_owned(),
            precision: Some(2),
            ..DynField::default()
        },
        DynField {
            fieldname: "broken".to_owned(),
            fieldtype: "Currency".to_owned(),
            precision: Some(2),
            ..DynField::default()
        },
    ]);
    let doc = serde_json::json!({
        "amount": "100.00",
        "rate": "0.10",
        "legacy": 100,
        "broken": "not-a-decimal",
    });
    let fields = build_fields(&meta, &doc, false);
    assert_eq!(find(&fields, "amount").value.text, "100.00");
    assert_eq!(find(&fields, "rate").value.text, "0.10");
    assert_eq!(
        find(&fields, "legacy").value.text,
        "100.00",
        "a legacy JSON number is read lexically, not through f64"
    );
    assert_eq!(
        find(&fields, "broken").value.text,
        "not-a-decimal",
        "malformed text is shown so the user can fix it"
    );
}

/// Bounds on money are exact: the comparison does not route through `f64`.
#[test]
fn decimal_bounds_are_compared_exactly() {
    let mut amount = field("amount", "Currency", "10000000000000000000.01");
    amount.min_value = Some("10000000000000000000.02".to_owned());
    let errors = validate(&mut [amount]);
    assert_eq!(errors[0].key, "components.form.validation.min");
    assert_eq!(
        errors[0].args,
        vec![("min".to_owned(), "10000000000000000000.02".to_owned())]
    );

    let mut amount = field("amount", "Currency", "0.10");
    amount.min_value = Some("0.1".to_owned());
    amount.max_value = Some("0.10".to_owned());
    assert!(validate(&mut [amount]).is_empty());
}

#[test]
fn an_image_field_is_read_only() {
    let meta = meta_with(vec![DynField {
        fieldname: "photo".to_owned(),
        fieldtype: "Image".to_owned(),
        options: Some("attachment".to_owned()),
        ..DynField::default()
    }]);
    let fields = build_fields(&meta, &Value::Null, false);
    assert!(
        find(&fields, "photo").read_only,
        "Image displays the field `options` names; it never edits its own value"
    );
}

#[test]
fn scalar_and_default_values_fall_back_to_text() {
    let meta = meta_with(vec![
        DynField {
            fieldname: "flag".to_owned(),
            fieldtype: "Data".to_owned(),
            ..DynField::default()
        },
        DynField {
            fieldname: "count".to_owned(),
            fieldtype: "Data".to_owned(),
            ..DynField::default()
        },
        DynField {
            fieldname: "status".to_owned(),
            fieldtype: "Select".to_owned(),
            default: Some("Open".to_owned()),
            ..DynField::default()
        },
    ]);
    let doc = serde_json::json!({ "flag": true, "count": 3 });
    let fields = build_fields(&meta, &doc, true);
    assert_eq!(find(&fields, "flag").value.text, "true");
    assert_eq!(find(&fields, "count").value.text, "3");
    assert_eq!(find(&fields, "status").value.text, "Open");
}

#[test]
fn a_submitted_document_locks_every_field_but_allow_on_submit() {
    let meta = meta_with(vec![
        DynField {
            fieldname: "locked".to_owned(),
            fieldtype: "Data".to_owned(),
            ..DynField::default()
        },
        DynField {
            fieldname: "remark".to_owned(),
            fieldtype: "Data".to_owned(),
            allow_on_submit: true,
            ..DynField::default()
        },
        DynField {
            fieldname: "computed".to_owned(),
            fieldtype: "Data".to_owned(),
            r#virtual: true,
            ..DynField::default()
        },
    ]);

    let submitted = build_fields(&meta, &serde_json::json!({ "docstatus": 1 }), false);
    assert!(find(&submitted, "locked").read_only);
    assert!(!find(&submitted, "remark").read_only);
    assert!(find(&submitted, "computed").read_only);

    let cancelled = build_fields(&meta, &serde_json::json!({ "docstatus": 2 }), false);
    assert!(find(&cancelled, "remark").read_only);

    let draft = build_fields(&meta, &serde_json::json!({ "docstatus": 0 }), false);
    assert!(!find(&draft, "locked").read_only);
}

#[test]
fn a_child_table_is_stored_as_the_json_array_the_editor_parses() {
    let meta = meta_with(vec![DynField {
        fieldname: "lines".to_owned(),
        fieldtype: "Table".to_owned(),
        options: Some("Line".to_owned()),
        ..DynField::default()
    }]);

    let loaded = build_fields(
        &meta,
        &serde_json::json!({ "lines": [{ "label": "a" }] }),
        false,
    );
    assert_eq!(find(&loaded, "lines").value.text, r#"[{"label":"a"}]"#);

    let empty = build_fields(&meta, &serde_json::json!({}), false);
    assert_eq!(find(&empty, "lines").value.text, "[]");

    // A value that is not an array is preserved verbatim: turning it into
    // `[]` would erase the document's rows on the next save.
    let broken = build_fields(&meta, &serde_json::json!({ "lines": "not-a-list" }), false);
    assert_eq!(find(&broken, "lines").value.text, "not-a-list");
}

#[test]
fn hidden_fields_are_not_part_of_the_form() {
    let meta = meta_with(vec![
        DynField {
            fieldname: "visible".to_owned(),
            fieldtype: "Data".to_owned(),
            ..DynField::default()
        },
        DynField {
            fieldname: "secret".to_owned(),
            fieldtype: "Data".to_owned(),
            hidden: true,
            ..DynField::default()
        },
    ]);
    let fields = build_fields(&meta, &Value::Null, false);
    assert_eq!(fields.len(), 1);
    assert_eq!(fields[0].fieldname, "visible");
}

#[test]
fn a_collapsible_section_reports_the_state_the_expression_decides() {
    let mut section = field("detalles", "Section Break", "");
    section.collapsible = true;
    section.collapsible_depends_on = Some("doc.status == 'Closed'".to_owned());

    let mut open = field("status", "Data", "Open");
    let (_, sections) = build_form_layout(&[section.clone(), open.clone()]);
    assert!(sections[0].collapsible);
    assert!(
        !sections[0].collapsed,
        "Open does not satisfy the expression"
    );

    open.value = FieldValue::text("Closed");
    let (_, sections) = build_form_layout(&[section, open]);
    assert!(sections[0].collapsed, "the expression is true with Closed");
}
