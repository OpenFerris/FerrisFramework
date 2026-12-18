//! Process-app `DocType` lifecycle hooks.
//!
//! An app that runs in its own process cannot re-enter the in-process plugin
//! store, so its `DocType` writes must be forwarded to the worker instead. This
//! module installs one global hook per `(DocType, lifecycle point)` that calls
//! `apps.get(app).caller.doctype_event(...)`, mirroring
//! `ferris-wasm/src/store/hooks.rs::register_event_hook` but targeting the
//! process boundary.
//!
//! Installed by the router build path (see `router/build.rs`) for every
//! process-only app. The stable tag makes a second call replace the previous
//! entries instead of stacking them.

#![cfg(feature = "wasm")]

use std::sync::Arc;

use ferris_core::Value;
use ferris_core::hooks::{HookFn, HookPoint, HookRegistry};
use ferris_wasm::PluginStore;
use ferris_wasm::UserContext as WasmUserContext;

use crate::router::process_app::ProcessApps;

/// Owner tag for the process-forwarding hooks.
const TAG: &str = "ferris-process-apps";

/// Lifecycle points forwarded to the process worker, with the kebab-case event
/// names the WIT world documents. Mirrors `ferris-wasm`'s `EVENT_POINTS`.
const EVENT_POINTS: [(HookPoint, &str); 20] = [
    (HookPoint::BeforeNaming, "before-naming"),
    (HookPoint::BeforeValidate, "before-validate"),
    (HookPoint::Validate, "validate"),
    (HookPoint::BeforeInsert, "before-insert"),
    (HookPoint::AfterInsert, "created"),
    (HookPoint::BeforeSave, "before-save"),
    (HookPoint::AfterSave, "after-save"),
    (HookPoint::OnUpdate, "on-update"),
    (HookPoint::BeforeSubmit, "before-submit"),
    (HookPoint::OnSubmit, "submitted"),
    (HookPoint::BeforeCancel, "before-cancel"),
    (HookPoint::OnCancel, "cancelled"),
    (
        HookPoint::BeforeUpdateAfterSubmit,
        "before-update-after-submit",
    ),
    (HookPoint::OnUpdateAfterSubmit, "on-update-after-submit"),
    (HookPoint::OnChange, "on-change"),
    (HookPoint::BeforeDelete, "before-delete"),
    (HookPoint::OnTrash, "trashed"),
    (HookPoint::AfterDelete, "after-delete"),
    (HookPoint::BeforeRename, "before-rename"),
    (HookPoint::AfterRename, "after-rename"),
];

/// Map a cross-process guest rejection back to the engine's typed error.
///
/// The worker protocol carries the rejection as text (the `WasmError` kind
/// stays in the worker), so the stable `PluginErrorKind` prefixes emitted by
/// `ferris-wasm` are the contract here. Without this, a process app's
/// `ValidationFailed` reached the caller as a generic `500` instead of the
/// `422` the same rejection gets from an in-process app.
fn map_guest_error(err: &anyhow::Error) -> ferris_core::Error {
    use ferris_core::{AuthzError, DocumentError, JobError, ValidationError};
    let message = err.to_string();
    if message.contains("ValidationFailed:") {
        return ferris_core::Error::Validation(ValidationError::Constraint(message));
    }
    if message.contains("PermissionDenied:") {
        return ferris_core::Error::Authz(AuthzError::PermissionDenied {
            action: "doctype-event".to_string(),
            resource: message,
        });
    }
    if message.contains("Conflict:") {
        return ferris_core::Error::Document(DocumentError::AlreadyExists {
            doctype: "plugin".to_string(),
            name: message,
        });
    }
    if message.contains("NotFound:") {
        return ferris_core::Error::Document(DocumentError::NotFound {
            doctype: "plugin".to_string(),
            name: message,
        });
    }
    ferris_core::Error::Job(JobError::Failed(message))
}

const fn aborts_on_error(point: HookPoint) -> bool {
    matches!(
        point,
        HookPoint::BeforeNaming
            | HookPoint::BeforeValidate
            | HookPoint::Validate
            | HookPoint::BeforeInsert
            | HookPoint::BeforeSave
            | HookPoint::BeforeSubmit
            | HookPoint::BeforeCancel
            | HookPoint::BeforeUpdateAfterSubmit
            | HookPoint::BeforeDelete
            | HookPoint::BeforeRename
    )
}

/// Install (or replace) the lifecycle hooks that forward every `DocType` owned
/// by a process-only app to its worker.
///
/// For each process app the `DocType` rows it registered (tracked by module name in
/// `ferris-schema`) are enumerated; non-process apps are skipped. A second call
/// replaces the tagged entries instead of stacking them.
pub fn install_process_hooks(plugins: &Arc<PluginStore>, apps: &Arc<ProcessApps>) {
    for app in apps.apps() {
        if !plugins.is_process_only(&app.name) {
            continue;
        }
        let Some(process) = apps.get(&app.name) else {
            continue;
        };
        let _ = process; // keep the lookup explicit; the hook resolves it again at fire time
        // `list_doctypes_by_module` is not re-exported; filter the full list
        // by the DocType's module (app-owned DocTypes carry the app name).
        let doctypes: Vec<String> = ferris_schema::list_doctypes()
            .into_iter()
            .filter(|name| {
                ferris_schema::get_doctype(name).is_some_and(|meta| meta.module == app.name)
            })
            .collect();
        for doctype in doctypes {
            for (point, event) in EVENT_POINTS {
                let apps = Arc::clone(apps);
                let app_name = app.name.clone();
                let doctype_for_hook = doctype.clone();
                let event_name = (*event).to_string();
                let pre = aborts_on_error(point);
                let hook: HookFn = Box::new(move |ctx, doc| {
                    if ctx.suppress_events() {
                        return Box::pin(async { Ok(()) });
                    }
                    let fields: std::collections::HashMap<String, Value> = doc.get_fields().clone();
                    let name = doc.name().to_string();
                    let doctype = doc.doctype().to_string();
                    let request_id = ctx.request_id.clone();
                    let _ = request_id;
                    let canonical: serde_json::Value =
                        serde_json::to_value(Value::Object(fields)).unwrap_or_default();
                    let data =
                        serde_json::to_string(&canonical).unwrap_or_else(|_| "{}".to_string());
                    let user_ctx = ferris_document::current_user().map(|u| WasmUserContext {
                        name: u.id,
                        email: u.email,
                        roles: u.roles,
                    });
                    let apps = apps.clone();
                    let app_name = app_name.clone();
                    let event_name = event_name.clone();
                    Box::pin(async move {
                        let Some(process) = apps.get(&app_name) else {
                            return Ok(());
                        };
                        if process.caller.is_busy() {
                            // The worker is blocked inside a host call it made
                            // (typically `data.write`). Forwarding its own
                            // DocType event would queue behind that call and
                            // deadlock both sides. An in-process app would
                            // answer `plugin-busy`; process apps skip the
                            // reentrant event and keep the write.
                            tracing::warn!(
                                app = %app_name,
                                doctype = %doctype,
                                event = %event_name,
                                "skipping a DocType event: the app is executing a host call, and reentrant delivery would deadlock its worker"
                            );
                            return Ok(());
                        }
                        match process
                            .caller
                            .doctype_event(&event_name, &doctype, &name, &data, user_ctx)
                            .await
                        {
                            Ok(()) => Ok(()),
                            Err(err) => {
                                if pre {
                                    Err(map_guest_error(&err))
                                } else {
                                    tracing::warn!(
                                        app = %app_name,
                                        doctype = %doctype,
                                        event = %event_name,
                                        error = %err,
                                        "process app doctype event failed"
                                    );
                                    Ok(())
                                }
                            }
                        }
                    })
                });
                HookRegistry::replace_global(TAG, doctype_for_hook, point, hook, 0, None);
            }
        }
    }
}
