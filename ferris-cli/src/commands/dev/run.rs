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

use super::artifact::artifact_is_current;
use super::desk::ensure_desk_bundle;
use super::project::{build_app_wasm, check_ferris_project, load_plugin, rebuild_and_reload};
use super::seed::seed_dev_admin;
use super::watch::{start_watcher, watch_and_reload};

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
    config.source.project_dir = app_dir.clone();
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

    // Process-isolated apps are booted only by `ferris serve`: `dev` runs the
    // current app in-process and cannot publish a process-isolated one that way.
    let process_app_names: Vec<String> = config
        .wasm
        .process_apps()
        .map(|(name, _)| name.to_string())
        .collect();
    if !process_app_names.is_empty() {
        warn!(
            "process-isolated apps are only booted by `ferris serve`; use serve or set \
             isolation = in-process for dev: {}",
            process_app_names.join(", ")
        );
    }
    if process_app_names.iter().any(|name| name == &package_name) {
        return Err(anyhow::anyhow!(
            "process-isolated apps are only booted by `ferris serve`; use serve or set \
             isolation = in-process for dev"
        ));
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
    // events as part of publishing it.
    load_plugin(
        &runtime_handle,
        &plugins,
        &project_dir,
        &package_name,
        &config.apps,
        &target,
    )?;

    // 7. Set up file watcher for hot-reload
    let (tx, rx) = mpsc::channel();
    let _watcher = start_watcher(&project_dir, tx)?;

    // Store host/port for browser opening (before move)
    let host = args.host.clone();
    let port = args.port;

    settings.plugins = Some(plugins.clone());
    settings.pool = Some(pool);

    // The desk bundle is rewritten in place while this server runs, so `/pkg`
    // must not be cached by the browser (see `ServerSettings::dev`).
    settings.dev = true;

    // 8. Spawn hot-reload task (std thread, since we're not in tokio runtime yet)
    let reload_runtime = runtime_handle.clone();
    // The watcher outlives `run`, so it needs its own copy of the grant
    // decision: a reload must re-apply the operator's `[apps]` policy, not the
    // one that happened to be around when the thread was spawned.
    let reload_apps = config.apps.clone();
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
                    if let Err(e) = rebuild_and_reload(
                        &reload_runtime,
                        &plugins,
                        &project_dir,
                        &package_name,
                        &reload_apps,
                        verbose,
                    ) {
                        // Preserve the anyhow chain (`{e:#}`): `{}` prints only the
                        // outermost context and hides why the build or load failed.
                        error!("Hot-reload failed: {e:#}; the previous plugin keeps serving");
                    } else {
                        info!("Hot-reload successful");
                    }
                },
                || artifact_is_current(&project_dir, &package_name),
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
