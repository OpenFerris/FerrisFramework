//! Lifecycle transitions (`submit`/`cancel`) through the host batch.
//!
//! P0.2: `data.apply` may create a document and submit it in the same
//! transaction; a failing op rolls both back, and `write-disposition.silent`
//! reaches the transition context so the plugin forwarder is not re-entered.

use super::helpers::{memory_pool, test_host};
use crate::host::{DocOp, WriteDisposition};
use ferris_core::hooks::{DocumentHook, HookContext, HookPoint, HookRegistry};

/// P0.2: one `docstore_apply` batch creates the invoice, its ledger row and
/// submits the invoice in the same transaction. The host maps `create` to the
/// engine's create (a name conflict stays a conflict) and `submit` to the
/// in-transaction transition.
#[tokio::test]
async fn apply_creates_and_submits_in_one_batch() {
    const INVOICE: &str = "B7TxInvoiceProbe";
    const LEDGER: &str = "B7TxLedgerProbe";
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: INVOICE.to_string(),
        is_submittable: true,
        fields: vec![ferris_schema::FieldMeta::data("title")],
        ..Default::default()
    });
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: LEDGER.to_string(),
        fields: vec![ferris_schema::FieldMeta::data("title")],
        ..Default::default()
    });

    let host = test_host(memory_pool().await);
    let stored = host
        .docstore_apply(&[
            // A `create` takes its name from the document body; the transition
            // addresses the same row by `name`.
            DocOp {
                kind: "create".into(),
                doctype: INVOICE.into(),
                name: String::new(),
                data: Some(r#"{"name":"B7-INV-1","title":"invoice"}"#.into()),
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
                reference: None,
            },
            DocOp {
                kind: "create".into(),
                doctype: LEDGER.into(),
                name: String::new(),
                data: Some(r#"{"name":"B7-GL-1","title":"debit"}"#.into()),
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
                reference: None,
            },
            DocOp {
                kind: "submit".into(),
                doctype: INVOICE.into(),
                name: "B7-INV-1".into(),
                data: None,
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
                reference: None,
            },
        ])
        .await
        .expect("create + ledger + submit is one batch");
    assert_eq!(stored.len(), 3);
    assert_eq!(stored[2].docstatus, "submitted");

    let invoice = host
        .docstore_get(INVOICE, "B7-INV-1")
        .await
        .expect("the invoice is committed");
    assert_eq!(invoice.docstatus, "submitted");
    let ledger = host
        .docstore_get(LEDGER, "B7-GL-1")
        .await
        .expect("the ledger row is committed");
    assert!(ledger.data.contains("debit"), "{}", ledger.data);
}

/// P0.2: a failed op rolls the whole batch back, including a `submit` that had
/// already run in the transaction, and the invoice stays a draft.
#[tokio::test]
async fn a_failed_batch_rolls_back_the_create_and_submit() {
    const INVOICE: &str = "B7TxRollbackInvoiceProbe";
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: INVOICE.to_string(),
        is_submittable: true,
        fields: vec![ferris_schema::FieldMeta {
            fieldname: "title".to_string(),
            fieldtype: "Data".to_string(),
            reqd: true,
            ..Default::default()
        }],
        ..Default::default()
    });

    let host = test_host(memory_pool().await);
    host.docstore_apply(&[
        DocOp {
            kind: "create".into(),
            doctype: INVOICE.into(),
            name: String::new(),
            data: Some(r#"{"name":"B7-RB-1","title":"rolled back"}"#.into()),
            expected_version: None,
            disposition: WriteDisposition::EmitEvents,
            reference: None,
        },
        DocOp {
            kind: "submit".into(),
            doctype: INVOICE.into(),
            name: "B7-RB-1".into(),
            data: None,
            expected_version: None,
            disposition: WriteDisposition::EmitEvents,
            reference: None,
        },
        DocOp {
            kind: "create".into(),
            doctype: INVOICE.into(),
            name: String::new(),
            data: Some(r#"{"name":"B7-RB-2","title":""}"#.into()),
            expected_version: None,
            disposition: WriteDisposition::EmitEvents,
            reference: None,
        },
    ])
    .await
    .expect_err("the required-field failure aborts the batch");

    assert!(
        host.docstore_get(INVOICE, "B7-RB-1").await.is_err(),
        "the created and submitted invoice must roll back"
    );
}

/// P0.2: `write-disposition.silent` reaches a transition as
/// `EngineContext::suppress_events`, so the plugin forwarder is not re-entered
/// on its own submit; a loud transition in the same batch is unaffected.
#[tokio::test]
async fn a_silent_submit_marks_the_transition_context() {
    use std::sync::Arc;
    use std::sync::Mutex as StdMutex;

    const DOCTYPE: &str = "B7TxSilentInvoiceProbe";
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: DOCTYPE.to_string(),
        is_submittable: true,
        fields: vec![ferris_schema::FieldMeta::data("title")],
        ..Default::default()
    });

    let seen: Arc<StdMutex<Vec<bool>>> = Arc::new(StdMutex::new(Vec::new()));
    {
        let seen = Arc::clone(&seen);
        HookRegistry::replace_global(
            "b7-p02-silent-submit",
            DOCTYPE.to_string(),
            HookPoint::OnSubmit,
            Box::new(move |ctx: &mut HookContext, _doc: &mut dyn DocumentHook| {
                let seen = Arc::clone(&seen);
                let suppressed = ctx.suppress_events();
                Box::pin(async move {
                    seen.lock().unwrap().push(suppressed);
                    Ok(())
                })
            }),
            0,
            None,
        );
    }

    let host = test_host(memory_pool().await);
    let quiet = host
        .docstore_create(DOCTYPE, r#"{"name":"B7-Q-1","title":"quiet"}"#)
        .await
        .expect("seed quiet draft");
    let loud = host
        .docstore_create(DOCTYPE, r#"{"name":"B7-L-1","title":"loud"}"#)
        .await
        .expect("seed loud draft");

    host.docstore_apply(&[
        DocOp {
            kind: "submit".into(),
            doctype: DOCTYPE.into(),
            name: quiet.name.clone(),
            data: None,
            expected_version: None,
            disposition: WriteDisposition::Silent,
            reference: None,
        },
        DocOp {
            kind: "submit".into(),
            doctype: DOCTYPE.into(),
            name: loud.name.clone(),
            data: None,
            expected_version: None,
            disposition: WriteDisposition::EmitEvents,
            reference: None,
        },
    ])
    .await
    .expect("both transitions commit");

    assert_eq!(
        *seen.lock().unwrap(),
        [true, false],
        "silent suppresses the submit forwarder; emit-events does not"
    );
}

/// P0.2 with automatic names: the batch handle lets a later op address the row
/// whose name was minted inside the transaction, and `$ref` links the ledger
/// row to it — all through the host mapping.
#[tokio::test]
async fn apply_resolves_batch_references_end_to_end() {
    const INVOICE: &str = "B7RefInvoiceProbe";
    const LEDGER: &str = "B7RefLedgerProbe";
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: INVOICE.to_string(),
        is_submittable: true,
        fields: vec![ferris_schema::FieldMeta::data("title")],
        ..Default::default()
    });
    ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
        name: LEDGER.to_string(),
        fields: vec![
            ferris_schema::FieldMeta::data("title"),
            ferris_schema::FieldMeta {
                fieldname: "invoice".to_string(),
                fieldtype: "Link".to_string(),
                options: Some(INVOICE.to_string()),
                ..Default::default()
            },
        ],
        ..Default::default()
    });

    let host = test_host(memory_pool().await);
    let stored = host
        .docstore_apply(&[
            DocOp {
                kind: "create".into(),
                doctype: INVOICE.into(),
                name: String::new(),
                reference: Some("invoice".into()),
                data: Some(r#"{"title":"invoice"}"#.into()),
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
            },
            DocOp {
                kind: "create".into(),
                doctype: LEDGER.into(),
                name: String::new(),
                reference: None,
                data: Some(r#"{"title":"debit","invoice":{"$ref":"invoice"}}"#.into()),
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
            },
            DocOp {
                kind: "submit".into(),
                doctype: INVOICE.into(),
                name: String::new(),
                reference: Some("invoice".into()),
                data: None,
                expected_version: None,
                disposition: WriteDisposition::EmitEvents,
            },
        ])
        .await
        .expect("batch refs resolve through the host mapping");

    let invoice_name = stored[0].name.clone();
    assert_eq!(
        stored[2].docstatus, "submitted",
        "the submit resolved the handle minted by the create"
    );
    let ledger = host
        .docstore_get(LEDGER, &stored[1].name)
        .await
        .expect("the ledger row is committed");
    assert!(
        ledger.data.contains(&invoice_name),
        "the ledger body resolved `$ref` to {invoice_name}: {}",
        ledger.data
    );
}
