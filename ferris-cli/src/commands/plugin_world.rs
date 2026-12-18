//! Apply the metadata a plugin keeps in its world.
//!
//! A plugin's durable metadata lives in files under its **world** (`world/` in
//! the app source and package, `plugins/<app>/` at runtime):
//! `doctypes/`, `fixtures/` (including `Workflow` rows), `hooks.json`,
//! `reports/`, `print_formats/`, `server_scripts/`, `client_scripts/`,
//! `actions/`, `locales/`, `customizations/`, `docperm.toml`, `grants.toml`
//! and the `plugin.toml` manifest. The host reads them there and the database
//! is a projection: `ferris app install`, `ferris site install-app` and
//! `ferris migrate` copy the tree into the world and apply it; `serve`/`dev`
//! apply it before a component is published.
//!
//! The DocType/fixture/report half is Core's
//! [`ferris_api::app_metadata`] bundle. `customizations/` predates it: it is
//! the app's copy of its Custom Field / Property Setter changes
//! (`POST /api/customization/{doctype}/export` writes it), applied between the
//! bundle's `DocTypes` and its fixtures, in the contract's fixed order.
//!
//! Applying `customizations/` on `migrate` (deploy time) rather than on every
//! boot is deliberate — a customization made in the Desk and **not** yet
//! exported must not be silently overwritten when the process restarts; the
//! operator decides when the app's copy wins. The bundle itself is the source
//! of truth and is also applied at boot.
//!
//! Every write is an upsert, so running a pass twice is a no-op and deleting a
//! file from the world does not delete a row (that is an explicit Desk action,
//! not a side effect of a redeploy).

use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use ferris_api::app_metadata::{
    self, ACTIONS_DIR, ApplyCounters, ApplyReport, CLIENT_SCRIPTS_DIR, DOCTYPES_DIR, FIXTURES_DIR,
    HOOKS_FILE, MetadataBundle, PRINT_FORMATS_DIR, REPORTS_DIR, SERVER_SCRIPT_DOCTYPE,
    SERVER_SCRIPTS_DIR,
};
use ferris_db::Db;
use ferris_schema::CustomizationStore;
use ferris_schema::contract::customization::WorldCustomization;
use ferris_schema::customization::{CustomField, PropertySetter};
use tracing::{debug, info};

/// The metadata entries an app keeps in its `world/` directory, in the
/// contract's order. `customizations/`, `locales/`, `docperm.toml`,
/// `grants.toml` and `plugin.toml` live in the same world tree and travel with
/// the metadata.
///
/// The names come from [`ferris_api::app_metadata`] so the writer here and the
/// reader there cannot drift.
pub const DOCPERM_FILE: &str = "docperm.toml";
pub const GRANTS_FILE: &str = "grants.toml";
pub const CUSTOMIZATIONS_DIR: &str = "customizations";
pub const LOCALES_DIR: &str = "locales";

pub const METADATA_ENTRIES: [&str; 13] = [
    DOCTYPES_DIR,
    FIXTURES_DIR,
    HOOKS_FILE,
    REPORTS_DIR,
    PRINT_FORMATS_DIR,
    SERVER_SCRIPTS_DIR,
    CLIENT_SCRIPTS_DIR,
    ACTIONS_DIR,
    LOCALES_DIR,
    CUSTOMIZATIONS_DIR,
    DOCPERM_FILE,
    GRANTS_FILE,
    ferris_core::site::PLUGIN_MANIFEST,
];

/// Whether a pass applies a world's exported `customizations/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Customizations {
    /// Leave them alone: a boot must not revert a Desk edit made after the
    /// last export.
    Skip,
    /// Apply them between the bundle's `DocTypes` and its fixtures, which is the
    /// order the metadata contract fixes.
    Apply,
}

/// A world whose metadata was loaded, validated and applied.
#[derive(Debug, Clone)]
pub struct AppliedWorld {
    /// The bundle as it was read (its `DocType` list drives the host
    /// registration).
    pub bundle: MetadataBundle,
    /// What the apply pass created, updated and skipped.
    pub report: ApplyReport,
    /// Custom Field / Property Setter rows applied from `customizations/`
    /// (`0` when the pass skipped them).
    pub customizations: usize,
    /// `hooks.json` scheduler entries synced into the `schedules` table
    /// (`0` when the build has no `scheduler` feature).
    pub schedules: usize,
}

impl AppliedWorld {
    /// Whether the world declared no metadata rows at all.
    ///
    /// A probe world (`ferris app install` validating a bare component) and a
    /// framework-only world are legitimate and must not look like an app that
    /// declared something.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        let counters = [
            self.report.doctypes,
            self.report.fixtures,
            self.report.reports,
            self.report.print_formats,
            self.report.server_scripts,
            self.report.client_scripts,
            self.report.actions,
        ];
        counters.iter().all(|counters| counters.total() == 0) && self.schedules == 0
    }
}

/// The directory `apps.wasm_dir` names, resolved against the project root.
///
/// `project_dir` is the caller's project root (the resolved `--dir`, or the
/// working directory), not the framework checkout: the directory belongs to the
/// deployment. An absolute `wasm_dir` is used as-is.
///
/// Lives here rather than in `plugin_boot` because `ferris migrate` — which is
/// also built without the `wasm` feature — resolves it to find the worlds.
#[must_use]
pub fn plugins_dir(project_dir: &Path, apps: &ferris_core::AppsConfig) -> PathBuf {
    if apps.wasm_dir.is_absolute() {
        return apps.wasm_dir.clone();
    }
    // `apps.wasm_dir` defaults to `./plugins`; joining it verbatim would put
    // `/srv/app/./plugins` in every log line and error message. Drop the `.`
    // components and let the project root speak for itself.
    let relative: PathBuf = apps
        .wasm_dir
        .components()
        .filter(|component| !matches!(component, std::path::Component::CurDir))
        .collect();
    project_dir.join(relative)
}

// ---------------------------------------------------------------------------
// File-based metadata bundle (`doctypes/`, `fixtures/`, `hooks.json`, …)
// ---------------------------------------------------------------------------

/// Make the compiled `DocType` catalogue available to the metadata validator.
///
/// The bundle's fixtures and hooks may target a framework `DocType`, and
/// `validate` resolves those against the live registry. A CLI command has not
/// booted a server, so this registers what this binary compiled — the same
/// catalogue `ferris doctor` inspects. Idempotent, and once per process so a
/// migrate over many worlds does not rebuild the module registry.
pub fn ensure_framework_doctypes() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(ferris_server::catalog::register_compiled_doctype_catalog);
}

/// Read and validate the metadata bundle of one world.
///
/// Every problem is reported with the file that carries it; nothing is
/// registered or written. The bundle is the source of truth, so this is the
/// gate a boot uses before publishing a component.
///
/// # Errors
///
/// A missing world, a malformed file, or any contract violation (duplicate
/// declaration, reserved name, unknown fixture `DocType`, bad hook shape, …).
pub fn read_world_metadata(world: &Path) -> Result<MetadataBundle> {
    if !world.is_dir() {
        anyhow::bail!(
            "the app world {} does not exist or is not a directory",
            world.display()
        );
    }
    ensure_framework_doctypes();
    let bundle = app_metadata::load(world).map_err(anyhow::Error::from)?;
    if let Err(errors) = app_metadata::validate(&bundle) {
        let mut message = format!(
            "app `{}` has an invalid metadata bundle in {}:",
            bundle.app,
            world.display()
        );
        for error in &errors {
            message.push_str("\n  ");
            message.push_str(&error.to_string());
        }
        anyhow::bail!(message);
    }
    Ok(bundle)
}

/// Load, validate and apply one world's metadata, in the contract's order:
/// `doctypes/` → `customizations/` (when asked) → `fixtures/` and the
/// `Report`/`Print Format`/`Server Script`/`Client Script` rows.
///
/// The whole bundle is validated before the first write, so a bad file never
/// leaves half the metadata applied. Re-applying converges (upserts).
///
/// `hooks.json` travels in the bundle and is parsed and validated here. Its
/// `server_script:<name>` references are resolved against the rows that will
/// exist (the bundle's own `server_scripts/` plus the stored catalogue) before
/// the first write. The doc-event method half (`app.module.function`) is the
/// host's job: resolving it needs the component's published descriptor, so
/// `ferris-server::app_hooks` checks it when the app is loaded and installs the
/// events at boot.
///
/// The `scheduler` half is planned here — before any write, so a bad cadence
/// aborts the pass — and applied at the end as rows of the installation-wide
/// `schedules` table (`ferris-server::app_schedules`). The scheduler role loads
/// them on boot, stamps the deployment's default queue and fires each one as a
/// job; every pass also prunes the entries the file no longer declares.
///
/// # Errors
///
/// A validation failure names the file and field; a write failure is reported
/// with the file it belongs to and aborts the remaining steps.
pub async fn apply_world_metadata(
    pool: &Db,
    world: &Path,
    customizations: Customizations,
) -> Result<AppliedWorld> {
    // A `reports/*.json` file is a `Report` row like any other: register the
    // save-time filter validator before the bundle is applied, so a bad
    // declaration fails here with its file and field instead of surfacing on
    // the first run. Idempotent, like the server's boot install.
    ferris_api::report_filters::install();
    let bundle = read_world_metadata(world)?;

    // Before any effect: a `hooks.json` that names a `Server Script` row which
    // will not exist is invalid, and applying the rest first would leave the
    // app half-registered.
    if let Some(hooks) = &bundle.hooks {
        let scripts = known_server_scripts(pool, &bundle).await?;
        if let Err(errors) =
            ferris_server::app_hooks::check_server_scripts(&bundle.app, hooks, &scripts)
        {
            anyhow::bail!(
                "app `{}` has an invalid hooks.json in {}:\n  {}",
                bundle.app,
                bundle.hooks_path().display(),
                ferris_server::app_hooks::describe_errors(&errors)
            );
        }
    }

    // The scheduler entries are planned before the first write too: an
    // unsupported cadence or a handler that cannot run as a job must fail the
    // pass without leaving the DocTypes half applied. An app with no
    // `hooks.json` plans the empty set, which prunes what it used to declare.
    #[cfg(feature = "scheduler")]
    let scheduled = ferris_server::app_schedules::plan(&bundle.app, bundle.hooks.as_ref())
        .with_context(|| {
            format!(
                "app `{}` has an invalid hooks.json in {}",
                bundle.app,
                bundle.hooks_path().display()
            )
        })?;

    let mut report = ApplyReport::new(bundle.app.clone());

    // 1. DocTypes. Registering them before anything else is what lets the rest
    //    of the bundle reference them (fixtures) and a customization add a
    //    field to them.
    let doctypes = MetadataBundle {
        doctypes: bundle.doctypes.clone(),
        ..MetadataBundle::new(bundle.app.clone(), world.to_path_buf())
    };
    if !doctypes.doctypes.is_empty() {
        let applied = app_metadata::apply(pool, &doctypes)
            .await
            .map_err(anyhow::Error::from)
            .with_context(|| format!("cannot apply the DocTypes of app `{}`", bundle.app))?;
        merge_counters(&mut report.doctypes, applied.doctypes);
    }

    // 2. Customizations, only where the caller owns the deploy-time decision.
    //    The table of every customized DocType is refreshed before the fixtures:
    //    `ensure_table` caches its columns per process, and a field added here
    //    must be a real column before a fixture writes it.
    let customizations = match customizations {
        Customizations::Skip => 0,
        Customizations::Apply => {
            let entries = read_world_customizations(world)?;
            let count = apply_customization_entries(pool, world, &entries).await?;
            refresh_customized_tables(pool, &entries).await?;
            count
        }
    };

    // 3. Fixtures and framework metadata rows. The `DocType` metadata is
    //    already registered, so a fixture may target an app DocType.
    let rows = MetadataBundle {
        doctypes: Vec::new(),
        ..bundle.clone()
    };
    let applied = app_metadata::apply(pool, &rows)
        .await
        .map_err(anyhow::Error::from)
        .with_context(|| format!("cannot apply the metadata rows of app `{}`", bundle.app))?;
    merge_report(&mut report, &applied);

    // 4. `hooks.json` scheduler rows. They live in the scheduler's own table,
    //    not in a DocType, so they go after the rest and are idempotent by
    //    `(app, handler, cadence)`; the entries the file no longer declares are
    //    pruned here.
    #[cfg(feature = "scheduler")]
    let schedules = {
        let count = scheduled.len();
        ferris_server::app_schedules::apply(pool, &bundle.app, scheduled)
            .await
            .with_context(|| {
                format!(
                    "cannot register the scheduler entries of app `{}`",
                    bundle.app
                )
            })?;
        count
    };
    #[cfg(not(feature = "scheduler"))]
    let schedules = 0;

    Ok(AppliedWorld {
        bundle,
        report,
        customizations,
        schedules,
    })
}

/// The `DoctypeMeta` JSON documents `PluginStore::register_app_doctypes`
/// fingerprints, read back from the registry after the bundle was applied.
///
/// The registry copy is used, not the file: `apply` adds the standard fields
/// and canonicalises every fieldtype, and the host's registration validates
/// that spelling. Feeding it the raw file would be refused.
///
/// # Errors
///
/// A `DocType` that the apply pass did not register, or one that cannot be
/// serialized.
pub fn doctype_definitions(bundle: &MetadataBundle) -> Result<Vec<String>> {
    let mut definitions = Vec::with_capacity(bundle.doctypes.len());
    for file in &bundle.doctypes {
        let name = file.meta.name.trim();
        let meta = ferris_schema::get_doctype(name).ok_or_else(|| {
            anyhow::anyhow!(
                "DocType `{name}` was applied from {} but is not in the registry",
                file.path.display()
            )
        })?;
        definitions.push(serde_json::to_string(meta.as_ref()).with_context(|| {
            format!(
                "cannot serialize the DocType `{name}` declared in {}",
                file.path.display()
            )
        })?);
    }
    Ok(definitions)
}

/// Apply every enabled world's metadata, one report per app.
///
/// Worlds are visited in file-name order, the same order
/// [`apply_all`] uses; a world whose name is not a usable app name is skipped
/// (it is not a plugin world).
///
/// # Errors
///
/// The first world that cannot be read, validated or applied. Nothing is
/// silently skipped: an app that ships a bundle either applies or fails its
/// migration.
pub async fn apply_all_metadata(
    pool: &Db,
    plugins: &Path,
    enabled: &[String],
    customizations: Customizations,
) -> Result<Vec<AppliedWorld>> {
    let mut applied = Vec::new();
    for world in enabled_worlds(plugins, enabled)? {
        applied.push(apply_world_metadata(pool, &world, customizations).await?);
    }
    Ok(applied)
}

/// Copy the metadata tree of a package's `world/` into a runtime world.
///
/// `package` is the app source (`apps/<app>/` in a bench) or an installed
/// package directory. The single source is `package/world/` (the `world/`
/// template `ferris build` produces): metadata next to `plugin.toml` is never
/// read, so a hand-copied root entry cannot shadow the world.
///
/// `destination` is the world the runtime reads. It mirrors the source world:
/// an existing entry is replaced, and an entry the source no longer carries is
/// removed, so a file deleted from `world/` stops being applied. The runtime
/// world is a projection of the source, never a second source of truth.
/// Returns how many entries were written or removed.
///
/// # Errors
///
/// The package has no `world/` directory, or the destination cannot be
/// created, written or cleaned.
pub fn ship_metadata(package: &Path, destination: &Path) -> Result<usize> {
    let source_root = package.join(ferris_core::site::TEMPLATE_WORLD);
    if !source_root.is_dir() {
        anyhow::bail!(
            "the app package {} has no world/ directory to ship metadata from",
            package.display()
        );
    }
    let mut shipped = 0;
    for entry in METADATA_ENTRIES {
        let source = source_root.join(entry);
        let target = destination.join(entry);
        if !source.exists() {
            // The source world no longer carries this entry: the runtime world
            // must not keep applying a copy the operator deleted.
            if remove_entry(&target)? {
                shipped += 1;
            }
            continue;
        }
        if source == target {
            continue;
        }
        if source.is_dir() {
            if target.is_dir() {
                std::fs::remove_dir_all(&target)
                    .with_context(|| format!("cannot replace {}", target.display()))?;
            }
            crate::project::copy_dir_all(&source, &target)?;
        } else {
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .with_context(|| format!("cannot create {}", parent.display()))?;
            }
            std::fs::copy(&source, &target).with_context(|| {
                format!("cannot copy {} to {}", source.display(), target.display())
            })?;
        }
        shipped += 1;
    }
    Ok(shipped)
}

/// Remove a metadata entry, if it exists. Returns whether something was removed.
fn remove_entry(path: &Path) -> Result<bool> {
    let metadata = match std::fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => {
            return Err(error).with_context(|| format!("cannot inspect {}", path.display()));
        }
    };
    if metadata.file_type().is_dir() {
        std::fs::remove_dir_all(path)
            .with_context(|| format!("cannot remove {}", path.display()))?;
    } else {
        std::fs::remove_file(path).with_context(|| format!("cannot remove {}", path.display()))?;
    }
    Ok(true)
}

/// One line per app with what its bundle created, updated and skipped, for the
/// operator-facing migration report.
#[must_use]
pub fn counters_line(report: &ApplyReport) -> String {
    format!(
        "doctypes {} ({} new), fixtures {} ({} new), reports {}, \
         print formats {}, server scripts {}, client scripts {}, actions {} ({} new)",
        report.doctypes.total(),
        report.doctypes.created,
        report.fixtures.total(),
        report.fixtures.created,
        report.reports.total(),
        report.print_formats.total(),
        report.server_scripts.total(),
        report.client_scripts.total(),
        report.actions.total(),
        report.actions.created
    )
}

const fn merge_report(into: &mut ApplyReport, from: &ApplyReport) {
    merge_counters(&mut into.doctypes, from.doctypes);
    merge_counters(&mut into.fixtures, from.fixtures);
    merge_counters(&mut into.reports, from.reports);
    merge_counters(&mut into.print_formats, from.print_formats);
    merge_counters(&mut into.server_scripts, from.server_scripts);
    merge_counters(&mut into.client_scripts, from.client_scripts);
    merge_counters(&mut into.actions, from.actions);
}

const fn merge_counters(into: &mut ApplyCounters, from: ApplyCounters) {
    into.created += from.created;
    into.updated += from.updated;
    into.skipped += from.skipped;
    into.deleted += from.deleted;
}

/// The plugin worlds of an install, in file-name order.
///
/// A missing `plugins/` directory is not a failure: a framework-only
/// deployment has none, and `ferris migrate` must still work. A world whose
/// name is not a usable app name is not a plugin world and is skipped.
fn enabled_worlds(plugins: &Path, enabled: &[String]) -> Result<Vec<PathBuf>> {
    let entries = match std::fs::read_dir(plugins) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => {
            return Err(e).with_context(|| format!("cannot read {}", plugins.display()));
        }
    };

    let mut worlds: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.is_dir())
        .filter(|path| {
            path.file_name()
                .and_then(std::ffi::OsStr::to_str)
                .is_some_and(ferris_core::plugins::is_valid_app_name)
        })
        .collect();
    worlds.sort();
    worlds.retain(|world| {
        enabled.is_empty()
            || world
                .file_name()
                .and_then(std::ffi::OsStr::to_str)
                .is_some_and(|app| enabled.iter().any(|name| name == app))
    });
    Ok(worlds)
}

/// The `Server Script` names a `hooks.json` may reference.
///
/// The union of the rows already stored and the ones this bundle is about to
/// write: a `server_script:` reference to a script the same app ships is valid
/// even on its first install. Read before the first write so an unresolved
/// reference aborts without leaving metadata behind.
///
/// # Errors
///
/// The table name cannot be resolved or the catalogue cannot be read.
async fn known_server_scripts(
    pool: &Db,
    bundle: &MetadataBundle,
) -> Result<std::collections::BTreeSet<String>> {
    let mut names: std::collections::BTreeSet<String> = bundle
        .server_scripts
        .iter()
        .map(|row| row.name.trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    let table = ferris_schema::migration::document_table(SERVER_SCRIPT_DOCTYPE)
        .map_err(|error| anyhow::anyhow!("`{SERVER_SCRIPT_DOCTYPE}` has no table: {error}"))?;
    if !pool.table_exists(&table).await? {
        return Ok(names);
    }
    let rows = pool
        .fetch_all(&ferris_db::Stmt::raw(format!(
            "SELECT \"name\" FROM \"{table}\""
        )))
        .await
        .with_context(|| format!("cannot read the `{SERVER_SCRIPT_DOCTYPE}` rows"))?;
    for row in rows {
        if let Some(name) = row.opt_str("name") {
            names.insert(name);
        }
    }
    Ok(names)
}

/// Read every `customizations/*.json` of one world, in file-name order.
///
/// # Errors
///
/// A file that cannot be read or parsed. The error names the file, because the
/// payload carries no provenance of its own.
pub fn read_world_customizations(world: &Path) -> Result<Vec<WorldCustomization>> {
    let dir = world.join("customizations");
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
        .with_context(|| format!("cannot read {}", dir.display()))?
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().and_then(std::ffi::OsStr::to_str) == Some("json"))
        .collect();
    files.sort();

    let mut found = Vec::with_capacity(files.len());
    for path in files {
        let text = std::fs::read_to_string(&path)
            .with_context(|| format!("cannot read {}", path.display()))?;
        let customization: WorldCustomization = serde_json::from_str(&text)
            .with_context(|| format!("invalid customization in {}", path.display()))?;
        found.push(customization);
    }
    Ok(found)
}

/// Upsert one world's customizations into the database.
///
/// Returns how many fields and properties were applied.
///
/// # Errors
///
/// A malformed file, an unknown fieldtype, or a database error. Nothing is
/// silently skipped: a file the app ships must apply or fail the migration.
pub async fn apply_world_customizations(pool: &Db, world: &Path) -> Result<usize> {
    let customizations = read_world_customizations(world)?;
    apply_customization_entries(pool, world, &customizations).await
}

/// Upsert an already-read list of customizations.
async fn apply_customization_entries(
    pool: &Db,
    world: &Path,
    customizations: &[WorldCustomization],
) -> Result<usize> {
    if customizations.is_empty() {
        return Ok(0);
    }
    let store = CustomizationStore::with_db(pool.clone());
    store.init().await?;

    let mut applied = 0;
    for entry in customizations {
        let doctype = entry.doctype.clone();
        if doctype.trim().is_empty() {
            anyhow::bail!(
                "a customization in {} has no doctype; re-export it from the Desk",
                world.display()
            );
        }
        for spec in &entry.customization.fields {
            store
                .add_custom_field(CustomField {
                    doctype: doctype.clone(),
                    fieldname: spec.fieldname.clone(),
                    label: spec.label.clone(),
                    fieldtype: spec.fieldtype.clone(),
                    options: spec.options.clone(),
                    insert_after: spec.insert_after.clone(),
                    reqd: spec.reqd,
                    default: spec.default.clone(),
                    hidden: spec.hidden,
                    read_only: spec.read_only,
                })
                .await?;
            applied += 1;
        }
        for spec in &entry.customization.properties {
            store
                .set_property(PropertySetter {
                    doctype: doctype.clone(),
                    fieldname: spec.fieldname.clone(),
                    property: spec.property.clone(),
                    value: spec.value.clone(),
                })
                .await?;
            applied += 1;
        }
        debug!(%doctype, world = %world.display(), "plugin customization applied");
    }
    Ok(applied)
}

/// Re-run the table schema of every `DocType` a customization touched.
///
/// The engine caches "this table is ready" per process, so a custom field added
/// after the table was created would never reach the database: the next write
/// would insert a column that does not exist. `refresh_table` drops that cache
/// entry and ensures the columns again from the effective metadata.
async fn refresh_customized_tables(pool: &Db, customizations: &[WorldCustomization]) -> Result<()> {
    let engine = ferris_document::DocumentEngine::new(pool.clone());
    let mut seen = std::collections::BTreeSet::new();
    for entry in customizations {
        let name = entry.doctype.trim();
        // An unregistered DocType has no metadata to reconcile; the
        // customization is stored and applies when the declaration exists.
        if name.is_empty() || !seen.insert(name.to_string()) {
            continue;
        }
        if ferris_schema::get_doctype(name).is_none() {
            continue;
        }
        engine.refresh_table(name).await.with_context(|| {
            format!("cannot refresh the table of `{name}` after its customizations")
        })?;
    }
    Ok(())
}

/// Apply the worlds of every enabled app (or every world, when `[apps]` does
/// not name any), returning how many entries were applied.
///
/// A world without a `customizations/` directory is skipped; it belongs to an
/// app that has nothing to re-apply. [`apply_all_metadata`] is the full pass
/// (bundle + customizations); this one is the customization half alone.
///
/// # Errors
///
/// A world that cannot be read or applied, or a `plugins/` directory that
/// cannot be listed.
pub async fn apply_all(pool: &Db, plugins: &Path, enabled: &[String]) -> Result<usize> {
    let mut applied = 0;
    for world in enabled_worlds(plugins, enabled)? {
        let Some(app) = world.file_name().and_then(std::ffi::OsStr::to_str) else {
            continue;
        };
        let count = apply_world_customizations(pool, &world).await?;
        if count > 0 {
            info!(app, count, "plugin customizations applied");
        }
        applied += count;
    }
    Ok(applied)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ferris-world-customizations-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_world(world: &Path, doctype: &str) {
        let dir = world.join("customizations");
        std::fs::create_dir_all(&dir).unwrap();
        // The file name is the sanitized stem; the doctype travels inside.
        let payload = format!(
            r#"{{
              "doctype": "{doctype}",
              "fields": [
                {{"fieldname": "note", "label": "Note", "fieldtype": "Data",
                 "insert_after": "title", "reqd": false, "hidden": false,
                 "read_only": false}}
              ],
              "properties": [
                {{"fieldname": "note", "property": "placeholder", "value": "here"}}
              ]
            }}"#
        );
        std::fs::write(dir.join("Custom-Doc.json"), payload).unwrap();
    }

    #[test]
    fn a_world_is_read_back_with_its_doctype() {
        let root = scratch_dir("read");
        write_world(&root.join("demo"), "Task Line");

        let found = read_world_customizations(&root.join("demo")).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].doctype, "Task Line");
        assert_eq!(found[0].customization.fields[0].fieldname, "note");

        // A world that ships nothing is not an error.
        assert!(
            read_world_customizations(&root.join("empty"))
                .unwrap()
                .is_empty()
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_malformed_file_names_itself() {
        let root = scratch_dir("bad");
        let dir = root.join("demo/customizations");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Broken.json"), "{not json").unwrap();

        let err = read_world_customizations(&root.join("demo")).unwrap_err();
        assert!(
            err.to_string().contains("Broken.json"),
            "the error has to identify the file: {err}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn applying_a_world_is_idempotent() {
        let pool = ferris_db::memory_db().await.unwrap();
        let root = scratch_dir("apply");
        write_world(&root.join("demo"), "Task Line");

        let first = apply_world_customizations(&pool, &root.join("demo"))
            .await
            .unwrap();
        assert_eq!(first, 2, "one field and one property");
        // Twice: the upserts replace instead of duplicating.
        let second = apply_world_customizations(&pool, &root.join("demo"))
            .await
            .unwrap();
        assert_eq!(second, 2);

        let store = CustomizationStore::with_db(pool.clone());
        let fields = store.custom_fields("Task Line").await.unwrap();
        assert_eq!(fields.len(), 1);
        let setters = store.property_setters("Task Line").await.unwrap();
        assert_eq!(setters.len(), 1);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn only_enabled_apps_are_applied() {
        let pool = ferris_db::memory_db().await.unwrap();
        let root = scratch_dir("enabled");
        write_world(&root.join("demo"), "Demo Doc");
        write_world(&root.join("other"), "Other Doc");

        let applied = apply_all(&pool, &root, &["other".to_string()])
            .await
            .unwrap();
        assert_eq!(applied, 2, "only `other`");

        let store = CustomizationStore::with_db(pool.clone());
        assert!(
            store.custom_fields("Demo Doc").await.unwrap().is_empty(),
            "the disabled app was not applied"
        );
        assert_eq!(store.custom_fields("Other Doc").await.unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    // -----------------------------------------------------------------------
    // File-based metadata bundle
    // -----------------------------------------------------------------------

    /// A world with one `DocType`, one fixture and one `Report` row, in the
    /// layout `ferris build` ships and the runtime reads.
    fn write_metadata_world(world: &Path, tag: &str) -> (String, String) {
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let doctype = format!("Probe {tag} {suffix}");
        let report = format!("Probe Report {tag} {suffix}");
        std::fs::create_dir_all(world.join("doctypes")).unwrap();
        std::fs::write(
            world.join("doctypes/probe.json"),
            format!(
                r#"{{"name": "{doctype}", "title_field": "title", "fields": [
                    {{"fieldname": "title", "fieldtype": "Data"}},
                    {{"fieldname": "qty", "fieldtype": "Int"}}
                ]}}"#
            ),
        )
        .unwrap();
        std::fs::create_dir_all(world.join("fixtures")).unwrap();
        std::fs::write(
            world.join("fixtures/probe.json"),
            format!(r#"[{{"doctype": "{doctype}", "name": "row-1", "title": "first", "qty": 1}}]"#),
        )
        .unwrap();
        std::fs::create_dir_all(world.join("reports")).unwrap();
        std::fs::write(
            world.join("reports/probe.json"),
            format!(
                r#"{{"name": "{report}", "report_name": "{report}", "report_type": "Query Report", "query": "select 1"}}"#
            ),
        )
        .unwrap();
        std::fs::write(
            world.join("hooks.json"),
            format!(
                r#"{{"doc_events": {{"{doctype}": {{"validate": ["{tag}.tasks.validate"]}}}}, "scheduler": {{"daily": ["{tag}.tasks.cleanup"]}}}}"#
            ),
        )
        .unwrap();
        (doctype, report)
    }

    async fn row_count(pool: &Db, doctype: &str) -> i64 {
        let table = ferris_schema::migration::document_table(doctype).unwrap();
        pool.fetch_scalar::<i64>(&ferris_db::Stmt::raw(format!(
            "SELECT COUNT(*) FROM \"{table}\""
        )))
        .await
        .unwrap()
        .unwrap()
    }

    #[tokio::test]
    async fn a_bundle_applies_and_reapplies_without_duplicating() {
        let pool = ferris_db::memory_db().await.unwrap();
        let root = scratch_dir("metadata-apply");
        let world = root.join("demo");
        let (doctype, report) = write_metadata_world(&world, "demo");

        let first = apply_world_metadata(&pool, &world, Customizations::Apply)
            .await
            .expect("a valid bundle applies");
        assert_eq!(first.report.doctypes.created, 1, "{:?}", first.report);
        assert_eq!(first.report.fixtures.created, 1, "{:?}", first.report);
        assert_eq!(first.report.reports.created, 1, "{:?}", first.report);
        assert_eq!(row_count(&pool, &doctype).await, 1);

        let second = apply_world_metadata(&pool, &world, Customizations::Apply)
            .await
            .expect("re-applying converges");
        assert_eq!(second.report.doctypes.created, 0, "{:?}", second.report);
        assert_eq!(second.report.doctypes.skipped, 1, "{:?}", second.report);
        assert_eq!(second.report.fixtures.created, 0, "{:?}", second.report);
        assert_eq!(second.report.fixtures.skipped, 1, "{:?}", second.report);
        assert_eq!(second.report.reports.skipped, 1, "{:?}", second.report);
        assert_eq!(
            row_count(&pool, &doctype).await,
            1,
            "a second pass must not duplicate the fixture row"
        );
        assert!(
            second.report.app == "demo",
            "the report names its app: {:?}",
            second.report
        );
        assert!(report.starts_with("Probe Report"), "{report}");
        assert!(
            counters_line(&second.report).contains("fixtures 1"),
            "{}",
            counters_line(&second.report)
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn a_migrate_pass_reports_every_enabled_world() {
        let pool = ferris_db::memory_db().await.unwrap();
        let root = scratch_dir("metadata-all");
        write_metadata_world(&root.join("first"), "first");
        write_metadata_world(&root.join("second"), "second");

        let applied = apply_all_metadata(&pool, &root, &[], Customizations::Apply)
            .await
            .expect("both worlds apply");
        assert_eq!(applied.len(), 2);
        let apps: Vec<&str> = applied
            .iter()
            .map(|world| world.bundle.app.as_str())
            .collect();
        assert_eq!(apps, vec!["first", "second"], "file-name order");
        for world in &applied {
            assert_eq!(world.report.doctypes.created, 1, "{:?}", world.report);
            assert_eq!(world.report.fixtures.created, 1, "{:?}", world.report);
            assert_eq!(world.report.reports.created, 1, "{:?}", world.report);
        }

        let only = apply_all_metadata(&pool, &root, &["second".to_string()], Customizations::Apply)
            .await
            .unwrap();
        assert_eq!(only.len(), 1, "the allow-list selects one world");
        assert_eq!(only[0].bundle.app, "second");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_invalid_json_file_names_itself() {
        let root = scratch_dir("metadata-bad-json");
        let world = root.join("demo");
        std::fs::create_dir_all(world.join("doctypes")).unwrap();
        std::fs::write(world.join("doctypes/broken.json"), "{not json").unwrap();

        let err = read_world_metadata(&world).expect_err("malformed JSON must be refused");
        assert!(
            err.to_string().contains("broken.json"),
            "the error has to identify the file: {err}"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_reserved_doctype_fails_the_bundle() {
        let root = scratch_dir("metadata-reserved");
        let world = root.join("demo");
        std::fs::create_dir_all(world.join("doctypes")).unwrap();
        std::fs::write(
            world.join("doctypes/user.json"),
            r#"{"name": "User", "fields": []}"#,
        )
        .unwrap();

        let err = read_world_metadata(&world).expect_err("a framework name is reserved");
        let message = err.to_string();
        assert!(message.contains("reserved"), "{message}");
        assert!(message.contains("User"), "{message}");
        assert!(message.contains("user.json"), "{message}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_fixture_of_an_unknown_doctype_fails_the_bundle() {
        let root = scratch_dir("metadata-fixture");
        let world = root.join("demo");
        std::fs::create_dir_all(world.join("fixtures")).unwrap();
        std::fs::write(
            world.join("fixtures/ghost.json"),
            r#"[{"doctype": "No Such Doc", "name": "row-1"}]"#,
        )
        .unwrap();

        let err = read_world_metadata(&world).expect_err("the fixture target does not exist");
        let message = err.to_string();
        assert!(message.contains("No Such Doc"), "{message}");
        assert!(message.contains("ghost.json"), "{message}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_malformed_hook_handler_fails_the_bundle() {
        let root = scratch_dir("metadata-hook");
        let world = root.join("demo");
        std::fs::create_dir_all(&world).unwrap();
        std::fs::write(
            world.join("hooks.json"),
            r#"{"doc_events": {"Notification": {"validate": ["not a handler"]}}, "scheduler": {}}"#,
        )
        .unwrap();

        let err = read_world_metadata(&world).expect_err("a handler must be a published method");
        let message = err.to_string();
        assert!(message.contains("not a handler"), "{message}");
        assert!(message.contains("hooks.json"), "{message}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A world with one `DocType` and a `hooks.json` that points at `handler`.
    fn write_hook_world(world: &Path, handler: &str) -> String {
        let doctype = format!("Probe Hooks {}", uuid::Uuid::new_v4().simple());
        std::fs::create_dir_all(world.join("doctypes")).unwrap();
        std::fs::write(
            world.join("doctypes/probe.json"),
            format!(
                r#"{{"name": "{doctype}", "fields": [{{"fieldname": "title", "fieldtype": "Data"}}]}}"#
            ),
        )
        .unwrap();
        std::fs::write(
            world.join("hooks.json"),
            format!(
                r#"{{"doc_events": {{"{doctype}": {{"on_submit": ["{handler}"]}}}}, "scheduler": {{}}}}"#
            ),
        )
        .unwrap();
        doctype
    }

    #[tokio::test]
    async fn a_hook_server_script_must_exist_before_anything_is_applied() {
        let pool = ferris_db::memory_db().await.unwrap();
        let root = scratch_dir("metadata-hook-script");
        let world = root.join("demo");
        let doctype = write_hook_world(&world, "server_script:No Such Script");

        let err = apply_world_metadata(&pool, &world, Customizations::Skip)
            .await
            .expect_err("the row does not exist");
        let message = err.to_string();
        assert!(message.contains("demo"), "{message}");
        assert!(message.contains("hooks.json"), "{message}");
        assert!(message.contains(&doctype), "{message}");
        assert!(message.contains("on_submit"), "{message}");
        assert!(message.contains("No Such Script"), "{message}");
        assert!(
            ferris_schema::get_doctype(&doctype).is_none(),
            "the check runs before the first effect, so the DocType is not registered"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn a_hook_server_script_may_ship_with_the_same_bundle() {
        let pool = ferris_db::memory_db().await.unwrap();
        let root = scratch_dir("metadata-hook-script-ok");
        let world = root.join("demo");
        let doctype = write_hook_world(&world, "server_script:Post Invoice");
        std::fs::create_dir_all(world.join("server_scripts")).unwrap();
        std::fs::write(
            world.join("server_scripts/post.json"),
            format!(
                r#"{{"name": "Post Invoice", "script_name": "Post Invoice",
                     "script_type": "DocType Event", "event_type": "After Submit",
                     "reference_doctype": "{doctype}", "script": "1 + 1"}}"#
            ),
        )
        .unwrap();

        let applied = apply_world_metadata(&pool, &world, Customizations::Skip)
            .await
            .expect("the row the hooks.json names is part of the bundle");
        assert_eq!(
            applied.report.server_scripts.created, 1,
            "{:?}",
            applied.report
        );
        assert_eq!(applied.report.doctypes.created, 1, "{:?}", applied.report);

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The contract order matters: a customization that adds a field must be a
    /// real column before the fixture that writes that field runs.
    #[tokio::test]
    async fn a_customization_is_applied_before_the_fixture_that_uses_it() {
        let pool = ferris_db::memory_db().await.unwrap();
        let root = scratch_dir("metadata-order");
        let world = root.join("demo");
        std::fs::create_dir_all(world.join("doctypes")).unwrap();
        let doctype = format!("Probe Order {}", uuid::Uuid::new_v4().simple());
        std::fs::write(
            world.join("doctypes/probe.json"),
            format!(
                r#"{{"name": "{doctype}", "fields": [{{"fieldname": "title", "fieldtype": "Data"}}]}}"#
            ),
        )
        .unwrap();
        std::fs::create_dir_all(world.join("customizations")).unwrap();
        std::fs::write(
            world.join("customizations/probe.json"),
            format!(
                r#"{{"doctype": "{doctype}", "fields": [
                    {{"fieldname": "note", "label": "Note", "fieldtype": "Data",
                     "insert_after": "title", "reqd": false, "hidden": false,
                     "read_only": false}}
                ], "properties": []}}"#
            ),
        )
        .unwrap();
        std::fs::create_dir_all(world.join("fixtures")).unwrap();
        std::fs::write(
            world.join("fixtures/probe.json"),
            format!(
                r#"[{{"doctype": "{doctype}", "name": "row-1", "title": "one", "note": "hello"}}]"#
            ),
        )
        .unwrap();

        let applied = apply_world_metadata(&pool, &world, Customizations::Apply)
            .await
            .expect("the customization is part of the pass");
        assert_eq!(applied.customizations, 1);
        assert_eq!(applied.report.fixtures.created, 1, "{:?}", applied.report);

        let table = ferris_schema::migration::document_table(&doctype).unwrap();
        let stmt = ferris_db::Stmt::new(
            format!("SELECT note FROM \"{table}\" WHERE name = ?"),
            vec![ferris_core::Value::from("row-1")],
        );
        let note = pool
            .fetch_optional(&stmt)
            .await
            .unwrap()
            .and_then(|row| row.opt_str("note"));
        assert_eq!(
            note.as_deref(),
            Some("hello"),
            "the fixture wrote the field the customization added"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn shipping_metadata_mirrors_the_world_directory_only() {
        let root = scratch_dir("metadata-ship");
        let package = root.join("package");
        let source_world = package.join("world");
        std::fs::create_dir_all(source_world.join("doctypes")).unwrap();
        std::fs::write(source_world.join("doctypes/task.json"), "{}").unwrap();
        std::fs::write(source_world.join("hooks.json"), "{}").unwrap();
        // A legacy copy at the package root must be ignored: `world/` is the
        // single source.
        std::fs::create_dir_all(package.join("doctypes")).unwrap();
        std::fs::write(package.join("doctypes/root.json"), "{}").unwrap();
        let world = root.join("runtime/demo");

        let shipped = ship_metadata(&package, &world).unwrap();
        assert_eq!(shipped, 2, "the two entries the source world carries");
        assert!(world.join("doctypes/task.json").is_file());
        assert!(world.join("hooks.json").is_file());
        assert!(
            !world.join("doctypes/root.json").exists(),
            "metadata at the package root is not a second source"
        );

        // Removing the file from `world/` stops it applying in the runtime.
        std::fs::remove_file(source_world.join("doctypes/task.json")).unwrap();
        ship_metadata(&package, &world).unwrap();
        assert!(
            !world.join("doctypes/task.json").exists(),
            "a removed declaration is not left behind"
        );

        // And the whole entry disappears with it, so a later install cannot
        // resurrect a directory the operator deleted.
        std::fs::remove_dir_all(source_world.join("doctypes")).unwrap();
        ship_metadata(&package, &world).unwrap();
        assert!(
            !world.join("doctypes").exists(),
            "a removed metadata directory is removed from the world"
        );
        assert!(
            world.join("hooks.json").is_file(),
            "the entries still in source world are untouched"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Fixtures seed every runtime definition DocType (routes, methods, widgets,
    /// dashboards, workspaces, folders and UI extensions) with one apply pass;
    /// the DB readers and the bundle projection see the same rows.
    #[tokio::test]
    #[allow(clippy::too_many_lines)] // one self-contained fixture bundle and its readers
    async fn definition_fixtures_seed_the_runtime_registries() {
        let pool = ferris_db::memory_db().await.unwrap();
        let root = scratch_dir("definition-fixtures");
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let app_owner = format!("demo-{suffix}");
        let world = root.join(&app_owner);
        std::fs::create_dir_all(world.join("fixtures")).unwrap();
        std::fs::write(
            world.join("fixtures/definitions.json"),
            format!(
                r#"{{
  "doctype": "Route",
  "records": [
    {{ "name": "app-{suffix}", "method": "*", "path": "/apps/{app_owner}", "kind": "http" }}
  ]
}}"#
            ),
        )
        .unwrap();
        std::fs::write(
            world.join("fixtures/methods.json"),
            format!(
                r#"{{
  "doctype": "Method",
  "records": [
    {{ "name": "{app_owner}.ping", "params": [], "returns": "string", "description": "Ping" }}
  ]
}}"#
            ),
        )
        .unwrap();
        std::fs::write(
            world.join("fixtures/folders.json"),
            r#"{
  "doctype": "Folder",
  "records": [{ "name": "demo-folder", "label": "Demo", "icon": "package" }]
}"#,
        )
        .unwrap();
        std::fs::write(
            world.join("fixtures/widgets.json"),
            format!(
                r#"{{
  "doctype": "Widget",
  "records": [
    {{
      "name": "{app_owner}.kpi",
      "label": "KPI",
      "app": "{app_owner}",
      "widget_name": "kpi",
      "component": "demo-kpi",
      "kind": "stat",
      "span": 16,
      "rows": 3,
      "mobile_span": 9,
      "mobile_rows": 5
    }}
  ]
}}"#
            ),
        )
        .unwrap();
        std::fs::write(
            world.join("fixtures/dashboards.json"),
            format!(
                r#"{{
  "doctype": "Dashboard",
  "records": [
    {{
      "name": "board-{suffix}",
      "label": "Board",
      "route": "/board-{suffix}",
      "widgets": [
        {{
          "widget_id": "kpi",
          "widget": "{app_owner}.kpi",
          "span": 16,
          "col": 0,
          "row": 0,
          "rows": 3
        }}
      ],
      "mobile_widgets": [
        {{
          "widget_id": "kpi",
          "widget": "{app_owner}.kpi",
          "span": 9,
          "col": 0,
          "row": 0,
          "rows": 5
        }}
      ]
    }}
  ]
}}"#
            ),
        )
        .unwrap();
        std::fs::write(
            world.join("fixtures/workspaces.json"),
            format!(
                r#"{{
  "doctype": "Workspace",
  "records": [
    {{
      "name": "ws-{suffix}",
      "label": "Workspace",
      "title": "Workspace",
      "module": "{app_owner}",
      "icon": "package",
      "folder": "demo-folder",
      "type": "Workspace",
      "standard": true,
      "public": true,
      "links": [
        {{
          "type": "Link",
          "label": "Docs",
          "link_type": "DocType",
          "link_to": "ToDo"
        }}
      ]
    }}
  ]
}}"#
            ),
        )
        .unwrap();
        std::fs::write(
            world.join("fixtures/ui.json"),
            format!(
                r#"{{
  "doctype": "UI Extension",
  "records": [
    {{
      "name": "view-{suffix}",
      "slot": "form.view",
      "target_doctype": "ToDo",
      "component": "demo-view",
      "label": "Demo view",
      "props": [["mode", "compact"]],
      "requires": null
    }}
  ]
}}"#
            ),
        )
        .unwrap();

        let applied = apply_world_metadata(&pool, &world, Customizations::Skip)
            .await
            .expect("definition fixtures apply");
        assert!(applied.report.fixtures.created >= 7, "{:?}", applied.report);

        let definitions = ferris_wasm::HostDefinitions::from_bundle(&applied.bundle)
            .expect("route and method definitions project");
        assert_eq!(definitions.routes.len(), 1);
        assert_eq!(definitions.routes[0].path, format!("/apps/{app_owner}"));
        assert_eq!(definitions.methods.len(), 1);
        assert_eq!(definitions.methods[0].name, format!("{app_owner}.ping"));

        let widgets = ferris_api::widgets::list_apps(&pool)
            .await
            .expect("widget rows read");
        let widget_app = widgets
            .iter()
            .find(|app| app.owner == app_owner)
            .expect("fixture widget owner");
        assert_eq!(widget_app.widgets[0].name, "kpi");
        assert_eq!(
            widget_app.widgets[0].mobile_size,
            Some(ferris_schema::contract::GridSize { span: 9, rows: 5 })
        );

        let dashboards = ferris_api::dashboards::db_apps(&pool).await;
        let board_app = dashboards
            .iter()
            .find(|app| app.owner == app_owner)
            .expect("fixture dashboard owner");
        assert_eq!(board_app.dashboards[0].widgets[0].span, Some(16));
        assert_eq!(board_app.dashboards[0].mobile_widgets[0].span, Some(9));

        let extensions = ferris_api::ui_extensions_store::db_apps(&pool)
            .await
            .expect("ui extension rows read");
        let extension_app = extensions
            .iter()
            .find(|app| app.owner == app_owner)
            .expect("fixture extension owner");
        assert_eq!(extension_app.extensions[0].component, "demo-view");
        assert_eq!(extension_app.extensions[0].doctype.as_deref(), Some("ToDo"));

        let folders = ferris_api::workspace_store::load_folders(&pool)
            .await
            .expect("folder rows read");
        assert!(folders.iter().any(|folder| folder.name == "demo-folder"));
        let pages = ferris_api::workspace_store::load_pages(&pool)
            .await
            .expect("workspace rows read");
        let page = pages
            .iter()
            .find(|page| page.spec.name == format!("ws-{suffix}"))
            .expect("fixture workspace");
        assert_eq!(page.spec.folder.as_deref(), Some("demo-folder"));
        assert_eq!(page.spec.items[0].doctype.as_deref(), Some("ToDo"));

        let _ = std::fs::remove_dir_all(&root);
    }
}
