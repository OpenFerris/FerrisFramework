//! The app's durable metadata tree, generated under `world/`.
//!
//! `DocTypes` are files, not `describe()` declarations. The scaffold ships the
//! exact layout the host reads from the world:
//!
//! ```text
//! world/plugin.toml              the app manifest (name, version, config)
//! world/doctypes/Task.json       one DoctypeMeta JSON per file
//! world/fixtures/task.json       reference rows, upserted by `name`
//! world/fixtures/route.json      the app route (`Route` DocType)
//! world/fixtures/method.json     the app API method (`Method` DocType)
//! world/fixtures/folder.json     the grid folder (`Folder` DocType)
//! world/fixtures/workspace.json  the sidebar workspace (`Workspace` DocType)
//! world/hooks.json               doc events and cron schedules (both applied)
//! world/reports/                 Report rows
//! world/print_formats/           Print Format rows
//! world/server_scripts/          Server Script rows
//! world/client_scripts/          Client Script rows
//! world/actions/                 managed DocType Action rows
//! ```
//!
//! `world/` is the single durable source and the package's template:
//! `ferris build` generates the package-root `plugin.toml` from
//! `world/plugin.toml`, and `ferris app install`/`ferris site install-app`
//! mirror or copy that world into the directory the host reads
//! (`plugins/<app>/` at runtime; `apps/<app>/world/` in the catalogue).

use anyhow::{Context, Result};
use ferris_api::app_metadata::{
    ACTIONS_DIR, CLIENT_SCRIPTS_DIR, DOCTYPES_DIR, FIXTURES_DIR, HOOKS_FILE, PRINT_FORMATS_DIR,
    REPORTS_DIR, SERVER_SCRIPTS_DIR,
};
use std::fs;
use std::path::Path;

/// The directories the scaffold creates empty, so the layout is visible
/// without inventing metadata the app does not need yet.
const EMPTY_DIRS: [&str; 5] = [
    REPORTS_DIR,
    PRINT_FORMATS_DIR,
    SERVER_SCRIPTS_DIR,
    CLIENT_SCRIPTS_DIR,
    ACTIONS_DIR,
];

/// The scaffold's `Task` `DocType`.
///
/// The labels are resolved by the host through the catalogue convention
/// (`doctype.Task.label`, `field.Task.subject.label`, …), which is why the
/// declaration names fields and the `locales/en.toml` file translates them.
#[must_use]
pub fn render_task_doctype(name: &str) -> String {
    format!(
        r#"{{
  "name": "Task",
  "description": "A task published by {name}.",
  "title_field": "subject",
  "allow_rename": true,
  "allow_import": true,
  "allow_export": true,
  "fields": [
    {{
      "fieldname": "subject",
      "label": "Subject",
      "fieldtype": "Data",
      "reqd": true,
      "in_list_view": true
    }},
    {{
      "fieldname": "status",
      "label": "Status",
      "fieldtype": "Select",
      "options": "Open\nIn Progress\nDone",
      "default": "Open",
      "in_list_view": true,
      "in_standard_filter": true
    }},
    {{
      "fieldname": "due_date",
      "label": "Due Date",
      "fieldtype": "Date",
      "in_list_view": true
    }}
  ]
}}
"#
    )
}

/// A minimal fixture: the grouped form plus one named row.
///
/// Upsert by `name`, so installing or migrating twice leaves one row. Replace
/// it with the app's reference data (or delete the file; both are valid).
#[must_use]
pub fn render_task_fixture() -> String {
    r#"{
  "doctype": "Task",
  "records": [
    {
      "name": "TASK-EXAMPLE",
      "subject": "First task",
      "status": "Open"
    }
  ]
}
"#
    .to_string()
}

/// The app runtime definitions as fixture rows. The scaffold no longer emits
/// `Declaration::Route`, `Method`, `Folder` or `Workspace` in `describe()`.
#[must_use]
pub fn render_route_fixture(name: &str) -> String {
    format!(
        r#"{{
  "doctype": "Route",
  "records": [
    {{
      "name": "app",
      "method": "*",
      "path": "/apps/{name}",
      "kind": "http"
    }}
  ]
}}
"#
    )
}

#[must_use]
pub fn render_method_fixture(name: &str) -> String {
    format!(
        r#"{{
  "doctype": "Method",
  "records": [
    {{
      "name": "{name}.ping",
      "params": [],
      "returns": "string",
      "description": "Health check",
      "overrides": false
    }}
  ]
}}
"#
    )
}

#[must_use]
pub fn render_folder_fixture() -> String {
    r#"{
  "doctype": "Folder",
  "records": [
    { "name": "apps", "label": "Apps", "icon": "package" }
  ]
}
"#
    .to_string()
}

#[must_use]
pub fn render_workspace_fixture(name: &str) -> String {
    format!(
        r#"{{
  "doctype": "Workspace",
  "records": [
    {{
      "name": "{name}",
      "label": "{name}",
      "title": "{name}",
      "module": "{name}",
      "icon": "package",
      "folder": "apps",
      "type": "Workspace",
      "standard": true,
      "public": true,
      "links": [
        {{
          "type": "Link",
          "label": "Task",
          "icon": "check",
          "link_type": "DocType",
          "link_to": "Task"
        }}
      ]
    }}
  ]
}}
"#
    )
}

/// The empty hook declaration.
///
/// The shape is the contract: `doc_events` maps a `DocType` to event names
/// (`validate`, `on_submit`, …) and handlers (`app.module.function` or
/// `server_script:<name>`); `scheduler` maps a cadence or cron expression to
/// published methods, which the host registers on the schedule table; `patch`
/// maps a `DocType` to the published methods that derive fields before
/// validation and are registered as an in-engine hook.
#[must_use]
pub fn render_hooks() -> String {
    "{\n  \"doc_events\": {},\n  \"scheduler\": {},\n  \"patch\": {}\n}\n".to_string()
}

/// Write the metadata tree into a new project.
///
/// # Errors
///
/// A directory cannot be created or a file cannot be written.
pub(super) fn write_metadata(project_dir: &Path, name: &str) -> Result<()> {
    let world = project_dir.join(ferris_core::site::TEMPLATE_WORLD);
    fs::create_dir_all(&world).with_context(|| format!("cannot create {}", world.display()))?;
    let manifest = format!("name = \"{name}\"\nversion = \"0.1.0\"\n");
    let manifest_path = world.join(ferris_core::site::PLUGIN_MANIFEST);
    fs::write(&manifest_path, manifest)
        .with_context(|| format!("cannot write {}", manifest_path.display()))?;

    let doctypes = world.join(DOCTYPES_DIR);
    fs::create_dir_all(&doctypes)
        .with_context(|| format!("cannot create {}", doctypes.display()))?;
    fs::write(doctypes.join("Task.json"), render_task_doctype(name))
        .with_context(|| format!("cannot write {}", doctypes.join("Task.json").display()))?;

    let fixtures = world.join(FIXTURES_DIR);
    fs::create_dir_all(&fixtures)
        .with_context(|| format!("cannot create {}", fixtures.display()))?;
    fs::write(fixtures.join("task.json"), render_task_fixture())
        .with_context(|| format!("cannot write {}", fixtures.join("task.json").display()))?;
    for (file, contents) in [
        ("route.json", render_route_fixture(name)),
        ("method.json", render_method_fixture(name)),
        ("folder.json", render_folder_fixture()),
        ("workspace.json", render_workspace_fixture(name)),
    ] {
        let path = fixtures.join(file);
        fs::write(&path, contents).with_context(|| format!("cannot write {}", path.display()))?;
    }

    let hooks = world.join(HOOKS_FILE);
    fs::write(&hooks, render_hooks())
        .with_context(|| format!("cannot write {}", hooks.display()))?;

    for entry in EMPTY_DIRS {
        let dir = world.join(entry);
        fs::create_dir_all(&dir).with_context(|| format!("cannot create {}", dir.display()))?;
        // A placeholder keeps the empty directory in git; the loader only reads
        // `*.json`, so it is never metadata itself.
        fs::write(dir.join(".gitkeep"), "")
            .with_context(|| format!("cannot write {}", dir.join(".gitkeep").display()))?;
    }
    Ok(())
}
