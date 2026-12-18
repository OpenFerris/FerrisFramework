//! The scaffold's toolchain pin, and the early warning when the target is
//! missing.

use crate::wasm_target::{DEFAULT_COMPONENT_TARGET, LEGACY_COMPONENT_TARGET};
use anyhow::Result;
use std::fs;
use std::path::Path;
use tracing::warn;

/// The scaffold's toolchain pin: the component targets, so rustup installs them
/// before the first build. Without `targets` a fresh machine fails at first
/// `cargo check` with `can't find crate for core` — the exact failure
/// reproduced on 2026-10-07 when the default toolchain only had
/// `wasm32-wasip1`. The framework's own `rust-toolchain.toml` solves the same
/// problem the same way.
///
/// Both targets are pinned during the transition: new apps build for `WASIp3`,
/// and the legacy pin keeps an app that switches its `.cargo/config.toml` back
/// to `wasm32-wasip2` buildable in the same checkout.
pub(super) fn render_toolchain_toml() -> String {
    format!(
        "# `{DEFAULT_COMPONENT_TARGET}` is the target `ferris build`/`ferris dev`\n\
         # compile the component with. `{LEGACY_COMPONENT_TARGET}` stays pinned so the\n\
         # same checkout can still build a pre-0.4.0 app; keep `channel` in sync\n\
         # with the framework's rust-toolchain.toml.\n\
         [toolchain]\n\
         channel = \"1.100.0\"\n\
         components = [\"rust-analyzer\", \"clippy\", \"rustfmt\"]\n\
         targets = [\"{DEFAULT_COMPONENT_TARGET}\", \"{LEGACY_COMPONENT_TARGET}\"]\n\
         profile = \"minimal\"\n"
    )
}

pub(super) fn write_toolchain_toml(project_dir: &Path) -> Result<()> {
    fs::write(
        project_dir.join("rust-toolchain.toml"),
        render_toolchain_toml(),
    )?;
    Ok(())
}

/// The generated `.cargo/config.toml` builds for `wasm32-wasip3`. Warn early if
/// the toolchain that resolves **in the new project** can't build for it, so
/// the user isn't surprised by a long rustup error later.
pub(super) fn warn_if_target_missing(project_dir: &Path) {
    let Ok(out) = std::process::Command::new("rustup")
        .args(["target", "list", "--installed"])
        .current_dir(project_dir)
        .output()
    else {
        return; // No rustup — can't check; not fatal.
    };
    if !out.status.success() {
        return;
    }
    let installed = String::from_utf8_lossy(&out.stdout);
    if !installed
        .lines()
        .any(|line| line.trim() == DEFAULT_COMPONENT_TARGET)
    {
        warn!(
            "rust target {DEFAULT_COMPONENT_TARGET} is not installed; run
rustup target add {DEFAULT_COMPONENT_TARGET} before ferris dev"
        );
    }
}
