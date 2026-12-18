//! Locating the built WASM probes from unit tests.
//!
//! Same contract as `tests/support/mod.rs`, kept separate because an
//! integration test cannot see a `#[cfg(test)]` item of the library crate.
//! Cargo writes a probe to `$CARGO_TARGET_DIR/<triple>/<profile>/<name>.wasm`
//! when a shared target directory is configured and to the probe's own
//! `target/` on a clean checkout; the shared path is preferred when it exists.

#![allow(dead_code)]

use std::path::{Path, PathBuf};

fn manifest_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

/// `CARGO_TARGET_DIR`, resolved against the crate root when it is relative.
fn shared_target_dir() -> Option<PathBuf> {
    let raw = std::env::var_os("CARGO_TARGET_DIR")?;
    let dir = PathBuf::from(raw);
    Some(if dir.is_absolute() {
        dir
    } else {
        manifest_dir().join(dir)
    })
}

/// Split `…/<triple>/<profile>/<stem>.wasm` into its build coordinates.
fn coordinates(local_rel: &str) -> Option<(&str, &str, &str)> {
    let path = Path::new(local_rel);
    let stem = path.file_stem()?.to_str()?;
    let profile = path.parent()?.file_name()?.to_str()?;
    let triple = path.parent()?.parent()?.file_name()?.to_str()?;
    triple
        .starts_with("wasm32-")
        .then_some((stem, triple, profile))
}

/// The built probe, or the local candidate when nothing exists so the caller
/// can report the command that builds it.
pub(crate) fn resolve(local_rel: &str) -> PathBuf {
    let mut shared = None;
    if let (Some(dir), Some((stem, triple, profile))) =
        (shared_target_dir(), coordinates(local_rel))
    {
        shared = Some(dir.join(triple).join(profile).join(format!("{stem}.wasm")));
    }
    if let Some(path) = shared.as_ref().filter(|path| path.exists()) {
        return path.clone();
    }
    let local = manifest_dir().join(local_rel);
    if local.exists() || shared.is_none() {
        return local;
    }
    shared.unwrap_or(local)
}
