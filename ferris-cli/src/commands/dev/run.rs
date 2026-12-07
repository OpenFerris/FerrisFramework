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
use ferris_appd::sandbox::Sandbox;
use ferris_appd::supervisor::{AppQueue, DEFAULT_APP_NICE};

use super::artifact::artifact_is_current;
use super::desk::ensure_desk_bundle;
use super::project::{
    app_core_wasm_path, build_app_wasm, check_ferris_project, load_plugin, rebuild_and_reload,
    resolve_wasm_target,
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

    // `ferris dev` now boots a process-isolated app in its own worker instead of
    // refusing it. Other apps configured as `isolation = "process"` that are not
    // the one being developed are still a `serve` concern: dev builds and
    // publishes a single artifact, so it cannot start their workers here.
    let process_app_names: Vec<String> = config
        .wasm
        .process_apps()
        .map(|(name, _)| name.to_string())
        .collect();
    let is_process_app = process_app_names.iter().any(|name| name == &package_name);
    let other_process_apps: Vec<String> = process_app_names
        .iter()
        .filter(|name| name.as_str() != package_name)
        .cloned()
        .collect();
    if !other_process_apps.is_empty() {
        warn!(
            "process-isolated apps other than the current one are only booted by \
             `ferris serve`; use serve or set isolation = in-process for dev: {}",
            other_process_apps.join(", ")
        );
    }

    // 3. Build the app to a wasm component. The target it declared decides
    // both the `cargo build --target` and where the artifact is read from.
    let target = build_app_wasm(&project_dir, &package_name, !verbose)?;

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
        Some(&plugin_boot::plugins_dir(&project_dir, &config.apps)),
        Some(&project_dir),
        &config.wasm,
    )?;

    // 6. Load the initial component, registering its DocTypes + lifecycle
    // events as part of publishing it. A process-isolated app keeps the store
    // metadata-only (UI/assets/DocTypes) and must be marked before `load_plugin`
    // so its in-process lifecycle hooks are not installed; execution lives in
    // the worker spawned below.
    if is_process_app {
        plugins.mark_process_only(&package_name);
    }
    load_plugin(
        &runtime_handle,
        &plugins,
        &project_dir,
        &package_name,
        &config.apps,
        &target,
    )?;

    // 6b. For a process-isolated app, spawn its worker now that the store carries
    // its metadata/UI projection. The router picks it up through
    // `settings.process_apps` and mounts its methods/routes at boot.
    let process_apps = if is_process_app {
        let app_config = config
            .wasm
            .apps
            .get(&package_name)
            .cloned()
            .unwrap_or_default();
        let appd = default_appd_binary()?;
        let worlds_dir = plugin_boot::plugins_dir(&project_dir, &config.apps);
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
        info!(app = %package_name, "process-isolated app started");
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
                    if is_process_app {
                        if let Err(e) = rebuild_and_reload(
                            &reload_runtime,
                            &plugins,
                            &project_dir,
                            &package_name,
                            &reload_config.apps,
                            verbose,
                        ) {
                            error!("Hot-reload failed: {e:#}; the previous worker keeps serving");
                            return;
                        }
                        let app_config = reload_config
                            .wasm
                            .apps
                            .get(&package_name)
                            .cloned()
                            .unwrap_or_default();
                        let worlds_dir =
                            plugin_boot::plugins_dir(&project_dir, &reload_config.apps);
                        let Some(appd) = reload_binary.as_deref() else {
                            error!(
                                "ferris-appd is not available; the previous worker keeps serving"
                            );
                            return;
                        };
                        let reload_target = resolve_wasm_target(&project_dir, &package_name);
                        match start_process_queue(
                            &reload_runtime,
                            &reload_pool,
                            appd,
                            &project_dir,
                            &reload_target,
                            &package_name,
                            &app_config,
                            &worlds_dir,
                        ) {
                            Ok(queue) => {
                                if let Some(apps) = &reload_process_apps {
                                    apps.replace(ProcessApp {
                                        name: package_name.clone(),
                                        caller: Arc::new(queue),
                                    });
                                    info!(app = %package_name, "process worker hot-reloaded");
                                }
                            }
                            Err(e) => error!("Process worker reload failed: {e:#}"),
                        }
                        return;
                    }
                    if let Err(e) = rebuild_and_reload(
                        &reload_runtime,
                        &plugins,
                        &project_dir,
                        &package_name,
                        &reload_config.apps,
                        verbose,
                    ) {
                        // Preserve the anyhow chain (`{e:#}`): `{}` prints only the
                        // outermost context and hides why the build or load failed.
                        error!("Hot-reload failed: {e:#}; the previous plugin keeps serving");
                    } else {
                        info!("Hot-reload successful");
                    }
                },
                || {
                    if is_process_app {
                        // Claim the artifact is current so the watcher does not
                        // schedule a second, redundant rebuild for the same burst.
                        true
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
    let host_api = ferris_appd::host_rpc::host_api(pool.clone())?;
    let core_wasm = app_core_wasm_path(project_dir, target, package_name, "dev");
    let sandbox = if app_config.sandbox {
        Sandbox::Bubblewrap {
            world: worlds_dir.join(package_name),
            ro_binds: Vec::new(),
            unshare_net: true,
        }
    } else {
        Sandbox::None
    };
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
        sandbox,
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
