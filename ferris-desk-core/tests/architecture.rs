#![allow(unused_crate_dependencies)]

//! Architecture guard for the Desk core (ADR 0002, Fase 0).
//!
//! The whole point of `ferris-desk-core` is that it cannot reach the UI, the
//! runtime or the engine. A comment saying so is not a guarantee; these tests
//! read the manifest and the sources and fail when the boundary is crossed.
//!
//! They are deliberately dependency-free: parsing the manifest line by line is
//! enough for the shape this crate needs, and adding `toml` to the test graph
//! would defeat the purpose of keeping the crate's graph tiny.

use std::fs;
use std::path::Path;

/// Crates that must never appear as a dependency of the core.
///
/// `ferris-web-shared` is allowed on purpose: it is the pure metadata leaf.
/// `ferris-schema` is allowed with `default-features = false` (contract only).
const FORBIDDEN_DEPENDENCIES: &[&str] = &[
    "leptos",
    "leptos_axum",
    "leptos_router",
    "leptos_meta",
    "leptos_config",
    "web-sys",
    "js-sys",
    "wasm-bindgen",
    "wasm-bindgen-futures",
    "tokio",
    "reqwest",
    "async-trait",
    "sqlx",
    "ferris-core",
    "ferris-db",
    "ferris-api",
    "ferris-auth",
    "ferris-document",
    "ferris-wasm",
];

/// Calls that would turn the core into an effectful crate.
const FORBIDDEN_CALLS: &[&str] = &[
    "std::fs",
    "std::net",
    "std::process",
    "std::time::Instant::now",
    "std::time::SystemTime::now",
    "Instant::now",
    "SystemTime::now",
    "chrono::Utc::now",
    "unsafe {",
];

fn dependency_lines(manifest: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    for (index, raw) in manifest.lines().enumerate() {
        let line = raw.split('#').next().unwrap_or_default().trim();
        if line.is_empty() || line.starts_with('[') {
            continue;
        }
        if let Some((name, _)) = line.split_once('=') {
            out.push((index + 1, name.trim().to_string()));
        }
    }
    out
}

#[test]
fn the_core_has_no_ui_runtime_or_engine_dependencies() {
    let manifest = include_str!("../Cargo.toml");
    let offenders: Vec<String> = dependency_lines(manifest)
        .into_iter()
        .filter(|(_, name)| FORBIDDEN_DEPENDENCIES.contains(&name.as_str()))
        .map(|(line, name)| format!("Cargo.toml:{line}: {name}"))
        .collect();
    assert!(
        offenders.is_empty(),
        "ferris-desk-core must stay pure; found: {offenders:#?}"
    );
}

#[test]
fn the_core_keeps_the_schema_contract_features_off() {
    let manifest = include_str!("../Cargo.toml");
    let schema = manifest
        .lines()
        .find(|line| line.trim_start().starts_with("ferris-schema ="))
        .expect("ferris-schema must be declared");
    assert!(
        schema.contains("default-features = false"),
        "ferris-schema must be pulled with `default-features = false` so the \
         registry, sqlx and the engine stay out of the browser build: {schema}"
    );
}

fn rust_sources(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            rust_sources(&path, out);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn the_core_does_no_io_and_reads_no_clock() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut sources = Vec::new();
    rust_sources(&root, &mut sources);
    assert!(
        !sources.is_empty(),
        "no sources found under {}",
        root.display()
    );

    let mut offenders = Vec::new();
    for path in sources {
        let text = fs::read_to_string(&path).expect("source file must be readable");
        // Ignore the module's own documentation: it names the forbidden calls
        // on purpose while explaining the boundary.
        for (index, line) in text.lines().enumerate() {
            let code = line.find("//").map_or(line, |position| &line[..position]);
            if FORBIDDEN_CALLS.iter().any(|call| code.contains(call)) {
                offenders.push(format!("{}:{}: {}", path.display(), index + 1, line.trim()));
            }
        }
    }
    assert!(
        offenders.is_empty(),
        "the core must stay synchronous and side-effect free; found: {offenders:#?}"
    );
}
