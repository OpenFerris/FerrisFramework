//! The Solid Desk bundle `ferris dev` serves.
//!
//! The Desk is a static Vite build (`ferris-desk-web/dist`). In development the
//! binary built from this checkout finds that directory through the same
//! compile-time fallback the server uses, so the only work here is to make sure
//! it exists: build it once with Bun when it is missing. A frontend developer
//! who wants hot reload runs `bun run dev` in `ferris-desk-web` (Vite proxies
//! `/api` and any app root prefixes listed in `FERRIS_APP_ROUTES`, e.g.
//! `FERRIS_APP_ROUTES=/solmec-app`; `FERRIS_API` overrides the target) and
//! opens its URL; this command stays a single server process.

use anyhow::{Context, Result, bail};
use std::path::{Path, PathBuf};
use std::process::Command;
use tracing::{info, warn};

/// Environment override for the bundle directory (same variable the server
/// reads at boot).
const DESK_DIR_ENV: &str = "FERRIS_DESK_DIR";

/// Resolve the bundle, building it with Bun when this checkout has no `dist`.
///
/// With `--no-desk`/`--api-only` nothing is built or served, and the caller
/// keeps the API role.
///
/// A production deployment does not run this (only `ferris dev` does): it ships
/// `desk/index.html` beside the binary or sets `FERRIS_DESK_DIR`.
pub(super) fn ensure_desk_bundle() -> Result<()> {
    if desk_disabled() {
        info!(
            "the Desk SPA is disabled (--no-desk/--api-only); \
             the server answers the API without a browser shell"
        );
        return Ok(());
    }
    if let Some(dir) = std::env::var_os(DESK_DIR_ENV) {
        let dir = PathBuf::from(dir);
        if dir.join("index.html").is_file() {
            return Ok(());
        }
        bail!(
            "{} points at {}, which has no index.html; build the Desk \
             (`bun install --frozen-lockfile && bun run build` in ferris-desk-web) or unset it",
            DESK_DIR_ENV,
            dir.display()
        );
    }

    let web = framework_desk();
    for candidate in [PathBuf::from("desk"), web.join("dist")] {
        if candidate.join("index.html").is_file() {
            info!(dir = %candidate.display(), "Desk bundle");
            return Ok(());
        }
    }

    let Some(web) = web.is_dir().then_some(web) else {
        bail!(
            "no Desk bundle found (looked for ./desk and the workspace \
             ferris-desk-web/dist); set FERRIS_DESK_DIR to a built bundle"
        );
    };
    build_desk_wasm(&web);
    build_with_bun(&web)?;
    let dist = web.join("dist");
    if !dist.join("index.html").is_file() {
        bail!(
            "the Desk build finished but {}/index.html is missing",
            dist.display()
        );
    }
    info!(dir = %dist.display(), "Desk bundle built");
    Ok(())
}

/// Whether this invocation asked for the API-only session.
///
/// `DevArgs::no_desk` owns the documented flag (with `--api-only` as its
/// visible alias); the bundle is resolved from the command line, so the argv
/// spelling is the signal that survives the supervisor and the dev run loop.
fn desk_disabled() -> bool {
    std::env::args_os().any(|arg| arg == "--no-desk" || arg == "--api-only")
}

/// Build the per-feature wasm handles the SPA loads from `/pkg`.
///
/// The SPA still boots without them (it explains how to build them), so a
/// missing `wasm-bindgen` is a warning here, not a hard failure: `ferris dev`
/// must stay usable for a backend-only session. The product build
/// (`sh ./build`) runs the same script and does fail loudly.
fn build_desk_wasm(web: &Path) {
    let script = web.join("scripts/build-wasm.sh");
    if !script.is_file() {
        warn!(path = %script.display(), "the Desk wasm build script is missing");
        return;
    }
    info!(dir = %web.display(), "building the Desk wasm handles");
    match Command::new("sh").arg(&script).current_dir(web).status() {
        Ok(status) if status.success() => {}
        Ok(status) => warn!(%status, "the Desk wasm build failed; the SPA will ask for it"),
        Err(error) => warn!(%error, "could not run the Desk wasm build"),
    }
}

/// The workspace's Solid Desk package, from this binary's compile-time root.
fn framework_desk() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().map_or_else(
        || PathBuf::from("ferris-desk-web"),
        |root| root.join("ferris-desk-web"),
    )
}

/// `bun install --frozen-lockfile` once, then `bun run build`.
fn build_with_bun(web: &Path) -> Result<()> {
    if Command::new("bun").arg("--version").output().is_err() {
        bail!(
            "the Desk bundle is missing and Bun is not installed; build \
             {}/dist elsewhere or set FERRIS_DESK_DIR",
            web.display()
        );
    }
    if !web.join("node_modules").is_dir() {
        info!(dir = %web.display(), "installing the Desk dependencies (bun install)");
        let status = Command::new("bun")
            .args(["install", "--frozen-lockfile"])
            .current_dir(web)
            .status()
            .with_context(|| format!("running bun install in {}", web.display()))?;
        if !status.success() {
            bail!("bun install failed in {}", web.display());
        }
    }
    info!(dir = %web.display(), "building the Desk (bun run build)");
    let status = Command::new("bun")
        .args(["run", "build"])
        .current_dir(web)
        .status()
        .with_context(|| format!("running bun run build in {}", web.display()))?;
    if !status.success() {
        warn!(dir = %web.display(), "bun run build failed");
        bail!("the Desk build failed");
    }
    Ok(())
}
