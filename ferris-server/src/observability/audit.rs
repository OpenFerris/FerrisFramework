//! Append-only document-write audit.
//!
//! Every committed insert/update/submit/cancel/trash leaves one `Audit Event`
//! row. The writer is a **global host hook**, not a caller: it reads the acting
//! user from the ambient task scope (or the engine's hook context), the app from
//! the plugin dispatch's task-local and the correlation id from the request/job
//! scope. A request body cannot choose any of them, so the trail cannot be
//! forged by a caller.
//!
//! The hook is registered under `ALL_DOCTYPES`, so a `DocType` an app
//! registers after boot is covered without re-installing anything. It runs
//! first among the after-hooks: the write has committed, so a later observer
//! that fails must not erase the evidence.
//!
//! `write-disposition.silent` still produces a row: the disposition suppresses
//! the plugin's own `doctype-event` forwarder, never the host's audit observer.
//! The audit `DocType` itself is skipped, which is what keeps the observer from
//! recursing on its own insert.

use ferris_core::audit::AuditEvent;
use ferris_core::hooks::{DocStatus, DocumentHook, HookContext, HookPoint, HookRegistry};
use ferris_db::Db;

/// The append-only table the observer writes.
pub const AUDIT_DOCTYPE: &str = "Audit Event";

/// Owner tag: re-installing replaces the previous observer instead of stacking.
const AUDIT_TAG: &str = "ferris.document-audit";

/// Record before the other after-hooks: the write has already committed, so a
/// later observer that fails must not erase the evidence. (`priority` sorts
/// descending.)
const AUDIT_PRIORITY: i32 = i32::MAX;

/// The points observed and the action each one records.
///
/// `OnUpdate` is emitted by an insert (after `AfterInsert`) and by a submit
/// (after `OnSubmit`) as well; [`skip`] skips those two so one operation leaves
/// one row. `OnTrash` is the first post-delete point, the same one `Server
/// Script` uses for "After Delete".
const POINTS: [(HookPoint, &str); 5] = [
    (HookPoint::AfterInsert, "insert"),
    (HookPoint::OnUpdate, "update"),
    (HookPoint::OnSubmit, "submit"),
    (HookPoint::OnCancel, "cancel"),
    (HookPoint::OnTrash, "trash"),
];

/// Install (or replace) the process-wide document audit observer for `pool`.
///
/// Idempotent: the tag is stable, so every boot and every hot reload replaces
/// the same registrations. The pool is captured because the writer belongs to
/// this install, not to a caller.
pub fn install(pool: &Db) {
    for (point, action) in POINTS {
        let pool = pool.clone();
        let action = action.to_string();
        HookRegistry::replace_global_all(
            AUDIT_TAG,
            point,
            Box::new(move |ctx: &mut HookContext, doc: &mut dyn DocumentHook| {
                if skip(ctx, doc, point) {
                    return Box::pin(async { Ok(()) });
                }
                let event = document_write_event(ctx, doc, &action);
                let request_id = crate::request_context::current_request_id();
                let job_id = ferris_document::current_job();
                let pool = pool.clone();
                Box::pin(async move {
                    // The write already committed; a failed audit insert is a
                    // dropped trail line, never a failed business operation.
                    if let Err(error) = record_document_write(
                        &pool,
                        &event,
                        request_id.as_deref(),
                        job_id.as_deref(),
                    )
                    .await
                    {
                        tracing::warn!(%error, "document audit write failed");
                    }
                    Ok(())
                })
            }),
            AUDIT_PRIORITY,
            None,
        );
    }
}

/// Whether this point/document must not produce a row.
fn skip(ctx: &HookContext, doc: &dyn DocumentHook, point: HookPoint) -> bool {
    // The observer must never recurse on its own table (or any audit table).
    if crate::observability::AUDIT_DOCTYPES.contains(&doc.doctype()) {
        return true;
    }
    // An insert emits AfterInsert then OnUpdate (marked in the context); a
    // submit emits OnSubmit then OnUpdate. `OnUpdate` means a plain update
    // here, not a duplicate row.
    let follows_insert = matches!(
        ctx.metadata.get(ferris_core::hooks::JUST_INSERTED_KEY),
        Some(ferris_core::Value::Bool(true))
    );
    point == HookPoint::OnUpdate && (follows_insert || doc.docstatus() != DocStatus::Draft)
}

/// Build the structured event from the in-flight document and the ambient
/// scopes.
fn document_write_event(ctx: &HookContext, doc: &dyn DocumentHook, action: &str) -> AuditEvent {
    let actor = ferris_document::current_user()
        .map(|user| user.id)
        .or_else(|| {
            let id = ctx.user.trim();
            (!id.is_empty()).then(|| id.to_string())
        })
        .unwrap_or_else(|| "anonymous".to_string());
    AuditEvent::DocumentWrite {
        actor,
        app: ferris_document::current_app().unwrap_or_default(),
        doctype: doc.doctype().to_string(),
        name: doc.name().to_string(),
        action: action.to_string(),
    }
}

/// Write one `Audit Event` row. The host writes it as the system identity, so
/// the caller cannot alter the stored trail through `modified_by`/`owner`.
///
/// # Errors
///
/// The engine could not create the row (schema/table failure).
pub async fn record_document_write(
    pool: &Db,
    event: &AuditEvent,
    request_id: Option<&str>,
    job_id: Option<&str>,
) -> ferris_core::Result<()> {
    let AuditEvent::DocumentWrite {
        actor,
        app,
        doctype,
        name,
        action,
    } = event
    else {
        tracing::warn!(event = %event, "non-document event passed to the document audit");
        return Ok(());
    };
    let data = serde_json::json!({
        "actor": actor,
        "app": app,
        "doctype": doctype,
        "document_name": name,
        "action": action,
        "request_id": request_id.unwrap_or_default(),
        "job_id": job_id.unwrap_or_default(),
    });
    super::write_doc(pool, AUDIT_DOCTYPE, data).await?;
    Ok(())
}
