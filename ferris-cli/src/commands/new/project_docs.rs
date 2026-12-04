//! Non-code files: `.gitignore` and `README.md`.

use anyhow::Result;
use std::fs;
use std::path::Path;

pub(super) fn write_gitignore(project_dir: &Path) -> Result<()> {
    fs::write(
        project_dir.join(".gitignore"),
        "/target\nCargo.lock\n*.db\n.env\n",
    )?;
    Ok(())
}

/// The bench repository ignores build output and, above all, `sites/`.
///
/// A site's `site_config.json` carries the database password and its instances
/// carry uploaded files and the app's secrets; none of that belongs in git.
pub(in crate::commands) fn write_bench_gitignore(root: &Path) -> Result<()> {
    let path = root.join(".gitignore");
    if path.exists() {
        return Ok(());
    }
    fs::write(
        path,
        "/target\n/apps/*/target\n*.db\n.env\n\n# Runtime logs\n/logs/\n\n# Deployments: credentials, data, files and secrets\n/sites/\n\n# App dev worlds (the exported template lives in apps/<app>/world)\n/apps/*/data/\n/apps/*/files/\n/apps/*/secrets/\n/apps/*/world/data/\n/apps/*/world/files/\n/apps/*/world/secrets/\n",
    )?;
    Ok(())
}

pub(super) fn write_readme(project_dir: &Path, name: &str) -> Result<()> {
    fs::write(project_dir.join("README.md"), render_readme(name))?;
    Ok(())
}

pub(super) fn render_readme(name: &str) -> String {
    format!(
        r#"# {name}

A Ferris app: a WIT/WASM component. It compiles to `wasm32-wasip3` and runs as
a plugin inside the `ferris` binary — the framework hosts every service (the
database, the file store, sockets, TLS certificates, schedules, delivery), and
the plugin never touches any of them directly.

The app lives at `apps/{name}/` inside its bench. Run the commands from the
bench root so the catalogue (`apps/`) and the sites (`sites/`) are the same
ones `ferris build` and `ferris site` resolve:

```bash
ferris dev --app {name}     # build + hot-reload this app
ferris build --app {name}   # build apps/{name}/{name}.wasm (the catalogue package)
ferris migrate              # apply the framework schema
```

`ferris build` also writes `apps/{name}/plugin.toml` and a `world/` template,
which is exactly the package `ferris site install-app {name}` copies into a
site. The site's copy is independent: upgrading the catalogue never changes a
site's pinned component until it is reinstalled with `--force`.

## What the app declares

The app contract is `ferris:framework@0.4.0` (`wit/ferris.wit`). Its imports are
focused by concern — `types`, `data`, `http`, `streams`, `datagrams`,
`dns`, `platform`, `config`, `cache`, `jobs`, `pki`, `process`, `events` and
`descriptor` — and an app imports only the ones it calls. Nothing is configured
by the host operator: `describe()` declares, and the declaration is the grant.
DocTypes, fixtures, hooks, reports and scripts are **files**, not declarations
(see below).

`describe()` returns `Descriptor {{ capabilities, declarations, version }}`.
`capabilities` lists what the app asks for; `declarations` is one flat list the
host projects by kind. The scaffold lists `routes`, `docstore-read`,
`docstore-write`, `scheduler`, `notifications` and `pubsub`. Those are
**primordial** — the app always has them, and listing one is only
documentation. A **specific** capability (`streams`, `streams-listen`, `udp`,
`dns-server`, `raw-sockets`, `process`, `threads`, `tls-client`, `tls-server`,
`http-unrestricted`, `pki`, `overrides`) widens a host boundary and is granted
by declaring it. Any call outside the resulting set fails with
`permission-denied`; `platform::grants()` reports the effective set.

`declarations` is a flat list, not one field per kind. Each entry is a
`Declaration::Route`, `Method`, `Folder`, `Workspace`, `Locale` or
`Subscription` (plus the optional `Theme`, `FormView`, `Widget`, `Dashboard`,
`WebsiteRoute`, `Config`, `Asset`, network defaults and `RequiresApp`). An
absent kind is an empty section, never a filled-in default.

A route is what makes `handle-request` reachable: each dispatch names the
matched `route-id` (API methods arrive as `method:<name>`), and the guest parses
`request.path` itself. `%stream` routes carry a listener instead, and their
connections arrive through `handle-stream` (frames) and `handle-stream-event`
(`opened` / `closed` / `error`).

## Metadata lives in files

Durable metadata is a tree at the app source root, next to `plugin.toml`. The
host reads it back from the app's **world** — `apps/{name}/` in development,
`sites/<site>/plugins/{name}/` once installed, both mounted at `/world`:

```text
doctypes/*.json        one DoctypeMeta per file (the scaffold ships Task.json)
fixtures/*.json        reference rows, upserted by `name`
hooks.json             doc events and scheduler: {{"doc_events":{{}},"scheduler":{{}}}}
reports/*.json         Report rows
print_formats/*.json   Print Format rows
server_scripts/*.json  Server Script rows
client_scripts/*.json  Client Script rows
actions/*.json         DocType Action rows the app owns (reconciled)
```

`ferris build` copies the tree into the package's `world/` template, so the
package is the one shape `ferris site install-app` copies into a site.
`ferris app install` and `ferris site install-app` copy it into the world the
host reads and apply it; `ferris migrate` re-applies every enabled world, and
`ferris serve`/`ferris dev` validate and apply a bundle before publishing its
component. A malformed file fails the install or the boot naming the file and
field.

The files are the source of truth and re-applying is an upsert: a second pass
never duplicates a row, and removing a file stops managing it without deleting
stored data. `actions/` is the exception: those rows are managed by the app, so
an action dropped from the files is deleted (with its params) on the next pass,
while operator rows created in the Desk (`app = ""`) are never touched. The host
wires `hooks.json` doc events at boot; its `scheduler` entries become rows of the
installation-wide schedule table, fired through the job queue. Removing an entry
stops it on the next metadata pass; scheduling created at runtime through
`jobs.schedule` is independent and untouched.

The app's own world (`apps/<app>/` in development,
`sites/<site>/plugins/<app>/` once installed, both mounted at `/world`) is
primordial: the app writes its files, blobs and `secrets/.env` there, and no
separate file host API exists.

## Locales

The scaffold declares `Declaration::Locale("en")` in `describe()` and ships
`locales/en.toml`. Add one file per tag and the matching declaration;
`ferris app install` refuses a declaration and a directory that disagree.
Metadata labels follow the host convention `doctype.<X>.label`,
`field.<X>.<field>.label` and `workspace.<X>.label`, so the app is translated
without changing identifiers.

## Permissions (`docperm.toml`)

A WASM descriptor has no permissions field. The scaffold ships
`docperm.toml` next to `plugin.toml`; `ferris site
install-app` applies its `[[permissions]]` rows to that site's database (the
same rows `ferris role-permissions set` writes). The default grants the
administrator full rights on `Task`; add a role to let other users in.

## Capabilities: declared, not configured

The capabilities that widen a host boundary are `http-unrestricted`,
`tls-client`, `tls-server`, `streams`, `streams-listen`, `udp`, `dns-server`,
`raw-sockets`, `process` and `threads`, plus `pki` and `overrides` (replacing a
framework API). None has an operator switch: declaring one in
`describe().capabilities` is the request and the grant.

A grant is **not** the same question as "does this binary have the subsystem at
all". The framework is built from optional verticals (`api`, `web`, `realtime`,
`jobs`, `scheduler`, `email`, `files`, `print`, `report`, `integrations`,
`wasm`, `full`), and a host may be compiled without one. `platform::features()`
reports what the running host actually compiled; a surface it did not compile
answers the typed `unsupported` failure, so an app checks the list before
exposing an affordance.
"#
    )
}
