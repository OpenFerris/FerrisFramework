//! Non-code files: `.gitignore` and `README.md`.

use anyhow::Result;
use std::fs;
use std::path::Path;

pub(super) fn write_gitignore(project_dir: &Path) -> Result<()> {
    fs::write(
        project_dir.join(".gitignore"),
        "/target\n/plugins\nCargo.lock\n*.db\n.env\n\n# Runtime data of the world; durable metadata in world/ is tracked\n/world/data/\n/world/files/\n/world/secrets/\n",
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
        "/target\n/apps/*/target\n/plugins\n*.db\n.env\n\n# Runtime logs\n/logs/\n\n# Deployments: credentials, data, files and secrets\n/sites/\n\n# App runtime data (the durable metadata lives in apps/<app>/world/)\n/apps/*/world/data/\n/apps/*/world/files/\n/apps/*/world/secrets/\n",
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

`world/` is the app's durable source and package template. `ferris build`
generates `apps/{name}/plugin.toml` from `world/plugin.toml`; `plugin.toml`,
`{name}.wasm` and `world/` are exactly the package
`ferris site install-app {name}` copies into a site. The site's copy is
independent: upgrading the catalogue never changes a site's pinned component
until it is reinstalled with `--force`.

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

`declarations` is a flat list, not one field per kind. The scaffold declares
`AuthMode`, `Locale` and `Subscription`; the remaining runtime declarations are
`Theme`, `WebsiteRoute`, `Config`, `Asset`, network defaults and `RequiresApp`.
Definitions of routes, methods, folders, workspaces, form views, widgets and
dashboards are **fixtures** (`fixtures/*.json`) of their framework DocTypes.

A route is what makes `handle-request` reachable: each dispatch names the
matched `route-id` (`fixtures/route.json` for routes, `fixtures/method.json` for
methods arriving as `method:<name>`), and the guest parses `request.path` itself.
`%stream` routes carry a listener instead, and their connections arrive through
`handle-stream` (frames) and `handle-stream-event` (`opened` / `closed` /
`error`).

## Metadata lives in `world/`

Durable metadata lives in the app's `world/` directory, which is both the
single source of truth and the package template. The host reads the same
layout from the runtime world — `plugins/{name}/` in development,
`sites/<site>/plugins/{name}/` once installed, both mounted at `/world`:

```text
world/plugin.toml          the app manifest (name, version, [config], service_roles)
world/doctypes/*.json      one DoctypeMeta per file (the scaffold ships Task.json)
world/fixtures/*.json      reference rows and app definitions (Route, Method, Folder, Workspace, Widget, Dashboard, UI Extension)
world/hooks.json           doc events and scheduler: {{"doc_events":{{}},"scheduler":{{}}}}
world/reports/*.json       Report rows
world/print_formats/*.json Print Format rows
world/server_scripts/*.json Server Script rows
world/client_scripts/*.json Client Script rows
world/actions/*.json       DocType Action rows the app owns (reconciled)
world/locales/<tag>.toml   translation catalogues (the scaffold ships en.toml)
world/docperm.toml         access rules applied by `ferris site install-app`
world/customizations/*.json exported Custom Field / Property Setter payloads
```

`ferris dev` watches `world/` and mirrors its metadata into the runtime world
before applying it, so a DocType, fixture, hook, locale or permission edit is
picked up without a manual copy step. `ferris build` produces the package
(`plugin.toml`, `{name}.wasm`, `world/`) from that same tree; `ferris app
install` and `ferris site install-app` consume the package `world/` and apply
it. `ferris migrate` re-applies every enabled world, and `ferris serve`/
`ferris dev` validate and apply a bundle before publishing its component. A
malformed file fails the install or the boot naming the file and field. The
`plugin.toml` at the package root is generated from `world/plugin.toml` by
`ferris build`; edit the one in `world/`.

The files are the source of truth and re-applying is an upsert: a second pass
never duplicates a row, and removing a file stops managing it without deleting
stored data. `actions/` is the exception: those rows are managed by the app, so
an action dropped from the files is deleted (with its params) on the next pass,
while operator rows created in the Desk (`app = ""`) are never touched. The host
wires `hooks.json` doc events at boot; its `scheduler` entries become rows of the
installation-wide schedule table, fired through the job queue. Removing an entry
stops it on the next metadata pass; scheduling created at runtime through
`jobs.schedule` is independent and untouched.

The runtime world (`plugins/<app>/` in development,
`sites/<site>/plugins/<app>/` once installed, both mounted at `/world`) is
primordial: the app writes its files, blobs and `secrets/.env` there, and no
separate file host API exists. The source metadata lives in `world/` and is
mirrored into that runtime world.

## Locales

The scaffold declares `Declaration::Locale("en")` in `describe()` and ships
`world/locales/en.toml`. Add one file per tag and the matching declaration;
`ferris app install` refuses a declaration and a directory that disagree.
Metadata labels follow the host convention `doctype.<X>.label`,
`field.<X>.<field>.label` and `workspace.<X>.label`, so the app is translated
without changing identifiers.

## Permissions (`docperm.toml`)

A WASM descriptor has no permissions field. The scaffold ships
`world/docperm.toml`; `ferris site install-app` applies its `[[permissions]]`
rows to that site's database (the same rows `ferris role-permissions set`
writes). The default grants the administrator full rights on `Task`; add a role
to let other users in.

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
