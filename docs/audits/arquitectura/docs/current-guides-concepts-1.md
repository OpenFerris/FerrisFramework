# FerrisDocs/docs — contribuir + frontend + getting-started + guias + operaciones (docs-cur-c-1) — architecture audit

Status: read-only audit. No build, test, `npm`, `cargo`, or `git` command was
run. Every `path:line` below was read; every P0/P1 quote was copied from the
cited line. Paths are relative to `/home/stvll/environments/rust/ferris`.

## 1. Scope

21 current pages of the FerrisDocs site, 4,259 lines (front contract:
`/tmp/opencode/audit/fronts/docs-cur-c-1.txt`):

- `contribuir/` (2): `index`, `documentacion`.
- `frontend/` (5): `index`, `desk`, `api-desk`, `componentes-ui`,
  `ssr-hidratacion`.
- `getting-started/` (2): `estructura-proyecto`, `instalacion`.
- `guias/` (9): `index`, `archivos`, `email`, `integraciones`,
  `listas-y-vistas`, `realtime`, `sitio-publico`, `temas-y-ui`, `widgets`.
- `operaciones/` (3): `backup-y-migraciones`, `historial-y-retencion`,
  `produccion`.

Unlike the Rust fronts, this slice publishes **claims**, not code. It is the
author-facing contract for four different owners at once: the FerrisFramework
workspace (container, gates, branches), the FerrisDocs repository (editorial
rules, build), the Desk (`ferris-desk-web` + `ferris-desk-core`), and six
verticals plus Core (`ferris-files`, `ferris-email`, `ferris-integrations`,
`ferris-realtime`, `ferris-website`, Core themes/widgets/version log). The
pages are wired to the code only by prose: no Rust file imports a page and no
page is type-checked against a Rust type, so a rename in any of those crates
produces **no compile error here** — only silent drift. That is the structural
property this report measures.

Language at structure level: all 21 pages are Spanish prose with English
identifiers, commands, HTTP routes and code, which matches `FerrisDocs/AGENTS.md`
§3. Frontmatter (`title` + `description`) is Spanish on every page; no page in
the front is English-prose or bilingual. The language issue is not the prose but
the **ownership layering**: `contribuir/index.md` states the FerrisFramework
contract and `contribuir/documentacion.md` states the FerrisDocs contract in the
same sidebar block, without saying which repository each applies to — and the
second one contradicts the Docs contract (F2). Page size is the other structural
signal: 8 of 21 pages exceed the site's own 80–220 line rule
(`FerrisDocs/AGENTS.md:146`), one of them by 147 lines (F10).

## 2. Published API surface

What the slice publishes, its real owner in code, and the page(s) that consume
the claim. "Consumer" is the page: nothing in the Rust tree consumes these
surfaces, which is exactly why the seam is untyped.

| Documented surface | Owner (code) | Documented in |
|---|---|---|
| Image `ferris-dev`, Rust 1.100.0, Bun 1.4.5, `wasm-bindgen` 0.2.130, `wasm-tools` 1.263.0, three wasm targets | `FerrisFramework/Dockerfile:20,51,57,66-68`, `rust-toolchain.toml` | `getting-started/instalacion.md`, `contribuir/index.md` |
| Gate matrix (format/lint/check/heavy/features/SPA/i18n/tests/version/module/vertical/script) | `FerrisFramework/AGENTS.md:452-469`, `.github/workflows/ci.yml:102-110,175-178,282` | `contribuir/index.md` |
| Branch layout + commit subjects | `FerrisFramework/AGENTS.md:484-515` | `contribuir/index.md` |
| Astro/Starlight site, sidebar, `project.json` injection, `prefix-base.mjs` | `FerrisDocs/astro.config.mjs:19-20,295`, `FerrisDocs/package.json:7-16` | `contribuir/documentacion.md` |
| Bench/app layout, `ferris new` scaffold, `ferris build` output | `ferris-cli` (`new`, `build`), `ferris-wasm/wit/ferris.wit:73` | `getting-started/estructura-proyecto.md` |
| Desk route table + shell composition | `ferris-desk-web/src/App.tsx:169-187` | `frontend/desk.md` |
| Effect executor (`apiRequest`, `apiGet`, `rawRequest`, CSRF, timeouts) | `ferris-desk-web/src/lib/effects.ts:33-47`, `src/lib/effects/transport.ts:19,21` | `frontend/api-desk.md` |
| `/pkg` + bundle resolution + cache headers | `ferris-server/src/router/desk.rs:11-15,94-122` | `frontend/ssr-hidratacion.md` |
| Workspace page blocks (`links…custom_blocks`) | `FerrisCore/ferris-api/src/workspace_store.rs:836-843` | `frontend/desk.md` |
| Themes (`register_theme`, `ThemeSpec`) | `FerrisCore/ferris-core/src/themes.rs:75` | `guias/temas-y-ui.md` |
| Widgets (`/api/widgets/{app}/{name}/script.js`, `WidgetParam`) | `FerrisCore/ferris-api/src/widgets/mod.rs:98`, `ferris-schema/src/contract/ui/widget.rs:22` | `guias/widgets.md` |
| Files (`[files]`, `/api/files`, `/private/files/<path>`, `/files` signed) | `ferris-files/src/http/private.rs:154`, `ferris-cli/src/config/files.rs:63` | `guias/archivos.md` |
| Email (four routes, queue, IMAP) | `ferris-email/src/http.rs:202-205` | `guias/email.md` |
| Integrations (runtime feature, webhooks, push sweep) | `ferris-integrations/src/module.rs:29` | `guias/integraciones.md` |
| Realtime (`/socket.io`, SSE `/events`, 1 MiB cap) | `ferris-realtime/src/server.rs:46`, `ferris-server/src/router/security.rs:83` | `guias/realtime.md` |
| Public site (`Web Page`/`Web Form`, CSP nonce, robots/sitemap) | `ferris-website` | `guias/sitio-publico.md` |
| Backup/restore + `[retention]` + version anchor | `ferris-cli/src/commands/mod.rs:80-83,628-641`, `ferris-scheduler/src/scheduler/core/duties.rs:35-36` | `operaciones/*` |
| `[runtime] worker_stack_mb` (16 MiB default), session cookie names | `ferris-cli/src/config/runtime.rs:28`, `FerrisCore/ferris-auth/src/login/config.rs:18-21` | `operaciones/produccion.md` |

Verified correct against the source and **must not be disturbed**: the Desk
route table (`App.tsx:169-187` matches `frontend/desk.md:16-30`), the settings
tab order (`SettingsPage.tsx:8-9`), the effect executor's exact export list and
30 s/120 s timeouts, the bundle resolution order (`desk.rs:11-15`), the email
route table, the Solid UI catalogue (`src/components/ui/` contains every file
listed in `componentes-ui.md:18-23`), the Ferris folder name/icon and the
workspace block keys, `[files]` defaults (50 MB), `worker_stack_mb` 16 MiB, the
sol/dark theme API, and the widget script URL.

## 3. Internal structure map

| Page | LOC | `##` | Owner(s) | Note |
|---|---:|---:|---|---|
| `contribuir/index.md` | 176 | 8 | FerrisFramework contract | container + gates + PR + branches + review |
| `contribuir/documentacion.md` | 330 | 14 | FerrisDocs (Astro) | site tree, slugs, sidebar, CSS, LLM output |
| `frontend/index.md` | 118 | 6 | Desk core/wasm/web | responsibility split + build entry |
| `frontend/desk.md` | 169 | 8 | `ferris-desk-web` | routes, shell, top bar, workspace, sidebar |
| `frontend/api-desk.md` | 134 | 7 | `ferris-desk-web` + API | transport, CSRF, generated types, endpoints |
| `frontend/componentes-ui.md` | 116 | 6 | `ferris-desk-web` | primitives, `cn`/`cva`, table, a11y |
| `frontend/ssr-hidratacion.md` | 136 | 7 | `ferris-desk-web` + server | build, `dist/`, resolution, no-SSR |
| `getting-started/estructura-proyecto.md` | 233 | 7 | `ferris-cli` + WIT | bench, app, build output, two workspaces |
| `getting-started/instalacion.md` | 210 | 9 | Docker/compose | image inventory, sanity check, volumes |
| `guias/index.md` | 96 | 8 | navigation only | section index + role/feature primer |
| `guias/archivos.md` | 207 | 10 | `ferris-files` | service vs world, uploads, signed URLs |
| `guias/email.md` | 367 | 11 | `ferris-email` | DocTypes, queue, IMAP, 4 routes, limits |
| `guias/integraciones.md` | 191 | 7 | `ferris-integrations` | webhooks, automation, push, OAuth/LDAP |
| `guias/listas-y-vistas.md` | 283 | 14 | Core schema/api + Desk | views, filters, kanban/calendar/tree/gantt |
| `guias/realtime.md` | 230 | 9 | `ferris-realtime` + Core events | socket.io, rooms, pubsub, notify |
| `guias/sitio-publico.md` | 271 | 6 | `ferris-website` | raw pages, POST, CSRF, CSP, robots |
| `guias/temas-y-ui.md` | 185 | 8 | Core themes + Desk CSS | theme registration, tokens, contrast |
| `guias/widgets.md` | 177 | 7 | Core `ui_extensions` + Desk | declaration, params, element, mounting |
| `operaciones/backup-y-migraciones.md` | 222 | 9 | CLI + server + Core | four backups, engines, restore order |
| `operaciones/historial-y-retencion.md` | 173 | 6 | Core version log + scheduler + CLI | `track_changes`, retention, anchor |
| `operaciones/produccion.md` | 235 | 14 | CLI config + server | build, DB, Redis, TLS, CORS, workers |

Where the front is healthy: `frontend/*` describes the **Solid** Desk only and
does not resurrect the retired Leptos surface. The only Leptos mention in the
whole front is a negative one — the architecture guard
(`frontend/index.md:36`), which matches `ferris-desk-core/tests/architecture.rs:16-30`.
There is no `UiSlot`, `UiHeaderSlot`, `data-slot`, extension-slot or Leptos
component described as available anywhere in the 21 pages; the two `slot`
occurrences (`guias/listas-y-vistas.md:207,256`) exist precisely to say the slot
does not exist, which is correct per ADR 0007. This is the clean half of the
front and should be preserved.

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P0 | contract-drift | `frontend/index.md:117` | prose pins `0.4.0`; workspace/WIT/site are `0.4.5` | duplicated source of truth for the release number, already diverged | drop literals; point at `/referencia/versionado/` |
| F2 | P1 | contract-drift | `contribuir/documentacion.md:248` | denies the Docs image and workflow | two contradictory owners of the Docs contract | describe `docker compose run --rm docs` |
| F3 | P1 | duplication/contract-drift | `contribuir/index.md:52-65` | gate table copies AGENTS §4, drops 2 rows and a crate | second DoD owner; a contributor skips required gates | link AGENTS §4; keep only the container entry |
| F4 | P2 | docs-drift | `contribuir/index.md:64` | docs gate is not runnable in the image | instruction fails exactly as written | move to the Docs repo or add the mount |
| F5 | P2 | docs-drift | `getting-started/estructura-proyecto.md:205` | “25 crates / 16 Framework” hides `ferris-appd` | structural map contradicts the workspace | 9 + 17, list all crates |
| F6 | P2 | docs-drift | `contribuir/index.md:63` | `-p ferris-api`/`ferris-document` from the wrong workspace | copyable command cannot select a Core crate | say “en `../FerrisCore`” |
| F7 | P2 | docs-drift | `guias/index.md:72` | `npm`/`tailwindcss` “inside the container” | the image ships neither binary | `bun`/`bunx`; `npm` only in the docs image |
| F8 | P2 | docs-drift | `frontend/ssr-hidratacion.md:123-129` | before/after section about the old Desk | editorial rule: current system, no history | state the current shape only |
| F9 | P2 | docs-drift | `guias/realtime.md:7-10` | “future live update of the Desk” | editorial rule: no roadmap | state today's capability |
| F10 | P2 | fragmentation | `contribuir/documentacion.md:1-330` (+7 pages) | 8 pages over 80–220 lines | the page rule is the site's own contract | split at the natural H2 seams |
| F11 | P3 | docs-drift | `guias/archivos.md:176` | “implementación retirada” | history in a current page | state “not implemented”, no origin |
| F12 | P3 | docs-drift | `operaciones/historial-y-retencion.md:19` | “como hasta ahora” | continuity language | state the default |
| F13 | P3 | docs-drift | `frontend/componentes-ui.md:49-50` | explains the virtualizer by a TanStack adapter the repo does not have | stale rationale | describe `lib/virtual.ts` alone |
| F14 | P3 | naming | `frontend/desk.md:79` | “Print” folder member; workspace label is `Printing` | reader cannot match icon to workspace | use the label |
| F15 | P3 | naming | `contribuir/index.md:43` vs `instalacion.md:112` | `dx()` (`sh -lc`) vs `dc()` (direct exec) | two wrappers, two semantics | one helper, documented once |
| F16 | P3 | duplication | `contribuir/index.md:160-176` | “Antes de decir hecho” drops the WIT-fixture rebuild | second checklist, already incomplete | link AGENTS §9 |
| F17 | P3 | docs-drift | `instalacion.md:31-40` | image inventory omits `cargo-leptos` (installed at `Dockerfile:67`) | inventory is not the image | list it or drop it from the image |

- **F1 [P0] The release number is hardcoded as `0.4.0` in prose while the code,
  the WIT and the site's own `project.json` ship `0.4.5`** —
  `FerrisDocs/src/content/docs/frontend/index.md:117`; contradicted by
  `FerrisFramework/Cargo.toml:44`, `FerrisFramework/ferris-wasm/wit/ferris.wit:73`
  and `FerrisDocs/project.json:2`
  Quote: ``Ferris `0.4.0`, SolidJS `2.0`, `@solidjs/router` `2`, Rust `1.100.0` y Bun``
  Quote: `version = "0.4.5"`
  The same stale number is in `guias/index.md:3,7,10` and
  `getting-started/instalacion.md:3`, plus the per-version markers in
  `estructura-proyecto.md:83,90`. This is the same root cause as `docs-cur-b`
  F1: the site injects `__FERRIS_VERSION__` from `project.json`
  (`FerrisDocs/astro.config.mjs:19-20,295`), so the number exists twice by
  construction — once derived, once typed by hand in prose. `FerrisDocs/AGENTS.md:263-264`
  already forbids it (“none of them hardcoded in a page”). The page that a
  reader checks for the version is the one that is wrong, and it contradicts the
  hero pills on the same site. P0 because the release contract is the one fact
  every other page and the WIT guard depend on; durability beats a prose edit.
- **F2 [P1] `contribuir/documentacion.md` denies that FerrisDocs has its own
  image and workflow, contradicting the repository contract it is supposed to
  document** — `FerrisDocs/src/content/docs/contribuir/documentacion.md:248`;
  contradicted by `FerrisDocs/AGENTS.md:21` and `FerrisDocs/Dockerfile:11`,
  `FerrisDocs/compose.yaml:12`
  Quote: `` `Dockerfile` propio. ``
  The sentence at `:245-248` says the site “does not need the Rust workspace, Node
  24 is enough”, tells the reader to use host Node or publish the sibling
  checkout into the Framework container, and ends with the quote above. In
  reality the repository ships a pinned `ferris-docs` image
  (`node:24.22.3-bookworm-slim`, `Dockerfile:11`), a `docs` compose service with
  a `docs-node-modules` volume and port 4321 (`compose.yaml:12-27`), and its
  contract makes `docker compose run --rm docs …` the canonical command
  (`FerrisDocs/AGENTS.md:28-31`). The page also says “el dev container trae Node
  24” (`:277`), which is false for `ferris-dev` (`instalacion.md:43` in the same
  front says the Framework image installs no Node). Two repos, one page, two
  contradictory contracts: the Docs contributor cannot tell which environment is
  supported, and the documented path skips the lockfile/volume isolation the
  Docs repo requires.
- **F3 [P1] The contributing page duplicates the Definition of Done and has
  already drifted from it** — `FerrisDocs/src/content/docs/contribuir/index.md:57`;
  contract at `FerrisFramework/AGENTS.md:460,467,468`
  Quote: ``| Crates pesadas | `cargo check-cli` | Si tocas `ferris-cli`, `ferris-server` o `ferris-wasm`. |``
  Quote: ``| Heavy crates | `cargo check-cli` | if you touched `ferris-cli`, `ferris-server`, `ferris-wasm` or `ferris-appd` |``
  Three differences, all material. (a) The page's trigger omits `ferris-appd`;
  `check-cli` happens to pull it in through `ferris-cli`'s default `wasm`
  feature (`ferris-cli/Cargo.toml:50,86`), so this one is a wording gap rather
  than a skipped build. (b) The page has **no row** for the “Vertical HTTP” gate
  (`AGENTS.md:467`) and none for “Script engine” (`:468`); the first is not
  redundant with the page's `cargo test --workspace -j 2` because
  `ferris-print`/`ferris-report` keep `http` off by default
  (`ferris-print/Cargo.toml:15`, `ferris-report/Cargo.toml:15`), so a vertical
  adapter can land with its HTTP tests never run by anyone following this page.
  (c) The page adds a docs-site row (`:64`, F4) that the Framework contract does
  not have. A second, hand-maintained copy of the gates is a second owner of the
  DoD; the copy is the only one a contributor reads first. Rated P1 rather than
  P0 because nothing executes the table — the drift is caught by CI or not at
  all — but the missed `--features http` gate is a real hole.
- **F4 [P2] The docs-site gate cannot run inside the development container** —
  `contribuir/index.md:64`; `FerrisFramework/compose.yaml:33-38`,
  `FerrisFramework/Dockerfile:51-52`.
  Quote: ``| Sitio de docs | `cd ../FerrisDocs && npm run build` | Si cambias una página, el sidebar o el tema. |``
  The `ferris` service mounts only `.` and `../FerrisCore`; `../FerrisDocs` is
  absent, and the image adds Bun only, so `npm` does not exist. The command
  works on the host or inside the `ferris-docs` image, not where the rest of the
  table says every gate runs (`contribuir/index.md:49-50`). Fix: point the row
  at `cd ../FerrisDocs && docker compose run --rm docs sh -lc 'npm ci && npm run build'`,
  or move the row to the Docs page.
- **F5 [P2] The workspace map says 25 crates / 16 in Framework and omits
  `ferris-appd`, which the workspace declares** —
  `getting-started/estructura-proyecto.md:205,210`;
  `FerrisFramework/Cargo.toml:25`, `FerrisFramework/AGENTS.md:126`.
  Quote: `Ferris son **25 crates repartidos en dos repositorios**:`
  Quote: `FerrisFramework is the product layer. It contains 17 crates and **depends on`
  The table at `:209-210` lists 16 Framework crates and stops at `ferris-cli`;
  the workspace has 17 members, and `ferris-appd` is the process-per-app runtime
  the same front later relies on (`frontend/ssr-hidratacion.md:76`). The total is
  repeated in `guias/index.md:8` and `contribuir/documentacion.md:294`, and the
  same 25 is in `FerrisDocs/project.json:3` and `FerrisDocs/AGENTS.md:99`, so the
  site hero publishes the wrong number too. This is a docs-vs-repo contradiction
  *and* a stale contract: the Docs repository owns the fix for `project.json`
  and AGENTS, the page owns the list. P2: nothing breaks, but the onboarding map
  makes one crate invisible.
- **F6 [P2] Two copyable commands select Core crates from the Framework
  workspace** — `contribuir/index.md:63`; `instalacion.md:113`;
  `FerrisFramework/AGENTS.md:466`.
  Quote: `| Módulos nativos | `cargo test -p ferris-api --test architecture` y `cargo test -p ferris-server --lib router::tests::modules` | Si tocas `ferris-api`, un adaptador `http` o el registro de módulos. |`
  `ferris-api` is not a member of the Framework workspace (it is a path
  dependency; `Cargo.toml` members are the 17 Framework crates), so `cargo test
  -p ferris-api` has no package to select there; `AGENTS.md:466` marks it
  “(Core)” for exactly that reason, and the page dropped the qualifier. The same
  pattern is the second example at `contribuir/index.md:71`
  (`cargo test -p ferris-document --lib`) and `instalacion.md:113`
  (`dc cargo check -p ferris-document`). Not verified by running cargo (this
  phase forbids it); the evidence is the member list plus the contract's own
  “(Core)” annotation.
- **F7 [P2] The guides primer says `npm` and `tailwindcss` run inside the
  development container; neither exists there** — `guias/index.md:72`;
  `FerrisFramework/Dockerfile:51-52,66-68`.
  Quote: `` `cargo`, `ferris`, `npm` y `tailwindcss` corren dentro del contenedor de ``
  The image installs Bun (and `bunx`), not Node/npm; `tailwindcss` is a Desk
  devDependency (`ferris-desk-web/package.json:38`), not a global binary. Inside
  `ferris-dev` the working commands are `bun`/`bunx`; `npm` exists only in the
  Docs image (`FerrisDocs/Dockerfile:11`). A reader following the note gets a
  “command not found” on the first `npm` example.
- **F8 [P2] The only “SSR” page opens with a before/after history of the retired
  Desk** — `frontend/ssr-hidratacion.md:123-129`.
  Quote: `La versión anterior del Desk se renderizaba en el servidor y se hidrataba.`
  `FerrisDocs/AGENTS.md:129-131` says to describe the code that exists, with no
  historical decisions or before/after sections. The useful content (one tree,
  browser-built, `<noscript>`, public site is server HTML) is in `:6-9,131-134`
  and does not need the old implementation. P2 because the section is the page's
  stated reason to exist and will be copied into every future explanation.
- **F9 [P2] The realtime page promises a future Desk client** —
  `guias/realtime.md:7-10`; same rule, `FerrisDocs/AGENTS.md:129-131,286-288`.
  Quote: `sirve hoy a clientes externos y es la base de la futura actualización en vivo`
  “No trae cliente socket.io todavía” plus “futura actualización” is a roadmap
  statement; the current fact is “the Desk uses SSE and does not consume
  socket.io”, which is stable and verifiable (`frontend/desk.md:112`).
- **F10 [P2] Eight pages break the site's own 80–220 line rule** —
  `FerrisDocs/AGENTS.md:146`; the pages: `contribuir/documentacion.md` (330),
  `guias/email.md` (367), `guias/listas-y-vistas.md` (283),
  `guias/sitio-publico.md` (271), `operaciones/produccion.md` (235),
  `getting-started/estructura-proyecto.md` (233), `guias/realtime.md` (230),
  `operaciones/backup-y-migraciones.md` (222).
  The worst two are not “400-line pages” but close, and each has a natural seam:
  `documentacion.md` splits into “publicar una página” (frontmatter/sidebar/
  links/CSS) and “comandos y LLM” (the last 90 lines); `email.md` splits into
  “configuración + entrante” and “rutas + plantillas + límites”. P2 because the
  rule is editorial, but it is also the site's stated quality bar and the same
  front already cites it.
- **F11 [P3] `guias/archivos.md:176` explains resumable uploads by a removed
  implementation** — “restos `.part` en `ferris-files/tus_uploads/` de una
  implementación retirada; no son una ruta activa”. Current fact: not
  implemented. The origin belongs in no page (`FerrisDocs/AGENTS.md:129`).
- **F12 [P3] `operaciones/historial-y-retencion.md:19` uses continuity language**
  — “conserva el historial, como hasta ahora”. State the default: “ausente
  significa `true`”.
- **F13 [P3] `frontend/componentes-ui.md:49-50` justifies the local virtualizer
  with a TanStack adapter the project does not depend on** — “el adaptador Solid
  de TanStack todavía apunta a 1.x”; `ferris-desk-web/package.json` has no
  `@tanstack` entry, and the implementation is `src/lib/virtual.ts:42`. The
  rationale is stale and the “todavía” reads as a roadmap.
- **F14 [P3] `frontend/desk.md:79` calls the Print folder member “Print”; the
  workspace label is `Printing`** — `ferris-print/src/workspaces.rs:21`
  (`WorkspaceSpec::new("printing", "Printing")`). The other ten names in the
  sentence match their specs; the reader matching icons to labels will not find
  “Print”.
- **F15 [P3] Two shell wrappers with different semantics are offered for the
  same prefix** — `contribuir/index.md:43` defines
  `dx() { docker compose run --rm ferris sh -lc "$*"; }`, while
  `instalacion.md:112` defines `dc() { docker compose run --rm ferris "$@"; }`.
  `dx` runs a login shell string, `dc` execs argv; a command with quoting or a
  pipeline behaves differently. Pick one, document it once (and fold the
  `instalacion.md` example into it).
- **F16 [P3] The “Antes de decir hecho” checklist is a second copy of AGENTS §9
  and is already missing a row** — `contribuir/index.md:160-176`; contract at
  `FerrisFramework/AGENTS.md:536-540` (“WIT fixture rebuilt and both `ferris.wit`
  copies identical”). The page keeps the copies-identical item (`:167`) but not
  the fixture rebuild, which is the step that keeps the two copies comparable.
- **F17 [P3] The image inventory omits `cargo-leptos`, which the Dockerfile
  still installs** — `getting-started/instalacion.md:31-40`;
  `FerrisFramework/Dockerfile:67`. The table is presented as what the image
  installs; either list the tool or remove it from the image (it belongs to the
  retired Leptos Desk). Note this is a code/docs pair: the docs side is not wrong
  to omit a retired tool, but the inventory is then not the image.

## 5. Duplication and overlapping ownership

Concrete pairs. In sync today unless stated.

| Concept | Owner 1 | Owner 2 | State |
|---|---|---|---|
| Definition of Done / gates | `FerrisFramework/AGENTS.md:452-469` | `contribuir/index.md:52-65` | **drifted** (F3) |
| Pre-commit checklist | `AGENTS.md:536-540` | `contribuir/index.md:160-176` | drifted (F16) |
| Branch layout | `AGENTS.md:506-515` | `contribuir/index.md:115-121` | in sync |
| Container/how to run | `AGENTS.md:22-46` | `contribuir/index.md:12-45`, `instalacion.md:73-84` | in sync |
| UID/GID + rootless warning | `AGENTS.md:48-74` | `instalacion.md:156-184` | in sync |
| Docs-site commands | `FerrisDocs/AGENTS.md:26-41` | `contribuir/documentacion.md:243-277` | **contradictory** (F2/F4) |
| Release number | `project.json:2` + `astro.config.mjs:295` | `frontend/index.md:117`, `guias/index.md:3,7,10`, `instalacion.md:3` | **drifted** (F1) |
| Crate count / workspace map | `project.json:3`, `FerrisDocs/AGENTS.md:99`, `FerrisFramework/AGENTS.md:126` | `estructura-proyecto.md:205-210`, `guias/index.md:8`, `documentacion.md:294` | **drifted** (F5) |
| Theme token list | `tokens.css` | `guias/temas-y-ui.md:77-81`, `frontend/theming.md` (outside front) | duplicated by design; list is stable |
| Desk route table | `App.tsx:169-187` | `frontend/desk.md:16-30`, `api-desk.md`, `ssr-hidratacion.md:105-108` | in sync (three prose copies) |
| `/api/email/*` | `ferris-email/src/http.rs:202-205` | `guias/email.md:132-137`, `api-desk.md:89` | in sync |
| Workspace blocks | `workspace_store.rs:836-843` | `frontend/desk.md:85-90` | in sync |
| Files limits | `ferris-cli/src/config/files.rs:63` | `guias/archivos.md:170-176` | in sync |
| Document history | Core `tab_version` + scheduler | `operaciones/historial-y-retencion.md` | single owner, good |

The pattern: every fact that exists in code **and** in a page is duplicated, and
the ones that matter (version, gates, crate count, Docs workflow) have already
diverged. The pages that keep a single owner (history, files limits, email
routes) are the ones that did not drift.

## 6. Proposed target structure

No code moves; this is the page tree and the ownership rule.

1. **`contribuir/index.md` becomes an entry point, not a contract.** Keep
   “prepare the environment”, a one-line `dx()`, the branch table as a *link*
   (“la tabla vive en `AGENTS.md` §5”), and the PR flow. Replace the 12-row gate
   table with: “los gates están en `AGENTS.md` §4; ejecuta `make check`,
   `cargo check-cli` cuando toques CLI/server/wasm/appd”. If a table stays, it is
   generated from the contract or it is not there.
2. **Split `contribuir/documentacion.md`** into:
   `contribuir/documentacion/` → `index.md` (add a page: frontmatter, sidebar,
   slugs, links), `estilos.md` (CSS/classes/admonitions), `publicar.md` (site
   commands, LLM output, versions). Replace the “no Dockerfile / host Node”
   paragraph with the canonical `docker compose run --rm docs …`, and point at
   `FerrisDocs/AGENTS.md`.
3. **Split `guias/email.md`** at the queue/IMAP seam:
   `email/configuracion.md` (accounts, TLS, inbound) and `email/api.md` (routes,
   templates, limits, failures). 367 → ~180 + ~190.
4. **`guias/listas-y-vistas.md`** (283) splits into `listas.md` (columns,
   filters, actions, exports) and `vistas.md` (kanban, calendar, tree, gantt).
   `guias/sitio-publico.md` (271) splits `sitio-publico.md` (pages/forms) from
   `sitio-publico-csp.md` (CSP, nonce, robots/sitemap).
5. **`operaciones/produccion.md`** (235) splits into `produccion/build-datos.md`
   (build, DB, Redis, sessions) and `produccion/tls-workers.md` (TLS, CORS,
   limits, stack, workers). `backup-y-migraciones.md` (222) splits backup from
   migrations.
6. **`getting-started/estructura-proyecto.md`** (233) splits the bench layout
   from “los dos workspaces” (which becomes the single page that lists 9 + 17 and
   links `project.json`).
7. **Remove derived literals.** No `0.4.x`, no “25 crates”, no crate inventory
   copied by hand outside the page that owns the map. Prose links to
   `/referencia/versionado/`.
8. **Rewrite the three history/roadmap spots** (`ssr-hidratacion.md:123-129`,
   `realtime.md:7-10`, `archivos.md:176`) as present-tense limitations.
9. **Delete the second shell helper** (`dc`), keep `dx`, and add “en
   `../FerrisCore`” to every command that selects a Core package.

## 7. Risks and open questions

- **The version/crate-count fix is shared.** `FerrisDocs/project.json:2-3`,
  `FerrisDocs/AGENTS.md:99,263-264` and the `docs-cur-a`/`docs-cur-b` fronts all
  carry the same stale facts. A page-only edit re-breaks on the next release; the
  durable fix is one generated fact (site injection) plus a link.
- **`ferris-appd` has no page of its own in this front.** Only
  `ssr-hidratacion.md:76` and `inicio-rapido`/`despliegue` (outside this front)
  mention it. After correcting the count, decide whether the onboarding map
  describes it by role (“process-per-app runtime”) or links its page.
- **Cargo `-p` behaviour was not executed.** F6 is argued from the member list
  and the contract's “(Core)” annotation; a `cargo test -p ferris-api` inside
  `/workspace` would settle it, but builds are forbidden in this phase. Treat it
  as “unverified by execution”.
- **The docs gate is a repository-boundary question**, not a wording one: either
  `compose.yaml` mounts `../FerrisDocs` (and the image gets Node) or the gate
  belongs to the Docs repo. The current text picks a third option that works
  nowhere.
- **Page-size splits touch the sidebar** (`FerrisDocs/AGENTS.md:141-145`): every
  new slug needs an entry and every old inbound link must be updated, including
  links from `frontend/index.md:82-88` and `guias/index.md`.
- **Not verified**: site build/link check (`npm run check`/`build` are forbidden
  here); the exact number of “62 functions” in `estructura-proyecto.md:90`; the
  visual correctness of the Desk route table (read from `App.tsx`, not run).

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/contribuir/documentacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/contribuir/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/api-desk.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/componentes-ui.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/desk.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/ssr-hidratacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/getting-started/estructura-proyecto.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/getting-started/instalacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/archivos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/email.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/integraciones.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/listas-y-vistas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/realtime.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/sitio-publico.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/temas-y-ui.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/widgets.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/operaciones/backup-y-migraciones.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/operaciones/historial-y-retencion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/operaciones/produccion.md
