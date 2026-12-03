//! `hooks.json` → the host's runtime registries.
//!
//! [`ferris_api::app_metadata`] parses and shape-validates an app's
//! `hooks.json`; this module is the host half. It resolves every reference
//! against what the process actually published (`MethodRegistry`, `Server
//! Script` rows) and installs the doc events in the process-wide
//! [`HookRegistry`].
//!
//! The model, fixed by `docs/audits/app-metadata-files.md` §3.3:
//!
//! * an `app.module.function` handler is an **API method the app declares** in
//!   its `describe()` descriptor. The hook invokes it through
//!   [`MethodRegistry::call`] — the same dispatcher `/api/method` uses — with
//!   the lifecycle point's context and document. A name the app does not
//!   declare is a validation error at load/install, never a no-op, and an error
//!   the method returns fails the document write.
//! * `server_script:<name>` is **only validated**: the `Server Script` row wires
//!   itself from its own `doctype_event`. Registering a second hook here would
//!   run the script twice, so this module never does.
//! * the `scheduler` table is validated (published methods only) and becomes
//!   one row of the installation-wide `schedules` table per entry
//!   ([`crate::app_schedules`]). The tick enqueues a job and the handler in
//!   that module invokes the published method as the app's service principal,
//!   so the app never runs inside the scheduler's tick thread and
//!   retries/dead-letter are the job system's own.
//! * the `patch` table installs a [`Hook`] object at [`HookPoint::BeforeValidate`]
//!   for each `DocType`: it calls the published method, receives a JSON object
//!   of `{field: value}` pairs and applies them to the in-flight document
//!   **after** the await, so schema validation and the `Validate`/`BeforeSave`
//!   hooks see the derived values. The generic form and `/api/resource` share
//!   this engine path; a command that bypasses the engine (a raw SQL import, a
//!   rename/delete) does not run it.
//!
//! Registration is tagged per `(app, doctype, event, handler)`, so a boot, a
//! reinstall or a dev reload replaces its own entry instead of stacking a
//! second copy. A handler removed from `hooks.json` stops being installed at the
//! next boot; this module never unregisters one (the process-global registry
//! has no "remove by tag" and removal must not race a live write). The scheduler
//! rows are the exception: `app_schedules` prunes the ones the file no longer
//! declares.

use std::collections::{BTreeSet, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, LazyLock, RwLock};

use ferris_api::MethodRegistry;
use ferris_api::app_metadata::{HooksFile, parse_hook_point};
use ferris_core::hooks::{DocumentHook, Hook, HookContext, HookFn, HookPoint, HookRegistry};
use ferris_core::{Error, ValidationError, Value};

/// Prefix of every hook tag this module owns.
///
/// The full tag adds `app`, doctype, event and handler, so re-installing one
/// app's file replaces exactly the entries it installed before.
pub const HOOK_TAG: &str = "ferris-app-hooks";

/// The method registry the router serves from, once it is built.
///
/// A dev hot reload loads a component *after* the router exists; this is what
/// lets [`install_if_live`] wire the reloaded world's `hooks.json` without the
/// CLI inventing a registry of its own. A command process (`app install`,
/// `migrate`) never builds a router, so it stays `None` there and only
/// validates.
static LIVE_METHODS: LazyLock<RwLock<Option<MethodRegistry>>> = LazyLock::new(|| RwLock::new(None));

/// The prefix a `hooks.json` handler uses to name a `Server Script` row.
pub(crate) const SERVER_SCRIPT_PREFIX: &str = "server_script:";

/// The system fields a `patch` method may not set.
///
/// They describe the stored row or the lifecycle, not the document body, and the
/// engine owns them. `workflow_state` is not listed because it is a declared
/// system column a workflow moves through its own API, not through a patch.
const PATCH_SYSTEM_FIELDS: [&str; 7] = [
    "name",
    "owner",
    "docstatus",
    "creation",
    "modified",
    "modified_by",
    "amended_from",
];

/// Priority of a patch hook: above the published method and `Server Script`
/// hooks (priority 0), so every later `BeforeValidate` point sees the derived
/// values.
const PATCH_PRIORITY: i32 = 100;

/// One `hooks.json` reference that does not resolve.
///
/// Carries every coordinate the operator needs to fix the file: the app, the
/// doctype, the event (the cadence, for a scheduler entry) and the handler.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookError {
    /// The app whose `hooks.json` declared the handler.
    pub app: String,
    /// The `DocType` of a doc event; empty for a scheduler entry.
    pub doctype: String,
    /// The `HookPoint` (or the cadence, for a scheduler entry).
    pub event: String,
    /// The handler as `hooks.json` spells it.
    pub handler: String,
    /// Why it does not resolve.
    pub reason: String,
}

impl HookError {
    fn doc_event(app: &str, doctype: &str, event: &str, handler: &str, reason: String) -> Self {
        Self {
            app: app.to_string(),
            doctype: doctype.to_string(),
            event: event.to_string(),
            handler: handler.to_string(),
            reason,
        }
    }

    fn scheduler(app: &str, cadence: &str, handler: &str, reason: String) -> Self {
        Self {
            app: app.to_string(),
            doctype: String::new(),
            event: cadence.to_string(),
            handler: handler.to_string(),
            reason,
        }
    }
}

impl std::fmt::Display for HookError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.doctype.is_empty() {
            write!(
                formatter,
                "app `{}`: scheduler handler `{}` for `{}`: {}",
                self.app, self.handler, self.event, self.reason
            )
        } else {
            write!(
                formatter,
                "app `{}`: handler `{}` for `{}.{}`: {}",
                self.app, self.handler, self.doctype, self.event, self.reason
            )
        }
    }
}

/// The `Server Script` name a handler references, if it references one.
fn server_script_name(handler: &str) -> Option<&str> {
    handler
        .trim()
        .strip_prefix(SERVER_SCRIPT_PREFIX)
        .map(str::trim)
}

/// Check every `server_script:<name>` reference against the `Server Script`
/// rows that exist (the app's own `server_scripts/` files plus the stored
/// catalogue).
///
/// Returns every unresolved reference, not only the first. A script that
/// exists but is disabled still resolves: the row is the source of truth, and
/// disabling it is a deliberate operator action, not a broken `hooks.json`.
///
/// # Errors
///
/// One [`HookError`] per reference that names no row.
pub fn check_server_scripts(
    app: &str,
    hooks: &HooksFile,
    existing: &BTreeSet<String>,
) -> Result<(), Vec<HookError>> {
    let mut errors = Vec::new();
    for (doctype, events) in &hooks.doc_events {
        for (event, handlers) in events {
            for handler in handlers {
                let Some(name) = server_script_name(handler) else {
                    continue;
                };
                if name.is_empty() {
                    errors.push(HookError::doc_event(
                        app,
                        doctype,
                        event,
                        handler,
                        "a `server_script:` handler needs a script name".to_string(),
                    ));
                } else if !existing.contains(name) {
                    errors.push(HookError::doc_event(
                        app,
                        doctype,
                        event,
                        handler,
                        format!("no `Server Script` row named `{name}` exists"),
                    ));
                }
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// Check the method references — doc events and scheduler jobs — against the
/// methods the app declares in its descriptor.
///
/// `declared` is the app's own `describe()` method list, not the whole
/// `MethodRegistry`: the contract says an app wires **its own** methods, so
/// naming a framework base or another app's method is refused instead of
/// silently borrowing it.
///
/// The `scheduler` table is validated here too. It is not a doc event: its rows
/// are applied to the `schedules` table by [`crate::app_schedules`] and fired
/// through the job queue, so this check only refuses a handler the app does not
/// publish.
///
/// # Errors
///
/// One [`HookError`] per reference the app does not declare.
pub fn check_methods(
    app: &str,
    hooks: &HooksFile,
    declared: &BTreeSet<String>,
) -> Result<(), Vec<HookError>> {
    let mut errors = Vec::new();
    for (doctype, events) in &hooks.doc_events {
        for (event, handlers) in events {
            for handler in handlers {
                if server_script_name(handler).is_some() {
                    // Validated against the rows instead; the script wires
                    // itself and must not become a method reference.
                    continue;
                }
                if !declared.contains(handler.trim()) {
                    errors.push(HookError::doc_event(
                        app,
                        doctype,
                        event,
                        handler,
                        format!(
                            "the app does not declare the method `{}` in its descriptor",
                            handler.trim()
                        ),
                    ));
                }
            }
        }
    }
    for (doctype, handlers) in &hooks.patch {
        for handler in handlers {
            if !declared.contains(handler.trim()) {
                errors.push(HookError::doc_event(
                    app,
                    doctype,
                    "patch",
                    handler,
                    format!(
                        "the app does not declare the method `{}` in its descriptor",
                        handler.trim()
                    ),
                ));
            }
        }
    }
    for (cadence, jobs) in &hooks.scheduler {
        for job in jobs {
            if !declared.contains(job.trim()) {
                errors.push(HookError::scheduler(
                    app,
                    cadence,
                    job,
                    format!(
                        "the app does not declare the method `{}` in its descriptor",
                        job.trim()
                    ),
                ));
            }
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// Install the doc events and patches of one app's `hooks.json` in the global
/// registry.
///
/// `methods` must already hold every method the app published: the boot calls
/// this after `register_plugin_methods`, before the router answers. Each entry
/// is tagged with its app, doctype, event and handler, so calling this again
/// (a reinstall, a dev reload, a second test) replaces its own hook instead of
/// stacking another copy.
///
/// The `server_script:` entries are skipped on purpose: their row installs the
/// hook through the script catalogue, and doing it twice would run the script
/// twice. The scheduler half lives in [`crate::app_schedules`]: it is a job
/// queue route, not a document hook.
///
/// Returns how many method hooks and patches were installed.
///
/// # Errors
///
/// A doctype/event pair the engine does not know, or a handler with no
/// published method. The caller refuses the app instead of booting a hook that
/// would answer `NotFound` on every write.
pub fn install(
    app: &str,
    hooks: &HooksFile,
    methods: &MethodRegistry,
) -> Result<usize, Vec<HookError>> {
    let mut errors = Vec::new();
    let mut installed = 0;
    for (doctype, events) in &hooks.doc_events {
        for (event, handlers) in events {
            let Some(point) = parse_hook_point(event) else {
                errors.push(HookError::doc_event(
                    app,
                    doctype,
                    event,
                    "",
                    "not a document lifecycle point".to_string(),
                ));
                continue;
            };
            for handler in handlers {
                if server_script_name(handler).is_some() {
                    continue;
                }
                let handler = handler.trim().to_string();
                if !methods.contains(&handler) {
                    errors.push(HookError::doc_event(
                        app,
                        doctype,
                        event,
                        &handler,
                        format!("no published method named `{handler}`"),
                    ));
                    continue;
                }
                let tag = format!("{HOOK_TAG}:{app}:{doctype}:{event}:{handler}");
                HookRegistry::replace_global(
                    &tag,
                    doctype.clone(),
                    point,
                    method_hook(handler, event.clone(), methods.clone()),
                    0,
                    None,
                );
                installed += 1;
            }
        }
    }
    for (doctype, handlers) in &hooks.patch {
        for handler in handlers {
            let handler = handler.trim().to_string();
            if !methods.contains(&handler) {
                errors.push(HookError::doc_event(
                    app,
                    doctype,
                    "patch",
                    &handler,
                    format!("no published method named `{handler}`"),
                ));
                continue;
            }
            let tag = format!("{HOOK_TAG}:{app}:{doctype}:patch:{handler}");
            HookRegistry::replace_hook_global(
                &tag,
                doctype.clone(),
                // Patches run before schema validation and before the business
                // hooks. `BeforeSave` is too late (it runs after `validate` and
                // is never emitted by an insert), so the shared pre-validation
                // point is the only one that covers both create and update.
                HookPoint::BeforeValidate,
                Arc::new(PatchHook {
                    handler,
                    methods: methods.clone(),
                }),
                None,
            );
            installed += 1;
        }
    }
    if errors.is_empty() {
        Ok(installed)
    } else {
        Err(errors)
    }
}

/// Remember the registry the router will serve from.
///
/// Called by `build_router` next to `method_bridge::install`, so a dev hot
/// reload that publishes a component afterwards can wire its `hooks.json`
/// against the same chain. Replacing it is deliberate: a second router (a test,
/// a rebuilt server) must re-point the seam at its own registry.
pub fn install_live(methods: MethodRegistry) {
    *LIVE_METHODS
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(methods);
}

/// The registry the router installed, when this process built one.
///
/// The scheduler's job handler ([`crate::app_schedules::SchedulerHookJob`])
/// resolves a `hooks.json` method through it: a CLI command validating a bundle
/// has no registry, and a job claimed there has nothing to invoke.
#[cfg(feature = "scheduler")]
pub(crate) fn live_methods() -> Option<MethodRegistry> {
    LIVE_METHODS
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

/// Install a world's doc events against the live registry, when the process has
/// one.
///
/// `None` means this process never built a router (a CLI command validating a
/// bundle): the boot that serves the app installs them. `Some` is the result of
/// [`install`].
#[must_use]
pub fn install_if_live(app: &str, hooks: &HooksFile) -> Option<Result<usize, Vec<HookError>>> {
    let methods = LIVE_METHODS
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()?;
    Some(install(app, hooks, &methods))
}

/// The `params` a doc-event method receives: the hook context plus the
/// in-flight document.
///
/// A method sees the same facts every other counter of the point does; it does
/// not receive the engine's trait object across the guest boundary.
fn hook_params(context: &HookContext, doc: &dyn DocumentHook, event: &str) -> Value {
    let mut params = HashMap::new();
    params.insert("event".to_string(), Value::from(event.to_string()));
    params.insert(
        "doctype".to_string(),
        Value::from(doc.doctype().to_string()),
    );
    params.insert("name".to_string(), Value::from(doc.name().to_string()));
    // The ambient caller is what the engine authorizes the write against; the
    // hook context is the fallback for a write with no scoped user.
    let user = if context.user.trim().is_empty() {
        doc.modified_by()
    } else {
        context.user.as_str()
    };
    params.insert("user".to_string(), Value::from(user.to_string()));
    params.insert("is_new".to_string(), Value::Bool(doc.is_new()));
    params.insert(
        "docstatus".to_string(),
        Value::from(doc.docstatus().as_i64()),
    );
    params.insert("doc".to_string(), Value::Object(doc.get_fields().clone()));
    if let Some(request_id) = &context.request_id {
        params.insert("request_id".to_string(), Value::from(request_id.clone()));
    }
    if !context.metadata.is_empty() {
        params.insert(
            "context".to_string(),
            Value::Object(context.metadata.clone()),
        );
    }
    Value::Object(params)
}

/// Invoke one published method, moving a re-entrant call to a fresh thread.
///
/// A document hook can run while the app's guest call is still on the stack
/// (the plugin wrote the document it is now reacting to). Re-entering another
/// instance from that stack nests wasmtime's event loop and can exhaust the
/// thread stack, so the host moves the call out; outside a guest call the
/// helper simply awaits it.
async fn call_published(
    methods: &MethodRegistry,
    handler: &str,
    params: Value,
) -> ferris_core::Result<Value> {
    #[cfg(feature = "wasm")]
    {
        let methods = methods.clone();
        let handler = handler.to_string();
        // The fresh thread has no task-local of its own: carry the write's
        // identity and correlation id into it, or the method dispatcher would
        // see an anonymous caller and refuse the hook.
        let user = ferris_document::current_user();
        let job = ferris_document::current_job();
        let headers = crate::request_context::current_request_headers();
        ferris_wasm::dispatch_on_fresh_thread(move || {
            let methods = methods;
            let handler = handler;
            Box::pin(async move {
                let call = async move { methods.call(&handler, params).await };
                ferris_document::with_job(
                    job,
                    ferris_document::with_user(
                        user,
                        crate::request_context::with_request_headers(headers, call),
                    ),
                )
                .await
            })
        })
        .await
    }
    #[cfg(not(feature = "wasm"))]
    {
        methods.call(handler, params).await
    }
}

/// The [`HookFn`] that forwards one lifecycle point to one published method.
///
/// Field changes a method returns under `doc` are **not** applied: the hook
/// contract's future is `'static`, so it cannot borrow the engine's
/// `&mut dyn DocumentHook` across the guest call. The method sees the document
/// (as `params.doc`) and rejects the write with an error; a transformation that
/// must land in the same write belongs in a `Server Script` (Rhai mutates the
/// fields) or in a method that writes the row itself.
fn method_hook(handler: String, event: String, methods: MethodRegistry) -> HookFn {
    Box::new(move |context, doc| {
        let params = hook_params(context, doc, &event);
        let handler = handler.clone();
        let methods = methods.clone();
        Box::pin(async move {
            // The registry is the one dispatcher: its policy check and its
            // error taxonomy are exactly the ones `/api/method` uses, and an
            // error it returns (including `NotFound` after a hot reload)
            // aborts the write instead of being swallowed.
            call_published(&methods, &handler, params).await?;
            Ok(())
        })
    })
}

/// The [`Hook`] that derives fields through one published patch method.
///
/// The method receives the same `params` as a doc event (with `event: "patch"`)
/// and must return a JSON object of `{field: value}` pairs. The pairs are
/// validated before any of them lands, so a rejected patch never leaves a
/// half-applied document behind.
struct PatchHook {
    handler: String,
    methods: MethodRegistry,
}

impl Hook for PatchHook {
    fn name(&self) -> &'static str {
        "ferris-app-patch"
    }

    fn priority(&self) -> i32 {
        PATCH_PRIORITY
    }

    fn execute<'a>(
        &'a self,
        context: &'a mut HookContext,
        doc: &'a mut dyn DocumentHook,
    ) -> Pin<Box<dyn Future<Output = ferris_core::Result<()>> + Send + 'a>> {
        Box::pin(async move {
            let params = hook_params(context, doc, "patch");
            let patches = call_published(&self.methods, &self.handler, params).await?;
            apply_patches(doc, &patches)
        })
    }
}

/// Validate and apply the object a patch method returned.
///
/// A value that is not an object, a system field, or a field the `DocType` does
/// not declare aborts the write with [`ValidationError::Field`]. The whole
/// object is validated before the first `set_field`, so the failure cannot leave
/// a partially patched document for the caller's error path to persist.
fn apply_patches(doc: &mut dyn DocumentHook, patches: &Value) -> ferris_core::Result<()> {
    let Some(patches) = patches.as_object() else {
        return Err(Error::Validation(ValidationError::Invalid(format!(
            "patch method for `{}` must return a JSON object of field values",
            doc.doctype()
        ))));
    };
    let meta = ferris_schema::get_doctype(doc.doctype()).ok_or_else(|| {
        Error::Document(ferris_core::DocumentError::NotFound {
            doctype: "DocType".to_string(),
            name: doc.doctype().to_string(),
        })
    })?;
    for field in patches.keys() {
        if PATCH_SYSTEM_FIELDS.contains(&field.as_str()) {
            return Err(Error::Validation(ValidationError::Field {
                field: field.clone(),
                message: "a patch method cannot set a system field".to_string(),
            }));
        }
        if !meta
            .fields
            .iter()
            .any(|declared| declared.fieldname == *field)
        {
            return Err(Error::Validation(ValidationError::Field {
                field: field.clone(),
                message: format!(
                    "`{}` does not declare this field; a patch only sets declared fields",
                    doc.doctype()
                ),
            }));
        }
    }
    for (field, value) in patches {
        doc.set_field(field.clone(), value.clone());
    }
    Ok(())
}

/// The one-line-per-error report the CLI and the boot print.
#[must_use]
pub fn describe_errors(errors: &[HookError]) -> String {
    errors
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n  ")
}

#[cfg(test)]
mod tests {
    use super::*;

    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use async_trait::async_trait;
    use ferris_api::MethodHandler;
    use ferris_core::DocumentError;
    use ferris_core::Result as CoreResult;
    use ferris_core::hooks::DocStatus;
    use ferris_core::hooks::HookPoint;
    use serde_json::json;

    use crate::test_scope;

    /// A document the hook can mutate, with a fixed doctype/name.
    struct TestDoc {
        doctype: String,
        name: String,
        fields: HashMap<String, Value>,
    }

    impl TestDoc {
        fn new(doctype: &str) -> Self {
            Self {
                doctype: doctype.to_string(),
                name: "doc-1".to_string(),
                fields: HashMap::from([("title".to_string(), Value::from("before"))]),
            }
        }
    }

    impl DocumentHook for TestDoc {
        fn doctype(&self) -> &str {
            &self.doctype
        }
        fn name(&self) -> &str {
            &self.name
        }
        fn get_field(&self, field: &str) -> Option<&Value> {
            self.fields.get(field)
        }
        fn set_field(&mut self, field: String, value: Value) {
            self.fields.insert(field, value);
        }
        fn get_fields(&self) -> &HashMap<String, Value> {
            &self.fields
        }
        fn is_new(&self) -> bool {
            true
        }
        fn docstatus(&self) -> DocStatus {
            DocStatus::Draft
        }
        fn set_docstatus(&mut self, _: DocStatus) {}
        fn owner(&self) -> &'static str {
            "admin"
        }
        fn set_owner(&mut self, _: String) {}
        fn modified_by(&self) -> &'static str {
            "admin"
        }
        fn set_modified_by(&mut self, _: String) {}
    }

    /// A method handler that records the params it received and can fail.
    struct Probe {
        calls: Arc<AtomicUsize>,
        seen: Arc<std::sync::Mutex<Vec<Value>>>,
        fail: bool,
    }
    #[async_trait]
    impl MethodHandler for Probe {
        async fn call(&self, params: Value) -> CoreResult<Value> {
            self.calls.fetch_add(1, Ordering::Relaxed);
            self.seen
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push(params);
            if self.fail {
                return Err(ferris_core::Error::Document(DocumentError::NotFound {
                    doctype: "probe".to_string(),
                    name: "boom".to_string(),
                }));
            }
            Ok(Value::Object(HashMap::new()))
        }

        fn owner(&self) -> Option<&str> {
            Some("probe-app")
        }
    }

    /// Records the ambient caller the method dispatcher authorized against.
    struct AmbientProbe {
        seen: Arc<std::sync::Mutex<Option<ferris_auth::User>>>,
    }

    #[async_trait]
    impl MethodHandler for AmbientProbe {
        async fn call(&self, _params: Value) -> CoreResult<Value> {
            *self
                .seen
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) =
                ferris_document::current_user();
            Ok(Value::Object(HashMap::new()))
        }

        fn owner(&self) -> Option<&str> {
            Some("probe-app")
        }
    }

    #[allow(clippy::needless_pass_by_value)] // `json!` reads both maps; one fixture helper reads better than two refs at every call site
    fn hooks(doc_events: serde_json::Value, scheduler: serde_json::Value) -> HooksFile {
        serde_json::from_value(json!({
            "doc_events": doc_events,
            "scheduler": scheduler,
        }))
        .expect("the fixture is a valid hooks.json")
    }

    fn system_user() -> ferris_auth::user::User {
        ferris_auth::user::User::system_user(
            "hooks-test@ferris.local".to_string(),
            "Hooks Test".to_string(),
        )
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_declared_method_runs_on_validate_and_on_submit() {
        let _scope = test_scope::lock();
        let doctype = format!("Hooks Probe {}", uuid::Uuid::new_v4().simple());
        let method = format!("probe.{}.record", uuid::Uuid::new_v4().simple());
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let methods = MethodRegistry::new();
        methods.declare(
            method.clone(),
            Arc::new(Probe {
                calls: Arc::clone(&calls),
                seen: Arc::clone(&seen),
                fail: false,
            }),
        );
        let file = hooks(
            json!({ doctype.clone(): {
                "validate": [method.clone()],
                "on_submit": [method.clone()],
            }}),
            json!({}),
        );

        let installed = install("probe-app", &file, &methods).expect("the method is published");
        assert_eq!(installed, 2, "one hook per point");

        let mut context = HookContext::new(doctype.clone(), "doc-1".into(), "admin".into());
        let mut doc = TestDoc::new(&doctype);
        ferris_document::with_user(
            Some(system_user()),
            HookRegistry::execute_global(&doctype, HookPoint::Validate, &mut context, &mut doc),
        )
        .await
        .expect("the published method runs and accepts the write");

        ferris_document::with_user(
            Some(system_user()),
            HookRegistry::execute_global(&doctype, HookPoint::OnSubmit, &mut context, &mut doc),
        )
        .await
        .expect("on_submit reaches the same method");
        assert_eq!(
            calls.load(Ordering::Relaxed),
            2,
            "once for validate and once for on_submit"
        );

        // The method sees the point's context and the document; the document
        // itself stays the engine's (the hook future cannot borrow it across
        // the guest call, so a handler rejects, it does not rewrite).
        let seen = seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let first = seen[0].as_object().expect("the params are an object");
        assert_eq!(first.get("event").and_then(Value::as_str), Some("validate"));
        assert_eq!(
            first.get("doctype").and_then(Value::as_str),
            Some(doctype.as_str())
        );
        assert_eq!(first.get("name").and_then(Value::as_str), Some("doc-1"));
        assert_eq!(
            first
                .get("doc")
                .and_then(Value::as_object)
                .and_then(|doc| doc.get("title"))
                .and_then(Value::as_str),
            Some("before"),
            "the handler receives the in-flight fields"
        );
        assert_eq!(
            seen[1]
                .as_object()
                .and_then(|params| params.get("event"))
                .and_then(Value::as_str),
            Some("on_submit")
        );
        assert_eq!(
            doc.get_field("title").and_then(Value::as_str),
            Some("before"),
            "the document belongs to the engine, not to the handler"
        );
    }

    /// The hook dispatcher authorizes against the *full* ambient user of the
    /// write (roles included), not a bare id: a role-gated method must see the
    /// caller's roles.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_method_hook_runs_as_the_writer_with_roles() {
        let _scope = test_scope::lock();
        let doctype = format!("Hooks Roles {}", uuid::Uuid::new_v4().simple());
        let method = format!("probe.{}.roles", uuid::Uuid::new_v4().simple());
        let seen = Arc::new(std::sync::Mutex::new(None));
        let methods = MethodRegistry::new();
        methods.declare(
            method.clone(),
            Arc::new(AmbientProbe {
                seen: Arc::clone(&seen),
            }),
        );
        let file = hooks(
            json!({ doctype.clone(): {"validate": [method.clone()]}}),
            json!({}),
        );
        install("probe-app", &file, &methods).expect("the method is published");

        let mut author = system_user();
        let expected_id = author.id.clone();
        author.roles = vec!["Sales".to_string()];
        let mut context = HookContext::new(doctype.clone(), "doc-1".into(), expected_id.clone());
        let mut doc = TestDoc::new(&doctype);
        ferris_document::with_user(
            Some(author),
            HookRegistry::execute_global(&doctype, HookPoint::Validate, &mut context, &mut doc),
        )
        .await
        .expect("the write runs as its author");

        let seen = seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .expect("the method ran");
        assert_eq!(seen.id, expected_id);
        assert_eq!(
            seen.roles,
            vec!["Sales".to_string()],
            "the dispatcher must see the writer's roles, not just the id"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_failing_method_fails_the_write() {
        let _scope = test_scope::lock();
        let doctype = format!("Hooks Fail {}", uuid::Uuid::new_v4().simple());
        let method = format!("probe.{}.fail", uuid::Uuid::new_v4().simple());
        let methods = MethodRegistry::new();
        methods.declare(
            method.clone(),
            Arc::new(Probe {
                calls: Arc::new(AtomicUsize::new(0)),
                seen: Arc::new(std::sync::Mutex::new(Vec::new())),
                fail: true,
            }),
        );
        let file = hooks(
            json!({ doctype.clone(): {"validate": [method.clone()]}}),
            json!({}),
        );
        install("probe-app", &file, &methods).expect("the method is published");

        let mut context = HookContext::new(doctype.clone(), "doc-1".into(), "admin".into());
        let mut doc = TestDoc::new(&doctype);
        let outcome = ferris_document::with_user(
            Some(system_user()),
            HookRegistry::execute_global(&doctype, HookPoint::Validate, &mut context, &mut doc),
        )
        .await;
        assert!(outcome.is_err(), "the method's error aborts the write");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn installing_twice_runs_the_handler_once() {
        let _scope = test_scope::lock();
        let doctype = format!("Hooks Twice {}", uuid::Uuid::new_v4().simple());
        let method = format!("probe.{}.twice", uuid::Uuid::new_v4().simple());
        let calls = Arc::new(AtomicUsize::new(0));
        let methods = MethodRegistry::new();
        methods.declare(
            method.clone(),
            Arc::new(Probe {
                calls: Arc::clone(&calls),
                seen: Arc::new(std::sync::Mutex::new(Vec::new())),
                fail: false,
            }),
        );
        let file = hooks(
            json!({ doctype.clone(): {"validate": [method.clone()]}}),
            json!({}),
        );

        for _ in 0..3 {
            install("probe-app", &file, &methods).expect("the method is published");
        }

        let mut context = HookContext::new(doctype.clone(), "doc-1".into(), "admin".into());
        let mut doc = TestDoc::new(&doctype);
        ferris_document::with_user(
            Some(system_user()),
            HookRegistry::execute_global(&doctype, HookPoint::Validate, &mut context, &mut doc),
        )
        .await
        .expect("the hook runs");
        assert_eq!(
            calls.load(Ordering::Relaxed),
            1,
            "re-installing replaces the tagged hook, it does not stack another copy"
        );
    }

    #[test]
    fn an_unknown_method_is_refused_with_its_full_coordinate() {
        let file = hooks(
            json!({"Sales Invoice": {"validate": ["shop.invoice.missing"]}}),
            json!({}),
        );
        let declared = BTreeSet::from(["shop.invoice.other".to_string()]);
        let errors = check_methods("shop", &file, &declared).expect_err("not declared");
        assert_eq!(errors.len(), 1);
        let message = errors[0].to_string();
        assert!(message.contains("shop"), "{message}");
        assert!(message.contains("Sales Invoice"), "{message}");
        assert!(message.contains("validate"), "{message}");
        assert!(message.contains("shop.invoice.missing"), "{message}");

        // The registry half refuses it too, even when another app published
        // the name: an app wires its own methods, not the framework's.
        let methods = MethodRegistry::new();
        let errors = install("shop", &file, &methods).expect_err("nothing is published");
        assert!(errors[0].to_string().contains("shop.invoice.missing"));
    }

    #[test]
    fn a_missing_server_script_row_is_refused_and_a_present_one_is_not_a_hook() {
        let file = hooks(
            json!({"Sales Invoice": {"on_submit": ["server_script:Post Invoice"]}}),
            json!({}),
        );
        let errors =
            check_server_scripts("shop", &file, &BTreeSet::new()).expect_err("the row is absent");
        assert_eq!(errors.len(), 1);
        let message = errors[0].to_string();
        assert!(message.contains("Post Invoice"), "{message}");
        assert!(message.contains("Sales Invoice"), "{message}");
        assert!(message.contains("on_submit"), "{message}");

        let existing = BTreeSet::from(["Post Invoice".to_string()]);
        check_server_scripts("shop", &file, &existing).expect("the row exists");

        // The script wires itself from its own row: the host installs no hook
        // for the reference, so a catalogue reload cannot run it twice.
        let methods = MethodRegistry::new();
        let installed = install("shop", &file, &methods).expect("nothing to install");
        assert_eq!(installed, 0, "`server_script:` is never a method hook");
    }

    #[test]
    fn a_scheduler_entry_is_validated_against_the_declared_methods() {
        let file = hooks(
            json!({}),
            json!({
                "daily": ["shop.tasks.cleanup"],
                "cron:0 3 * * *": ["shop.tasks.nightly"],
            }),
        );
        let declared = BTreeSet::from(["shop.tasks.cleanup".to_string()]);
        let errors = check_methods("shop", &file, &declared).expect_err("nightly is missing");
        assert_eq!(errors.len(), 1);
        let message = errors[0].to_string();
        assert!(message.contains("cron:0 3 * * *"), "{message}");
        assert!(message.contains("shop.tasks.nightly"), "{message}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_live_registry_wires_a_reloaded_world() {
        let _scope = test_scope::lock();
        let doctype = format!("Hooks Live {}", uuid::Uuid::new_v4().simple());
        let method = format!("probe.{}.live", uuid::Uuid::new_v4().simple());
        let methods = MethodRegistry::new();
        methods.declare(
            method.clone(),
            Arc::new(Probe {
                calls: Arc::new(AtomicUsize::new(0)),
                seen: Arc::new(std::sync::Mutex::new(Vec::new())),
                fail: false,
            }),
        );
        let file = hooks(json!({ doctype: {"validate": [method]}}), json!({}));

        assert!(
            install_if_live("probe-app", &file).is_none(),
            "a command process has no router to wire against"
        );
        install_live(methods);
        assert_eq!(
            install_if_live("probe-app", &file)
                .expect("the router's registry is live")
                .expect("the method is published"),
            1,
            "a dev reload wires the world after publication"
        );
        *LIVE_METHODS
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        assert!(install_if_live("probe-app", &file).is_none());
    }

    #[test]
    fn an_event_the_engine_does_not_emit_is_refused_at_install() {
        // Core's validate rejects this first; the host still must not turn a
        // bad key into "install nothing and say nothing" if it is ever reached
        // with a bundle that skipped validation.
        let file = hooks(json!({"Task": {"not_an_event": ["a.b.c"]}}), json!({}));
        let methods = MethodRegistry::new();
        let errors = install("probe-app", &file, &methods).expect_err("unknown point");
        assert_eq!(errors.len(), 1);
        assert!(errors[0].to_string().contains("not_an_event"));
    }
}
