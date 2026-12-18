//! Which WebAssembly target triple an app's component is built for.
//!
//! A new app is scaffolded for `WASIp3` (`wasm32-wasip3`). Apps scaffolded before
//! 0.4.0 declare `wasm32-wasip2` in their `.cargo/config.toml` and keep
//! building there: the declaration wins, so upgrading `ferris` never silently
//! moves an existing app to another target.
//!
//! Precedence, highest first:
//!
//! 1. the `[build] target` of the app's `.cargo/config.toml` (what a plain
//!    `cargo build` and the editor already use);
//! 2. a single component target in the app's `rust-toolchain.toml` pin;
//! 3. a component artifact that already exists under `target/`, so an app with
//!    neither file keeps building where it was last built;
//! 4. [`DEFAULT_COMPONENT_TARGET`].
//!
//! The CLI resolves the triple once per build and passes it to `cargo build
//! --target`: the artifact it later wraps is the one that build wrote, not a
//! different triple's stale file.

#![cfg_attr(not(feature = "wasm"), allow(dead_code))]
use std::path::{Path, PathBuf};

/// The triple `ferris new` scaffolds.
pub(crate) const DEFAULT_COMPONENT_TARGET: &str = "wasm32-wasip3";

/// The triple apps scaffolded before 0.4.0 declare.
pub(crate) const LEGACY_COMPONENT_TARGET: &str = "wasm32-wasip2";

/// Known component triples, newest first. When an app has artifacts for more
/// than one, the default wins.
pub(crate) const COMPONENT_TARGETS: [&str; 2] = [DEFAULT_COMPONENT_TARGET, LEGACY_COMPONENT_TARGET];

/// The target `cargo build` should use for `package_name`.
pub(crate) fn resolve_component_target(
    project_dir: &Path,
    target_dir: &Path,
    package_name: &str,
) -> String {
    choose_component_target(
        declared_component_target(project_dir).as_deref(),
        |target| has_artifact(target_dir, target, package_name),
    )
}

/// The decision behind [`resolve_component_target`], without the filesystem, so
/// every branch is testable.
///
/// `artifact_exists` is only asked about [`COMPONENT_TARGETS`].
pub(crate) fn choose_component_target(
    declared: Option<&str>,
    artifact_exists: impl Fn(&str) -> bool,
) -> String {
    if let Some(declared) = declared.map(str::trim).filter(|target| !target.is_empty()) {
        return declared.to_string();
    }
    COMPONENT_TARGETS
        .iter()
        .copied()
        .find(|target| artifact_exists(target))
        .unwrap_or(DEFAULT_COMPONENT_TARGET)
        .to_string()
}

/// The target the app itself declares, if any.
///
/// Cargo's config file is authoritative; a single component target in the
/// toolchain pin is the fallback for an app that never wrote one. A pin that
/// lists both known targets (the transition scaffold) settles nothing, so an
/// existing artifact still decides.
pub(crate) fn declared_component_target(project_dir: &Path) -> Option<String> {
    cargo_config_target(project_dir).or_else(|| toolchain_target(project_dir))
}

fn cargo_config_target(project_dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(project_dir.join(".cargo").join("config.toml")).ok()?;
    let doc = text.parse::<toml_edit::DocumentMut>().ok()?;
    let target = doc.get("build")?.as_table_like()?.get("target")?.as_str()?;
    let target = target.trim();
    (!target.is_empty()).then(|| target.to_string())
}

fn toolchain_target(project_dir: &Path) -> Option<String> {
    let text = std::fs::read_to_string(project_dir.join("rust-toolchain.toml")).ok()?;
    let doc = text.parse::<toml_edit::DocumentMut>().ok()?;
    let targets = doc
        .get("toolchain")?
        .as_table_like()?
        .get("targets")?
        .as_array()?;
    let mut known = COMPONENT_TARGETS.iter().copied().filter(|candidate| {
        targets.iter().any(|item| {
            item.as_str()
                .is_some_and(|target| target.trim() == *candidate)
        })
    });
    let only = known.next()?;
    known.next().is_none().then(|| only.to_string())
}

/// Whether either profile of `target` already holds `package_name`'s module.
fn has_artifact(target_dir: &Path, target: &str, package_name: &str) -> bool {
    ["debug", "release"]
        .iter()
        .any(|profile| component_path(target_dir, target, package_name, profile).is_file())
}

/// Where cargo writes the core wasm module of `package_name`.
///
/// Cargo names the file after the crate, not the package, and writes the `dev`
/// profile to `debug/`.
pub(crate) fn component_path(
    target_dir: &Path,
    target: &str,
    package_name: &str,
    profile: &str,
) -> PathBuf {
    target_dir
        .join(target)
        .join(profile_dir(profile))
        .join(format!("{}.wasm", crate_name(package_name)))
}

pub(crate) fn profile_dir(profile: &str) -> &str {
    match profile {
        // `cargo build --profile dev` (and `--profile test`) write to `debug`.
        "dev" | "test" => "debug",
        other => other,
    }
}

fn crate_name(package_name: &str) -> String {
    package_name.replace('-', "_")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ferris-target-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_declared_target_wins_over_any_artifact() {
        assert_eq!(
            choose_component_target(Some(LEGACY_COMPONENT_TARGET), |_| true),
            LEGACY_COMPONENT_TARGET,
            "an app that declares wasip2 keeps building for wasip2"
        );
        assert_eq!(
            choose_component_target(Some("  wasm32-wasip1\n"), |_| true),
            "wasm32-wasip1",
            "the declaration is honoured verbatim, not filtered to known triples"
        );
    }

    #[test]
    fn without_a_declaration_an_existing_artifact_wins_over_the_default() {
        assert_eq!(
            choose_component_target(None, |target| target == LEGACY_COMPONENT_TARGET),
            LEGACY_COMPONENT_TARGET,
            "a legacy app with no declaration is still built where its artifact is"
        );
        assert_eq!(
            choose_component_target(None, |_| false),
            DEFAULT_COMPONENT_TARGET,
            "a fresh app targets wasip3"
        );
        assert_eq!(
            choose_component_target(None, |target| target == DEFAULT_COMPONENT_TARGET
                || target == LEGACY_COMPONENT_TARGET),
            DEFAULT_COMPONENT_TARGET,
            "when both artifacts exist the default wins"
        );
    }

    #[test]
    fn the_component_path_follows_the_target_and_the_profile() {
        let target_dir = Path::new("/srv/app/target");
        assert_eq!(
            component_path(target_dir, DEFAULT_COMPONENT_TARGET, "my-app", "dev"),
            PathBuf::from("/srv/app/target/wasm32-wasip3/debug/my_app.wasm")
        );
        assert_eq!(
            component_path(target_dir, LEGACY_COMPONENT_TARGET, "my-app", "release"),
            PathBuf::from("/srv/app/target/wasm32-wasip2/release/my_app.wasm")
        );
    }

    #[test]
    fn the_cargo_config_declares_the_target() {
        let dir = scratch("config");
        std::fs::create_dir_all(dir.join(".cargo")).unwrap();
        std::fs::write(
            dir.join(".cargo").join("config.toml"),
            "[build]\ntarget = \"wasm32-wasip2\"\n",
        )
        .unwrap();
        assert_eq!(
            declared_component_target(&dir).as_deref(),
            Some(LEGACY_COMPONENT_TARGET)
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_toolchain_pin_settles_an_undeclared_target() {
        let dir = scratch("toolchain");
        std::fs::write(
            dir.join("rust-toolchain.toml"),
            "[toolchain]\ntargets = [\"wasm32-wasip2\"]\n",
        )
        .unwrap();
        assert_eq!(
            declared_component_target(&dir).as_deref(),
            Some(LEGACY_COMPONENT_TARGET),
            "an old scaffold with no config file still says wasip2"
        );

        std::fs::write(
            dir.join("rust-toolchain.toml"),
            format!(
                "[toolchain]\ntargets = [\"{DEFAULT_COMPONENT_TARGET}\", \"{LEGACY_COMPONENT_TARGET}\"]\n"
            ),
        )
        .unwrap();
        assert_eq!(
            declared_component_target(&dir),
            None,
            "a pin that lists both settles nothing; an artifact or the default decides"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The transition scaffold pins both triples. That listing must not hide
    /// the artifact of an app that was last built for the legacy one.
    #[test]
    fn a_transition_pin_does_not_hide_an_existing_artifact() {
        let dir = scratch("transition-pin");
        std::fs::write(
            dir.join("rust-toolchain.toml"),
            format!(
                "[toolchain]\ntargets = [\"{DEFAULT_COMPONENT_TARGET}\", \"{LEGACY_COMPONENT_TARGET}\"]\n"
            ),
        )
        .unwrap();
        let target_dir = dir.join("target");
        std::fs::create_dir_all(target_dir.join(LEGACY_COMPONENT_TARGET).join("debug")).unwrap();
        std::fs::write(
            component_path(&target_dir, LEGACY_COMPONENT_TARGET, "my-app", "dev"),
            b"\0asm",
        )
        .unwrap();
        assert_eq!(
            resolve_component_target(&dir, &target_dir, "my-app"),
            LEGACY_COMPONENT_TARGET
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_built_artifact_is_discovered_when_nothing_is_declared() {
        let dir = scratch("artifact");
        let target_dir = dir.join("target");
        std::fs::create_dir_all(target_dir.join(LEGACY_COMPONENT_TARGET).join("debug")).unwrap();
        std::fs::write(
            component_path(&target_dir, LEGACY_COMPONENT_TARGET, "my-app", "dev"),
            b"\0asm",
        )
        .unwrap();
        assert_eq!(
            resolve_component_target(&dir, &target_dir, "my-app"),
            LEGACY_COMPONENT_TARGET
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
