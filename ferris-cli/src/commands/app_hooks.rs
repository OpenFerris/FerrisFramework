//! The CLI half of the app lifecycle hooks (`app-install`, `app-migrate`,
//! `app-uninstall`).
//!
//! The hooks ride on the `handle-request` export under reserved route ids (see
//! `ferris_wasm::LifecycleHook`), so no new world export is required and an app
//! compiled against an older contract keeps working: it answers `404` and
//! [`call`] treats that as "no hook". The CLI loads the component in the same
//! throw-away store the install validation already builds, calls the reserved
//! id, and turns a non-2xx answer into a command failure with the guest's status
//! and message.
//!
//! These calls happen once per command, never on a request path: `serve` boots
//! the component directly and must not run migrations on every start.

use std::path::Path;

use anyhow::{Context, Result};
use ferris_wasm::{LifecycleHook, PluginStore, Request, Response};
use tokio::runtime::Runtime;
use tracing::{info, warn};

use super::plugin_boot::{self, AppComponent};

/// The one answer that means "this app does not implement the hook".
///
/// The contract reserves both forms: a guest can answer HTTP `404` or return the
/// typed `not-found`. Everything else — including a `3xx` — is a real failure.
#[must_use]
pub const fn is_not_implemented(response: &Response) -> bool {
    response.status == 404
}

/// Call one lifecycle hook on a loaded store whose instance name is the app
/// name.
///
/// `Ok(())` covers both a successful hook and an app that does not declare it.
/// A non-2xx answer is an error that names the app, the hook, the status and the
/// body, so `ferris site install-app` / `ferris migrate` fail visibly instead of
/// leaving the app half-prepared.
///
/// # Errors
///
/// The guest trapped or rejected the call, or answered a status other than `2xx`
/// (and `404`, which means "no hook").
pub fn call(
    rt: &Runtime,
    store: &PluginStore,
    app: &str,
    hook: LifecycleHook,
    from_version: Option<&str>,
    to_version: Option<&str>,
) -> Result<()> {
    call_named(rt, store, app, app, hook, from_version, to_version)
}

/// [`call`] for a store whose instance name differs from the app's real name.
///
/// The global catalogue mounts `world/` beside the component; its throwaway
/// store therefore registers the instance as `world` while the envelope and the
/// messages keep the app's name.
fn call_named(
    rt: &Runtime,
    store: &PluginStore,
    store_name: &str,
    app: &str,
    hook: LifecycleHook,
    from_version: Option<&str>,
    to_version: Option<&str>,
) -> Result<()> {
    let operator = super::lifecycle::operator_user();
    let response = rt.block_on(store.lifecycle_hook_for(
        store_name,
        app,
        hook,
        from_version,
        to_version,
        Some(operator),
    ))?;
    let Some(response) = response else {
        info!(
            app,
            hook = hook.as_str(),
            "app declares no lifecycle hook for this id; continuing"
        );
        return Ok(());
    };
    if is_not_implemented(&response) {
        info!(
            app,
            hook = hook.as_str(),
            "app declares no lifecycle hook for this id; continuing"
        );
        return Ok(());
    }
    if (200..300).contains(&response.status) {
        info!(app, hook = hook.as_str(), "app lifecycle hook completed");
        return Ok(());
    }
    let body = String::from_utf8_lossy(&response.body);
    let body = body.trim();
    let detail = if body.is_empty() {
        "the app sent no message".to_string()
    } else {
        body.to_string()
    };
    anyhow::bail!(
        "app `{app}` {} hook failed with HTTP {}: {detail}",
        hook.as_str(),
        response.status
    )
}

/// Load `component` in its own store and call one hook.
///
/// `worlds` is the directory whose `<app>/` subdirectories are mounted at
/// `/world`; `component` is the artifact in that instance (or in the global
/// catalogue). A missing component is an error here; callers that are allowed
/// to skip it (`uninstall`) check first.
///
/// # Errors
///
/// The component cannot be loaded or the hook fails as described in [`call`].
#[allow(clippy::too_many_arguments)] // every argument is a distinct fact of the call, not a struct in disguise
pub fn run_component(
    rt: &Runtime,
    pool: ferris_db::Db,
    worlds: &Path,
    app: &str,
    component: &Path,
    hook: LifecycleHook,
    from_version: Option<&str>,
    to_version: Option<&str>,
) -> Result<()> {
    run_instance(
        rt,
        pool,
        worlds,
        app,
        app,
        component,
        hook,
        from_version,
        to_version,
    )
}

/// [`run_component`] with a separate name for the store instance.
///
/// `worlds/<store_name>/` is the mounted world; `app` is what the hook envelope
/// and every message names. Site and legacy layouts use one name for both; the
/// global catalogue uses `world` as the directory name and the app's real name
/// in the envelope.
#[allow(clippy::too_many_arguments)] // every argument is a distinct fact of the call, not a struct in disguise
fn run_instance(
    rt: &Runtime,
    pool: ferris_db::Db,
    worlds: &Path,
    store_name: &str,
    app: &str,
    component: &Path,
    hook: LifecycleHook,
    from_version: Option<&str>,
    to_version: Option<&str>,
) -> Result<()> {
    if !component.is_file() {
        anyhow::bail!(
            "app `{app}` has no component at {}; cannot run its {} hook",
            component.display(),
            hook.as_str()
        );
    }
    // The world's `config.toml` is the app's effective configuration: seed it
    // before loading so a hook that calls `config-get` sees the operator's
    // values, exactly as the boot path does.
    let world = worlds.join(store_name);
    // The lifecycle principal is the operator, but the app's service identity
    // still has to be valid: a request for an unapproved role must fail the
    // command here as it would fail the boot.
    ferris_wasm::service_identity::ServiceIdentity::from_world(app, &world)
        .with_context(|| format!("app `{app}` has an invalid service identity"))?;
    if let Some(values) = plugin_boot::read_world_config(&world)? {
        rt.block_on(plugin_boot::seed_config(&pool, store_name, &values))
            .with_context(|| format!("cannot apply the config of app `{app}`"))?;
    }
    let store = plugin_boot::new_store(
        pool,
        Some(worlds),
        None,
        &crate::config::WasmConfig::default(),
    )?;
    rt.block_on(plugin_boot::load(
        &store,
        &AppComponent {
            name: store_name.to_string(),
            path: component.to_path_buf(),
        },
    ))
    .with_context(|| {
        format!(
            "app `{app}` could not be loaded to run its {} hook",
            hook.as_str()
        )
    })?;
    call_named(rt, &store, store_name, app, hook, from_version, to_version)
}

/// Call one hook for a component outside a site: the global catalogue or the
/// legacy single-scope layout.
///
/// There is no site database at this point, so the store gets a throwaway
/// in-memory pool. An install hook here is a preparation/validation pass (the
/// world is the real one and is writable); the durable per-site work runs again
/// from `ferris site install-app`, which loads the instance against the site's
/// database.
///
/// `world` is the app's own world directory. The store mounts a world at
/// `<root>/<name>`, so the root is `world.parent()` and the instance name is
/// the directory's own name: the app name in the legacy `plugins/<app>/` layout,
/// `world` in the global `apps/<app>/world/` catalogue. The hook still names the
/// real app in its envelope.
///
/// # Errors
///
/// The component cannot be loaded or the hook fails.
pub fn run_standalone(
    component: &Path,
    world: &Path,
    app: &str,
    hook: LifecycleHook,
    from_version: Option<&str>,
    to_version: Option<&str>,
) -> Result<()> {
    let root = world.parent().ok_or_else(|| {
        anyhow::anyhow!(
            "the world of `{app}` ({}) has no parent directory",
            world.display()
        )
    })?;
    let store_name = world
        .file_name()
        .and_then(std::ffi::OsStr::to_str)
        .ok_or_else(|| {
            anyhow::anyhow!(
                "the world of `{app}` ({}) has no usable directory name",
                world.display()
            )
        })?;
    let rt = crate::runtime::block_on_runtime(Some(2))?;
    let pool = rt.block_on(ferris_db::memory_db())?;
    run_instance(
        &rt,
        pool,
        root,
        store_name,
        app,
        component,
        hook,
        from_version,
        to_version,
    )
}

/// Run one hook for every enabled app in `worlds`.
///
/// The app list is the same one the boot path publishes (`apps.txt` for a site,
/// `[apps] enabled` otherwise; empty means every component found). `versions`
/// returns `(from, to)` for the app and may answer `(None, None)` when the
/// surface tracks no version.
///
/// # Errors
///
/// The directory cannot be scanned, a named app has no component, or any hook
/// fails. The command stops at the first failure — a migration that cannot
/// prepare one app must not report success for the rest.
pub fn run_all(
    rt: &Runtime,
    pool: &ferris_db::Db,
    worlds: &Path,
    apps: &[String],
    hook: LifecycleHook,
    versions: impl Fn(&str) -> (Option<String>, Option<String>),
) -> Result<()> {
    let components = plugin_boot::discover(worlds, apps)?;
    for component in components {
        let (from_version, to_version) = versions(&component.name);
        run_component(
            rt,
            pool.clone(),
            worlds,
            &component.name,
            &component.path,
            hook,
            from_version.as_deref(),
            to_version.as_deref(),
        )?;
    }
    Ok(())
}

/// Run a hook without letting a broken app abort the command.
///
/// Used by uninstall: the app is leaving anyway, so a missing component, a
/// failed load or a non-2xx answer is a warning that names the problem, not a
/// reason to keep the app installed.
pub fn run_best_effort(
    component: &Path,
    worlds: &Path,
    app: &str,
    hook: LifecycleHook,
    from_version: Option<&str>,
    to_version: Option<&str>,
) {
    if !component.is_file() {
        warn!(
            app,
            hook = hook.as_str(),
            "no component to call the uninstall hook on; continuing"
        );
        return;
    }
    if let Err(error) = run_standalone(component, worlds, app, hook, from_version, to_version) {
        warn!(
            app,
            hook = hook.as_str(),
            error = %error,
            "lifecycle hook failed; continuing because uninstall is best effort"
        );
    }
}

/// The `Request` the CLI would send, exposed for the call-site tests.
///
/// The body is the one `ferris_wasm::lifecycle_request` builds; this alias keeps
/// the CLI tests from depending on the host internals.
#[must_use]
pub fn request(
    hook: LifecycleHook,
    app: &str,
    from_version: Option<&str>,
    to_version: Option<&str>,
) -> Request {
    ferris_wasm::lifecycle_request(hook, app, from_version, to_version)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response(status: u16, body: &str) -> Response {
        Response {
            status,
            headers: Vec::new(),
            body: body.as_bytes().to_vec(),
        }
    }

    /// The probe fixture, built on demand like the other host tests.
    fn probe() -> Option<std::path::PathBuf> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(
            "../ferris-wasm/tests/fixtures/probe-ok/target/wasm32-wasip2/debug/probe_ok.wasm",
        );
        if path.exists() {
            Some(path)
        } else {
            eprintln!(
                "SKIPPED: cargo build --target wasm32-wasip2 \
                 --manifest-path ferris-wasm/tests/fixtures/probe-ok/Cargo.toml"
            );
            None
        }
    }

    /// End to end through the CLI helper: install reaches the reserved id,
    /// migrate reaches its own id, and a non-2xx answer stops the command with
    /// the guest's status and message.
    #[test]
    fn install_and_migrate_reach_the_guest_and_propagate_failures() {
        let Some(wasm) = probe() else {
            return;
        };
        let rt = crate::runtime::block_on_runtime(Some(2)).expect("runtime");
        let pool = rt.block_on(ferris_db::memory_db()).expect("memory db");
        let worlds = std::env::temp_dir().join(format!("ferris-hooks-{}", uuid::Uuid::new_v4()));
        ferris_core::plugins::ensure_world_at(&worlds, "probe").expect("probe world");

        run_standalone(
            &wasm,
            &worlds.join("probe"),
            "probe",
            LifecycleHook::Install,
            Some("0.1.0"),
            Some("0.2.0"),
        )
        .expect("install hook runs through the catalogue layout");

        run_component(
            &rt,
            pool.clone(),
            &worlds,
            "probe",
            &wasm,
            LifecycleHook::Migrate,
            Some("0.1.0"),
            Some("0.2.0"),
        )
        .expect("migrate hook runs");

        let error = run_component(
            &rt,
            pool,
            &worlds,
            "probe",
            &wasm,
            LifecycleHook::Migrate,
            Some("fail"),
            Some("0.2.0"),
        )
        .expect_err("the guest's 500 must fail the command");
        let message = error.to_string();
        assert!(message.contains("HTTP 500"), "{message}");
        assert!(message.contains("migration failed"), "{message}");

        let _ = std::fs::remove_dir_all(&worlds);
    }

    /// The reserved ids and body are the contract; a regression here would send
    /// a hook the guest cannot recognise.
    #[test]
    fn the_cli_sends_the_documented_request() {
        let request = request(
            LifecycleHook::Install,
            "mi-app",
            Some("0.1.0"),
            Some("0.2.0"),
        );
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/app-install");
        let body: serde_json::Value = serde_json::from_slice(&request.body).expect("JSON");
        assert_eq!(body["app"], "mi-app");
        assert_eq!(body["from_version"], "0.1.0");
        assert_eq!(body["to_version"], "0.2.0");
    }

    /// Only `404` is "no hook"; a `500` must reach the caller with its body.
    #[test]
    fn only_not_found_is_treated_as_no_hook() {
        assert!(is_not_implemented(&response(404, "unknown")));
        assert!(!is_not_implemented(&response(204, "")));
        assert!(!is_not_implemented(&response(500, "boom")));
    }

    /// The hook runs as the explicit `site-operator` principal: `current-user`
    /// is that user and a real `data.write` is authorized, with the row owned by
    /// `site-operator` rather than `Guest` or the app service identity.
    #[test]
    fn a_lifecycle_hook_writes_as_the_site_operator() {
        let Some(wasm) = probe() else {
            return;
        };
        ferris_schema::register_doctype(ferris_schema::DoctypeMeta {
            name: "Equipo".to_string(),
            fields: vec![ferris_schema::FieldMeta::data("probe")],
            ..Default::default()
        });
        let rt = crate::runtime::block_on_runtime(Some(2)).expect("runtime");
        let pool = rt.block_on(ferris_db::memory_db()).expect("memory db");
        let worlds = std::env::temp_dir().join(format!("ferris-hooks-{}", uuid::Uuid::new_v4()));
        ferris_core::plugins::ensure_world_at(&worlds, "probe-write").expect("probe world");

        run_component(
            &rt,
            pool.clone(),
            &worlds,
            "probe-write",
            &wasm,
            LifecycleHook::Install,
            None,
            Some("1.0.0"),
        )
        .expect("the install hook writes under the operator identity");

        let stored = rt.block_on(async {
            let engine = ferris_document::engine::DocumentEngine::new(pool);
            let mut ctx = ferris_document::engine::EngineContext::new("Equipo", "");
            ctx.user = Some(super::super::lifecycle::operator_user());
            engine.get(&ctx, "LIFECYCLE-1").await
        });
        let stored = stored.expect("the lifecycle row exists");
        assert_eq!(
            stored.get("owner").and_then(|value| value.as_str()),
            Some(super::super::lifecycle::OPERATOR_ID)
        );
        let _ = std::fs::remove_dir_all(&worlds);
    }
}
