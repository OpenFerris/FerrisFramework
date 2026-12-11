//! Engine hook bridge: one global hook per (doctype, lifecycle point) that
//! forwards the event to the plugin store.

use std::collections::HashMap;
use std::sync::Arc;

use ferris_auth::User;
use ferris_core::Value;
use ferris_core::hooks::{DocumentHook, HookContext, HookPoint, HookRegistry};

use super::registry::PluginStore;

/// Map a guest rejection back to a framework error, preserving the typed kind
/// so a `before-*` validation the plugin raises reaches the caller as the HTTP
/// status it asked for (422 validation, 403 permission, …) instead of a blanket
/// 500. Traps and host failures stay internal.
fn plugin_error_to_core(err: &crate::WasmError) -> ferris_core::Error {
    use ferris_core::{AuthzError, ValidationError};
    match err {
        crate::WasmError::PluginError { kind, message, .. } => match kind {
            crate::PluginErrorKind::NotFound => {
                ferris_core::Error::Document(ferris_core::DocumentError::NotFound {
                    doctype: "plugin".to_string(),
                    name: message.clone(),
                })
            }
            crate::PluginErrorKind::PermissionDenied => {
                ferris_core::Error::Authz(AuthzError::PermissionDenied {
                    action: "doctype-event".to_string(),
                    resource: message.clone(),
                })
            }
            crate::PluginErrorKind::ValidationFailed => {
                ferris_core::Error::Validation(ValidationError::Constraint(message.clone()))
            }
            crate::PluginErrorKind::Conflict => {
                ferris_core::Error::Document(ferris_core::DocumentError::AlreadyExists {
                    doctype: "plugin".to_string(),
                    name: message.clone(),
                })
            }
            // The guest's kind declares one status, and every door answers the
            // same one: a rate limit is `429` (the core variant that carries the
            // retry window), a timeout is `504`. Mapping them onto `Validation`
            // here made the same guest error a `422` on this path and a `429`/`504`
            // on the virtual-provider path.
            crate::PluginErrorKind::RateLimited(seconds) => {
                ferris_core::Error::Auth(ferris_core::AuthError::TooManySessions(*seconds))
            }
            crate::PluginErrorKind::Timeout => {
                ferris_core::Error::Job(ferris_core::JobError::Timeout)
            }
            crate::PluginErrorKind::Unsupported
            | crate::PluginErrorKind::Unimplemented
            | crate::PluginErrorKind::Internal => {
                ferris_core::Error::Job(ferris_core::JobError::Failed(message.clone()))
            }
        },
        other => ferris_core::Error::Job(ferris_core::JobError::Failed(other.to_string())),
    }
}

/// Lifecycle points forwarded to the plugin, mapped to the kebab-case event
/// names the WIT world documents. Insert emits `before-insert` + `created`
/// (never `after-save`); update emits `before-save` + `after-save`; delete
/// emits `trashed` and then `after-delete`. The `before-*` entries are
/// delivered synchronously so the guest's `error` aborts the write; the rest
/// observe it after the fact.
pub(super) const EVENT_POINTS: [(HookPoint, &str); 20] = [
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

/// Whether a guest error on this point must abort the write.
///
/// The name prefix is not enough: `validate` runs before the row is written and
/// is just as abortive as `before-*`. Every pre-write point is listed here, and
/// the plugin dispatch uses this one predicate instead of re-deriving it from
/// the event string.
pub(super) const fn aborts_on_error(point: HookPoint) -> bool {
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

/// Owner tag for the plugin-forwarding hooks. `wire_engine_events` runs again on
/// every hot reload, so these entries must replace their previous self instead of
/// stacking: otherwise each reload adds a copy and every document event fires
/// once more per reload.
const PLUGIN_HOOK_TAG: &str = "ferris-plugin";

/// Register one global hook forwarding `doctype`/`point` to the plugin store.
pub(super) fn register_event_hook(
    store: Arc<PluginStore>,
    doctype: &str,
    point: HookPoint,
    event: &'static str,
) {
    let event = event.to_string();
    let pre = aborts_on_error(point);
    HookRegistry::replace_global(
        PLUGIN_HOOK_TAG,
        doctype.to_string(),
        point,
        Box::new(move |ctx: &mut HookContext, doc: &mut dyn DocumentHook| {
            // A `write-no-events` write persists the row but must not re-enter
            // the guest: the `before-*` handler would abort the write and the
            // `after-*` one would loop forever on the plugin's own row. The
            // writer marked the hook context; other global hooks are untouched.
            if ctx.suppress_events() {
                return Box::pin(async { Ok(()) });
            }
            let store = store.clone();
            let event = event.clone();
            let doctype = doc.doctype().to_string();
            let name = doc.name().to_string();
            let request_id = ctx.request_id.clone();
            let fields: HashMap<String, Value> = doc.get_fields().clone();
            // Resolve the operation's identity: prefer the full ambient user
            // (scoped by `ferris_document::with_user`); otherwise rebuild a
            // minimal principal from the engine's hook context. None → the
            // plugin runs anonymous (fail-closed).
            let user = ferris_document::current_user().or_else(|| {
                let id = ctx.user.trim();
                if id.is_empty() || id == "Administrator" {
                    None
                } else {
                    let mut u = User::guest();
                    u.id = id.to_string();
                    u.username = Some(id.to_string());
                    u.email = format!("{id}@local");
                    Some(u)
                }
            });
            Box::pin(async move {
                // `data` debe ser la forma canónica (claves ordenadas) que el
                // engine persiste y que `docstore::get` devuelve; si no, la
                // comparación exacta del plugin `test` ("stored data differs")
                // falla aunque el contenido sea idéntico, porque el orden de
                // iteración de un `HashMap` no es determinista entre
                // instancias. `serde_json::to_value` deja un `Map` ordenado.
                let canonical: serde_json::Value =
                    serde_json::to_value(Value::Object(fields)).unwrap_or_default();
                let data = serde_json::to_string(&canonical).unwrap_or_else(|_| "{}".to_string());
                // The hook contract is already a boxed `Send` future, so the
                // guest call is simply awaited here: no worker is parked and no
                // helper thread is needed.
                #[allow(clippy::result_large_err)]
                // `ferris_core::Error` is the hook contract's error; boxing it here changes nothing downstream
                if pre {
                    store
                        .on_doctype_event_pre(&event, &doctype, &name, &data, user)
                        .await
                        .map_err(|e| plugin_error_to_core(&e))?;
                } else {
                    store
                        .on_doctype_event_with_context(
                            &event,
                            &doctype,
                            &name,
                            &data,
                            user,
                            request_id.as_deref(),
                        )
                        .await
                        .map_err(|e| {
                            ferris_core::Error::Job(ferris_core::JobError::Failed(e.to_string()))
                        })?;
                }
                Ok(())
            })
        }),
        0,
        None,
    );
}

#[cfg(test)]
mod tests {
    use super::plugin_error_to_core;
    use crate::{PluginErrorKind, WasmError};

    fn kind(kind: PluginErrorKind) -> WasmError {
        WasmError::PluginError {
            name: "probe".to_string(),
            call: "docstore.insert",
            kind,
            message: "guest said no".to_string(),
        }
    }

    /// One guest kind, one HTTP status: the door a call arrives through must not
    /// change the answer.
    #[test]
    fn the_guest_kind_decides_the_status() {
        let status = |error: WasmError| {
            ferris_api::router::error_response(plugin_error_to_core(&error))
                .status()
                .as_u16()
        };

        assert_eq!(status(kind(PluginErrorKind::Timeout)), 504);
        assert_eq!(status(kind(PluginErrorKind::RateLimited(7))), 429);
        assert_eq!(status(kind(PluginErrorKind::PermissionDenied)), 403);
        assert_eq!(status(kind(PluginErrorKind::ValidationFailed)), 400);
        assert_eq!(status(kind(PluginErrorKind::NotFound)), 404);
    }
}
