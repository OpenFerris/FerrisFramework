//! Engine hooks that bridge document events to the catalogue.

use std::collections::HashMap;
use std::sync::Arc;

use ferris_core::hooks::HookFn;
use ferris_core::{Error, Value};

use super::catalog::ScriptCatalog;

/// The event hook for one `Server Script.event_type` label.
///
/// The Rhai call is synchronous, so it runs before the returned future. The
/// closure has to be synchronous anyway: `&mut dyn DocumentHook` is not `Send`,
/// so it cannot be held across an `.await`. `block_in_place` parks the worker
/// on a multi-threaded runtime and falls back to a direct call elsewhere (unit
/// tests, a current-thread runtime).
pub(super) fn event_hook(catalog: Arc<ScriptCatalog>, event: &'static str) -> HookFn {
    let event = event.to_string();
    Box::new(move |_context, doc| {
        let doctype = doc.doctype().to_string();
        let scripts = catalog.event_scripts(&doctype, &event);
        if scripts.is_empty() {
            return Box::pin(async { Ok(()) });
        }
        let mut fields = doc.get_fields().clone();
        let mut changed: HashMap<String, Value> = HashMap::new();
        let mut logs = Vec::new();

        for script in scripts {
            let outcome = run_blocking(|| catalog.engine().run_event(&script.script, &fields));
            match outcome {
                Ok(outcome) => {
                    // A later script on the same event sees what the earlier
                    // one changed, like Frappe's sequential server scripts.
                    fields.extend(outcome.changed_fields.clone());
                    changed.extend(outcome.changed_fields);
                    logs.extend(outcome.logs);
                }
                Err(error) => {
                    let error = Error::from(error);
                    tracing::warn!(
                        script = %script.name,
                        doctype = %doctype,
                        %error,
                        "server script failed"
                    );
                    return Box::pin(async move { Err(error) });
                }
            }
        }

        for log in logs {
            tracing::debug!(
                doctype = %doctype,
                event = %event,
                %log,
                "server script log"
            );
        }
        for (field, value) in changed {
            doc.set_field(field, value);
        }
        Box::pin(async { Ok(()) })
    })
}

/// Reload the catalogue after a `Server Script` row is saved or deleted.
///
/// The reload is best-effort: a database hiccup leaves the previous snapshot
/// in place and must not fail the save that triggered it. No document is
/// written here, so this hook cannot re-enter itself.
pub(super) fn reload_hook(catalog: Arc<ScriptCatalog>) -> HookFn {
    Box::new(move |_context, _doc| {
        let catalog = Arc::clone(&catalog);
        Box::pin(async move {
            if let Err(error) = catalog.reload().await {
                tracing::warn!(%error, "server script catalogue reload failed");
            }
            Ok(())
        })
    })
}

/// Run blocking script work without stalling the async scheduler when the
/// runtime has somewhere else to run.
fn run_blocking<T>(work: impl FnOnce() -> T) -> T {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(work)
        }
        _ => work(),
    }
}
