//! Build command: compile the app crate to its component target
//! (`wasm32-wasip3` by default, `wasm32-wasip2` for apps that still declare it)
//! and deposit it in `plugins/<name>.wasm`.

use super::*;
use crate::config::CliConfig;
use crate::project;
use ferris_wasm::load_component;
use std::fs;
use std::path::{Path, PathBuf};
use tracing::info;

pub fn run(args: super::BuildArgs, config: &CliConfig) -> Result<()> {
    let app_dir = resolve_app_dir(config, args.app.as_deref())?;
    project::check_project_exists(&app_dir)?;

    let package_name = build_plugin(&app_dir, &args.profile, config.wasm.backtraces)?;
    write_package(&app_dir, &package_name)?;
    info!(
        "Build completed successfully! Catalogue package: {}/{package_name}.wasm",
        app_dir.display()
    );

    if let Some(out_dir) = args.out_dir.clone() {
        copy_artifacts(&app_dir, &out_dir, &package_name, &args.profile)?;
    }
    Ok(())
}

/// Locate the app the command operates on: `--app`, the current app directory,
/// or the only app under `<bench>/apps`.
pub(crate) fn resolve_app_dir(config: &CliConfig, requested: Option<&str>) -> Result<PathBuf> {
    if let Some(name) = requested {
        let dir = config.source.bench_root.join("apps").join(name);
        if !dir.join("Cargo.toml").is_file() {
            anyhow::bail!(
                "app `{name}` not found at {}; run `ferris new {name}` first",
                dir.display()
            );
        }
        return Ok(dir);
    }

    let project_dir = config.source.project_dir.clone();
    if project_dir.join("Cargo.toml").is_file() {
        return Ok(project_dir);
    }

    let apps_dir = config.source.bench_root.join("apps");
    let mut apps: Vec<PathBuf> = std::fs::read_dir(&apps_dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.join("Cargo.toml").is_file())
                .collect()
        })
        .unwrap_or_default();
    apps.sort();
    match apps.len() {
        1 => Ok(apps.remove(0)),
        0 => anyhow::bail!(
            "no app found under {}; run `ferris new <name>` or `ferris build --app <name>`",
            apps_dir.display()
        ),
        _ => {
            let names: Vec<String> = apps
                .iter()
                .filter_map(|path| {
                    path.file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                })
                .collect();
            anyhow::bail!(
                "several apps under {} ({}); run `ferris build --app <name>` or cd into apps/<name>",
                apps_dir.display(),
                names.join(", ")
            )
        }
    }
}

/// Write the catalogue package next to the source.
///
/// `ferris site install-app` reads exactly this shape (`plugin.toml`,
/// `<app>.wasm`, `world/`), so a build produces something installable.
/// `world/` is the single durable source: its `plugin.toml` is the manifest,
/// and its metadata (including exported `customizations/`) is already the
/// template. The package-root `plugin.toml` is generated from that source on
/// every build; nothing is copied from metadata next to the source files.
fn write_package(app_dir: &Path, package_name: &str) -> Result<()> {
    let component = plugin_path(app_dir, package_name);
    let dest = app_dir.join(format!("{package_name}.wasm"));
    if component != dest {
        std::fs::copy(&component, &dest)?;
    }

    let world = app_dir.join(ferris_core::site::TEMPLATE_WORLD);
    std::fs::create_dir_all(&world)?;
    for dir in ferris_core::plugins::WORLD_DIRS {
        std::fs::create_dir_all(world.join(dir))?;
    }
    if !app_dir.join("assets").is_dir() {
        std::fs::create_dir_all(app_dir.join("assets"))?;
    }

    let source_manifest = world.join(ferris_core::site::PLUGIN_MANIFEST);
    if !source_manifest.is_file() {
        std::fs::write(
            &source_manifest,
            format!("name = \"{package_name}\"\nversion = \"0.1.0\"\n"),
        )?;
    }
    // The manifest travels with the package root and inside the world template:
    // a site copies only the world, and the boot reads `service_roles` from that
    // copy to validate the operator's approval in `grants.toml`.
    let manifest = app_dir.join(ferris_core::site::PLUGIN_MANIFEST);
    if manifest != source_manifest {
        std::fs::copy(&source_manifest, &manifest)?;
    }
    Ok(())
}

/// The package name from the project's `Cargo.toml`.
pub(crate) fn package_name(project_dir: &Path) -> Result<String> {
    let manifest = project_dir.join("Cargo.toml");
    let content = fs::read_to_string(&manifest)
        .map_err(|e| anyhow::anyhow!("could not read {}: {e}", manifest.display()))?;
    let doc = content.parse::<toml_edit::DocumentMut>()?;
    // `doc["package"]["name"]` panics on a manifest with no `[package]` table;
    // indexing a missing table is not a missing key.
    let name = doc
        .get("package")
        .and_then(|item| item.as_table_like())
        .and_then(|package| package.get("name"))
        .and_then(|item| item.as_str())
        .ok_or_else(|| anyhow::anyhow!("Missing package.name in Cargo.toml"))?;
    Ok(name.to_string())
}

/// Build the plugin for the app's component target and write it to
/// `plugins/<package>.wasm`.
///
/// Returns the package name. `deploy` calls this instead of a bare
/// `cargo build --release`, which produced a `.wasm` that was never turned into
/// a component and therefore never deployed.
pub(super) fn build_plugin(project_dir: &Path, profile: &str, debug_info: bool) -> Result<String> {
    let package_name = package_name(project_dir)?;
    // Resolve once and thread the triple through: an app with no declaration
    // but an existing wasip2 artifact builds wasip2, and the wrap below reads
    // that artifact, not a different triple's stale file.
    let target = super::dev::resolve_wasm_target(project_dir, &package_name);
    info!("Building {} for {target} ({profile})", package_name);

    let mut cmd = std::process::Command::new("cargo");
    cmd.current_dir(project_dir)
        .args(["build", "--target", &target, "--profile", profile]);
    if profile == "dev" && !debug_info {
        // Same policy as `ferris dev`: no DWARF in a dev component unless the
        // operator enabled `[wasm] backtraces`.
        cmd.env("CARGO_PROFILE_DEV_DEBUG", "0");
    }
    let status = cmd.status()?;
    if !status.success() {
        return Err(anyhow::anyhow!("WASM build failed"));
    }

    write_component(project_dir, &package_name, profile, &target)?;
    Ok(package_name)
}

fn write_component(
    project_dir: &Path,
    package_name: &str,
    profile: &str,
    target: &str,
) -> Result<()> {
    // Where cargo actually put it. The `dev` profile lands in `debug/` and the
    // file is named after the crate, so a package called `my-app` is `my_app.wasm`;
    // looking for `target/wasm32-wasip2/dev/my-app.wasm` found nothing, and the
    // error said "Did cargo build succeed?" about a build that had.
    let core_wasm = super::dev::app_core_wasm_path(project_dir, target, package_name, profile);

    if !core_wasm.exists() {
        return Err(anyhow::anyhow!(
            "Core wasm not found at {}. Did cargo build succeed?",
            core_wasm.display()
        ));
    }

    // Use ferris-wasm pipeline to ensure it's a component
    let component = load_component(&core_wasm)?;

    // Write to plugins/<name>.wasm. The plugin is named after the package, so this
    // one keeps the dash.
    let out_path = plugin_path(project_dir, package_name);
    fs::create_dir_all(out_path.parent().expect("a file has a parent"))?;
    fs::write(&out_path, component)?;

    info!("Component written to {}", out_path.display());
    Ok(())
}

/// Where the built plugin lives: named after the package, unlike the artifact
/// cargo produced.
pub(super) fn plugin_path(project_dir: &Path, package_name: &str) -> PathBuf {
    project_dir
        .join("plugins")
        .join(format!("{package_name}.wasm"))
}

fn copy_artifacts(
    project_dir: &Path,
    out_dir: &str,
    package_name: &str,
    profile: &str,
) -> Result<()> {
    let out_path = Path::new(out_dir);
    fs::create_dir_all(out_path)?;

    // An app crate is a `cdylib` for a wasm component target, so cargo produces
    // no native binary to copy. The old code asked for `CARGO_PKG_NAME` — a compile-time
    // variable read at runtime, therefore always absent, therefore always the
    // fallback name — looked for a file that never exists, and logged "Copied
    // binary" only if it did.
    let crate_name = package_name.replace('-', "_");
    let out_dir_name = if profile == "dev" { "debug" } else { profile };
    let native = super::dev::target_dir(project_dir)
        .join(out_dir_name)
        .join(&crate_name);
    if native.is_file() {
        fs::copy(&native, out_path.join(&crate_name))?;
        info!(
            "Copied native binary to {}",
            out_path.join(&crate_name).display()
        );
    } else {
        info!(
            "No native binary for {crate_name} (a WASM app does not produce one); \
             copying the plugin only."
        );
    }

    // Copy WASM component
    let wasm_dst = out_path.join(format!("{package_name}.wasm"));
    fs::copy(plugin_path(project_dir, package_name), &wasm_dst)?;
    info!("Copied component to {}", wasm_dst.display());

    // Copy config files
    let config_src = project_dir.join("config");
    if config_src.is_dir() {
        project::copy_dir_all(&config_src, &out_path.join("config"))?;
    }

    // Copy static files
    let static_src = project_dir.join("static");
    if static_src.is_dir() {
        project::copy_dir_all(&static_src, &out_path.join("static"))?;
    }

    // Copy templates
    let templates_src = project_dir.join("templates");
    if templates_src.is_dir() {
        project::copy_dir_all(&templates_src, &out_path.join("templates"))?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_plugin_keeps_the_dash_and_the_artifact_does_not() {
        let dir = Path::new("/srv/app");
        // `target_dir` is the production resolver: it honours the operator's
        // global `CARGO_TARGET_DIR`, so the test does not assume a local target.
        let target = super::super::dev::target_dir(dir);
        assert_eq!(
            plugin_path(dir, "my-app"),
            PathBuf::from("/srv/app/plugins/my-app.wasm"),
            "the plugin is named after the package"
        );
        assert_eq!(
            super::super::dev::app_core_wasm_path(dir, "wasm32-wasip3", "my-app", "dev"),
            target.join("wasm32-wasip3/debug/my_app.wasm"),
            "cargo names the file after the crate, and writes dev to debug/"
        );
        assert_eq!(
            super::super::dev::app_core_wasm_path(dir, "wasm32-wasip3", "my-app", "release"),
            target.join("wasm32-wasip3/release/my_app.wasm")
        );
        assert_eq!(
            super::super::dev::app_core_wasm_path(dir, "wasm32-wasip2", "my-app", "dev"),
            target.join("wasm32-wasip2/debug/my_app.wasm"),
            "a legacy app keeps its wasip2 artifact path"
        );
    }

    /// The package-root manifest is generated from `world/plugin.toml`; an old
    /// root copy or metadata outside `world/` is ignored.
    #[test]
    fn the_package_manifest_comes_from_world() {
        let dir = std::env::temp_dir().join(format!("ferris-build-world-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("world")).unwrap();
        std::fs::create_dir_all(dir.join("plugins")).unwrap();
        std::fs::write(dir.join("plugins/my-app.wasm"), b"component").unwrap();
        std::fs::write(
            dir.join("world/plugin.toml"),
            "name = \"my-app\"\nversion = \"2.0.0\"\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("plugin.toml"),
            "name = \"stale\"\nversion = \"0.0.0\"\n",
        )
        .unwrap();
        write_package(&dir, "my-app").unwrap();
        let manifest = std::fs::read_to_string(dir.join("plugin.toml")).unwrap();
        assert!(manifest.contains("name = \"my-app\""), "{manifest}");
        assert!(manifest.contains("version = \"2.0.0\""), "{manifest}");
        assert!(dir.join("world/plugin.toml").is_file());
        assert!(dir.join("my-app.wasm").is_file());
        assert!(dir.join("world/customizations").is_dir());
        assert!(dir.join("assets").is_dir());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_package_name_comes_from_the_manifest() {
        let dir = std::env::temp_dir().join(format!("ferris-build-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("Cargo.toml"),
            "[package]\nname = \"my-app\"\nversion = \"0.1.0\"\n",
        )
        .unwrap();
        assert_eq!(package_name(&dir).unwrap(), "my-app");

        std::fs::write(dir.join("Cargo.toml"), "[dependencies]\nserde = \"1\"\n").unwrap();
        let err = package_name(&dir).expect_err("no package table");
        assert!(err.to_string().contains("Missing package.name"), "{err}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
