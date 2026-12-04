//! Locating the built WASM probes the integration suites load.
//!
//! The probes are separate guest crates, never members of this workspace, so a
//! normal `cargo test` does not build them. Their artifact lands in
//! `$CARGO_TARGET_DIR/<triple>/<profile>/<name>.wasm` whenever Cargo runs with
//! a shared target directory (the dev container exports one), and in the
//! probe's own `target/` on a clean checkout. This module probes the shared
//! layout first and falls back to the historical local path, so a fresh clone
//! still skips loudly instead of failing.

#![allow(dead_code)]

use std::path::{Path, PathBuf};

fn manifest_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

/// `CARGO_TARGET_DIR`, resolved against the crate root when it is relative
/// (test processes run from the crate directory).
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

/// Every place a probe may live: the shared target dir first (when
/// `CARGO_TARGET_DIR` names one), then the historical local artifact.
pub fn candidates(local_rel: &str) -> Vec<PathBuf> {
    let local = manifest_dir().join(local_rel);
    let mut paths = Vec::with_capacity(2);
    if let (Some(dir), Some((stem, triple, profile))) =
        (shared_target_dir(), coordinates(local_rel))
    {
        paths.push(dir.join(triple).join(profile).join(format!("{stem}.wasm")));
    }
    paths.push(local);
    paths
}

/// The built probe, or the first candidate so a caller's `exists()` check
/// still fires the loud skip on a fresh clone.
pub fn resolve(local_rel: &str) -> PathBuf {
    let paths = candidates(local_rel);
    paths
        .iter()
        .find(|path| path.exists())
        .cloned()
        .unwrap_or_else(|| {
            // CI builds every probe and sets this variable so a missing
            // artifact fails the suite instead of silently skipping every
            // end-to-end test. A local checkout without the fixtures keeps the
            // documented loud-skip behavior.
            if std::env::var("FERRIS_TEST_REQUIRE_FIXTURES").as_deref() == Ok("1") {
                panic!(
                    "required test fixture is missing: {} (build it with the command in the test's SKIPPED message)",
                    paths[0].display()
                );
            }
            paths[0].clone()
        })
}

/// The historical local path only. Used for the `test/` reference guest, which
/// is a git-ignored local scaffold: a `test.wasm` in the shared target dir may
/// belong to any unrelated crate named `test`, so resolving it globally would
/// load a stale component instead of skipping.
pub fn resolve_local(local_rel: &str) -> PathBuf {
    manifest_dir().join(local_rel)
}

/// Candidates for a fixture crate addressed by artifact stem (`probe_ok` ->
/// `tests/fixtures/probe-ok`), for callers that choose triple/profile.
pub fn fixture_candidates(stem: &str, triple: &str, profile: &str) -> Vec<PathBuf> {
    let local = manifest_dir()
        .join("tests/fixtures")
        .join(stem.replace('_', "-"))
        .join("target")
        .join(triple)
        .join(profile)
        .join(format!("{stem}.wasm"));
    let mut paths = Vec::with_capacity(2);
    if let Some(dir) = shared_target_dir() {
        paths.push(dir.join(triple).join(profile).join(format!("{stem}.wasm")));
    }
    paths.push(local);
    paths
}
