# AGENTS.md — FerrisFramework

Operating contract for any agent (or human) working on **FerrisFramework**, the
public facade of Ferris: Desk, verticals, WASM host, server and CLI. It
describes the tree as it exists today; verify before trusting it and update it
when reality changes.

Read §0 (container rule), §1 (compaction) and §2 (sibling Core) first.

---

## 0. HARD RULE — build inside the project container

FerrisFramework builds inside the **pinned image** defined by this repository.

| Fact | Value |
|---|---|
| Image | `ferris-dev`, built from `Dockerfile` |
| Orchestration | `compose.yaml` (service `ferris`, PostgreSQL, Redis) |
| Workspace | this repository at `/workspace`; **FerrisCore at `/FerrisCore`** |
| Toolchain | `rust-toolchain.toml` pins **1.100.0** |
| Targets | `wasm32-unknown-unknown`, `wasm32-wasip2`, `wasm32-wasip3` |
| Also inside | Bun 1.4.5, `wasm-bindgen-cli` 0.2.130, `cargo-leptos`, `wasm-tools` |
| User | non-root `ferris`; its UID/GID must equal the checkout owner. `USER_ID`/`GROUP_ID` are build args (default 1000); `make image` passes the checkout's values. |

### Canonical way to run a command

```bash
docker compose run --rm ferris cargo check --all-targets
docker compose run --rm ferris make build        # Desk + ferris + ferris-appd
```

The image user must match the checkout owner. Build it with the checkout's
UID/GID (`make image` on the host); a mismatched image leaves `target/` files
the owner cannot overwrite.

### Identity: run as the checkout owner, never root

- `make` refuses a UID/GID that differs from the checkout owner.
- In a rootless Podman/Distrobox container the **container root maps to a
  subuid** (100000 on this machine), not to your user. `podman exec -u root`
  writes files the owner cannot overwrite. Use `distrobox enter rust_env` or
  `podman exec -u "$(stat -c %u .)" rust_env ...`.
- The compose service is already non-root (`ferris`); it is correct only when
  its UID/GID matches the checkout (see `make image`).

Define it once per session:

```bash
dx() { docker compose run --rm ferris sh -lc "$*"; }
dx cargo check-cli
```

Inside the devcontainer (`.devcontainer/devcontainer.json`) run the command
directly; the workspace and toolchain are the same.

### Session sanity check (run first)

```bash
docker compose run --rm ferris sh -lc 'rustc -V && cargo -V && bun --version && rustup target list --installed && test "$(id -u)" = "$(stat -c %u /workspace)" && echo uid-ok'
```

Must print `1.100.0` for both `rustc` and `cargo`, a Bun 1.4.5 version and both
WASM targets. If the image is stale, rebuild it (`docker compose build --no-cache`);
do not install a second toolchain on the host.

### Build cache: one target dir, incremental always on

- `CARGO_TARGET_DIR=/home/stvll/environments/rust/.cache/cargo-target` is the
  **only** target dir. It lives in the container `~/.zshrc` and is mirrored in
  `~/.cargo/config.toml` and `~/.profile` so `bash -lc` (and therefore every
  subagent) sees it too. Never pass a per-checkout or per-worktree target dir:
  it duplicates the dependency cache and fills the disk.
- `CARGO_INCREMENTAL=1` locally (and `incremental = true` in the cargo config).
  CI keeps it off; do not copy the CI value into the container. `sccache` is
  **not** the rustc wrapper: it rejects incremental compilation, and the shared
  target dir already is the cache. Do not reintroduce it.
- If free space drops below 20 GiB, run `sh scripts/free-build-space.sh`. It
  removes incremental dirs and stale per-checkout/fixture targets. Add `--all`
  only as a last resort; it drops the shared target dir and the next build
  starts cold. Never run `cargo clean`.
- A finished worktree is removed with `git worktree remove` and
  `git worktree prune`. Parallel phases share the one cargo lock, so they take
  turns to build even when their tests run concurrently; that is the price of
  not duplicating artifacts.

### Forbidden

- **Never** run `cargo`, `rustc`, `rustup`, `cargo-leptos`, `trunk`,
  `wasm-bindgen`, `bun`, `bunx`, `tailwindcss` or `ferris` on the host.
- **Never** run them in another checkout or container with a different toolchain.
- **Never** run them as a UID/GID other than the checkout owner. In rootless
  Podman, root maps to a subuid (100000) and leaves `target/` files the owner
  cannot overwrite.
- **Never** hand-edit `target/` or copy build artifacts between host and
  container.
- **Never `cargo clean`**: it deletes the shared dependency cache. Remove only
  the profile you need and check `df -h .` before a large rebuild.

Allowed on the host: `git`, `docker`/`docker compose` (to run the project image),
read-only inspection and editors. Run a language server inside the devcontainer.

---

## 1. Compaction & continuity protocol

A checkpoint, handoff or summary MUST carry, in this order:

1. **The main task, verbatim and complete**, including every clause of a
   multi-part order. Do not paraphrase scope away.
2. **What is needed to avoid re-exploring**: files/symbols already read
   (`path:line`), commands run and results, artifacts changed, decisions and
   why.
3. **Every explicit user rule** (language, paths, prohibitions, scope limits)
   plus this file's rules that bear on the task. User rules outrank defaults.
4. **Current position and next step**: done, in progress, next action, blocked
   items, unverified claims.

Point at canonical docs and commits instead of pasting content. Never claim done
what you did not verify. Keep it small but lossless.

---

## 2. What this repository is

FerrisFramework is the product layer. It contains 17 crates and **depends on
FerrisCore by relative path**.

| Crate | Responsibility |
|---|---|
| `ferris-desk-core` | Pure Desk state machine: metadata rules, form/list reducers and effects. No UI, no I/O, no runtime (ADR 0002). |
| `ferris-desk-ports` | Infrastructure traits the Desk adapters implement: HTTP, local store, realtime, clock, messages. |
| `ferris-desk-wasm` | wasm-bindgen facade for the Desk core, one artifact per form/list feature. |
| `ferris-website` | CMS/public-site surface: `Website` DocTypes, its workspace, Markdown and page rendering. No Leptos, so the server serves the public site without the Desk UI. |
| `ferris-realtime` | WebSocket/events. |
| `ferris-jobs` | Redis-backed queue and worker. |
| `ferris-scheduler` | Cron scheduler. |
| `ferris-files` | Object storage (S3-compatible), reference `Module` migration. |
| `ferris-email` | Email vertical (declarations + host-wired mailer). |
| `ferris-print` | Print vertical (routed module). |
| `ferris-report` | Report vertical (routed module). Runs Query Reports and, through `ferris-script`, Rhai Script Reports. |
| `ferris-script` | Sandboxed Rhai (`sync`, `serde`): document-event mutations, Script Report `query(sql)` and value scripts. No network, files or runtime. |
| `ferris-integrations` | OAuth/Google/LDAP/webhook DocTypes and runtime adapters. |
| `ferris-wasm` | Native wasmtime **host** + `wit/ferris.wit` component contract. |
| `ferris-appd` | Process-per-app runtime: the host **auto-detects** handler apps (routes, methods, widgets, dashboards, websites, TLS listeners, `hooks.json`, virtual DocTypes/fields) and runs each in its own OS process; metadata/fixture-only apps are projected from `describe()` and their instance is released, so they never start a worker; handler apps also release the host metadata instance once their worker is up (UI assets/widgets and `handle-job` travel by RPC; only virtual DocTypes keep a host instance). One app per OS process, FIFO supervisor, RPC `HostApi`, nice/cgroups/liveness. The worker proxies every outbound connector (`streams.connect/listen/send/close`, `udp_*`, `raw_*`, `dns_*`) back to the host's `StreamService`, and the host transports inbound chunks/events/datagrams to the worker; `%stream` WebSocket is covered. `ferris dev` hot-reloads the worker on a component change (new methods/routes still need a restart). `ferris doctor` checks `ferris-appd`/`cgroup_root`. |
| `ferris-server` | axum router, server roles, module composition root, feature gate. The `web` role serves the Solid Desk SPA (static files) and the CMS. |
| `ferris-cli` | `ferris init/new/dev/serve/run/build/app/migrate/generate/deploy/tenant/shell/benchmark/info/doctor/config/role-permissions`, with the available commands selected by the working directory (bench root, site, app or none). |

Workspace: `resolver = "2"`, edition 2024, version **0.5.0**, Rust **1.100.0**,
MIT.

### The Desk is the Solid SPA

The product Desk is `ferris-desk-web/` (SolidJS 2 + Vite, CSR) over
`ferris-desk-core` (pure Rust, compiled to wasm by feature). The server does
**not** server-render it: the `web` role serves the built bundle and one
`index.html`, and the browser resolves the route and calls `/api`.

- Build: `make build` from the repository root builds the wasm handles, the
  SPA and both binaries (`ferris` + `ferris-appd`), inside the project
  container. Output: `dist/` with `index.html`, hashed `assets/` and
  `pkg/*.wasm`. `make desk` and `make bin` build one half.
- Serve: the bundle is resolved from `FERRIS_DESK_DIR`, then `./desk`, then the
  workspace `ferris-desk-web/dist` (compile-time sibling). A deployment ships
  `desk/index.html` beside the binary or sets the variable.
- Routes: `/` and the client prefixes (`/desk`, `/login`, `/settings`, `/report`,
  `/kanban`, `/calendar`, `/tree`, `/gantt`, …) answer `index.html`. Stored
  `Web Page`/`Web Form` rows win over the shell; a missing asset is a **404**,
  never the HTML shell.

### Document storage is columnar

A `tab<DocType>` table has **no JSON `data` column**. A document is
reconstructed from three places: the system columns (`name`, `owner`,
`docstatus`, `creation`, `modified`, `modified_by`, `amended_from`,
`workflow_state`), one column per declared field (custom fields included), and
the real child tables for `Table` fields. A field that is neither a column nor a
child table is a write error. JSON survives only as a value in itself: declared
`JSON` fields keep a JSON column, and `tab_version.data` (plus the tombstone in
`Deleted Document`) keeps a historical snapshot of the reconstructed document.
There is no legacy blob to backfill and no migration for old databases.

The rule also runs the other way for a derived field: `Workspace.content` is a
cache rebuilt from the child tables on every write
(`FerrisCore/ferris-api/src/workspace_store.rs::prepare_write`), not an authored
blob. Edit the columns and the child rows; a hand-edited `content` is
overwritten.

### Sibling Core is mandatory

Every crate that needs the engine points at the sibling checkout:

```toml
# ferris-server/Cargo.toml
ferris-core = { path = "../../FerrisCore/ferris-core" }
```

- The checkouts must be siblings: `.../ferris/FerrisCore` and
  `.../ferris/FerrisFramework`.
- `compose.yaml` mounts `../FerrisCore` at `/FerrisCore`; inside the container
  `/workspace/ferris-server/../../FerrisCore` resolves correctly.
- CI checks the framework repository out at `framework/` and `FerrisCore` at
  `FerrisCore`; from `framework/ferris-<crate>`, `../../FerrisCore` resolves to
  that sibling. Every Rust job checks out both repositories.
- **Framework depends on Core, never the reverse.** A primitive belongs in Core;
  a vertical-specific piece stays here.

### Feature split is load-bearing

`default-members` is deliberately cheap and includes **6 crates**:
`ferris-desk-core`, `ferris-desk-ports`, `ferris-realtime`, `ferris-jobs`,
`ferris-scheduler`, `ferris-integrations`. It excludes `ferris-files`, `ferris-email`,
`ferris-print`, `ferris-report`, `ferris-script`, `ferris-wasm`, `ferris-appd`,
`ferris-server` and `ferris-cli`, because the script engine and
wasmtime/cranelift make the build expensive.

```bash
cargo check-cli   # check -p ferris-cli -p ferris-server -p ferris-wasm --all-targets
make check        # the same two checks through the Makefile
```

### Compile-time features and the boot matrix

`ferris-server` and `ferris-cli` expose one Cargo feature per subsystem, with
the **same names and default set**: `api` (base, always on), `web` (the Solid
Desk SPA, which implies `cms`), `cms` (the public-site/CMS surface), `realtime`,
`jobs`, `scheduler`, `email`, `files`, `print`, `report`, `integrations`, `wasm`,
plus `full` as a convenience alias. `--no-default-features --features api,cms`
serves the public website alone; `--no-default-features --features api,web` is
the minimal Desk server (API + CMS + SPA terminal).

- A feature is compile-time. `false` removes a role/route that was compiled in
  (`ferris-server::server::gate_roles`); `true` never adds a subsystem that was
  not linked.
- A config that asks for something the binary lacks **fails at boot**, never is
  ignored.
- `ferris-server::host_features` is the one source of truth for what was
  compiled; the CLI reads it through `ferris-cli/src/features.rs` (wording and
  mismatch check). `ferris doctor` reports the matrix as critical.
- Roles are the server's business. The CLI validates `[features]` only.
- Touching the matrix means re-checking both ends:
  `cargo check -p ferris-cli --no-default-features --features api` and
  `cargo check -p ferris-cli --features full`, in addition to the default
  `cargo check --all-targets`.

### Bench, sites and the CLI context

A bench is one `config/ferris.toml`, one `apps/` catalogue and one `sites/` tree;
`ferris init` creates it in an existing directory. A site is a self-contained
directory under `sites/<site>/`: `site_config.json`, `apps.txt`, `plugins/`,
`private/` (files and, for SQLite, the database at `private/<db>`) and
`public/files/`. Nothing a site needs lives outside that directory.

`ferris-cli/src/context.rs` detects the zone from the working directory and
decides which commands exist there (`restrict` hides the rest from `--help`,
`check` rejects them, `prepare` fills the enclosing site's name and rewrites the
config before a database is opened). Adding a command means adding it to the
zone's catalogue in that module and covering it in the docs page
`cli/init-y-contexto`.

### Plugin worlds

Every enabled app owns `plugins/<app>/`: `customizations/`, `data/`, `files/`
and `secrets/`. The CLI creates the directory at boot (`serve`, `run`, `dev`);
the name is validated by `ferris_core::plugins` before it becomes a path
component. The world is **mounted** read-write at `/world` for every guest; the
preopen is the sandbox. `ferris migrate` applies every enabled world's
`customizations/*.json` into `tab_custom_field` / `tab_property_setter`.

### WIT contract and extensibility

The contract is `ferris-wasm/wit/ferris.wit` (`ferris:framework@0.5.0`;
fifteen interfaces: `types`, `data`, `http`, `streams`, `datagrams`,
`dns`, `platform`, `config`, `cache`, `jobs`, `pki`, `process`, `events`,
`descriptor-ui` and `descriptor`, which composes the previous one). The
`ferris-app` world imports fourteen of them and exports nine (`describe`,
`handle-request`, `doctype-event`, `handle-stream`, `handle-stream-event`,
`handle-datagram`, `handle-job`, `ui-asset`, `ui-widget`). `describe()` returns
`descriptor { capabilities, declarations, version }`: one flat list of runtime
`declaration` variants (theme, website, config, locale, asset, subscription,
auth-mode, http-policy, tls-client, tls-server, requires-app). Routes, methods,
folders, workspaces, form views, widgets and dashboards are definitions stored
as fixtures of their framework DocTypes (`Route`, `Method`, `Folder`,
`Workspace`, `UI Extension`, `Widget`, `Dashboard`), not descriptor variants.
Widget/dashboard geometry is expressed directly in stage cells (desktop 64 × 36,
mobile 36 × 64), with optional distinct mobile widget footprints.
**The WIT package version and the workspace version are the same
number** in both `Cargo.toml` files, both WIT copies and
`FerrisDocs/project.json`, guarded by `ferris-wasm/tests/wit_version.rs`.

An app declares the locales it translates with the `locale` declaration and
ships the messages as `locales/<tag>.toml` next to `plugin.toml`; `app install`
and `site install-app` validate and copy them, and boot merges them over the
embedded catalogues. Metadata labels are resolved server-side through the
`doctype.<X>.label` / `field.<X>.<field>.label` / `workspace.<X>.label`
convention, never by translating identifiers.

Capabilities are primordial (always granted: world, routes, outbound HTTP,
document store, config, scheduler, notifications, pubsub) or specific
(declared by the app and approved by the operator in `grants.toml`; a
declaration alone is only the request). The host owns every descriptor. API
methods are inheritable via `method.overrides` + `data.call`, resolved by
`ferris_api::MethodRegistry` (Core).

**Threads are opt-in and artifact-driven.** `RuntimeConfig::wasm_threads`
defaults to `false`; when on it builds a second, threaded engine and every
ordinary component still runs on the base engine, which rejects a shared memory
at validation. The load path scans the artifact before compiling
(`sandbox::scan_component`): a shared memory or atomics with threads off is a
typed rejection, and a shared memory whose live declared maximum exceeds
`RuntimeConfig::max_shared_memory_bytes` (default 64 MiB) is refused before any
guest code runs. After instantiation the descriptor must declare `threads` and
the operator's `grants.toml` must approve it, or the app is not published. The
scanner — not the descriptor — selects the engine and the cap. No pinned Rust
target can emit a valid threaded component today; treat the feature as reserved
for trusted, out-of-band artifacts.

### The app-development contract has a skill

The surface an app author programs against — `wit/ferris.wit`, the `ferris new`
scaffold, the descriptor, the metadata files, the routes, the data API and the
UI extensions — is documented under `../FerrisDocs/src/content/docs/` and
summarised for agents in `../FerrisDocs/skills/ferris-apps/`. A change to any of
those surfaces updates the matching page **and** the skill in the same change.
The skill must keep pointing at the current page and at the source of truth
(this repository for the host/WIT/CLI, Core for the metadata and engine); it is
never allowed to drift from the code.

### Native modules and the API seam

`ferris-api` (Core) defines the `Module` contract. This repository implements it
per vertical behind an `http` (or lighter `module`) feature and depends on
`ferris-api`, never the reverse. `ferris-server` is the composition root:
`router/modules.rs` builds the registry, boots it before the router and mounts
the API routes inside the shared layers.

- A module never mounts its own auth or CSRF; the host wraps it.
- `public_mount()` is the only exception and `/` is reserved.
- `Module::openapi()` contributes the full paths it mounts.
- Document notifications go through `ferris_api::notify::Notifier`.
- A module that needs background work consumes `ferris_core::ports` (queue,
  mailer), never SMTP/Redis credentials.
- The System Console (`/api/console/*`, `/desk/console`) is **read-only**, for
  `System Manager`/`Administrator` only, and reuses
  `ferris_report::ReportEngine::run`; never add JavaScript/Python evaluation
  or a second SQL runner beside it.
- `ferris-api/tests/architecture.rs` fails if the API manifest regains a direct
  vertical dependency.
- **Native surfaces are deliberately minimal.** `Web Page`/`Web Form` are raw
  `html`/`javascript`/`css` with one submission endpoint; Print is the engine
  plus `GET /api/print/formats/{doctype}`, `POST /api/print/preview/{doctype}`
  and `POST /api/print/{doctype}/{name}` with a simple dialog; Email is the
  `/api/email/*` API over the DocTypes with no inbox or composer of its own. Do
  not add a visual portal/print/email builder to a native feature: a builder is
  an app that reads and writes the same DocTypes and endpoints.
- **A WASM app extends by published methods.** To replace a host capability it
  declares `method.overrides` and resolves the chain with `data.call`; it does
  not duplicate or patch the native surfaces.

---

## 3. Frontend rules (Solid Desk)

> **Migración ejecutada en el servidor (ADR 0002/0003).** `ferris serve` sirve el
> Desk Solid (`ferris-desk-web/dist`); el Desk Leptos ya no existe en el árbol.
> El núcleo puro vive en `ferris-desk-core` y no puede depender de Leptos,
> `web-sys`, `tokio` ni `reqwest` (lo prueba
> `ferris-desk-core/tests/architecture.rs`).

Rules for the product UI (`ferris-desk-web`), on **SolidJS 2** (`solid-js`
2.0, `@solidjs/web`, `@solidjs/router` 2, `@solidjs/vite-plugin`):

- **Ferris Foundry identity** (ADR 0010). The token *names* are the contract;
  their values are the Desk's palette in `tokens.css`/`app.css` (porcelain,
  ink, copper, dark rail). Built-in themes paint through CSS; only an
  app-registered theme may inject variables. Token names are load-bearing;
  value overrides are intentional.
- **DocType-first settings** (ADR 0009). Durable user or install data belongs
  in a DocType field and is edited by that DocType's generic form/list; a
  dedicated page is justified only by an operation the form cannot do (print
  preview, permission matrix, script runner). User preferences live on `User`
  (`theme`, `sidebar_preferences`, `mobile_preferences`, …) and are served by
  `GET/PUT /api/auth/preferences`; `localStorage` is only an instant-paint
  cache. Do not add a second editor or a second storage key for the same data.
- **New effects use the split form** `createEffect(compute, apply)`. The
  `createTrackedEffect` calls left by the 1.x migration are a documented bridge
  (ADR 0004); do not add new ones.
- **JSX types come from `@solidjs/web`**; `render` too. Use lowercase HTML
  attributes (`tabindex`, `readonly`, `colspan`), `ariaBool`/`boolAttr` for
  ARIA/boolean attributes, and `class` with string/object/array — never
  `classList` or `class:`.
- **Routes are config objects** in `App.tsx` (`createRouter({ routes })`); links
  are plain `<a href>`, never `<A>`. Redirects call `useNavigate` in
  `onSettled`, not `<Navigate>`.
- **Props are lazy memos.** Do not read a prop for the first time inside a
  tracked effect or `onSettled`; read it in the compute phase or during render.
- **Writes during render are forbidden.** Publish route bar state from an
  effect, never directly in the component body.
- **Primitives are Solid UI** (`solidui-cli@1.0`, Vega preset): `Button`,
  `Input`, `NativeSelect`, `Checkbox`, `Switch`, `Field`, `Dialog`, `Sheet`,
  `DropdownMenu`, `Popover`, `Tabs`, `Table`, `Toast`, … live in
  `src/components/ui`. Extend a generated component in place when the Desk
  needs an API it lacks (`AppDialog`, `AppSheet`, the virtualized `Table`); do
  not reintroduce the retired hand-written primitives. ADR 0005 owns the
  theme and the Solid UI component contract.
- **One `fetch`**: `ferris-desk-web/src/lib/effects.ts` (plus the shell's
  session/catalogue bootstrap). A component dispatches a command/effect; it
  never calls the network directly.
- **The top bar is the only route-action system.** A view publishes title,
  badge, primary action and icon actions through `FormBarProvider`/`useTopBar`
  (public aliases `TopBarProvider`, `TopBarState`, `TopBarRegistry`); collection
  views go through `useCollectionActions`. Do not add a second action row in
  the page body. Search, notifications and the account menu stay global even
  when a route owns the bar.
- **No extension slots.** The Leptos slot anchors (`shell.*`,
  `form.toolbar.*`, `form.*`, `list.*`) are deliberately not ported (ADR 0007).
  The supported extension surfaces are app pages, dashboards/code widgets and
  the declared `form.view`; an app that needs to touch the DOM does so from its
  own JavaScript against the stable hooks in ADR 0007. Never reintroduce
  `UiSlot`/`UiHeaderSlot` or product `data-slot` anchors.
- **Table columns share one measured template.** The virtualized list sizes a
  row from its own grid, so the header and every row must receive the same
  `minmax(<measured>px, 1fr)` tracks; do not go back to `max-content`, which
  resolves per grid and misaligns a phone. The first column is capped on
  mobile so the title stays visible.
- **The form follows Frappe's density.** Tabs are a left-aligned line strip with
  a full hairline and an active underline; sections keep the declared column
  count and long one-column sections use two columns from `md` up; `Check`
  fields are one inline row; Links show the linked document's human label, name
  the target in the placeholder and offer search/clear; `User.roles` is a
  multi-select over `Role`, not raw JSON.
- **Guided tours are metadata.** `Form Tour`/`Form Tour Step` rows are read from
  `/api/doctype/form-tours/{doctype}` and rendered by `FormTour`; the form menu
  lists the stored tours. Never hardcode a tour in the UI.
- **Bulk data uses the server runner.** Import and bulk update post to
  `/api/data/import/{doctype}` and `/api/data/bulk-update/{doctype}`; the list
  gates the actions on `allow_import` and on a non-empty selection. The server
  authorizes every row/document; the UI never loops writes itself.
- **Types from `bindings/`**, generated by `ts-rs`; the server contract comes
  from OpenAPI. Do not hand-write a DTO that a generated one covers.
- **Tokens, not colours**: `src/styles/tokens.css` + the `.ferris-*` catalogue
  in `src/styles/components.css`; no literal colour, no `dark:`.
- **No rules in the UI**: validation, permissions and `depends_on` evaluation
  live in `ferris-desk-core` or the server; the UI paints `ViewState`.
- **Desk role checks are affordances.** Hiding a route, a button or a column
  keeps the UI honest, but the server reauthorizes every write and query: a
  `403`/`404` from `/api` is the only authority, so never treat a hidden
  control as enforcement.
- **Unmigrated views are declared**, never filled with fake data or a silent
  404.
- **Native surfaces have no bespoke UI.** The portal is raw
  `html`/`javascript`/`css` (the generic DocType form is the editor), Print has
  no builder (only the simple format/preview/print dialog), and Email has no
  inbox/composer/Reply UI (the generic DocType list/form is the surface).
  `Client Script` is the one loader: `/api/scripts/client/{doctype}` imported
  as a blob module, never `eval` or `new Function`. A new feature that needs a
  visual constructor extends through a WASM app's published methods, not
  through a second native surface.

- **Accessibility is part of "done"**: labels, roles, `aria-*`, keyboard
  paths, focus trapping, no information by colour alone. Every data view
  handles loading, empty and error states.

---

## 4. Definition of Done (gates)

All commands run inside the dev container via `dx '…'`.

| Gate | Command | When |
|---|---|---|
| Format | `cargo fmt --all -- --check` | always |
| Lint | `cargo clippy --all-targets` | always (default members) |
| Typecheck | `cargo check --all-targets` | always |
| Heavy crates | `cargo check-cli` | if you touched `ferris-cli`, `ferris-server`, `ferris-wasm` or `ferris-appd` |
| Feature matrix | `cargo check -p ferris-cli --no-default-features --features api` and `--features full` | if you touched `features.rs` or a `[features]` table |
| Desk SPA | `cd ferris-desk-web && bun run typecheck && bun run test && bun run build` | if you touched the product UI |
| Desk i18n | `bun ferris-desk-web/scripts/i18n-audit.mjs` | always when a UI string or a Core catalogue changed |
| Tests | `cargo test --workspace -j 2` (add `--lib` for a fast loop) | always |
| Version guard | `cargo test -p ferris-wasm --test wit_version` | always, and on every release |
| Module contract | `cargo test -p ferris-api --test architecture` (Core) and `cargo test -p ferris-server --lib router::tests::modules` | if you touched the module seam |
| Vertical HTTP | `cargo test -p ferris-print --features http` and `-p ferris-report --features http` | if you touched a vertical adapter |
| Script engine | `cargo test -p ferris-script` | if you touched `ferris-script` |
| App skill | reread `../FerrisDocs/skills/ferris-apps/` against the changed page/source | when a public app surface changes |
| Diff review | `git diff` | always |

Notes:

- Tests are independent: the binaries run their tests in parallel. `-j 2`
  bounds the **build** (compiling the workspace in full parallelism is what
  exceeds memory); it is not a test-order workaround. Anything that touches a
  process-wide registry or the permission engine takes the shared
  `test_scope::lock()` of its crate instead of a private mutex.
- `ferris-api` lives in Core: run its architecture test in the Core checkout
  whenever the module seam changes, before the Framework PR.
- If a gate cannot be run, say so and report it as **unverified**.

---

## 5. Repository hygiene and branches

### Greenfield: no legacy

Ferris is `0.x` (dev). There is no supported previous contract to preserve, so
do not carry compatibility code.

- Rename, move, split or delete freely. No aliases, `deprecated` wrappers,
  duplicate fields, `serde` fallbacks for old shapes, migration shims or
  "keep the old name" comments.
- A breaking change updates every caller, fixture, doc and test in the same
  change. Delete the old path; do not leave it commented out or behind a flag.
- Storage migrations exist to protect user data, never to keep an old API
  alive. If the shape is wrong, change the shape and migrate the data.
- The WIT, the CLI, the HTTP API and the JSON on disk are dev contracts. Bump
  the version when the release policy requires it; do not add compatibility
  code for 0.x.
- When you touch legacy code, remove it and say so in the commit, instead of
  adding a second path.

- Branch layout (same in all three repositories):

| Branch | Role |
|---|---|
| `develop` | **Default.** Integration; every working PR targets it. |
| `master` | Production. Only `release/*` and `hotfix/*` merges land here. |
| `feature/*`, `fix/*` | Daily work, branched from `develop`. |
| `release/*` | Freeze before publishing; merged into `master` and back into `develop`. |
| `hotfix/*` | Urgent patch from `master`; merged into `master` and `develop`. |

- Protected branches: direct pushes to `master` and `develop` are disabled; a
  PR and the `CI` workflow are required. The required checks are `Format`,
  `Check`, `Desk SPA` and `Test`.
- Commit subjects: `feat(scope): …`, `fix(scope): …`, `refactor(…): …`,
  `docs(…): …`, `wip: …`. The body states what changed and why.
- `Cargo.lock` is **tracked** and updated by `cargo`, never by hand.
- `bun.lock` (in `ferris-desk-web`) is **tracked** and updated by
  `bun install`, never by hand; `package-lock.json` is gone.
- Never commit `target/`, `node_modules/`, `plugins/`,
  `ferris-files/tus_uploads/` or `test.db`.
- `vendor/serde`, `vendor/serde_core` are `[patch.crates-io]` overrides: keep
  them.
- A local `test/` scaffold (the `ferris new` WIT guest) is git-ignored, excluded
  from the workspace, and its `test/wit/ferris.wit` must stay byte-identical to
  `ferris-wasm/wit/ferris.wit` (`cmp`). Do not wire it into the workspace.
- Do not run a formatter over the whole repository as a side effect of an
  unrelated change.

---

## 6. Release

The version is one number shared by both workspaces, the WIT contract and
`FerrisDocs/project.json`. `VERSIONING.md` owns the full policy. While `0.x` the
project is pre-1.0; patch = no WIT change, minor = compatible additions, major =
breaking.

1. Branch `release/<version>` from `develop`.
2. Bump the version in **both** `Cargo.toml` files, both `ferris.wit` copies,
   `FerrisDocs/project.json` and `CHANGELOG.md`.
3. Rebuild the WIT fixture (`cargo build --target wasm32-wasip3 --manifest-path test/Cargo.toml`,
   when the local scaffold exists; a pre-0.5 scaffold still builds as
   `wasm32-wasip2`) and the probes in `ferris-wasm/tests/fixtures/`
   (`wasm32-wasip2` for the legacy probes, `wasm32-wasip3` for `probe-p3`).
4. Run every gate in §4 with `develop` checked out and CI green.
5. PR `release/<version>` → `master`; merge with a merge commit.
6. Tag `v<version>` on `master`, push the tag; the Docs workflow republishes the
   site from the new `project.json`.
7. Merge `master` back into `develop`.

A change that touches the Core contract (error taxonomy, `Module`, WIT-consumed
types) ships **Core first** and then the Framework bump.

---

## 7. Verification discipline

1. **Locate by grep, confirm by reading.** Every `file:line` was actually read.
2. **Negatives are proven by absence** with a `grep -rn` across all crates and
   the result quoted.
3. **Report what was not verified.**
4. **Do not invent APIs.** Read the trait, impl and call site first.
5. Note what was already correct and must not be disturbed.

Final report: what changed, which files, the exact commands run and their
result, and anything left unverified or knowingly skipped.

---

## 8. Documentation map

| File | What it is |
|---|---|
| `AGENTS.md` | This contract. |
| `Makefile` | Build/dev entry point: `make build`, `bin`, `appd`, `desk`, `wasm`, `dev`, `test`, `check`, `lint`, `desk-check`, `ci`, `smoke`, `clean`. |
| `README.md` | Public entry point for the product. |
| `VERSIONING.md` | One-version policy and release checklist. |
| `CHANGELOG.md` | Notable changes, `Keep a Changelog` format. |
| `../FerrisCore/AGENTS.md` | Contract for the base workspace. |
| `../FerrisDocs/` | Public documentation site (Astro + Starlight, Spanish prose). |
| `../FerrisDocs/skills/ferris-apps/` | Agent skill for building Ferris apps; part of the public app contract. |

---

## 9. One-page checklist

- [ ] Everything ran inside the dev container (or was read-only on the host).
- [ ] Sanity check printed `1.100.0`; the sibling `../FerrisCore` is present.
- [ ] `cargo fmt --all -- --check` clean.
- [ ] `cargo clippy --all-targets` adds no new warnings; `cargo check-cli` if the
      heavy crates were touched.
- [ ] `cargo check --all-targets` passes; `cargo check-cli` if the heavy
      crates were touched.
- [ ] Tests pass with `-j 2`, plus a regression test for any
      bug fixed.
- [ ] WIT fixture rebuilt and both `ferris.wit` copies identical if the contract
      changed; `wit_version` green when the version moved.
- [ ] Front end: reused Solid UI primitives; only semantic tokens; no
      hardcoded doctypes; data through `lib/effects.ts`.
- [ ] Desk i18n: `bun ferris-desk-web/scripts/i18n-audit.mjs` clean (en/es key
      parity and every literal key present).
- [ ] No new `unwrap`/`expect`/panic on request paths; errors go through the
      `ferris-core` taxonomy.
- [ ] No legacy shim, alias or "keep the old name" field: what the change
      replaces was deleted.

- [ ] No `unsafe`, no new dependency without justification.
- [ ] No file grew past 600 lines (or the change states why not).
- [ ] The matching `FerrisDocs` page was updated for any public change.
- [ ] If an app-facing surface changed, `../FerrisDocs/skills/ferris-apps/` was
      updated in the same change.
- [ ] `git diff` reread; no `cargo clean`, no host artifacts.
- [ ] If context was compacted: the summary keeps the task, the context, the
      rules and the next step.
