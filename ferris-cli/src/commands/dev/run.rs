//! Entry point of `ferris dev`.

use anyhow::Result;
use ferris_server::{ServerRole, ServerRoles};
use std::sync::Arc;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;
use tracing::{error, info, warn};

use crate::commands::plugin_boot;
use crate::commands::{DevArgs, serve};
use crate::config::CliConfig;

use ferris_appd::cgroup::{Cgroup, CgroupLimits};
use ferris_appd::registry::{ProcessApp, ProcessApps};
use ferris_appd::supervisor::{AppQueue, DEFAULT_APP_NICE};

use super::artifact::artifact_is_current;
use super::desk::ensure_desk_bundle;
use super::project::{
    app_core_wasm_path, build_app_wasm, check_ferris_project, dev_worlds_root, load_plugin,
    rebuild_and_reload, resolve_wasm_target,
};
use super::seed::seed_dev_admin;
use super::watch::{start_watcher, watch_and_reload};

#[allow(clippy::too_many_lines)]
pub fn run(args: DevArgs, config: &CliConfig, verbose: bool) -> Result<()> {
    // Development shares `serve`/`run` auth settings; `dev_config` only
    // clones them and the dev profile relaxes the cookie to the plain name.
    let mut config = super::dev_config(config);

    // A site rewrites the process-wide data locations before anything reads
    // them, and installs its `Host` allow-list. It is applied *before* the
    // frontend handoff so the supervisor's `settings_for` and the child that
    // re-enters this same function both serve the site, not the project.
    if let Some(name) = args.site.as_deref() {
        crate::commands::site::apply_site_by_name(&mut config, name)?;
    }

    // Resolve the app before anything reads the working directory: starting at
    // the bench root (`ferris dev --app billing`, or the only app in `apps/`)
    // moves to the app directory once, so the build, watcher, Desk bundle
    // and frontend supervisor all see the same crate.
    let app_dir = crate::commands::build::resolve_app_dir(&config, args.app.as_deref())?;
    let invocation = std::env::current_dir()?;
    if invocation != app_dir {
        std::env::set_current_dir(&app_dir)?;
    }
    config.source.project_dir.clone_from(&app_dir);
    // The catalogue is a bench-level path; pin it before `plugins_dir` joins a
    // relative `wasm_dir` inside the app. A `--site` already set an absolute
    // instance root, which must win.
    if args.site.is_none() && config.apps.wasm_dir.is_relative() {
        config.apps.wasm_dir = config.source.bench_root.join(&config.apps.wasm_dir);
    }

    // 1. Verify we're in a ferris project
    let project_dir = std::env::current_dir()?;
    check_ferris_project(&project_dir)?;

    // 2. Read package name from Cargo.toml
    let package_name = crate::commands::build::package_name(&project_dir)?;
    info!("Detected app: {}", package_name);

    // Runtime worlds are projections of `<project>/world`; keep them out of a
    // bench's source `apps/<app>/` directory.
    let worlds_dir = dev_worlds_root(
        &project_dir,
        &config.source.bench_root,
        &package_name,
        &config.apps,
    );
    info!(dir = %worlds_dir.display(), "app runtime worlds");

    // 3. Build the app to a wasm component. The target it declared decides
    // both the `cargo build --target` and where the artifact is read from.
    let target = build_app_wasm(
        &project_dir,
        &package_name,
        !verbose,
        config.wasm.backtraces,
    )?;

    // 3b. The Desk is the Solid SPA: make sure its bundle exists (build it with
    // Bun on the first run). The server serves it at `/`, so the URL printed
    // below is the Desk itself.
    ensure_desk_bundle()?;

    // 4. Prepare server settings (roles + database from project config)
    let mut roles = vec![
        ServerRole::Api.as_str().to_string(),
        ServerRole::Realtime.as_str().to_string(),
        // A dev app demonstrates `handle_job` and cron, so the process that
        // serves it must also run the worker and the scheduler.
        ServerRole::Worker.as_str().to_string(),
        ServerRole::Scheduler.as_str().to_string(),
    ];
    if !args.no_desk {
        roles.push(ServerRole::Web.as_str().to_string());
    }
    let roles = ServerRoles::parse(&roles)?;
    let mut settings = serve::settings_for(args.host.clone(), args.port, roles, &config)?;
    // Locale files are part of the app's hot-reloaded metadata: keep a shared
    // catalogue handle and the root they come from so a reload replaces the
    // messages in every router/API clone instead of waiting for a restart.
    let reload_catalogue_root = serve::default_catalogue_root(&config);
    let reload_i18n = settings.i18n.clone();

    // 5. One runtime for the whole startup path: the pool, the admin seeding and
    // the plugin load all need it, and building one per call would spawn sets of
    // worker threads only to drop them again. The guest calls themselves are
    // futures now, so no thread is parked while one runs.
    let runtime_handle = Arc::new(crate::runtime::server_runtime()?);
    let pool = runtime_handle.block_on(ferris_db::create_pool(&settings.database))?;

    // 5b. Seed a default operator so the Desk login works out of the box in
    // dev. No-op when the users table already has an account.
    seed_dev_admin(&runtime_handle, &pool)?;

    // Store policy (compile cache, epoch interrupts) lives in `plugin_boot`, so
    // dev and production instantiate the same runtime the same way.
    let plugins = plugin_boot::new_store(
        pool.clone(),
        Some(&worlds_dir),
        Some(&project_dir),
        &config.wasm,
    )?;

    // 6. Load the initial component, registering its DocTypes + lifecycle
    // events as part of publishing it. The load decides from `describe()` and
    // the world's files whether the app needs a worker; a metadata-only app is
    // projected and released instead.
    let is_process_app = load_plugin(
        &runtime_handle,
        &plugins,
        &project_dir,
        &worlds_dir,
        &package_name,
        &target,
    )?;
    let runtime_world = worlds_dir.join(&package_name);
    let applied_docperm = runtime_handle.block_on(crate::commands::site::docperm::apply_world(
        &pool,
        &runtime_world,
    ))?;
    if applied_docperm > 0 {
        info!(app = %package_name, rows = applied_docperm, "docperm applied from world/docperm.toml");
    }

    // 6b. For a handler app, spawn its worker now that the store carries its
    // metadata/UI projection. The router picks it up through
    // `settings.process_apps` and mounts its methods/routes at boot.
    let process_apps = if is_process_app {
        let app_config = config
            .wasm
            .apps
            .get(&package_name)
            .cloned()
            .unwrap_or_default();
        let appd = default_appd_binary()?;
        let queue = start_process_queue(
            &runtime_handle,
            &pool,
            &appd,
            &project_dir,
            &target,
            &package_name,
            &app_config,
            &worlds_dir,
        )?;
        let queue = plugin_boot::enrich_process_queue(queue, &plugins, &package_name);
        info!(app = %package_name, "process app started (handlers detected)");
        Some(ProcessApps::new(vec![ProcessApp {
            name: package_name.clone(),
            caller: Arc::new(queue),
        }]))
    } else {
        None
    };

    // 7. Set up file watcher for hot-reload
    let (tx, rx) = mpsc::channel();
    let _watcher = start_watcher(&project_dir, tx)?;

    // Store host/port for browser opening (before move)
    let host = args.host.clone();
    let port = args.port;

    settings.plugins = Some(plugins.clone());
    let reload_process_apps = process_apps.clone();
    settings.process_apps = process_apps;
    settings.pool = Some(pool.clone());

    // The desk bundle is rewritten in place while this server runs, so `/pkg`
    // must not be cached by the browser (see `ServerSettings::dev`).
    settings.dev = true;

    // 8. Spawn hot-reload task (std thread, since we're not in tokio runtime yet)
    let reload_runtime = runtime_handle;
    // The watcher outlives `run`, so it needs its own copy of the grant
    // decision: a reload must re-apply the operator's `[apps]` policy, not the
    // one that happened to be around when the thread was spawned.
    let reload_config = config.clone();
    let reload_pool = pool;
    let reload_binary = default_appd_binary().ok();
    let reload_worlds_dir = worlds_dir.clone();
    // The reload runs a wasm load (describe + metadata) outside the server
    // runtime. A plain `thread::spawn` gets the 2 MiB default and overflows in
    // a debug build; use the same stack the runtime workers get.
    thread::Builder::new()
        .name("ferris-reload".to_string())
        .stack_size(crate::runtime::worker_stack_bytes())
        .spawn(move || {
            watch_and_reload(
                &rx,
                |event| info!("Change detected: {event:?}"),
                || {
                    let needs_process = match rebuild_and_reload(
                        &reload_runtime,
                        &plugins,
                        &project_dir,
                        &reload_worlds_dir,
                        &package_name,
                        verbose,
                        reload_config.wasm.backtraces,
                    ) {
                        Ok(needs_process) => needs_process,
                        Err(e) => {
                            error!("Hot-reload failed: {e:#}; the previous plugin keeps serving");
                            return;
                        }
                    };
                    let fresh_i18n = serve::build_i18n(
                        &reload_config.i18n,
                        reload_catalogue_root.as_deref(),
                    );
                    reload_i18n.replace_with(&fresh_i18n);
                    info!("App translation catalogues reloaded");
                    let runtime_world = reload_worlds_dir.join(&package_name);
                    match reload_runtime.block_on(
                        crate::commands::site::docperm::apply_world(
                            &reload_pool,
                            &runtime_world,
                        ),
                    ) {
                        Ok(rows) if rows > 0 => {
                            info!(app = %package_name, rows, "docperm applied from world/docperm.toml")
                        }
                        Ok(_) => {}
                        Err(e) => {
                            error!("Could not apply world/docperm.toml: {e:#}; the previous permissions keep serving")
                        }
                    }
                    if needs_process {
                        let app_config = reload_config
                            .wasm
                            .apps
                            .get(&package_name)
                            .cloned()
                            .unwrap_or_default();
                        let Some(appd) = reload_binary.as_deref() else {
                            error!(
                                "ferris-appd is not available; the previous worker keeps serving"
                            );
                            return;
                        };
                        let reload_target = resolve_wasm_target(&project_dir, &package_name);
                        let Some(apps) = &reload_process_apps else {
                            warn!(
                                app = %package_name,
                                "the app now declares handlers; restart `ferris dev` so the router mounts its methods/routes and starts its worker"
                            );
                            return;
                        };
                        match start_process_queue(
                            &reload_runtime,
                            &reload_pool,
                            appd,
                            &project_dir,
                            &reload_target,
                            &package_name,
                            &app_config,
                            &reload_worlds_dir,
                        ) {
                            Ok(queue) => {
                                let queue = plugin_boot::enrich_process_queue(
                                    queue,
                                    &plugins,
                                    &package_name,
                                );
                                apps.replace(ProcessApp {
                                    name: package_name.clone(),
                                    caller: Arc::new(queue),
                                });
                                info!(app = %package_name, "process worker hot-reloaded");
                            }
                            Err(e) => error!("Process worker reload failed: {e:#}"),
                        }
                        return;
                    }
                    if let Some(apps) = &reload_process_apps
                        && apps.remove(&package_name)
                    {
                        warn!(
                            app = %package_name,
                            "the app is now metadata-only; its worker was stopped — restart `ferris dev` to unmount its old routes"
                        );
                    }
                    info!("Hot-reload successful (metadata-only)");
                },
                || {
                    if is_process_app {
                        // The worker replacement can outlast a metadata edit
                        // under `world/`. Let the watcher run one catch-up pass
                        // for an edit that landed during the reload instead of
                        // dropping it; `watch_and_reload` bounds this to a
                        // single extra pass per burst.
                        false
                    } else {
                        artifact_is_current(&project_dir, &package_name)
                    }
                },
            );
        })?;
    // 9. Open browser if requested
    if args.open {
        let url = format!("http://{}:{}", host, port);
        thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(1200));
            info!("opening {}", url);
            let _ = open::that(&url);
        });
    }

    info!("Starting development server on {}:{}", host, port);
    info!(database = %settings.database.name, "using shared project database");
    serve::start(settings, &config)
}

/// Start (or restart) one process app's queue from a built component.
#[allow(clippy::too_many_arguments)]
fn start_process_queue(
    runtime: &tokio::runtime::Runtime,
    pool: &ferris_db::Db,
    appd: &std::path::Path,
    project_dir: &std::path::Path,
    target: &str,
    package_name: &str,
    app_config: &crate::config::AppRuntimeConfig,
    worlds_dir: &std::path::Path,
) -> anyhow::Result<AppQueue> {
    let host_api = ferris_appd::host_rpc::host_api(pool.clone(), None)?;
    let core_wasm = app_core_wasm_path(project_dir, target, package_name, "dev");
    let cgroup = app_config.cgroup_root.as_deref().and_then(|root| {
        Cgroup::new(std::path::Path::new(root), package_name)
            .map_err(|error| {
                warn!(app = %package_name, %error, "process cgroup unavailable; using nice only");
            })
            .ok()
    });
    runtime.block_on(AppQueue::start_with(
        appd,
        core_wasm,
        package_name,
        host_api,
        app_config.nice.unwrap_or(DEFAULT_APP_NICE),
        app_config
            .call_timeout_ms
            .map(std::time::Duration::from_millis),
        cgroup,
        CgroupLimits::default(),
        Some(worlds_dir.to_path_buf()),
    ))
}

/// The `ferris-appd` binary: `FERRIS_APPD_BIN` or a sibling of this executable.
fn default_appd_binary() -> anyhow::Result<std::path::PathBuf> {
    use anyhow::Context;
    if let Some(path) = std::env::var_os("FERRIS_APPD_BIN") {
        return Ok(std::path::PathBuf::from(path));
    }
    let current = std::env::current_exe().context("resolve the current executable")?;
    let sibling = current.with_file_name("ferris-appd");
    if sibling.is_file() {
        return Ok(sibling);
    }
    anyhow::bail!(
        "ferris-appd is not next to {}; install it or set FERRIS_APPD_BIN",
        current.display()
    )
}
