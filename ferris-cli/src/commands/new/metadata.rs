//! The app's durable metadata tree, generated at the source root.
//!
//! `DocTypes` are files, not `describe()` declarations. The scaffold ships the
//! exact layout the host reads from the world:
//!
//! ```text
//! doctypes/Task.json      one DoctypeMeta JSON per file
//! fixtures/task.json      reference rows, upserted by `name`
//! hooks.json              doc events and cron schedules (both applied)
//! reports/                Report rows
//! print_formats/          Print Format rows
//! server_scripts/         Server Script rows
//! client_scripts/         Client Script rows
//! actions/                managed DocType Action rows
//! ```
//!
//! `ferris build` copies this tree into the package's `world/` template, and
//! `ferris app install`/`ferris site install-app` copy it into the world the
//! host reads (`plugins/<app>/`; `apps/<app>/` in development).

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
    let doctypes = project_dir.join(DOCTYPES_DIR);
    fs::create_dir_all(&doctypes)
        .with_context(|| format!("cannot create {}", doctypes.display()))?;
    fs::write(doctypes.join("Task.json"), render_task_doctype(name))
        .with_context(|| format!("cannot write {}", doctypes.join("Task.json").display()))?;

    let fixtures = project_dir.join(FIXTURES_DIR);
    fs::create_dir_all(&fixtures)
        .with_context(|| format!("cannot create {}", fixtures.display()))?;
    fs::write(fixtures.join("task.json"), render_task_fixture())
        .with_context(|| format!("cannot write {}", fixtures.join("task.json").display()))?;

    let hooks = project_dir.join(HOOKS_FILE);
    fs::write(&hooks, render_hooks())
        .with_context(|| format!("cannot write {}", hooks.display()))?;

    for entry in EMPTY_DIRS {
        let dir = project_dir.join(entry);
        fs::create_dir_all(&dir).with_context(|| format!("cannot create {}", dir.display()))?;
        // A placeholder keeps the empty directory in git; the loader only reads
        // `*.json`, so it is never metadata itself.
        fs::write(dir.join(".gitkeep"), "")
            .with_context(|| format!("cannot write {}", dir.join(".gitkeep").display()))?;
    }
    Ok(())
}
