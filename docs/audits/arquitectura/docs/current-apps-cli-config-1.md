# docs/apps + docs/cli + docs/configuracion (docs-cur-b-1) — architecture audit

Status: read-only audit. No build, test, `npm`, or `git` command was run. Every
`path:line` below was read; every P0/P1 quote was copied from the cited line.

## 1. Scope

22 current pages of the FerrisDocs site, 4,795 lines (front contract:
`/tmp/opencode/audit/fronts/docs-cur-b-1.txt`):

- `apps/` first half (10): `acciones`, `building`, `ciclo-de-vida`,
  `depuracion`, `descriptor`, `getting-started`, `mundo-y-rutas`, `wit`,
  `languages/other`, `languages/rust`.
- `cli/` (7): `dev`, `generate`, `info-doctor-config`, `migrate`,
  `role-permissions`, `shell-benchmark`, `tenant`.
- `configuracion/` (5): `autenticacion`, `features`, `index`, `secretos`,
  `servicios`.

These pages are the public, author-facing contract for three different worlds:
the WASM app contract (`ferris-wasm`/WIT), the CLI (`ferris-cli`), and the
runtime configuration of `ferris-server` plus Core. The slice publishes no code;
it publishes **claims** about commands, HTTP routes, config keys and WIT
signatures. Each claim names an owner crate only implicitly ("el host", "el
motor"), and that is the core architectural problem this report measures.

The front is also a language sample: all 22 pages are Spanish prose with English
identifiers, commands and error strings, which matches `FerrisDocs/AGENTS.md`
§3. There is no English-prose page and no bilingual page in the front. The one
language-level structural issue is different: the `/apps/**` portal is declared
language-agnostic (`FerrisDocs/AGENTS.md:69-72`), but Rust-only implementation
recipes are spread across four non-language app pages (F15).

Page size is itself a structural signal: 10 of 22 pages exceed the site's own
80–220 line rule (`FerrisDocs/AGENTS.md:146`), including every contract page
except `descriptor` and `acciones` (which are just over).

## 2. Published API surface

The documented surfaces, their real owner, and who consumes them. "Consumer"
means the page(s) that rely on the claim (all paths under
`FerrisDocs/src/content/docs/`).

| Surface | Owner (code) | Documented in | Consumer |
|---|---|---|---|
| WIT package + 16 interfaces + 9 exports | `ferris-wasm/wit/ferris.wit:73`, `:1614-1844` | `apps/wit.md`, `apps/building.md`, `apps/getting-started.md` | every app page |
| `descriptor` / 18 `declaration` variants | `ferris-wasm/wit/ferris.wit:1526-1590`, projection `ferris-wasm/src/descriptor/json.rs:120-160` | `apps/descriptor.md` | `apps/wit.md`, `apps/getting-started.md` |
| `DocType Action` rows + `POST /api/action/{doctype}/{action}` | `FerrisCore/ferris-api/src/action.rs:60`, `FerrisCore/ferris-api/src/router/routes.rs:194-196` | `apps/acciones.md` | `apps/wit.md` |
| App metadata bundle (`doctypes/`, `fixtures/`, `actions/`, …) | `FerrisCore/ferris-api/src/app_metadata/apply.rs:281-372`, loader `load.rs:60-62` | `apps/descriptor.md`, `apps/wit.md`, `apps/mundo-y-rutas.md`, `apps/ciclo-de-vida.md` | four pages (F7) |
| 20 lifecycle points + outbox | `FerrisCore/ferris-core/src/hooks/point.rs:73-108`, `ferris-wasm/src/store/hooks.rs:63-89` | `apps/ciclo-de-vida.md` | `apps/depuracion.md` |
| `ferris dev` flags | `ferris-cli/src/commands/mod.rs:157-181` | `cli/dev.md`, `apps/depuracion.md` | every app tutorial |
| `ferris build` package layout | `ferris-cli/src/commands/build.rs:88-123` | `apps/building.md`, `apps/languages/rust.md` | `cli/build-y-deploy` (outside front) |
| `ferris doctor` check set | `ferris-cli/src/commands/doctor/run.rs:22-41` | `cli/info-doctor-config.md` | `apps/depuracion.md` |
| `ferris generate` outputs | `ferris-cli/src/commands/generate.rs:25-120` | `cli/generate.md` | — |
| `ferris migrate` runner | `FerrisCore/ferris-db/src/migration.rs:19-119`, `FerrisCore/ferris-schema/src/migration/schema.rs:64-107` | `cli/migrate.md` | `configuracion/index.md` |
| `ferris role-permissions` | `ferris-cli/src/commands/mod.rs:551-600`, `FerrisCore/ferris-api/src/router/routes.rs:370-374` | `cli/role-permissions.md` | — |
| `ferris tenant` | `ferris-cli/src/commands/mod.rs:377-412`, `FerrisCore/ferris-core/src/tenant.rs:58` | `cli/tenant.md` | — |
| `ferris shell` / `ferris benchmark` | `ferris-cli/src/commands/mod.rs:416-450` | `cli/shell-benchmark.md` | — |
| `[auth]` keys + auth routes | `FerrisCore/ferris-core/src/config/models/auth.rs:8-42`, `FerrisCore/ferris-auth/src/login/config.rs:18-95`, `ferris-server/src/router/build.rs:505-570`, `FerrisCore/ferris-api/src/oauth/routes.rs:167` | `configuracion/autenticacion.md` | `api/autenticacion.md` (duplicate owner, F5) |
| `[features]` matrix | `ferris-server/src/host_features.rs:24-47`, `ferris-cli/src/features.rs` | `configuracion/features.md` | `cli/info-doctor-config.md` |
| Config discovery/precedence | `ferris-cli/src/config/load.rs:90-240` | `configuracion/index.md` | `cli/info-doctor-config.md` |
| `Secret` envelope | `FerrisCore/ferris-core/src/secret.rs:74-217` | `configuracion/secretos.md` | `configuracion/autenticacion.md` |
| `[files]`/`[email]`/`[search]`/`[jobs]`/`[scheduler]` | `FerrisCore/ferris-core/src/config/models/files.rs:8-31` and siblings | `configuracion/servicios.md` | — |

Note: the docs pages themselves are the only consumer of most of these surfaces;
no page links to a crate path or a generated API index. That is deliberate for a
public docs site, but it means a rename in code produces no compile error in
this slice — only a silent doc drift.

## 3. Internal structure map

| Page | LOC | `##` sections | Owner crate(s) | Mixes owners? |
|---|---:|---:|---|---|
| `apps/wit.md` | 507 | 14 | `ferris-wasm` (WIT + host), Core `data`, `ferris-server` net, metadata | **Yes, 5+** (F2) |
| `configuracion/autenticacion.md` | 378 | 11 | Core `ferris-core` config, `ferris-auth`, `ferris-api` routes, server boot | **Yes, 4** (F5) |
| `apps/ciclo-de-vida.md` | 309 | 10 | Core hooks + `ferris-document`, `ferris-wasm` outbox, `ferris-server` hooks/install | Yes, 3 |
| `apps/getting-started.md` | 287 | 11 | tutorial (no owner) + CLI + WIT | Yes, tutorial |
| `apps/mundo-y-rutas.md` | 276 | 7 | `ferris-server` routing, Core `plugins`, Core `app_metadata` | Yes, 3 |
| `apps/languages/rust.md` | 261 | 9 | `ferris-cli` scaffold + WIT + Cargo | No |
| `apps/building.md` | 247 | 9 | WIT + `ferris-cli build` + external toolchains | Yes, toolchain matrix |
| `apps/descriptor.md` | 238 | 8 | WIT + `ferris-wasm` projection + `ferris-server` table | Yes, 3 |
| `apps/acciones.md` | 231 | 9 | Core `ferris-api` action engine + metadata + Desk | Yes, 2 |
| `apps/depuracion.md` | 227 | 8 | `ferris-cli dev/doctor` + `ferris-server` + `ferris-wasm` errors | Yes, 3 |
| `configuracion/servicios.md` | 211 | 7 | Core config models + 6 verticals | Yes, config + verticals |
| `configuracion/features.md` | 197 | 8 | `ferris-server` host_features + `ferris-cli` | No |
| `configuracion/index.md` | 195 | 8 | `ferris-cli` config loader + Core models | No |
| `apps/languages/other.md` | 187 | 9 | external toolchains + WIT | No |
| `cli/info-doctor-config.md` | 169 | 3 | `ferris-cli` + Core config + server features | Yes, 3 |
| `cli/shell-benchmark.md` | 140 | 6 | `ferris-cli` only | No |
| `cli/tenant.md` | 136 | 7 | `ferris-cli` + Core `tenant` | No |
| `cli/role-permissions.md` | 133 | 6 | `ferris-cli` + Core authz | Yes, 2 |
| `cli/migrate.md` | 130 | 5 | `ferris-cli` + Core `ferris-db`/`ferris-schema` | Yes, 3 |
| `cli/generate.md` | 130 | 6 | `ferris-cli` + Core registry + `ferris-print` | Yes, 3 |
| `cli/dev.md` | 109 | 4 | `ferris-cli dev` + `ferris-server` roles | Yes, 2 |
| `configuracion/secretos.md` | 97 | 4 | Core `secret.rs` | No |

The owner column shows the real shape: only 7 of 22 pages map to one crate. The
rest are cross-crate narratives, which is acceptable for a product docs site but
means the docs are the only place where those crates' contracts are reconciled.
Ten pages exceed 220 lines; `apps/wit.md` is 2.3× the rule.

## 4. Findings

### P0

- **F1 [P0] The contract wave is hardcoded as `0.4.0` in six pages while the
  code ships `0.4.5`** — `FerrisDocs/src/content/docs/apps/wit.md:10`;
  contradicted by `FerrisFramework/ferris-wasm/wit/ferris.wit:73`
  Quote: `package ferris:framework@0.4.0;`
  Quote: `package ferris:framework@0.4.5;`
  The same stale number is repeated in `apps/building.md:7,181,197`,
  `apps/getting-started.md:22,39,188`, `apps/languages/other.md:7,157`,
  `apps/languages/rust.md:33` and `cli/dev.md:11` (19 occurrences across the six
  pages; 13 assert the *current* contract, the rest are historical "before
  0.4.0" references that remain valid only if reworded). `FerrisDocs/project.json:2`
  already says `"version": "0.4.5"`, and the scaffold copies the real file
  (`ferris-cli/src/framework.rs:71` embeds `ferris-wasm/wit/ferris.wit`), so a
  reader who follows `apps/wit.md` or the `apps/building.md` acceptance list
  validates against a wave the host no longer links. The docs site derives
  `__FERRIS_VERSION__` from `project.json` precisely so pages do not write the
  number (`FerrisDocs/AGENTS.md:97-103`), which makes this a duplicated source
  of truth, not a typo. Framework `AGENTS.md` is stale at the same 0.4.0, so it
  cannot be used as a cross-check.
  Why: the version is the link-compatibility contract; two sources disagree and
  the docs' copy is the wrong one.
  Fix: replace every literal with the docs' injected version (or a link to the
  contract page), regenerate the WIT excerpt from `ferris.wit`, and add a docs
  gate that fails on `ferris:framework@` plus a literal version.

### P1

- **F2 [P1] `apps/wit.md` is a 507-line god page that owns five concepts at
  once** — `FerrisDocs/AGENTS.md:146` (the page's own rule);
  `FerrisDocs/src/content/docs/apps/wit.md:1-507`
  Quote: `- **A page is 80–220 lines.** A page that needs 400 is two pages or a prune.`
  The page carries the WIT package and 16-interface table, the 9 exports, the
  `data` interface semantics (including idempotency and optimistic concurrency,
  already owned by `apps/data.md`), the capability request/approval model
  (owned by `apps/capacidades.md`), the durable metadata bundle (owned by
  `configuracion/apps`), virtual DocTypes and the versioning policy. Every
  change to any of those five contracts edits this one file, and the page
  already duplicates sections it links to.
  Why: a god page is the docs equivalent of a 600+ line file with unrelated
  concerns; it makes a single owner impossible and forces reviewers to read the
  whole contract to change one sentence.
  Fix: leave `apps/wit.md` as a ≤120-line index (package, world, exports,
  compatibility) and move `data` to `apps/data`, capabilities to
  `apps/capacidades`, metadata to `configuracion/apps`, virtual DocTypes to
  `conceptos/doctypes-virtuales`; link, do not restate.

- **F3 [P1] `apps/wit.md` documents cache caps that the host does not
  enforce** — `FerrisDocs/src/content/docs/apps/wit.md:317`;
  contradicted by `FerrisFramework/ferris-wasm/src/host/cache.rs:39`
  Quote: `| entradas por app | 1 024 | se descarta la más antigua |`
  Quote: `pub(crate) const MAX_ENTRIES_PER_APP: usize = usize::MAX;`
  The same table claims 256-byte keys, 64 KiB values and a 86 400 s TTL
  (`apps/wit.md:314-316`), while `MAX_KEY_BYTES`, `MAX_VALUE_BYTES` and
  `MAX_TTL_SECONDS` are also `usize::MAX`/`u32::MAX` (`cache.rs:30-36`). The
  WIT comment repeats the small caps (`ferris.wit:1075-1076`), so the docs are
  faithful to a stale contract; the implementation deliberately became
  uncapped ("WASM resources unbounded" in `ferris doctor`). A guest that relies
  on oldest-entry eviction at 1 024 entries will instead grow host memory
  without bound.
  Why: a resource guarantee is a security/operations contract; docs and code
  disagree and the docs' version is the one operators plan capacity with.
  Fix: decide the contract first (restore the caps in code, or delete them from
  WIT and docs), then update `apps/wit.md` and the WIT comment in one change.

- **F4 [P1] `apps/depuracion.md` publishes a `--hot-reload` flag that the CLI
  does not define** — `FerrisDocs/src/content/docs/apps/depuracion.md:10`;
  `ferris-cli/src/commands/mod.rs:157-181`
  Quote: `ferris dev --hot-reload app      # dentro de apps/mi-app/`
  `grep -rn 'long = "hot-reload"' ferris-cli/src` returns no matches. `DevArgs`
  defines only `--port`, `--app`, `--host`, `--open`, `--no-desk`/`--api-only`
  and `--site` (`mod.rs:157-181`); a code comment still mentions
  `ferris dev --hot-reload front` (`ferris-cli/src/commands/site/mod.rs:1014`),
  so the stale flag has two owners. Lines 11-12 of the same page add
  `--hot-reload front` and `--hot-reload both`.
  Why: a copy-pasteable command in a debugging page is a contract; three of the
  four examples fail at argument parsing, which is exactly when the reader is
  already debugging.
  Fix: delete `--hot-reload` from the page (reload is the default) and from the
  stale source comment; if a mode selector is wanted, implement it in `DevArgs`
  first and document it in `cli/dev.md`.

- **F5 [P1] The auth surface has two owners: `configuracion/autenticacion.md`
  and `api/autenticacion.md`** — `FerrisDocs/src/content/docs/configuracion/autenticacion.md:3`;
  `FerrisDocs/src/content/docs/api/autenticacion.md:3`
  Quote: `description: "Sesiones con tower-sessions, CSRF, política de contraseñas, MFA, recuperación, invitaciones, claves de API y proveedores OAuth en la sección [auth]."`
  Quote: `description: Login por sesión, cookie y CSRF, MFA con TOTP y códigos de respaldo, recuperación, invitaciones, claves de API y OAuth2 + userinfo.`
  The 378-line configuration page repeats the full route table
  (`configuracion/autenticacion.md:106-131`), the MFA routes (`:149-161`), the
  invitation table (`:222-227`), the API-key table (`:241-245`) and the OAuth
  table (`:275-279`) that the 327-line API page already owns
  (`api/autenticacion.md:14-307`, with its own Invitaciones, Claves de API and
  OAuth2 sections). The config page even says "Para el contrato
  de las rutas … consulta Autenticación de la API" at `:377-378`, then restates
  it. That is two sources of truth for one route table.
  Why: a route change now has to edit two pages, and the page that is supposed
  to own `[auth]` keys is also the page a reader uses as the HTTP reference.
  Fix: keep only `[auth]` keys, defaults and cookie decision in
  `configuracion/autenticacion.md`; move every route/method/status table and the
  OAuth/LDAP runtime behaviour to `api/autenticacion.md`, with links in both
  directions.

- **F6 [P1] The framework-prefix list is a 13-item subset of the server's
  22-item deny list, duplicated in two pages** — `FerrisDocs/src/content/docs/apps/mundo-y-rutas.md:189`;
  `FerrisFramework/ferris-server/src/router/plugin_routes/table.rs:25`
  Quote: `Se rechazan, con log y sin montar:`
  Quote: `pub(super) const FRAMEWORK_PREFIXES: &[&str] = &[`
  The block that follows lists `api`, `desk`, `plugins`, `static`, `files`,
  `events`, `socket.io`, `pkg`, `health`, `login`, `logout`, `assets`,
  `favicon.ico`; the const also contains `app`, `calendar`, `gantt`, `kanban`,
  `oauth`, `report`, `settings`, `tree` and `workspace` (`table.rs:25-48`).
  `apps/depuracion.md:106-108` repeats the same incomplete list. A route
  declared at `/report` or `/settings` is therefore documented as mountable and
  is rejected at boot (the table's own comment warns a missed prefix can panic
  the router, `table.rs:19-24`).
  Why: the list is the public half of a fail-closed routing contract; a subset
  turns a safe rejection into a surprise.
  Fix: make one page own the list, generate it from `FRAMEWORK_PREFIXES` (or
  keep the list in a single shared snippet), and have the other page link to
  it.

- **F7 [P1] The app metadata bundle has four owners and the trees already
  disagree** — `FerrisDocs/src/content/docs/apps/descriptor.md:181`;
  `FerrisDocs/src/content/docs/apps/mundo-y-rutas.md:23`
  Quote: `El bundle de archivos que el host lee del mundo de la app:`
  Quote: `<wasm_dir>/<app>/`
  `mundo-y-rutas.md:22-37` lists `customizations/`, `data/`, `files/`,
  `secrets/`, `doctypes/`, `fixtures/`, `hooks.json`, `reports/`,
  `print_formats/`, `actions/`, `server_scripts/`, `client_scripts/`;
  `descriptor.md:183-202` omits `customizations/` and the base dirs;
  `wit.md:86-96` also omits `customizations/`; `ciclo-de-vida.md:257-264`
  repeats only the fixtures mode. The ordering and `create`/`upsert` rule are
  also restated in `mundo-y-rutas.md:119-150` and `ciclo-de-vida.md:258-263`,
  while the real owner is `configuracion/apps` plus
  `FerrisCore/ferris-api/src/app_metadata/apply.rs:281-372`.
  Why: four partial descriptions are four places to forget when the bundle
  changes; a reader cannot tell which tree is authoritative.
  Fix: one canonical tree in `configuracion/apps`; the other pages carry a
  two-line summary and a link. Delete the duplicated `create`/`upsert`
  paragraphs from the app pages.

### P2

- **F8 [P2] `ferris doctor` is documented as 17 checks; the command runs
  19** — `cli/info-doctor-config.md:38`; `ferris-cli/src/commands/doctor/run.rs:22-41`.
  The page's table omits `Process-isolated apps` (`run.rs:36`) and
  `Version log` (`run.rs:40`), and it marks `WASM target` as non-critical
  (`cli/info-doctor-config.md:59`) while the check becomes critical inside an
  app (`ferris-cli/src/commands/doctor/checks.rs:757,765`). The doctor is the
  diagnostic page's authority; a missing check is a blind spot.
- **F9 [P2] `cli/migrate.md:51` says "the three standard indexes"; Core
  materializes four** — `FerrisCore/ferris-schema/src/migration/schema.rs:97`
  adds `idx_owner_modified` to `idx_owner`, `idx_modified`, `idx_docstatus`.
  The page describes the generated DDL, so the count is a checkable contract.
- **F10 [P2] `cli/dev.md` publishes an incomplete flag table** — the page lists
  `--app`, `--host`, `-p/--port`, `--open`, `--site` (`cli/dev.md:20-26`) but
  omits `--no-desk`/`--api-only` (`ferris-cli/src/commands/mod.rs:179-181`).
  The omission also makes `cli/dev.md:50` ("fija los roles api, web y
  realtime") false for `--no-desk`, where `web` is not pushed
  (`ferris-cli/src/commands/dev/run.rs:90-92`).
- **F11 [P2] `apps/acciones.md` duplicates the rules/authority table owned by
  `conceptos/actions-links-customize.md`** — compare `apps/acciones.md:184-208`
  with `conceptos/actions-links-customize.md:76-95`. Both define the
  `requires`/`visible_if`/`enabled_if` grammar, the 403/409 split, the facts
  list and `show_disabled`. The page says it is "la receta" and links the
  contract, then restates it.
- **F12 [P2] The reload matrix has two owners and they are not the same set** —
  `apps/depuracion.md:20-33` lists what needs a restart (including "una ruta
  nueva" and "métodos, temas, workspaces, widgets"), while `cli/dev.md:97-103`
  lists only config, migrations, Desk sources and `ferris-*` crates, and never
  mentions routes. A reader of the CLI page cannot learn the route rule.
- **F13 [P2] Build/validation acceptance is copy-pasted in four pages** —
  `apps/building.md:171-205`, `apps/getting-started.md:179-195`,
  `apps/wit.md:473-488`, `apps/languages/other.md:148-164`. All four restate
  `wasm-tools validate`, `wasm-tools component wit`, the nine exports and the 62
  async imports; the version drift in F1 has to be fixed in all four.
- **F14 [P2] Ten pages exceed the 80–220 line rule** — `apps/wit.md` (507),
  `configuracion/autenticacion.md` (378), `apps/ciclo-de-vida.md` (309),
  `apps/getting-started.md` (287), `apps/mundo-y-rutas.md` (276),
  `apps/languages/rust.md` (261), `apps/building.md` (247),
  `apps/descriptor.md` (238), `apps/acciones.md` (231),
  `apps/depuracion.md` (227). The rule is `FerrisDocs/AGENTS.md:146`; the
  average of the front is 218, so the overruns are concentrated in the pages
  with the most owners.
- **F15 [P2] Rust-only implementation guidance leaks into the
  language-agnostic `/apps/` portal** — `apps/building.md:34-81`,
  `apps/getting-started.md:139-144`, `apps/mundo-y-rutas.md:248-249`,
  `apps/wit.md:157-160` explain `wit_bindgen::spawn_local`, `wit_stream::new`
  and `.await` inline. `FerrisDocs/AGENTS.md:69-72` says an app page "must not
  require Rust"; the Rust recipe already has its own page
  (`apps/languages/rust.md:152-175`). Link instead of restating.
- **F16 [P2] `cli/migrate.md` documents Core internals in a CLI reference** —
  FNV-1a version derivation (`cli/migrate.md:26-30`), the generated column set
  (`:42-55`) and the Postgres/MySQL advisory lock (`:81-83`) belong to
  `ferris-schema`/`ferris-db`, not to the command. This is why F9 (the index
  count) drifted: the CLI page is maintaining a second copy of DDL facts.

### P3

- **F17 [P3] `apps/getting-started.md:236` asks `jq` for `.doctypes`, a key the
  descriptor projection never includes** — `apps/descriptor.md:91` states that
  the projection does not include `doctypes` and points at `GET /api/doctype`.
  The command silently prints `null`; use the DocType endpoint the descriptor
  page names.
- **F18 [P3] `cli/generate.md:81-85` quotes an abbreviated error and misstates
  what it names** — `ferris-cli/src/commands/generate.rs:59-65` appends
  `See 'ferris generate --what schema|typescript' for what can be generated
  here.`, which the block drops. The page also says the text "nombra el valor
  pedido" (`:77`), but `host_only` is called with the labels `"API routes"`,
  `"models"`, `"routes"` (`generate.rs:36-44`), not with the flag values
  `api`/`models`/`routes`.
- **F19 [P3] `apps/wit.md:294` caps `platform::log` messages at 8 KiB; the
  host does not cap them** — `ferris-wasm/src/host/log.rs:16` is
  `pub const MAX_MESSAGE_BYTES: usize = usize::MAX;` and `validate` checks only
  emptiness (`log.rs:25-35`). Same pattern as F3: a removed resource cap still
  documented.
- **F20 [P3] `configuracion/features.md:121-126` shows a boot-error block that
  omits the `Compiled features:` line the same page promises at `:118-119`**
  — `ferris-server/src/server/gating.rs:107-110` emits it between the
  `[features] … = true` list and the rebuild instruction. A copy-pasted error
  will not match the real one.
- **F21 [P3] `configuracion/autenticacion.md` is 378 lines and most of its
  length comes from the duplication in F5** — once the route tables move out,
  the `[auth]` reference (keys, defaults, cookie decision, password policy) fits
  the 220-line rule without losing content.

## 5. Duplication and overlapping ownership

| Concept | One owner | Also owned by | Evidence |
|---|---|---|---|
| WIT package version | `FerrisDocs/project.json:2` / `ferris.wit:73` | 6 pages, 19 literals | F1 |
| Cache/log resource caps | `ferris-wasm/src/host/cache.rs:30-42`, `host/log.rs:16` | `apps/wit.md:312-318,294`; WIT comment `ferris.wit:1075-1076` | F3, F19 |
| `ferris dev` reload behaviour | `ferris-cli/src/commands/dev/watch.rs` | `cli/dev.md:97-103`; `apps/depuracion.md:20-33` | F12 |
| Framework route prefixes | `ferris-server/src/router/plugin_routes/table.rs:25-48` | `apps/mundo-y-rutas.md:191-197`; `apps/depuracion.md:106-108` | F6 |
| App metadata bundle | `configuracion/apps` + `FerrisCore/ferris-api/src/app_metadata/load.rs:60-62` | `apps/descriptor.md:181-202`; `apps/wit.md:86-106`; `apps/mundo-y-rutas.md:22-150`; `apps/ciclo-de-vida.md:257-264` | F7 |
| Auth HTTP routes | `api/autenticacion.md` | `configuracion/autenticacion.md:106-131,149-161,222-227,241-245,275-279` | F5 |
| Action rules/authority | `conceptos/actions-links-customize.md:76-95` | `apps/acciones.md:184-208` | F11 |
| Doctor check set | `ferris-cli/src/commands/doctor/run.rs:22-41` | `cli/info-doctor-config.md:38-59`; `apps/depuracion.md:194-205` (summary) | F8 |
| Build/validate checklist | `apps/wit.md` (contract) | 3 other pages (`building`, `getting-started`, `languages/other`) | F13 |
| Feature matrix | `ferris-server/src/host_features.rs:24-47` | `configuracion/features.md:24-48`; `cli/info-doctor-config.md:14-34`; `apps/wit.md:75-79` | consistent today, but three summaries for one owner |

Duplication with `AGENTS.md`: `configuracion/features.md` mirrors the
compile-time/boot rule of `FerrisFramework/AGENTS.md` §2 and
`apps/wit.md` mirrors the WIT-extensibility paragraph; both are correct in
substance today, but `FerrisFramework/AGENTS.md` still says 0.4.0, so it cannot
serve as the reconciliation source for F1. No page in this front contradicts the
AGENTS contract on module ownership; the only shared fact that has drifted is
the contract version.

## 6. Proposed target structure

No code; page moves and ownership only.

```text
apps/
  index.md                 (portal, language-agnostic)
  getting-started.md       (walkthrough; links, no per-language recipes)
  build.md                 (one build/validate page; toolchain matrix + links)
  wit/                     (index + contract fragments)
    index.md               (package, world, 9 exports, compatibility)  <=120 lines
    data.md                -> link to ../data (owner)
    capabilities.md        -> link to ../capacidades (owner)
    metadata.md            -> link to /configuracion/apps/ (owner)
  descriptor.md            (descriptor + projection; route records link out)
  mundo-y-rutas.md         (routing/world; owns route prefixes and auth)
  ciclo-de-vida/
    index.md               (20 events + order + abort)
    hooks.md               (hooks.json, install hooks, patch)
  acciones.md              (recipe; links the concept contract, no restated table)
  depuracion.md            (diagnostics; links cli/dev)
  languages/               (rust, other, python, js, go; language-specific only)
cli/
  dev.md                   (all DevArgs flags, incl. --no-desk)
  migrate.md               (flags + behaviour; DDL facts link to Core reference)
  ...
configuracion/
  autenticacion.md         ([auth] keys/defaults/cookie decision only)
  features.md              (matrix; links info/doctor)
  ...
```

Concrete moves:

1. Split `apps/wit.md` into the index plus three links (F2); keep the interface
   table only if it is generated from `ferris.wit`.
2. Make `apps/mundo-y-rutas.md` the sole owner of `FRAMEWORK_PREFIXES` and route
   auth; `apps/depuracion.md` links the list (F6).
3. Make `configuracion/autenticacion.md` a config reference only; move all
   route tables to `api/autenticacion.md` (F5).
4. Make `configuracion/apps` the sole owner of the bundle tree and
   `create`/`upsert`; the app pages keep a 3-line pointer (F7).
5. Move `cli/migrate.md`'s FNV/index/lock paragraphs to a Core-owned
   migrations reference under `configuracion/base-de-datos` or
   `operaciones/`; leave the CLI page as flags + observable behaviour (F9, F16).
6. Remove Rust snippets from `building`, `getting-started`, `mundo-y-rutas`
   and `wit`; link `languages/rust` (F15).
7. Delete every literal contract version from pages and use the injected
   `__FERRIS_VERSION__` or "the current contract wave" plus a link (F1).
8. Add a single "contract facts" snippet (16 interfaces, 62 imports, 9
   exports, 21 capabilities) owned by the WIT index and referenced by the
   acceptance lists, so F1/F13 cannot drift independently.

## 7. Risks and open questions

- **Is `0.4.0` intentional?** `FerrisDocs/project.json` says 0.4.5 and the WIT
  says 0.4.5, so the docs are stale, but a release branch could be pinned
  mid-flight. This cannot be decided without the release history (no `git` was
  run). If the intent is "docs for the 0.4.0 wave", the site's version
  injection and the release policy contradict it.
- **Cache/log caps need a code decision first.** The WIT comment and the docs
  agree with each other and disagree with the implementation. Either restore
  the caps or change the contract; editing only the docs would make the WIT
  comment the next stale artefact. The same reasoning applies to the 8 KiB log
  limit.
- **The `role-permissions` warning is stale in the opposite direction.** The
  page claims `--permlevel > 0` is enforced (`cli/role-permissions.md:71-74`);
  the CLI warns "field-level checks do not exist yet"
  (`ferris-cli/src/commands/role_permissions.rs:81-82`), but the engine does
  enforce field levels (`FerrisCore/ferris-schema/src/registry/stored.rs:573-632`,
  `FerrisCore/ferris-document/src/engine/support/perm.rs:12-30`). The docs are
  correct; the CLI warning is the defect. Reported here as a risk, not a docs
  finding, so the code owner can remove the warning.
- **Pages outside this front were only partially read.** I checked
  `api/autenticacion.md`, `conceptos/actions-links-customize.md` and
  `apps/data.md` only for the duplication/anchors above; their own drift is
  unverified.
- **No link/build gate was run** (`npm run check`/`build` are forbidden in this
  phase). Broken anchors were checked by reading, not by the site build.
- **The 19-check count is a static count of `run.rs:22-41`.** A conditional
  check inside one of those functions could change the printed total at run
  time; I did not execute `ferris doctor`.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/acciones.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/building.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/ciclo-de-vida.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/depuracion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/descriptor.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/getting-started.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/mundo-y-rutas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/wit.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/languages/other.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/languages/rust.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/dev.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/generate.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/info-doctor-config.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/migrate.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/role-permissions.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/shell-benchmark.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/tenant.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/autenticacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/features.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/secretos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/servicios.md
