//! Project detection and the wasm build/reload cycle.

use anyhow::{Context, Result};
use ferris_wasm::PluginStore;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tracing::info;

use crate::commands::plugin_boot::{self, AppComponent};
use crate::wasm_target;

pub(crate) fn check_ferris_project(dir: &Path) -> Result<()> {
    if !dir.join("Cargo.toml").exists() {
        anyhow::bail!("Not a Ferris project (Cargo.toml not found). Run 'ferris new' first.");
    }
    if !dir.join("wit").join("ferris.wit").exists() {
        anyhow::bail!(
            "Not a Ferris app project (wit/ferris.wit not found). Run 'ferris new' inside the app directory."
        );
    }
    Ok(())
}

/// Build the app for the target it declares and return that target, so the
/// caller instantiates the artifact this build wrote.
pub(crate) fn build_app_wasm(
    project_dir: &Path,
    package_name: &str,
    quiet: bool,
    debug_info: bool,
) -> Result<String> {
    let target = resolve_wasm_target(project_dir, package_name);
    info!("Building app {} ({target})...", package_name);
    let mut cmd = std::process::Command::new("cargo");
    cmd.current_dir(project_dir)
        .args(["build", "--target", &target, "--profile", "dev"]);
    if !debug_info {
        // Dev components are not shipped: DWARF is ~80% of a large component
        // and the host and the worker both retain the bytes. Backtraces are the
        // only consumer, so `[wasm] backtraces = true` keeps them.
        cmd.env("CARGO_PROFILE_DEV_DEBUG", "0");
    }
    if quiet {
        cmd.arg("--quiet");
    }
    let status = cmd.status()?;
    if !status.success() {
        anyhow::bail!("WASM build failed");
    }
    Ok(target)
}

/// The component target for this app: its declared triple, else the one its
/// artifacts live under, else `wasm32-wasip3`. See [`crate::wasm_target`].
pub(crate) fn resolve_wasm_target(project_dir: &Path, package_name: &str) -> String {
    wasm_target::resolve_component_target(project_dir, &target_dir(project_dir), package_name)
}

/// Path to the app's compiled core wasm module for `target`.
///
/// Cargo writes the `dev` profile to `debug`, and names the file after the crate
/// rather than the package, so `my-app` lands in `my_app.wasm`. Both spellings
/// used to live in two identical functions here, one of which forgot the dash
/// rule: that is how `ferris build` came to look for `my-app.wasm` and fail.
///
/// The target directory is **not** assumed to be `<project>/target`: Cargo
/// honours `CARGO_TARGET_DIR`, which is how a bench shares one build cache
/// across apps (and how CI points at a mounted volume). See [`target_dir`].
pub(crate) fn app_core_wasm_path(
    project_dir: &Path,
    target: &str,
    package_name: &str,
    profile: &str,
) -> PathBuf {
    app_core_wasm_path_in(&target_dir(project_dir), target, package_name, profile)
}

/// The directory Cargo used for this project's build artifacts.
///
/// `CARGO_TARGET_DIR` wins, absolute as given and relative to the project (the
/// directory Cargo is invoked from). Without it, Cargo's default is
/// `<project>/target`.
pub(crate) fn target_dir(project_dir: &Path) -> PathBuf {
    target_dir_from(project_dir, std::env::var_os("CARGO_TARGET_DIR"))
}

/// [`target_dir`] with the environment value supplied, so tests never mutate
/// the process-wide environment.
pub(super) fn target_dir_from(
    project_dir: &Path,
    cargo_target_dir: Option<std::ffi::OsString>,
) -> PathBuf {
    let Some(raw) = cargo_target_dir.filter(|value| !value.is_empty()) else {
        return project_dir.join("target");
    };
    let path = PathBuf::from(raw);
    if path.is_absolute() {
        path
    } else {
        // `cargo build` runs with `current_dir(project_dir)`, so a relative
        // `CARGO_TARGET_DIR` is relative to the app, not to the shell that
        // launched `ferris dev`.
        project_dir.join(path)
    }
}

/// [`app_core_wasm_path`] over an explicit target directory.
pub(super) fn app_core_wasm_path_in(
    target_dir: &Path,
    target: &str,
    package_name: &str,
    profile: &str,
) -> PathBuf {
    wasm_target::component_path(target_dir, target, package_name, profile)
}

/// Runtime-world root used by `ferris dev`.
///
/// The durable source is always `<app>/world`, never the runtime world. In a
/// standalone app the runtime world sits under `[apps] wasm_dir` (by default
/// `plugins/<app>`), separate from the source. In a bench the catalogue
/// `apps/<app>/` is the source app directory itself, so writing runtime data
/// there would duplicate `world/`; dev keeps its runtime world under
/// `<bench>/plugins/<app>` instead.
pub(crate) fn dev_worlds_root(
    project_dir: &Path,
    bench_root: &Path,
    package_name: &str,
    apps: &ferris_core::AppsConfig,
) -> PathBuf {
    let configured = plugin_boot::plugins_dir(project_dir, apps);
    let runtime_world = configured.join(package_name);
    if runtime_world == project_dir
        || runtime_world == project_dir.join(ferris_core::site::TEMPLATE_WORLD)
    {
        bench_root.join("plugins")
    } else {
        configured
    }
}

/// Publish the component and return whether it needs its own process.
pub(crate) fn load_plugin(
    rt: &tokio::runtime::Runtime,
    plugins: &Arc<PluginStore>,
    project_dir: &Path,
    worlds_root: &Path,
    package_name: &str,
    target: &str,
) -> Result<bool> {
    let core_wasm = app_core_wasm_path(project_dir, target, package_name, "dev");
    if !core_wasm.exists() {
        anyhow::bail!(
            "Core wasm not found at {}. Build first.",
            core_wasm.display()
        );
    }

    // The runtime world is a projection of the app's durable `world/`: mirror
    // the metadata there before validating/applying it. Data, files and
    // secrets stay runtime-only in the mirror.
    let world = ferris_core::plugins::ensure_world_at(worlds_root, package_name)
        .with_context(|| format!("cannot prepare the world for app `{package_name}`"))?;
    crate::commands::plugin_world::ship_metadata(project_dir, &world).with_context(|| {
        format!(
            "cannot apply the app world of `{package_name}` from {}",
            project_dir
                .join(ferris_core::site::TEMPLATE_WORLD)
                .display()
        )
    })?;
    tracing::debug!(app = %package_name, world = %world.display(), "app world ready");

    // Same publication path as `ferris serve` (compile → register DocTypes and
    // lifecycle events → publish), so a component cannot pass in dev and fail
    // in production for a reason that belongs to the boot order.
    let needs_process = rt.block_on(plugin_boot::load(
        plugins,
        &AppComponent {
            name: package_name.to_string(),
            path: core_wasm,
        },
    ))?;

    // Development has no `grants.toml`: trust what the component declares so a
    // dev app can exercise its optional surfaces without an install step. This
    // is deliberately dev-only and never runs in `serve`/`run`. The store flag
    // makes a trap recovery re-apply the same approval to the rebuilt instance.
    plugins.set_dev_trust_declared(true);
    if let Some(pool) = plugins.get(package_name) {
        rt.block_on(pool.approve_declared_grants());
        tracing::warn!(
            app = %package_name,
            "development mode trusts every capability and declared HTTP host; no grants.toml is required"
        );
    }
    Ok(needs_process)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn rebuild_and_reload(
    rt: &tokio::runtime::Runtime,
    plugins: &Arc<PluginStore>,
    project_dir: &Path,
    worlds_root: &Path,
    package_name: &str,
    verbose: bool,
    debug_info: bool,
) -> Result<bool> {
    let target = build_app_wasm(project_dir, package_name, !verbose, debug_info)?;
    let needs_process = load_plugin(rt, plugins, project_dir, worlds_root, package_name, &target)?;
    // The router table is built once at boot, so a route the new component
    // declares is not mounted until `ferris dev` restarts.
    tracing::warn!(
        app = %package_name,
        "hot reload replaced the component; routes declared only by the new component are not mounted until restart"
    );
    Ok(needs_process)
}
