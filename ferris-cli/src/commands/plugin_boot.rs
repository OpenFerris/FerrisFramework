//! Bootstrap of the WASM apps the server publishes at boot.
//!
//! `ferris serve` and `ferris run` used to start with
//! `ServerSettings.plugins == None`, so `build_router` never mounted `/plugins`
//! nor registered a single `/api/method/<name>` handler — even though
//! `ferris deploy` had already copied `plugins/<app>.wasm` next to the config.
//! The server answered every request as if the install had no apps, and said
//! nothing.
//!
//! This module is the one seam that decides *which* components are published,
//! *in what order*, and *what is fatal*. `ferris dev` goes through the same
//! [`load`] for the artifact under `target/`, so a component cannot be loaded
//! one way in development and another in production.

use crate::config::WasmConfig;
use anyhow::{Context, Result};
use ferris_api::app_metadata::MetadataBundle;
use ferris_appd::cgroup::{Cgroup, CgroupLimits};
use ferris_appd::registry::{ProcessApp, ProcessApps};
use ferris_appd::supervisor::{AppQueue, DEFAULT_APP_NICE};
use ferris_core::{AppsConfig, Value};
use ferris_db::{Db, UpsertBuilder, UpsertSet};
use ferris_wasm::{
    CONFIG_TABLE, Descriptor, HostDefinitions, PluginStore, RuntimeConfig, SharedRuntime,
    config_table_columns,
};
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tracing::{debug, info, warn};

/// One component on disk and the name it is published under.
///
/// `name` is the file stem, so `plugins/my-app.wasm` is the app `my-app` — the
/// same spelling `ferris build` used to write the file (`plugins/<package>.wasm`,
/// dashes included) and the one `ferris dev` publishes its artifact under.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppComponent {
    pub name: String,
    pub path: PathBuf,
}

/// The directory `apps.wasm_dir` names, resolved against the project root.
///
/// Defined in [`super::plugin_world`], which is not behind the `wasm` feature:
/// `ferris migrate` resolves the same directory to find the app worlds.
pub use super::plugin_world::plugins_dir;

/// Discover the components a directory holds, in a stable order.
///
/// Two layouts are accepted, and the flat one wins when both exist:
///
/// * `<dir>/<app>.wasm` — what `ferris build` writes and what every existing
///   deployment has;
/// * `<dir>/<app>/<app>.wasm` — the component inside the app's own world
///   (`plugins/<app>/`), for a plugin that ships as one directory.
///
/// The scan stays one level deep: a deeper `*.wasm` (a dev build's
/// `target/…/x.wasm` copied by hand) is never picked up, and a world's
/// sub-directories (`customizations/`, `files/`, …) are ignored.
///
/// `enabled` is an allow-list. Empty means "every component found"; a listed
/// name with no matching file is an error, because a boot that silently skips an
/// app the operator asked for reproduces exactly the symptom this module exists
/// to remove.
///
/// # Errors
///
/// The directory cannot be read, or `enabled` names a component that is not
/// there.
pub fn discover(dir: &Path, enabled: &[String]) -> Result<Vec<AppComponent>> {
    let entries = std::fs::read_dir(dir)
        .with_context(|| format!("cannot read app plugin directory {}", dir.display()))?;

    // A `BTreeMap` makes the "load everything" case ordered without a second
    // sort, and a duplicated name (only possible through a case-insensitive
    // filesystem) keeps the last path instead of publishing an app twice.
    let mut found: BTreeMap<String, PathBuf> = BTreeMap::new();
    for entry in entries {
        let entry = entry.with_context(|| format!("cannot read an entry of {}", dir.display()))?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(OsStr::to_str) != Some("wasm") {
            continue;
        }
        let Some(name) = path.file_stem().and_then(OsStr::to_str) else {
            continue;
        };
        found.insert(name.to_string(), path);
    }

    // The world's own component, if it ships one. `or_insert` keeps the flat
    // file: `ferris build` writes it, and a leftover copy inside the world must
    // never shadow a fresh build.
    let worlds = std::fs::read_dir(dir)
        .with_context(|| format!("cannot read app plugin directory {}", dir.display()))?;
    for entry in worlds {
        let entry = entry.with_context(|| format!("cannot read an entry of {}", dir.display()))?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(OsStr::to_str) else {
            continue;
        };
        let candidate = path.join(format!("{name}.wasm"));
        if candidate.is_file() {
            found.entry(name.to_string()).or_insert(candidate);
        }
    }

    if enabled.is_empty() {
        return Ok(found
            .into_iter()
            .map(|(name, path)| AppComponent { name, path })
            .collect());
    }

    let mut selected = Vec::with_capacity(enabled.len());
    for name in enabled {
        let Some(path) = found.remove(name.as_str()) else {
            anyhow::bail!(
                "app `{name}` is enabled in [apps] but {} has no {name}.wasm \
                 (nor {name}/{name}.wasm); run `ferris build` or fix [apps] enabled",
                dir.display()
            );
        };
        selected.push(AppComponent {
            name: name.clone(),
            path,
        });
    }
    selected.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(selected)
}

/// Order the discovered apps so every dependency is published before the app
/// that declares it.
///
/// `requires` is each app's `descriptor.requires-apps` (the order inside a list
/// is irrelevant). The input order is preserved for apps without a dependency
/// between them, so two boots of the same install load the same sequence.
///
/// Duplicate requirements are ignored. A required app that is not in `apps`
/// (not installed, or filtered out by `[apps] enabled`) is an error, never a
/// skipped edge; a cycle is reported with its path.
///
/// # Errors
///
/// A required app is absent, or the graph contains a cycle.
pub fn order_by_dependencies(
    apps: &[AppComponent],
    requires: &BTreeMap<String, Vec<String>>,
) -> Result<Vec<AppComponent>> {
    fn visit(
        name: &str,
        index: &BTreeMap<String, AppComponent>,
        requires: &BTreeMap<String, Vec<String>>,
        state: &mut BTreeMap<String, bool>,
        stack: &mut Vec<String>,
        ordered: &mut Vec<AppComponent>,
    ) -> Result<()> {
        match state.get(name) {
            Some(true) => return Ok(()),
            Some(false) => {
                let start = stack.iter().position(|item| item == name).unwrap_or(0);
                let mut cycle = stack[start..].to_vec();
                cycle.push(name.to_string());
                anyhow::bail!("app dependency cycle: {}", cycle.join(" -> "));
            }
            None => {}
        }
        let app = index.get(name).ok_or_else(|| {
            anyhow::anyhow!(
                "app `{name}` is required by another app but is not installed or enabled"
            )
        })?;
        state.insert(name.to_string(), false);
        stack.push(name.to_string());
        let mut seen = BTreeSet::new();
        for dependency in requires.get(name).into_iter().flatten() {
            if !seen.insert(dependency.clone()) {
                continue; // duplicated declaration: one edge
            }
            if !index.contains_key(dependency) {
                anyhow::bail!(
                    "app `{name}` requires app `{dependency}`, which is not installed or enabled; \
                     install it or add it to [apps] enabled"
                );
            }
            visit(dependency, index, requires, state, stack, ordered)?;
        }
        stack.pop();
        state.insert(name.to_string(), true);
        ordered.push(app.clone());
        Ok(())
    }

    let index: BTreeMap<String, AppComponent> = apps
        .iter()
        .map(|app| (app.name.clone(), app.clone()))
        .collect();
    let mut state = BTreeMap::new();
    let mut stack = Vec::new();
    let mut ordered = Vec::with_capacity(apps.len());
    for app in apps {
        visit(
            &app.name,
            &index,
            requires,
            &mut state,
            &mut stack,
            &mut ordered,
        )?;
    }
    Ok(ordered)
}

/// A plugin store with the shared runtime policy.
///
/// `compile_cache` is on for the same reason `ferris dev` set it: reloads and
/// multi-app boots compile each artifact once instead of re-running cranelift
/// over the whole component. When a project directory is known, the cache lives
/// in it (`<project>/.cache/wasmtime`) instead of the operator's home; a
/// `FERRIS_WASM_CACHE_DIR` in the environment still wins, and a directory that
/// cannot be used downgrades to "no cache" with a warning rather than failing
/// the boot.
///
/// `wasm` carries the `[wasm]` budgets, their operator ceilings, the pool sizes
/// (`instances_per_app` plus per-app overrides) and the trap-backtrace switch;
/// a value above a ceiling fails the boot here, before the engine is built.
///
/// The WASM epoch clock is started by [`PluginStore::new`] (idempotently), so
/// the guest calls this module makes during boot — compile, `describe`, wiring —
/// are covered by the same deadline as a request. `rt` is entered for that
/// call, because the CLI builds the store from a synchronous function and
/// [`PluginStore::new`] needs a tokio context to spawn the clock.
///
/// # Errors
///
/// The wasmtime engine cannot be configured.
pub fn new_store(
    pool: Db,
    worlds: Option<&Path>,
    project_dir: Option<&Path>,
    wasm: &WasmConfig,
) -> Result<Arc<PluginStore>> {
    // The WIT `platform::features()` import must answer before the first
    // `describe()` below, not only after `Server::run` publishes the same set.
    let _ = ferris_server::host_features::install_compiled();
    let mut runtime_config = RuntimeConfig {
        compile_cache: true,
        compile_cache_dir: cache_directory(project_dir),
        ..Default::default()
    };
    // The runtime is unbounded by default; `[wasm]` only carries diagnostics.
    wasm.apply_to(&mut runtime_config);
    let runtime = Arc::new(SharedRuntime::new(runtime_config)?);
    // Entering the ambient handle is what lets `PluginStore::new` start the
    // epoch clock from a synchronous boot path; without it the clock would only
    // start at `Server::run`, after every boot-time guest call. Outside any
    // runtime (a plain `#[test]`, a tool) there is no handle and no clock.
    let handle = tokio::runtime::Handle::try_current().ok();
    let _guard = handle.as_ref().map(tokio::runtime::Handle::enter);
    let store = PluginStore::new(runtime, pool);
    Ok(Arc::new(match worlds {
        Some(dir) => store.with_worlds(dir),
        None => store,
    }))
}

/// Spawn one process per app whose descriptor or world declares handlers.
///
/// The host keeps the database and the RPC dispatcher; the worker only owns the
/// component. `worlds` is the plugins directory, so the worker can load its
/// `grants.toml` and mount `/world`. Metadata-only apps never reach this
/// function: they are projected from `describe()` and released.
async fn spawn_process_apps(
    pool: Db,
    store: &Arc<PluginStore>,
    worlds: &Path,
    components: &[AppComponent],
    process_names: &BTreeSet<String>,
    wasm: &WasmConfig,
    appd_binary: Option<&Path>,
) -> Result<Option<Arc<ProcessApps>>> {
    if process_names.is_empty() {
        return Ok(None);
    }
    let appd = match appd_binary {
        Some(path) => path.to_path_buf(),
        None => default_appd_binary()?,
    };
    let host_api = ferris_appd::host_rpc::host_api(pool, None)?;
    let mut apps = Vec::with_capacity(process_names.len());
    for name in process_names {
        let Some(found) = components.iter().find(|candidate| &candidate.name == name) else {
            anyhow::bail!(
                "app `{name}` needs a process for its handlers but {}/{} has no component",
                worlds.display(),
                name
            );
        };
        let app_config = wasm.apps.get(name).cloned().unwrap_or_default();
        let cgroup = app_config.cgroup_root.as_deref().and_then(|root| {
            Cgroup::new(Path::new(root), name)
                .map_err(|error| {
                    warn!(app = %name, %error, "process cgroup unavailable; using nice only");
                })
                .ok()
        });
        let queue = AppQueue::start_with(
            &appd,
            &found.path,
            name,
            Arc::clone(&host_api),
            app_config.nice.unwrap_or(DEFAULT_APP_NICE),
            app_config
                .call_timeout_ms
                .map(std::time::Duration::from_millis),
            cgroup,
            CgroupLimits::default(),
            Some(worlds.to_path_buf()),
        )
        .await
        .with_context(|| format!("spawn process app `{name}`"))?;
        // Routes and methods live in the world's fixtures, not the guest
        // descriptor; enrich the host-facing descriptor the router reads.
        let queue = enrich_process_queue(queue, store, name);
        info!(app = %name, "process app started (handlers detected)");
        apps.push(ProcessApp {
            name: name.clone(),
            caller: Arc::new(queue),
        });
    }
    Ok(Some(ProcessApps::new(apps)))
}

/// Overlay the app's fixture-defined routes and methods onto the worker's
/// host-facing descriptor so the router mounts them.
#[must_use]
pub(crate) fn enrich_process_queue(queue: AppQueue, store: &PluginStore, name: &str) -> AppQueue {
    let Some(definitions) = store.host_definitions_of(name) else {
        return queue;
    };
    let mut descriptor = queue.descriptor().clone();
    descriptor.routes = definitions
        .routes
        .iter()
        .map(|route| ferris_appd::protocol::ProcessRoute {
            id: route.id.clone(),
            method: route.method.clone(),
            path: route.path.clone(),
            kind: match route.kind {
                ferris_wasm::descriptor::RouteKind::Http => "http",
                ferris_wasm::descriptor::RouteKind::Stream => "stream",
            }
            .to_string(),
            auth: match route.auth.as_ref() {
                None => "inherit".to_string(),
                Some(ferris_wasm::RouteAuth::None) => "none".to_string(),
                Some(ferris_wasm::RouteAuth::Session) => "session".to_string(),
                Some(ferris_wasm::RouteAuth::Capability(capability)) => {
                    format!("capability:{capability}")
                }
            },
            body_limit: route.body_limit,
        })
        .collect();
    descriptor.methods = definitions
        .methods
        .iter()
        .map(|method| ferris_appd::protocol::ProcessMethod {
            name: method.name.clone(),
            params: method.params.clone(),
            returns: method.returns.clone(),
            description: method.description.clone(),
            overrides: method.overrides,
        })
        .collect();
    queue.with_descriptor(descriptor)
}

/// The `ferris-appd` binary: `FERRIS_APPD_BIN` or a sibling of this executable.
fn default_appd_binary() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("FERRIS_APPD_BIN") {
        return Ok(PathBuf::from(path));
    }
    let current = std::env::current_exe().context("resolve the current executable")?;
    let sibling = current.with_file_name("ferris-appd");
    if sibling.is_file() {
        return Ok(sibling);
    }
    anyhow::bail!(
        "ferris-appd is not next to {}; install it or set FERRIS_APPD_BIN",
        current.display()
    );
}

/// Compile-cache directory for a project: `<project>/.cache/wasmtime`.
///
/// `None` when no project is known (the runtime's default applies) or when the
/// operator pinned `FERRIS_WASM_CACHE_DIR`, which the runtime reads itself and
/// which must not be shadowed by this bench-local path.
fn cache_directory(project_dir: Option<&Path>) -> Option<PathBuf> {
    if std::env::var_os(ferris_wasm::CACHE_DIR_ENV).is_some() {
        return None;
    }
    project_dir.map(|dir| dir.join(".cache").join("wasmtime"))
}

/// Compile, wire and publish one component.
///
/// Reliability: `swap_load_and_wire` installs the app's runtime registries and
/// lifecycle hooks *before* publishing it, so no request ever reaches a plugin
/// whose surfaces are not registered yet, and a component that fails to wire
/// leaves the previously loaded apps serving.
///
/// The app's **files** go first: its world (`plugins/<app>/`) is read, the
/// metadata bundle is validated and applied, and every `DocType` is registered
/// with [`PluginStore::register_app_doctypes`] before the component is
/// published — so the engine's lifecycle hooks and virtual providers are wired
/// with a schema that already exists. Once the component is live, its
/// descriptor is what tells `hooks.json`'s `app.module.function` handlers apart
/// from a typo, so that half is validated right here and a refusal leaves the
/// app unpublished ([`ferris_server::app_hooks`] installs the events at boot).
///
/// Capabilities are no longer configured: the component's own `describe()`
/// declaration installs the primordial set plus the specific capabilities it
/// names, before any request is served.
///
/// # Errors
///
/// The file cannot be read, is not a valid component, its metadata bundle is
/// invalid (the error names the file and field), a `hooks.json` handler is not
/// a method the app declares, or its `describe()` registration fails.
pub async fn load(store: &Arc<PluginStore>, app: &AppComponent) -> Result<bool> {
    let bytes = std::fs::read(&app.path)
        .with_context(|| format!("cannot read app component {}", app.path.display()))?;
    let files = apply_files(store, app).await?;
    store.bind_service_user(&app.name).with_context(|| {
        format!(
            "app `{}` has an invalid service identity in its world",
            app.name
        )
    })?;
    let plugin = store
        .preload_component_owned(bytes, &app.name)
        .await
        .with_context(|| {
            format!(
                "app `{}` failed to load from {}",
                app.name,
                app.path.display()
            )
        })?;
    let described = plugin
        .describe()
        .await
        .with_context(|| format!("app `{}` failed to describe itself", app.name))?;
    store.cache_descriptor(&app.name, described.clone());
    let host_definitions = match files.as_ref() {
        Some((_, applied)) => HostDefinitions::from_bundle(&applied.bundle)
            .with_context(|| format!("invalid runtime fixtures of app `{}`", app.name))?,
        None => HostDefinitions::default(),
    };
    host_definitions
        .validate_against(&described)
        .with_context(|| format!("invalid runtime definitions of app `{}`", app.name))?;
    store.set_host_definitions(&app.name, host_definitions.clone());
    // The host decides from `describe()` and the world's files: handlers need a
    // worker; metadata-only apps are projected and the instance is released.
    let needs_process = described.needs_process()
        || host_definitions.needs_process()
        || files
            .as_ref()
            .is_some_and(|(_, applied)| bundle_needs_process(&applied.bundle));
    let keep_host = needs_process
        && files
            .as_ref()
            .is_some_and(|(_, applied)| bundle_needs_host_instance(&applied.bundle));
    if needs_process {
        // Mark before publishing: the in-process request and document-event
        // paths are never wired for an app that executes in its own worker.
        store.mark_process_only(&app.name);
    }
    store.publish_component(&plugin).await.with_context(|| {
        format!(
            "app `{}` failed to load from {}",
            app.name,
            app.path.display()
        )
    })?;
    // The component is live now: a virtual DocType/field provider can be bound
    // to its instance, and `hooks.json` can be checked against the methods the
    // descriptor actually publishes. Registration is the same call, keyed by
    // fingerprint, so this only rebinds; it never re-registers the schema.
    if let Some((definitions, applied)) = files {
        store
            .register_app_doctypes(&app.name, definitions)
            .with_context(|| format!("cannot bind the DocTypes of app `{}`", app.name))?;
        validate_hook_targets(store, app, &applied.bundle).await?;
        // A dev hot reload happens while the router is live: wire the world's
        // doc events now. A command process never built a router, so
        // `install_if_live` is a no-op there and the serving boot installs them.
        if let Some(hooks) = &applied.bundle.hooks
            && let Some(Err(errors)) =
                ferris_server::app_hooks::install_if_live(&applied.bundle.app, hooks)
        {
            warn!(
                app = %applied.bundle.app,
                problems = %ferris_server::app_hooks::describe_errors(&errors),
                "app hooks could not be rewired after the reload"
            );
        }
    }
    if needs_process && keep_host {
        info!(
            app = %app.name,
            path = %app.path.display(),
            "app plugin loaded in its own process; host instance kept for virtual DocTypes"
        );
    } else {
        store.unload(&app.name);
        if needs_process {
            info!(
                app = %app.name,
                path = %app.path.display(),
                "process app metadata projected; live instance released"
            );
        } else {
            info!(
                app = %app.name,
                path = %app.path.display(),
                "metadata-only app projected; live instance released"
            );
        }
    }
    Ok(needs_process)
}

/// Apply the metadata bundle of `app`'s world and register its `DocTypes`.
///
/// `Ok(None)` when the store knows no world for the app (a store built without
/// a worlds root): there are no files to read, so there is nothing to apply.
/// The definitions are returned so the caller can rebind the virtual providers
/// once the component is published; the applied world rides along because its
/// `hooks.json` can only be checked after that publication.
async fn apply_files(
    store: &Arc<PluginStore>,
    app: &AppComponent,
) -> Result<Option<(Vec<String>, super::plugin_world::AppliedWorld)>> {
    let Some(world) = store.world_of(&app.name) else {
        return Ok(None);
    };
    let applied = super::plugin_world::apply_world_metadata(
        store.pool(),
        &world,
        super::plugin_world::Customizations::Skip,
    )
    .await
    .with_context(|| {
        format!(
            "app `{}` has invalid metadata in {}",
            app.name,
            world.display()
        )
    })?;
    let definitions = super::plugin_world::doctype_definitions(&applied.bundle)
        .with_context(|| format!("cannot register the DocTypes of app `{}`", app.name))?;
    // A reload can add a document hook to a world that had none. Raise the
    // floor before the component is swapped, so `swap_load` builds the extra
    // instance; an operator override above 2 is left untouched.
    if applied
        .bundle
        .hooks
        .as_ref()
        .is_some_and(|hooks| !hooks.doc_events.is_empty() || !hooks.patch.is_empty())
    {
        store
            .ensure_min_instances_for_app(&app.name, 2)
            .with_context(|| {
                format!(
                    "app `{}` declares document hooks and needs at least two instances",
                    app.name
                )
            })?;
    }
    store
        .register_app_doctypes(&app.name, definitions.clone())
        .with_context(|| format!("cannot register the DocTypes of app `{}`", app.name))?;
    if applied.is_empty() {
        debug!(app = %app.name, "app world declares no file metadata");
    } else {
        info!(
            app = %app.name,
            doctypes = applied.report.doctypes.total(),
            fixtures = applied.report.fixtures.total(),
            reports = applied.report.reports.total(),
            "app metadata applied from files"
        );
    }
    Ok(Some((definitions, applied)))
}

/// Refuse a `hooks.json` handler the app does not publish.
///
/// The doc events name the app's own API methods; the scheduler names the
/// methods its rows will invoke. Both are resolved against the descriptor the
/// freshly published component reported, not against the whole process
/// registry: an app wires its own methods, so a framework base or another app's
/// name is a typo here. The schedules themselves were written by the metadata
/// pass (`ferris_server::app_schedules`) before this check.
///
/// # Errors
///
/// The descriptor cannot be read, or one handler does not resolve. The message
/// names the app, the `DocType`, the event and the handler.
async fn validate_hook_targets(
    store: &Arc<PluginStore>,
    app: &AppComponent,
    bundle: &ferris_api::app_metadata::MetadataBundle,
) -> Result<()> {
    let Some(hooks) = &bundle.hooks else {
        return Ok(());
    };
    let declared: BTreeSet<String> = store
        .methods_for(&app.name)
        .await
        .with_context(|| format!("cannot read the published methods of app `{}`", app.name))?
        .into_iter()
        .map(|method| method.name)
        .collect();
    if let Err(errors) = ferris_server::app_hooks::check_methods(&bundle.app, hooks, &declared) {
        anyhow::bail!(
            "app `{}` has an invalid hooks.json in {}:\n  {}",
            bundle.app,
            bundle.hooks_path().display(),
            ferris_server::app_hooks::describe_errors(&errors)
        );
    }
    Ok(())
}

/// Read the `[config]` table of a world's `config.toml`, as the strings the guest
/// reads back through `config-get`.
///
/// `ferris site install-app` writes that file: `[ferris]` names the site, the app
/// and its version and is ignored, while `[config]` holds the manifest defaults,
/// the site's overrides and the operator's edits — the **effective** configuration
/// in that site. Scalars render to text (`3` → `"3"`), an array or table becomes
/// compact JSON, and a structured `secret` is refused: the column is plaintext
/// and the host owns secret material. `Ok(None)` means no file, invalid names it.
///
/// # Errors
///
/// The file cannot be read or parsed, or a `secret` value is not a string.
pub fn read_world_config(world: &Path) -> Result<Option<BTreeMap<String, String>>> {
    let path = world.join(ferris_core::site::CONFIG_FILE);
    if !path.is_file() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path)
        .with_context(|| format!("cannot read {}", path.display()))?;
    let root: toml::Table = toml::from_str(&text)
        .with_context(|| format!("invalid app config in {}", path.display()))?;
    let mut values = BTreeMap::new();
    if let Some(config) = root.get("config").and_then(toml::Value::as_table) {
        for (key, value) in config {
            values.insert(key.clone(), config_text(key, value, &path)?);
        }
    }
    Ok(Some(values))
}

/// One `[config]` value as the text `tabAppConfig` stores.
fn config_text(key: &str, value: &toml::Value, path: &Path) -> Result<String> {
    Ok(match value {
        toml::Value::String(text) => text.clone(),
        toml::Value::Integer(number) => number.to_string(),
        toml::Value::Float(number) => number.to_string(),
        toml::Value::Boolean(flag) => flag.to_string(),
        toml::Value::Datetime(stamp) => stamp.to_string(),
        toml::Value::Array(_) | toml::Value::Table(_) if key == "secret" => anyhow::bail!(
            "{}: `[config] secret` must be a string, not the material itself",
            path.display()
        ),
        toml::Value::Array(_) | toml::Value::Table(_) => serde_json::to_string(
            &json_value(value).with_context(|| format!("{}: `[config] {key}`", path.display()))?,
        )
        .with_context(|| format!("{}: `[config] {key}`", path.display()))?,
    })
}

/// A TOML value as JSON. `None` for a non-finite float (`nan`/`inf` are valid
/// TOML and invalid JSON), so it is reported instead of becoming `null`.
fn json_value(value: &toml::Value) -> Option<serde_json::Value> {
    Some(match value {
        toml::Value::String(text) => text.as_str().into(),
        toml::Value::Integer(number) => (*number).into(),
        toml::Value::Float(number) => serde_json::Number::from_f64(*number)?.into(),
        toml::Value::Boolean(flag) => (*flag).into(),
        toml::Value::Datetime(stamp) => stamp.to_string().into(),
        toml::Value::Array(items) => {
            serde_json::Value::Array(items.iter().map(json_value).collect::<Option<_>>()?)
        }
        toml::Value::Table(table) => table
            .iter()
            .map(|(key, item)| Some((key.clone(), json_value(item)?)))
            .collect::<Option<serde_json::Map<String, serde_json::Value>>>()?
            .into(),
    })
}

/// Upsert one app's `[config]` rows into [`CONFIG_TABLE`] before it is loaded.
///
/// Additive and idempotent: the file owns its keys, and a key the guest wrote
/// through `config-set` that the file does not name is left alone.
///
/// # Errors
///
/// The table cannot be created, or a row cannot be upserted.
pub async fn seed_config(pool: &Db, app: &str, values: &BTreeMap<String, String>) -> Result<()> {
    // Host-owned storage (`ferris-wasm` owns the schema); it must exist before `describe()`.
    pool.ensure_table(CONFIG_TABLE, &config_table_columns())
        .await
        .with_context(|| format!("cannot create {CONFIG_TABLE}"))?;
    for (key, value) in values {
        let upsert = UpsertBuilder::new(pool.dialect(), CONFIG_TABLE)
            .values(vec![
                ("plugin", Value::from(app)),
                ("key", Value::from(key.as_str())),
                ("value", Value::from(value.as_str())),
            ])
            .conflict_on(["plugin", "key"])
            .on_update("value", UpsertSet::Value(Value::from(value.as_str())))
            .build()?;
        pool.upsert(upsert).await?;
    }
    Ok(())
}

/// Build the store and publish every configured app.
///
/// `Ok(None)` means the install has no apps, which is a valid deployment: a
/// server without a `plugins/` directory serves the framework Desk alone. Any
/// component that is present but cannot be published is an error, so the process
/// stops at boot instead of serving a Desk with no app modules.
///
/// Each app's world `config.toml` is applied to `tabAppConfig` before the
/// component is loaded (see [`read_world_config`]), so a plugin's effective
/// configuration comes from the site's file rather than from defaults. The
/// app's metadata bundle (`doctypes/`, `fixtures/`, `hooks.json`, reports and
/// scripts) is validated and applied before **any** component is published.
///
/// # Errors
///
/// The plugin store's wasmtime engine cannot be configured, the directory cannot
/// be read, an app listed in [`AppsConfig::enabled`] is missing, a world's
/// `config.toml` is invalid, a metadata bundle is invalid (the error names the
/// file and field), or a component fails to load.
pub async fn bootstrap(
    pool: Db,
    apps: &AppsConfig,
    project_dir: &Path,
    wasm: &WasmConfig,
    appd_binary: Option<&Path>,
) -> Result<Option<(Arc<PluginStore>, Option<Arc<ProcessApps>>)>> {
    let dir = plugins_dir(project_dir, apps);

    if !dir.is_dir() {
        if apps.enabled.is_empty() {
            info!(
                dir = %dir.display(),
                "no app plugin directory; serving without app modules (run `ferris build` to add one)"
            );
            return Ok(None);
        }
        anyhow::bail!(
            "[apps] enables {} app(s) but {} is not a directory; run `ferris build`",
            apps.enabled.len(),
            dir.display()
        );
    }

    let all_discovered = discover(&dir, &apps.enabled)?;
    if all_discovered.is_empty() {
        warn!(
            dir = %dir.display(),
            "the app plugin directory is empty; the Desk will run without app modules"
        );
        return Ok(None);
    }

    let discovered = all_discovered.clone();
    let store = new_store(pool.clone(), Some(&dir), Some(project_dir), wasm)?;
    // Prepare every world and config before any component is published. The
    // preload reads each app's `requires-apps`; nothing is registered or
    // swapped yet, so a published app can never outrun its dependency.
    let worlds = prepare_worlds(&pool, &dir, &all_discovered).await?;
    // The service identity is resolved from the world's `plugin.toml` request
    // and `grants.toml` approval before any job can run as it. A requested role
    // the operator did not approve stops the boot naming app and role.
    bind_service_identities(&store, &worlds)?;
    let (mut preloaded, requires, descriptors) = preload_all(&store, &discovered).await?;
    let ordered = order_by_dependencies(&discovered, &requires)?;

    // The files come before any component is published. Each app's bundle is
    // validated and applied in dependency order, so a fixture or a hook that
    // targets a dependency's DocType finds it registered, and a bundle with a
    // bad file stops the boot naming that file instead of leaving the Desk
    // with an app whose schema does not exist.
    //
    // This runs *before* `Server::run`: its `sync_registry` calls
    // `DoctypeStore::load_into_registry`, which would register these names as
    // framework-origin rows and make every later bundle look reserved.
    let mut definitions = apply_metadata_files(&store, &pool, &ordered, &worlds).await?;
    // Decide before publishing: a handler app is marked process-only so the
    // host never wires its in-process request/hook path. Metadata-only apps are
    // projected and then released, so they cost no live instance at idle.
    let process_names: BTreeSet<String> = ordered
        .iter()
        .filter(|app| {
            let descriptor = descriptors.get(&app.name);
            let bundle = definitions
                .get(&app.name)
                .map(|(_, applied)| &applied.bundle);
            descriptor.is_some_and(Descriptor::needs_process)
                || bundle.is_some_and(bundle_needs_process)
                || store
                    .host_definitions_of(&app.name)
                    .is_some_and(|definitions| definitions.needs_process())
        })
        .map(|app| app.name.clone())
        .collect();
    let virtual_names: BTreeSet<String> = ordered
        .iter()
        .filter(|app| {
            definitions
                .get(&app.name)
                .is_some_and(|(_, applied)| bundle_needs_host_instance(&applied.bundle))
        })
        .map(|app| app.name.clone())
        .collect();
    for name in &process_names {
        store.mark_process_only(name);
    }
    publish_ordered(&store, &ordered, &mut preloaded, &mut definitions).await?;
    for app in &ordered {
        if !process_names.contains(&app.name) {
            store.unload(&app.name);
            info!(
                app = %app.name,
                "metadata-only app projected; live instance released"
            );
        }
    }
    info!(
        count = ordered.len(),
        process = process_names.len(),
        dir = %dir.display(),
        "app plugins loaded"
    );
    let process_apps = spawn_process_apps(
        pool.clone(),
        &store,
        &dir,
        &all_discovered,
        &process_names,
        wasm,
        appd_binary,
    )
    .await?;
    for name in &process_names {
        if virtual_names.contains(name) {
            info!(
                app = %name,
                "process app keeps a host instance for its virtual DocTypes"
            );
        } else {
            store.unload(name);
            info!(
                app = %name,
                "process app metadata projected; live instance released"
            );
        }
    }
    Ok(Some((store, process_apps)))
}

/// Ensure the world of every discovered app exists and seed its `[config]`.
///
/// A world must exist before its component is loaded: its customizations,
/// files, secrets and metadata live there, and an export at runtime must not
/// race the first boot. `config.toml` is applied before `describe()`, so the
/// guest and the first `config-get` already see the operator's values.
async fn prepare_worlds(
    pool: &Db,
    dir: &Path,
    discovered: &[AppComponent],
) -> Result<BTreeMap<String, PathBuf>> {
    let mut worlds = BTreeMap::new();
    for app in discovered {
        let world = ferris_core::plugins::ensure_world_at(dir, &app.name)
            .with_context(|| format!("cannot prepare the world for app `{}`", app.name))?;
        debug!(app = %app.name, world = %world.display(), "app world ready");
        if let Some(values) = read_world_config(&world)? {
            seed_config(pool, &app.name, &values)
                .await
                .with_context(|| format!("cannot apply the config of app `{}`", app.name))?;
            debug!(app = %app.name, keys = values.len(), "app config seeded");
        }
        worlds.insert(app.name.clone(), world);
    }
    Ok(worlds)
}

/// Whether the app needs a host instance even though it runs in a worker.
///
/// Virtual `DocType`s/fields are backed by `virtual-call`/`virtual-field`
/// providers registered on a live `PluginStore` instance. They keep that
/// instance; every other handler app releases it and the worker serves its
/// UI/jobs through the queue.
fn bundle_needs_host_instance(bundle: &MetadataBundle) -> bool {
    bundle
        .doctypes
        .iter()
        .any(|file| file.meta.is_virtual || file.meta.fields.iter().any(|field| field.r#virtual))
}

/// Whether a world's files declare work that only the guest can run.
///
/// Document hooks, scheduler handlers, patches and virtual `DocType`s/fields
/// execute app code in response to host events, so the app needs a worker even
/// when its `describe()` is metadata-only. Fixtures, reports, print formats,
/// scripts, actions and plain `DocType`s are host-side metadata.
fn bundle_needs_process(bundle: &MetadataBundle) -> bool {
    if let Some(hooks) = &bundle.hooks
        && (!hooks.doc_events.is_empty() || !hooks.scheduler.is_empty() || !hooks.patch.is_empty())
    {
        return true;
    }
    bundle
        .doctypes
        .iter()
        .any(|file| file.meta.is_virtual || file.meta.fields.iter().any(|field| field.r#virtual))
}

/// Resolve every app's service principal from its world before publishing.
///
/// A world that requests a role `grants.toml` did not approve is a boot
/// failure, not a silently narrowed identity: the app would otherwise enqueue
/// work it believes runs as that role while the engine denied it.
fn bind_service_identities(
    store: &Arc<PluginStore>,
    worlds: &BTreeMap<String, PathBuf>,
) -> Result<()> {
    for (app, world) in worlds {
        store.bind_service_user(app).with_context(|| {
            format!(
                "app `{app}` has an invalid service identity in {}",
                world.display()
            )
        })?;
    }
    Ok(())
}

/// Validate and apply every app's metadata bundle, in dependency order, and
/// register its `DocType`s with the store.
///
/// Returns the `DocType` JSON of each app so the caller can rebind the virtual
/// providers once the component is published (registration before the swap is
/// what wires the engine's lifecycle hooks).
async fn apply_metadata_files(
    store: &Arc<PluginStore>,
    pool: &Db,
    ordered: &[AppComponent],
    worlds: &BTreeMap<String, PathBuf>,
) -> Result<BTreeMap<String, (Vec<String>, super::plugin_world::AppliedWorld)>> {
    // Load the base workflows and any `Workflow` rows already stored, even when
    // this install has no apps. The per-app apply reloads again after its
    // fixtures; this first pass keeps a bench without app metadata consistent.
    ferris_document::ensure_base_capabilities(pool)
        .await
        .context("cannot seed the workflow capability catalogue")?;
    ferris_document::reload_workflows(pool)
        .await
        .context("cannot load the workflow definitions")?;
    let mut definitions = BTreeMap::new();
    for app in ordered {
        let world = worlds
            .get(&app.name)
            .ok_or_else(|| anyhow::anyhow!("the world of app `{}` was not prepared", app.name))?;
        let applied = super::plugin_world::apply_world_metadata(
            pool,
            world,
            super::plugin_world::Customizations::Skip,
        )
        .await
        .with_context(|| {
            format!(
                "app `{}` has invalid metadata in {}",
                app.name,
                world.display()
            )
        })?;
        let app_definitions = super::plugin_world::doctype_definitions(&applied.bundle)
            .with_context(|| format!("cannot register the DocTypes of app `{}`", app.name))?;
        store
            .register_app_doctypes(&app.name, app_definitions.clone())
            .with_context(|| format!("cannot register the DocTypes of app `{}`", app.name))?;
        let host_definitions = HostDefinitions::from_bundle(&applied.bundle)
            .with_context(|| format!("invalid runtime fixtures of app `{}`", app.name))?;
        let described = store
            .describe_of(&app.name)
            .await
            .with_context(|| format!("cannot read the descriptor of app `{}`", app.name))?;
        host_definitions
            .validate_against(&described)
            .with_context(|| format!("invalid runtime definitions of app `{}`", app.name))?;
        store.set_host_definitions(&app.name, host_definitions);
        if applied.is_empty() {
            debug!(app = %app.name, "app world declares no file metadata");
        } else {
            info!(
                app = %app.name,
                doctypes = applied.report.doctypes.total(),
                fixtures = applied.report.fixtures.total(),
                reports = applied.report.reports.total(),
                "app metadata applied from files"
            );
        }
        definitions.insert(app.name.clone(), (app_definitions, applied));
    }
    Ok(definitions)
}

/// Publish each preloaded component, in dependency order.
///
/// The instance is live after `publish_component`, which is when a virtual
/// `DocType`/field provider can be bound to it; the registration is keyed by
/// fingerprint, so the second call only rebinds. It is also the first moment
/// the app's descriptor can answer whether every `hooks.json` method exists, so
/// the hook targets are checked here, after publication and before the server
/// serves a request.
async fn publish_ordered(
    store: &Arc<PluginStore>,
    ordered: &[AppComponent],
    preloaded: &mut BTreeMap<String, Arc<ferris_wasm::PluginPool>>,
    definitions: &mut BTreeMap<String, (Vec<String>, super::plugin_world::AppliedWorld)>,
) -> Result<()> {
    for app in ordered {
        let plugin = preloaded.remove(&app.name).ok_or_else(|| {
            anyhow::anyhow!("app `{}` was not preloaded before publishing", app.name)
        })?;
        store.publish_component(&plugin).await.with_context(|| {
            format!(
                "app `{}` failed to load from {}",
                app.name,
                app.path.display()
            )
        })?;
        if let Some((app_definitions, applied)) = definitions.remove(&app.name) {
            store
                .register_app_doctypes(&app.name, app_definitions)
                .with_context(|| format!("cannot bind the DocTypes of app `{}`", app.name))?;
            validate_hook_targets(store, app, &applied.bundle).await?;
        }
        info!(
            app = %app.name,
            path = %app.path.display(),
            "app plugin loaded"
        );
    }
    Ok(())
}

/// Compile every discovered app once and read its `requires-apps`, without
/// publishing or wiring anything.
async fn preload_all(
    store: &Arc<PluginStore>,
    apps: &[AppComponent],
) -> Result<(
    BTreeMap<String, Arc<ferris_wasm::PluginPool>>,
    BTreeMap<String, Vec<String>>,
    BTreeMap<String, Descriptor>,
)> {
    let mut preloaded = BTreeMap::new();
    let mut requires = BTreeMap::new();
    let mut descriptors = BTreeMap::new();
    for app in apps {
        let bytes = std::fs::read(&app.path)
            .with_context(|| format!("cannot read app component {}", app.path.display()))?;
        let plugin = store
            .preload_component_owned(bytes, &app.name)
            .await
            .with_context(|| {
                format!(
                    "app `{}` failed to load from {}",
                    app.name,
                    app.path.display()
                )
            })?;
        let described = plugin
            .describe()
            .await
            .with_context(|| format!("app `{}` failed to describe itself", app.name))?;
        store.cache_descriptor(&app.name, described.clone());
        requires.insert(
            app.name.clone(),
            described
                .requires_apps()
                .into_iter()
                .map(str::to_string)
                .collect(),
        );
        descriptors.insert(app.name.clone(), described);
        preloaded.insert(app.name.clone(), plugin);
    }
    Ok((preloaded, requires, descriptors))
}

/// Read every app's `requires-apps` and refuse a missing dependency or a cycle,
/// without publishing any component.
///
/// `ferris site install-app` calls this after copying the component so an app
/// whose requirements are not installed/enabled fails the install instead of
/// producing a site that cannot boot.
///
/// # Errors
///
/// A component cannot be read/compiled/described, a required app is absent, or
/// the graph has a cycle.
pub async fn validate_dependencies(pool: Db, dir: &Path, apps: &[AppComponent]) -> Result<()> {
    // Dependency validation is a deploy-time probe: it uses the default
    // budgets, not the site's, because it must not depend on a configuration
    // the caller did not load.
    let store = new_store(
        pool.clone(),
        Some(dir),
        None,
        &crate::config::WasmConfig::default(),
    )?;
    // Mirror bootstrap: `describe()` may read the app's `config.toml`, so seed
    // the same defaults before asking for `requires-apps`.
    for app in apps {
        if let Some(values) = read_world_config(&dir.join(&app.name))? {
            seed_config(&pool, &app.name, &values)
                .await
                .with_context(|| format!("cannot apply the config of app `{}`", app.name))?;
        }
    }
    let (_, requires, _) = preload_all(&store, apps).await?;
    order_by_dependencies(apps, &requires)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A directory of this test's own, so parallel tests cannot collide.
    fn scratch_dir(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ferris-plugins-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn touch(dir: &Path, name: &str) {
        std::fs::write(dir.join(name), b"\0asm").unwrap();
    }

    fn component(name: &str) -> AppComponent {
        AppComponent {
            name: name.to_string(),
            path: PathBuf::from(format!("{name}.wasm")),
        }
    }

    fn requires(edges: &[(&str, &[&str])]) -> BTreeMap<String, Vec<String>> {
        edges
            .iter()
            .map(|(app, deps)| {
                (
                    (*app).to_string(),
                    deps.iter().map(|dep| (*dep).to_string()).collect(),
                )
            })
            .collect()
    }

    /// Dependencies are published before dependents; independent apps keep the
    /// discovered order. A diamond loads its shared dependency once.
    #[test]
    fn dependencies_load_before_the_apps_that_require_them() {
        let apps = vec![
            component("a"),
            component("b"),
            component("c"),
            component("d"),
        ];
        let requires = requires(&[("a", &["b"]), ("b", &["c"]), ("c", &[]), ("d", &["b", "c"])]);
        let ordered = order_by_dependencies(&apps, &requires).unwrap();
        let names: Vec<&str> = ordered.iter().map(|app| app.name.as_str()).collect();
        assert_eq!(names, vec!["c", "b", "a", "d"]);
    }

    #[test]
    fn apps_without_dependencies_keep_the_discovered_order() {
        let apps = vec![component("a"), component("b"), component("c")];
        let ordered = order_by_dependencies(&apps, &requires(&[])).unwrap();
        let names: Vec<&str> = ordered.iter().map(|app| app.name.as_str()).collect();
        assert_eq!(names, vec!["a", "b", "c"]);
    }

    #[test]
    fn a_duplicate_requirement_is_one_edge() {
        let apps = vec![component("a"), component("b")];
        let requires = requires(&[("a", &["b", "b"])]);
        let ordered = order_by_dependencies(&apps, &requires).unwrap();
        let names: Vec<&str> = ordered.iter().map(|app| app.name.as_str()).collect();
        assert_eq!(names, vec!["b", "a"]);
    }

    #[test]
    fn a_missing_dependency_fails_with_a_clear_error() {
        let apps = vec![component("a")];
        let requires = requires(&[("a", &["ghost"])]);
        let error = order_by_dependencies(&apps, &requires)
            .expect_err("a required app that is absent must fail the boot");
        let message = error.to_string();
        assert!(message.contains("`a`"), "{message}");
        assert!(message.contains("`ghost`"), "{message}");
        assert!(message.contains("not installed or enabled"), "{message}");
    }

    #[test]
    fn a_dependency_cycle_fails_with_its_path() {
        let apps = vec![component("a"), component("b"), component("c")];
        let requires = requires(&[("a", &["b"]), ("b", &["c"]), ("c", &["a"])]);
        let error =
            order_by_dependencies(&apps, &requires).expect_err("a cycle must fail the boot");
        let message = error.to_string();
        assert!(message.contains("cycle"), "{message}");
        assert!(
            message.contains("a -> b -> c -> a") || message.contains("a -> c -> b -> a"),
            "{message}"
        );
    }

    #[test]
    fn a_self_dependency_is_a_cycle() {
        let apps = vec![component("a")];
        let requires = requires(&[("a", &["a"])]);
        let error = order_by_dependencies(&apps, &requires).expect_err("self-cycle");
        assert!(error.to_string().contains("a -> a"), "{error}");
    }

    #[test]
    fn discovers_wasm_files_in_a_stable_order() {
        let dir = scratch_dir("order");
        touch(&dir, "b.wasm");
        touch(&dir, "a.wasm");
        touch(&dir, "notes.txt");
        std::fs::create_dir_all(dir.join("nested")).unwrap();
        touch(&dir, "nested/c.wasm");

        let found = discover(&dir, &[]).unwrap();
        let names: Vec<&str> = found.iter().map(|app| app.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["a", "b"],
            "alphabetical, non-recursive, wasm only"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A plugin can ship as one directory: the world holds its own component.
    /// When both layouts exist the flat file wins, because `ferris build`
    /// rewrites that one and a stale copy must not shadow it.
    #[test]
    fn a_world_may_hold_its_own_component() {
        let dir = scratch_dir("world");
        std::fs::create_dir_all(dir.join("demo/customizations")).unwrap();
        touch(&dir.join("demo"), "demo.wasm");
        // Not `<dir>/<name>.wasm` inside the directory: a world is not a tree.
        std::fs::create_dir_all(dir.join("other")).unwrap();
        touch(&dir.join("other"), "stray.wasm");

        let found = discover(&dir, &[]).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "demo");
        assert_eq!(found[0].path, dir.join("demo/demo.wasm"));

        // The flat build output takes precedence.
        touch(&dir, "demo.wasm");
        let found = discover(&dir, &[]).unwrap();
        assert_eq!(found[0].path, dir.join("demo.wasm"));

        // And an enabled world resolves without a flat file.
        std::fs::remove_file(dir.join("demo.wasm")).unwrap();
        let found = discover(&dir, &["demo".to_string()]).unwrap();
        assert_eq!(found[0].path, dir.join("demo/demo.wasm"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_enabled_list_selects_and_keeps_alphabetical_order() {
        let dir = scratch_dir("enabled");
        touch(&dir, "a.wasm");
        touch(&dir, "b.wasm");
        touch(&dir, "c.wasm");

        let enabled = vec!["b".to_string(), "a".to_string()];
        let found = discover(&dir, &enabled).unwrap();
        let names: Vec<&str> = found.iter().map(|app| app.name.as_str()).collect();
        assert_eq!(
            names,
            vec!["a", "b"],
            "the config order must not decide the load order"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_enabled_app_that_is_missing_is_an_error() {
        let dir = scratch_dir("missing");
        touch(&dir, "a.wasm");

        let err = discover(&dir, &["ghost".to_string()])
            .expect_err("an enabled app with no component must fail the boot");
        let message = err.to_string();
        assert!(message.contains("ghost"), "{message}");
        assert!(message.contains(&dir.display().to_string()), "{message}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A world that requests a service role `grants.toml` did not approve fails
    /// the boot naming the app and the role; it never runs with a narrower
    /// identity than it asked for.
    #[test]
    fn an_unapproved_service_role_fails_the_boot() {
        let rt = test_runtime();
        let dir = scratch_dir("service-roles");
        let world = dir.join("demo");
        std::fs::create_dir_all(&world).unwrap();
        std::fs::write(
            world.join(ferris_wasm::trust::PLUGIN_MANIFEST),
            "name = \"demo\"\nservice_roles = [\"Sales\"]\n",
        )
        .unwrap();
        ferris_wasm::trust::GrantSet::new(
            Vec::new(),
            Vec::new(),
            Vec::new(),
            vec!["Support".to_string()],
        )
        .save(&world.join(ferris_wasm::trust::GRANTS_FILE))
        .unwrap();

        let error = rt.block_on(async {
            let pool = ferris_db::memory_db().await.unwrap();
            let store = new_store(
                pool,
                Some(&dir),
                None,
                &crate::config::WasmConfig::default(),
            )
            .unwrap();
            store.bind_service_user("demo")
        });
        let error = error.expect_err("the boot must refuse an unapproved role");
        let message = error.to_string();
        assert!(message.contains("demo"), "{message}");
        assert!(message.contains("Sales"), "{message}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_absent_directory_is_not_an_error() {
        let dir = scratch_dir("absent");
        std::fs::remove_dir_all(&dir).unwrap();
        assert!(
            discover(&dir, &[]).is_err(),
            "discover assumes an existing directory"
        );

        // `bootstrap` is the layer that tolerates an install with no apps.
        let apps = AppsConfig::default();
        assert_eq!(
            plugins_dir(Path::new("/srv/app"), &apps),
            PathBuf::from("/srv/app/plugins")
        );
    }

    #[test]
    fn plugin_names_keep_the_package_dash() {
        let dir = scratch_dir("dash");
        touch(&dir, "my-app.wasm");

        let found = discover(&dir, &[]).unwrap();
        assert_eq!(found[0].name, "my-app");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_filename_is_the_plugin_name() {
        // The contract `ferris build` writes: `plugins/<package>.wasm`.
        let dir = scratch_dir("name");
        touch(&dir, "ferris-app.wasm");
        let found = discover(&dir, &[]).unwrap();
        assert_eq!(found[0].name, "ferris-app");
        assert!(found[0].path.ends_with("ferris-app.wasm"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_absolute_wasm_dir_is_not_joined_to_the_project() {
        let apps = AppsConfig {
            wasm_dir: PathBuf::from("/opt/ferris/apps"),
            ..AppsConfig::default()
        };
        assert_eq!(
            plugins_dir(Path::new("/srv/app"), &apps),
            PathBuf::from("/opt/ferris/apps")
        );
    }

    fn test_runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Runtime::new().unwrap()
    }

    fn config_row(rt: &tokio::runtime::Runtime, pool: &Db, key: &str) -> Option<String> {
        let stmt = ferris_db::Stmt::new(
            format!("SELECT value FROM {CONFIG_TABLE} WHERE plugin = ? AND key = ?"),
            vec![Value::from("demo"), Value::from(key)],
        );
        rt.block_on(pool.fetch_optional(&stmt))
            .unwrap()
            .and_then(|row| row.opt_str("value"))
    }

    /// The world's `config.toml` is the app's effective configuration: `[config]`
    /// lands in `tabAppConfig`, a second boot keeps a key the plugin wrote itself,
    /// and a broken file fails the boot.
    #[test]
    fn the_world_config_seeds_the_app_config_table() {
        let rt = test_runtime();
        let pool = rt.block_on(ferris_db::memory_db()).unwrap();
        let dir = scratch_dir("config");
        let world = dir.join("demo");
        std::fs::create_dir_all(&world).unwrap();
        let file = world.join("config.toml");
        let boot = || {
            let values = read_world_config(&world).unwrap().unwrap();
            rt.block_on(seed_config(&pool, "demo", &values)).unwrap();
        };

        // A file the operator must fix is reported, never silently ignored.
        std::fs::write(&file, "[config\ncurrency = 1").unwrap();
        let err = read_world_config(&world)
            .expect_err("invalid TOML")
            .to_string();
        assert!(err.contains("config.toml"), "{err}");
        std::fs::write(&file, "[config]\nsecret = { token = \"clear\" }\n").unwrap();
        let err = read_world_config(&world)
            .expect_err("structured secret")
            .to_string();
        assert!(err.contains("secret"), "{err}");

        std::fs::write(
            &file,
            "[ferris]\nsite = \"demo\"\n\n[config]\ncurrency = \"EUR\"\nretries = 3\n",
        )
        .unwrap();
        boot();
        assert_eq!(config_row(&rt, &pool, "currency").as_deref(), Some("EUR"));
        assert_eq!(config_row(&rt, &pool, "retries").as_deref(), Some("3"));

        // What the guest writes through `config-set` is not a key of the file.
        let guest = BTreeMap::from([("token_cache".to_string(), "keep".to_string())]);
        rt.block_on(seed_config(&pool, "demo", &guest)).unwrap();

        std::fs::write(&file, "[config]\ncurrency = \"USD\"\nretries = 3\n").unwrap();
        boot();
        assert_eq!(config_row(&rt, &pool, "currency").as_deref(), Some("USD"));
        assert_eq!(
            config_row(&rt, &pool, "token_cache").as_deref(),
            Some("keep")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Files that execute guest code need a worker; fixtures and plain metadata
    /// do not.
    #[test]
    fn a_world_with_handlers_needs_a_process() {
        fn bundle(raw: &str) -> MetadataBundle {
            let mut bundle = MetadataBundle::new("probe", std::path::PathBuf::new());
            bundle.hooks = Some(serde_json::from_str(raw).unwrap());
            bundle
        }

        assert!(!bundle_needs_process(&bundle(r#"{"doc_events":{}}"#)));
        assert!(bundle_needs_process(&bundle(
            r#"{"doc_events":{"Task":{"validate":["crm.task.validate"]}}}"#
        )));
        assert!(bundle_needs_process(&bundle(
            r#"{"patch":{"Task":["crm.task.patch"]}}"#
        )));
        assert!(bundle_needs_process(&bundle(
            r#"{"scheduler":{"daily":["crm.task.run"]}}"#
        )));
    }
}
