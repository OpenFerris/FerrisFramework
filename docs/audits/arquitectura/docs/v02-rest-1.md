# FerrisDocs/0.2 (`cli`, `conceptos`, `configuración`, `contribuir`, `frontend`, `guías`, `operaciones`, `referencia`) — architecture audit

## 1. Scope

This slice is 39 pages (6,496 lines) of the frozen 0.2 documentation archive:
the root splash plus the first half of the non-`api`/`arquitectura`/`apps`
sections. Archive paths are written as
`FerrisDocs/src/content/docs/0.2/...`; a current-page path in a Why column is
relative to `FerrisDocs/src/content/docs/` (for example
`frontend/ssr-hidratacion.md:6-9`).

| Directory | Pages | Lines | What it publishes |
|---|---:|---:|---|
| `0.2/` (splash) | 1 | 162 | The 0.2 landing page: version facts, two portals, entry cards |
| `0.2/cli/` | 5 | 728 | `generate`, `info`/`doctor`/`config`, `new`, `serve`/`run`, `tenant` |
| `0.2/conceptos/` | 5 | 854 | Virtual fields, hooks/controllers, virtual DocTypes, DocTypes, permissions |
| `0.2/configuracion/` | 4 | 762 | `[apps]`, `[database]`, the config map, `[files]`/`[email]`/`[search]`/`[realtime]`/`[jobs]`/`[scheduler]`/`[redis]` |
| `0.2/contribuir/` | 3 | 678 | The docs site, Rust style, the test suite |
| `0.2/frontend/` | 3 | 533 | Dashboards/widgets, forms, SSR/hydration |
| `0.2/getting-started/` | 2 | 380 | Scaffold layout, quick start |
| `0.2/guias/` | 7 | 1,196 | Files, dashboards, forms, integrations, MQTT, realtime, jobs/scheduler |
| `0.2/operaciones/` | 4 | 707 | Backup/migrations, operations map, observability, security |
| `0.2/referencia/` | 5 | 496 | Fieldtypes, glossary, reference index, LLM docs, versioning |

The archive is 108 non-root pages / 18,458 lines, plus the 162-line splash:
109 files / 18,620 lines. This front is 35.8% of the archive's files and 34.9%
of its lines. It is not a separate build: every page is in the same `docs`
collection (`FerrisDocs/src/content.config.ts:7-9`) and `starlight-versions`
0.10.2 serves it under `/0.2/` (`FerrisDocs/astro.config.mjs:49-56`, label
`v0.2.0` at line 55). All 39 pages pin a `0.2`-prefixed slug (39/39 checked).
The frozen sidebar has 108 entries (95 slugs + 13 section links); all 95 slugs
resolve and the 13 links point at the 13 section indexes, so the 109 files are
95 slug pages + 14 index pages with no orphan. The HTML surface carries the
plugin's orange "this content is for v0.2.0" notice; the LLM index excludes the
archive (`FerrisDocs/src/pages/llms.txt.ts:22-30`,
`FerrisDocs/src/pages/llms-full.txt.ts:16-22`); and Pagefind is filtered per
version by the plugin (`components/VersionSearch.astro`, verified against
`starlight-versions@0.10.2`, not against a local build).

**Verdict: a legitimate frozen snapshot with a real isolation gap, not a second
current site.** There is no P0: 0 duplicate routes, 0 current pages linking into
`/0.2/`, 0 orphan archive pages, and search cannot mix the two versions. But the
archive is not *fully* sealed: its global footer prints the current `v0.4.5`
badge on every 0.2 page, its splash sends both primary cards to the current
docs, and the raw `.md` twins drop the only archived-version marker. The stale
*technical* content (Leptos Desk, MQTT, JSON-blob storage, old CLI flags) is
correctly 0.2 content and is covered by the version notice; the findings below
separate that expected drift from statements that fail if acted on today.

The README's P0–P3 scale is code-centric; for a frozen docs archive this report
maps it as: **P0** route/sidebar/search collision that makes 0.2 and current
indistinguishable; **P1** a page or chrome element that actively teaches removed
architecture with executable instructions, reverses a security rule, or leaks
out of the version boundary; **P2** local or internal drift that survives inside
the archive; **P3** cosmetic/stale-but-harmless.

## 2. Published API surface

This slice publishes documentation, not code. Its public surface is the URL
tree, the frozen sidebar and the raw-Markdown endpoint. The contracts it states
are listed with the current owner that now owns the same fact.

| Contract | 0.2 owner (this front) | Current owner / current fact |
|---|---|---|
| Desk render model | `0.2/frontend/ssr-hidratacion.md:8-14` (Leptos SSR + hydration) | `frontend/ssr-hidratacion.md:6-9` (Solid SPA, no SSR) |
| Document storage | `0.2/conceptos/doctypes.md:153-160` (JSON `data` blob) | `conceptos/doctypes.md:178-182` (one column per field, no blob) |
| Fieldtype storage | `0.2/referencia/fieldtypes.md:13-14` ("guarda el documento como JSON") | `referencia/fieldtypes.md:11-15` (real SQL column per field) |
| App capability grants | `0.2/configuracion/apps.md:142-146` ("no grants") | `configuracion/apps.md:270-273` + `FerrisFramework/AGENTS.md:294-297` (operator approves in `grants.toml`) |
| MQTT vertical | `0.2/guias/mqtt.md:8-35`, 12 pages in this front | no current owner: `ferris-mqtt` and the `mqtt` feature are gone |
| `Path Log` query | `0.2/operaciones/observabilidad.md:184-202` (`data->>'path'`) | `operaciones/observabilidad.md:209-219` (`path`, `duration_ms`) |
| Crate count / WIT | `0.2/referencia/index.md:24-31` (22, 6 interfaces) | `FerrisDocs/project.json:2-5` (25, `0.4.5`) and `FerrisFramework/ferris-wasm/wit/ferris.wit:73` (16 interfaces) |
| Docs repository layout | `0.2/contribuir/documentacion.md:8-40` (`docs-site/`) | `FerrisDocs/AGENTS.md:13-24` (standalone Astro root, service `docs`, Node 24) |

Consumers: the version selector (`astro.config.mjs:55`), the frozen
`src/content/versions/0.2.json`, Pagefind with the `version:0.2` filter, and
agents reading `/0.2/<slug>.md`. No current page links into the archive
(`rg -n '\]\(/0\.2/' … -g '!**/0.2/**'` → no output), so the only human entries
are the selector, the footer/home logo and the two splash cards in F2.

## 3. Internal structure map

```text
0.2/
├── index.mdx                    162  splash, version pills, two portals, entry cards
├── cli/                         728
│   ├── generate.md              132  derived artifacts; api/models/routes are explicit errors
│   ├── info-doctor-config.md    155  info, 11 doctor checks, config show/get/set/reset/edit
│   ├── new.md                   154  wasm32-wasip2 scaffold, JWT, first build
│   ├── serve-y-run.md           148  roles, feature gating, plugin discovery, JWT
│   └── tenant.md                139  tenant record, isolation, migrate/delete
├── conceptos/                   854
│   ├── campos-virtuales.md      137  virtual_read, provider, read-only write rejection
│   ├── controladores.md         190  HookRegistry, hook points, WASM forwarding
│   ├── doctypes-virtuales.md    149  provider contract, naming, no atomic apply
│   ├── doctypes.md              177  0.2 DocType model, JSON blob, flags
│   └── permisos.md              201  DocPerm, deny-wins, permlevel, ReadScope
├── configuracion/               762
│   ├── apps.md                  179  plugin discovery, world, paths, no grants
│   ├── base-de-datos.md         202  SQLite/PostgreSQL/MySQL, pool, migrations
│   ├── index.md                 182  file discovery, precedence, every TOML section
│   └── servicios.md             199  files, email, search, realtime, jobs, scheduler, Redis
├── contribuir/                  678
│   ├── documentacion.md         275  docs-site layout, Astro/Starlight, editorial rules
│   ├── estilo.md                176  Rust style, errors, modules, Leptos frontend
│   └── pruebas.md               227  Docker test suite, WIT fixture, Leptos/SSR gates
├── frontend/                    533
│   ├── dashboards-y-widgets.md  158  Leptos DashboardGrid, layout, widget host
│   ├── formularios.md           201  Leptos FormService, FormField, slots
│   └── ssr-hidratacion.md       174  Leptos SSR, DocStore Server/Client, hydration, CSP
├── getting-started/             380
│   ├── estructura-proyecto.md   158  22-crate tree, six WIT interfaces
│   └── inicio-rapido.md         222  new → build CLI → config → migrate → dev
├── guias/                       1,196
│   ├── archivos.md              170  file service, raw upload, signed URLs, /world
│   ├── dashboards.md            133  Dashboard document or app declaration
│   ├── formularios.md           201  add field/control/validation/action/form.view
│   ├── integraciones.md         134  webhooks, OAuth/Google/LDAP, automation
│   ├── mqtt.md                  187  native MQTT client, brokers, subscriptions, DLQ
│   ├── realtime.md              201  socket.io on its own 8001 listener
│   └── trabajos-y-scheduler.md  170  Redis queue, cron, handle-job, retries
├── operaciones/                 707
│   ├── backup-y-migraciones.md  200  four-piece backup, restore order, no rollback
│   ├── index.md                 106  deployment map and production checklist
│   ├── observabilidad.md        202  tracing, request logs, client errors, doctor
│   └── seguridad.md             199  sessions, CSRF, CSP, sandbox, mTLS
└── referencia/                  496
    ├── fieldtypes.md            97   46 canonical fieldtypes, 8 Ferris extras
    ├── glosario.md              133  terms; Desk described as Leptos SSR
    ├── index.md                 83   gateway table and the 0.2 facts table
    ├── llms.md                  65   llms.txt/llms-full/.md; archive excluded from index
    └── versionado.md            118  one version for Cargo and WIT
```

The front splits cleanly: `conceptos`/`referencia` state the 0.2 engine model,
`configuracion`/`operaciones` state deployment facts, `frontend`/`contribuir`
state the retired Leptos stack, and `guias` are task recipes. The recipes are
the highest-risk pages because they contain copy-paste commands.

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P1 | docs-drift / chrome | `FerrisDocs/src/components/Footer.astro:25` | Global footer prints current `v0.4.5` on every 0.2 page | Version-aware badge or hide on `/0.2/*` |
| F2 | P1 | isolation | `FerrisDocs/src/content/docs/0.2/index.mdx:52` | Splash primary cards link to current `/getting-started/` and `/apps/` | Prefix both with `/0.2/` |
| F3 | P1 | isolation / LLM | `FerrisDocs/src/pages/[...slug].md.ts:35` | Archived `.md` twins carry no version marker | Prepend an archived-version line for versioned ids |
| F4 | P1 | docs-drift | `FerrisDocs/src/content/docs/0.2/guias/mqtt.md:8` | Whole guide for the removed MQTT crate/feature | Freeze note or tombstone; never present as available |
| F5 | P1 | docs-drift | `FerrisDocs/src/content/docs/0.2/conceptos/doctypes.md:159` | Teaches JSON-blob storage, removed in 0.4 | Erratum note or scope to 0.2 only |
| F6 | P1 | docs-drift | `FerrisDocs/src/content/docs/0.2/operaciones/observabilidad.md:188` | Runbook SQL uses the removed `data` column | Replace with `path`/`duration_ms` erratum |
| F7 | P1 | contract-drift | `FerrisDocs/src/content/docs/0.2/configuracion/apps.md:143` | Says capabilities need no grants; current model requires operator approval | Erratum; security-relevant |
| F8 | P1 | docs-drift | `FerrisDocs/src/content/docs/0.2/frontend/ssr-hidratacion.md:8` | Documents the retired Leptos SSR Desk as current | Mark page as removed stack; do not follow |
| F9 | P2 | process / chrome | `FerrisDocs/astro.config.mjs:46` | "Edit page" points at the frozen archive copy | Suppress `editUrl` on `/0.2/*` |
| F10 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/frontend/formularios.md:188` | Extension slots are presented as supported; ADR 0007 removed them | Archive erratum or removal note |
| F11 | P2 | test-gap / docs | `FerrisDocs/src/content/docs/0.2/contribuir/pruebas.md:168` | Frontend gates target the removed `ferris-web` crate | Replace with the Bun/Solid gates |
| F12 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/contribuir/documentacion.md:8` | Says the site lives in `docs-site/` and builds in the `ferris` container | Point at the standalone `FerrisDocs` repo |
| F13 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/getting-started/estructura-proyecto.md:135` | 22 crates incl. `ferris-mqtt`/`ferris-web`, six WIT interfaces | Archive note: 25 crates, 16 interfaces today |
| F14 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/guias/realtime.md:21` | Configures a separate 8001 listener; contradicts its own services page and current docs | Erratum: same listener |
| F15 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/cli/serve-y-run.md:30` | `--web` is described as Desk SSR/hydration | Static SPA today |
| F16 | P3 | cosmetic | `FerrisDocs/src/content/docs/0.2/cli/generate.md:122` | `::\:` admonition syntax renders as literal text (10 archive files) | Normalize to `:::` |
| F17 | P3 | docs-drift (accepted) | `FerrisDocs/src/content/docs/0.2/referencia/index.md:26-30` | 0.2.0 / 22 / 1.98.1 / 46 / six interfaces are stale today | Leave frozen; the label is the contract |
| F18 | P3 | naming | `FerrisDocs/src/content/docs/0.2/index.mdx:161` | Links to `Stdg001/ferris`, not the current org | Leave frozen, or redirect at the org |
| F19 | P3 | docs-drift | `FerrisDocs/src/content/docs/0.2/cli/new.md:152` | `--hot-reload front\|both` and the `ferris-web` pipeline are gone | Archive note only |

### P0

None. The archive has its own route prefix, its own sidebar, its own Pagefind
filter and no inbound links from current docs. The two remaining boundary
breaches are F1/F2, not a collision of the archive with the current site.

### P1

- **F1 [P1] The global footer stamps the current version onto every archived page**
  — `FerrisDocs/src/components/Footer.astro:25`
  Quote: `<span class="ferris-footer__badge">v{version} · pre-1.0</span>`
  Why: `version` is `__FERRIS_VERSION__` (`Footer.astro:6`), injected from
  `FerrisDocs/project.json:2` (`0.4.5`), and the component is installed for the
  whole site (`astro.config.mjs:58-60`). Starlight Versions overrides `Banner`,
  `PageTitle`, `Search` and `ThemeSelect`, not `Footer`, so a `/0.2/...` page
  shows both the v0.2.0 notice and a v0.4.5 badge. This is the same defect
  reported as `v02-api-apps.md` F1; it applies unchanged to all 39 pages here.

- **F2 [P1] The archive splash sends its two primary cards to the current docs**
  — `FerrisDocs/src/content/docs/0.2/index.mdx:52`
  Quote: `<LinkCard title="Usar Ferris" href="/getting-started/" description="Instala, declara DocTypes y sirve el Desk y la API con el framework." />`
  Why: line 54 has the same problem with `href="/apps/"`, while every other
  body link on the page is explicitly prefixed (`/0.2/getting-started/...`,
  `/0.2/conceptos/...`, `/0.2/frontend/...`). A reader who starts at `/0.2/`
  and clicks either portal lands on 0.4.5 with no warning. The sibling report's
  link check looked for Markdown `](` targets and missed these MDX `href`
  props; the check must cover both syntaxes.

- **F3 [P1] The raw Markdown twins of archived pages carry no version marker**
  — `FerrisDocs/src/pages/[...slug].md.ts:35`
  Quote: `(entry.body ?? '').trim(),`
  Why: the route prepends only `# title` and `> description` (lines 31-34),
  strips the frontmatter that contains `slug: 0.2/...`, and returns the 0.2 body
  as if it were current. The archive itself advertises this endpoint:
  `0.2/referencia/llms.md:57-59` says the index excludes archives but "para una
  versión concreta, pide su `.md` directamente (`/0.2/apps/wit.md`)". An agent
  then receives Leptos, MQTT and JSON-blob instructions with no archived-version
  notice anywhere in the payload. The HTML has a version notice; the Markdown
  surface, which AGENTS treats as part of the site, does not.

- **F4 [P1] A whole guide documents a subsystem that no longer exists**
  — `FerrisDocs/src/content/docs/0.2/guias/mqtt.md:8`
  Quote: `` `ferris-mqtt` es un **cliente** MQTT. Nunca escucha conexiones ni hace de broker. ``
  Why: `rg -n '^name = "ferris-mqtt"$' FerrisFramework FerrisCore -g Cargo.toml`
  returns 0 lines; current docs contain no MQTT page or mention
  (`rg -l 'mqtt|MQTT' FerrisDocs/src/content/docs -g '!**/0.2/**'` → 0 files);
  the current `ServerRole` list is api/web/realtime/worker/scheduler only
  (`FerrisFramework/ferris-server/src/roles.rs:26-32`). 12 of the 39 pages in this front
  and 33 of 109 archive files mention MQTT, so a reader can follow `[mqtt]`
  configuration into a binary that has no such feature. The version notice
  mitigates it but does not say the subsystem was removed.

- **F5 [P1] The DocType page teaches the removed JSON-blob storage model**
  — `FerrisDocs/src/content/docs/0.2/conceptos/doctypes.md:159`
  Quote: `` campos no tienen columna; viven en `data`. El ``
  Why: current storage is columnar. `FerrisFramework/AGENTS.md:173` says a
  `tab<DocType>` table has **no JSON `data` column**, and the current page
  states the opposite of 0.2: "Cada campo declarado tiene su columna ... el
  documento se reconstruye desde ellas, no desde un blob JSON"
  (`conceptos/doctypes.md:180-182`). `0.2/referencia/fieldtypes.md:13-14`
  repeats "el motor guarda el documento como JSON". A reader who designs an
  index or a migration from these pages gets the physical model wrong.

- **F6 [P1] The observability runbook SQL fails on the current schema**
  — `FerrisDocs/src/content/docs/0.2/operaciones/observabilidad.md:188`
  Quote: `SELECT data->>'path' AS ruta,`
  Why: 0.4 has no `data` JSON column. The current page runs the same report
  against real columns: `SELECT path AS ruta` and `avg(duration_ms)`
  (`operaciones/observabilidad.md:211-214`, with the explicit comment "no hay
  blob JSON `data`"). The 0.2 page also states at line 202 that document fields
  "viven dentro de la columna JSON `data`". Copy-pasting the query today yields
  `column "data" does not exist`, so the runbook cannot be used as written.

- **F7 [P1] The app page states the opposite of the current capability model**
  — `FerrisDocs/src/content/docs/0.2/configuracion/apps.md:143`
  Quote: `` en `[apps]`. Tampoco hay `trusted`, listas de capacidades ni grants por app. Las ``
  Why: current specific capabilities are requested in `describe()` **and**
  approved by the operator in `grants.toml`; a declaration alone is only the
  request (`FerrisFramework/AGENTS.md:294-297`; current
  `configuracion/apps.md:270-273`). The 0.2 page tells an app author that
  declaring a capability is the grant. On 0.4 the host rejects the call until
  the operator approves it, so the page is security-relevant misinformation,
  not merely old prose.

- **F8 [P1] The SSR page documents the retired Leptos Desk as the current renderer**
  — `FerrisDocs/src/content/docs/0.2/frontend/ssr-hidratacion.md:8`
  Quote: `El Desk se renderiza en el servidor y se **hidrata** en el navegador. No hay dos`
  Why: the current Desk is a Solid client-side SPA. Its same-slug page says
  "El servidor no ejecuta componentes, no inyecta estado en el HTML y no
  hidrata nada" (`frontend/ssr-hidratacion.md:6-9`), and AGENTS states "el Desk
  Leptos ya no existe en el árbol" (`FerrisFramework/AGENTS.md:350`). The page
  cites `ferris-web/src/shell.rs`, `leptos_axum` and `hydrate.rs`; the
  `ferris-web` package is gone (`rg -n '^name = "ferris-web"$' FerrisFramework
  FerrisCore -g Cargo.toml` → 0). The same retired stack is described in
  `0.2/frontend/formularios.md:10-24,188-198`,
  `0.2/frontend/dashboards-y-widgets.md:15-24`,
  `0.2/referencia/glosario.md:57-60` and `0.2/operaciones/seguridad.md:64-68`.

### P2

- **F9 [P2] The archive is offered for editing although it is frozen.**
  `FerrisDocs/astro.config.mjs:46` sets a global
  `baseUrl: \`${repo}/edit/master/src/content/docs/\``, and no route under
  `0.2/` disables it; "Edit page" on `/0.2/*` opens the frozen copy, against
  `FerrisDocs/AGENTS.md:157` ("Edit the current copy, never the archive").
  Same defect as `v02-api-apps.md` F3.

- **F10 [P2] Forms and dashboards still document Leptos APIs and extension
  slots.** `0.2/frontend/formularios.md:188` presents
  `form.before_fields`/`form.toolbar.*`/`form.sidebar.*`/`form.view` as supported
  extension points, and `0.2/frontend/dashboards-y-widgets.md:15` declares a
  Leptos `#[component] pub fn DashboardGrid(...)`. ADR 0007 removed the slot
  anchors; `form.view` survives as a declared extension, but the other entries in
  that table do not. The current pages describe a Solid view instead
  (`frontend/formularios.md:1-6`). This is expected archive drift but is
  presented as an API an app can use.

- **F11 [P2] The contributor test page gates a crate that no longer exists.**
  `0.2/contribuir/pruebas.md:168` runs
  `cargo check -p ferris-web --features hydrate --target wasm32-unknown-unknown`;
  the `ferris-web` package is absent (0 matches). The current Desk gate is
  `bun run typecheck && bun run test && bun run build` in `ferris-desk-web`
  (`FerrisFramework/AGENTS.md:462`). A contributor following the 0.2 page gets
  a "package not found" failure before testing anything.

- **F12 [P2] The docs-contribution page points at a repository layout that no
  longer exists.** `0.2/contribuir/documentacion.md:8` says "El sitio vive en
  `docs-site/`", and line 194 builds it with
  `docker compose run --rm ferris bash -lc 'cd docs-site && npm ci'`. FerrisDocs
  is now a standalone Astro project at the repository root with a `docs` service
  and Node 24 (`FerrisDocs/AGENTS.md:13-24`); `docs-site/` and the `ferris`
  container do not exist. `0.2/cli/new.md:152` repeats the retired
  `ferris dev --hot-reload front|both` / `ferris-web` pipeline.

- **F13 [P2] The project-structure page lists 22 crates and six WIT interfaces.**
  `0.2/getting-started/estructura-proyecto.md:135` says "El repositorio del
  framework son 22 crates"; line 141 includes `ferris-mqtt` and `ferris-web`;
  line 84 says the WIT package "declara seis interfaces". Current: 25 crates
  (`FerrisDocs/project.json:4`), 16 interfaces
  (`FerrisFramework/ferris-wasm/wit/ferris.wit:76-1526`). The count is correct for the archive,
  but the crate list contains two packages that no longer exist, so a reader
  cannot use it as a map of the current workspace.

- **F14 [P2] The realtime guide configures a listener that does not exist.**
  `0.2/guias/realtime.md:20-21` sets `host = "0.0.0.0"` / `port = 8001` under
  `[realtime]` and calls it "el listener del gateway". The same archive's
  `0.2/configuracion/servicios.md:119` says socket.io is served "en el **mismo
  listener** que la API"; current docs go further: `host`/`port` are reserved
  and "no hay un puerto 8001 separado" (`guias/realtime.md:26,45`). The archive
  contradicts itself, so at least one of the two pages is wrong even for 0.2.

- **F15 [P2] `ferris serve --web` is described as SSR plus hydration.**
  `0.2/cli/serve-y-run.md:30` says `| \`--web\` | Desk (SSR e hidratación). |`.
  The current `web` role serves the Solid SPA as static files
  (`FerrisFramework/AGENTS.md:146` and `frontend/ssr-hidratacion.md:6-9`), and
  `--all` no longer includes MQTT
  (current `ServerRole::ALL` has five roles). The flag itself still exists; its
  documented behaviour does not.

### P3

- **F16 [P3] Broken admonition syntax in two pages of this front.**
  `FerrisDocs/src/content/docs/0.2/cli/generate.md:122` and
  `0.2/cli/info-doctor-config.md:107` open with `::\:caution` and close with
  `::\:` instead of `:::caution`/`:::`. Ten archive files use this pattern and
  zero current pages do; Starlight should render it as literal text rather than
  a callout. No build was run to confirm the rendered output (see §7).

- **F17 [P3] The archive's facts table is stale by design.**
  `FerrisDocs/src/content/docs/0.2/referencia/index.md:26-30` says version
  `0.2.0`, Rust `1.98.1`, WIT `0.2.0`, 22 crates, 46 fieldtypes and six
  interfaces; current is `0.4.5`, `1.100.0`, `0.4.5`, 25 crates, 47 fieldtypes
  and 16 interfaces (`FerrisDocs/project.json:2-5`,
  `referencia/fieldtypes.md:3`, `FerrisFramework/ferris-wasm/wit/ferris.wit:73`). These are
  correct for the snapshot and should **not** be "fixed" while the archive is
  frozen; the finding is recorded so the executive report can distinguish
  expected drift from defects.

- **F18 [P3] The splash links to the old GitHub organisation.**
  `FerrisDocs/src/content/docs/0.2/index.mdx:161` points at
  `[Stdg001/ferris](https://github.com/Stdg001/ferris)`; the site's repository
  is `OpenFerris/FerrisDocs` (`astro.config.mjs:13`). The link is external and
  may still redirect, but it is not the current source of truth.

- **F19 [P3] The `ferris new` page references the retired frontend hot reload.**
  `FerrisDocs/src/content/docs/0.2/cli/new.md:152` says the Desk belongs to
  `ferris dev --hot-reload front|both` and the `ferris-web` pipeline. Current
  `ferris dev` hot-reloads the app worker component; the Desk is built with
  Bun/Vite (`FerrisFramework/AGENTS.md:462`). The scaffold commands are still close
  to current.

### Negative evidence

```text
$ rg -n 'slug: 0\.2/' FerrisDocs/src/content/docs -g '!**/0.2/**'
(no output)
$ rg -n '\]\(/0\.2/' FerrisDocs/src/content/docs -g '!**/0.2/**'
(no output)
$ rg -n 'href="/0\.2/' FerrisDocs/src/content/docs -g '!**/0.2/**'
(no output)
$ rg -n '^name = "ferris-web"$|^name = "ferris-mqtt"$' FerrisFramework FerrisCore -g Cargo.toml
(no output)
$ rg -l 'mqtt|MQTT' FerrisDocs/src/content/docs -g '!**/0.2/**'
(no output)
```

Also checked: all 39 front pages have a `0.2`-prefixed slug (0 exceptions);
all `/0.2/...` link targets in these 39 resolve to an archive file (0 broken);
the 95 sidebar slugs all resolve to a file. The claim "no current page links
into the archive" is true for Markdown links and for MDX `href` props in
current docs; the leak is in the other direction, from the archive splash.

## 5. Duplication and overlapping ownership

**Slug duplication is zero; topic duplication is nearly total.** 38 of the 39
pages have a current twin at the identical relative path — only
`guias/mqtt.md` has no current counterpart. The `0.2/` prefix keeps routes
distinct, so this is duplication of ownership, not of URL. The archive and the
current tree can both be true only because the version notice, the sidebar and
the Pagefind filter keep them apart.

Obsolete-marker counts in this front: 6 pages pin Rust `1.98.1`, 6 pin WIT
`0.2.0`, 3 state 22 crates, 3 teach the JSON blob, 3 name Leptos, 5 name
`ferris-web`, 12 mention MQTT. None of those markers is a defect by itself in a
versioned archive; F4–F8 are the subset that fails when a reader acts on it.

Concrete ownership conflicts, all checked against both files:

| Fact | 0.2 owner | Current owner |
|---|---|---|
| Desk renderer | `0.2/frontend/ssr-hidratacion.md:8` | `frontend/ssr-hidratacion.md:6-9` |
| Document storage | `0.2/conceptos/doctypes.md:159` | `conceptos/doctypes.md:180-182` |
| Fieldtype storage | `0.2/referencia/fieldtypes.md:13` | `referencia/fieldtypes.md:11-15` |
| Capability grants | `0.2/configuracion/apps.md:143` | `configuracion/apps.md:270-273` |
| MQTT | `0.2/guias/mqtt.md:8` | no current owner |
| `Path Log` query | `0.2/operaciones/observabilidad.md:188` | `operaciones/observabilidad.md:212-214` |
| Crate count / WIT | `0.2/referencia/index.md:29-31` | `FerrisDocs/project.json:2-5` |
| Docs repo | `0.2/contribuir/documentacion.md:8` | `FerrisDocs/AGENTS.md:13-24` |

Two ownership quirks are worth calling out:

1. **The same relative slug states opposite facts.** `/0.2/frontend/ssr-hidratacion/`
   is "SSR e hidratación" (Leptos, `ferris-web/src/shell.rs`), while
   `/frontend/ssr-hidratacion/` is "El Desk SPA y su build" and explicitly says
   "no hay SSR". The version selector and the notice tell a reader inside the
   site which one they are reading; a bare search-engine result or shared URL
   does not.
2. **The archive's own link check is incomplete.** The sibling report states
   that every internal archive link is `/0.2/`-prefixed and that the only
   exception is a literal example in `contribuir/documentacion.md:135`. That
   check scans Markdown `](` links. The splash uses MDX `LinkCard href`, so at
   least `0.2/index.mdx:52,54` escaped it. Any freeze/link gate must scan `href` in
   `.mdx` as well as `](` in `.md`.

Search isolation is otherwise sound: `starlight-versions` 0.10.2 overrides
Starlight's `Search` with `VersionSearch`, which tags the page with
`data-pagefind-filter="version:current"` or `version:0.2` and calls
`triggerFilters({ version: [version] })`; Pagefind accepts filter attributes
outside `data-pagefind-body`. A current-page search therefore cannot return a
0.2 result, and an archive search is limited to 0.2 with a "Búsqueda limitada a
v0.2.0" notice. This was verified from the published plugin source, not from a
local build.

## 6. Proposed target structure

Keep the folder-based archive exactly where it is. Do not merge, prune or
relocate pages, and do not "fix" 0.2 facts by copying current prose into them.
The target is the current layout plus five boundary fixes, none of which
rewrites archive content except the two wrong hrefs:

```text
src/content/docs/0.2/              # unchanged, 109 files, frozen
src/content/docs/<current>/        # unchanged, working copy
src/content/versions/0.2.json      # unchanged, 95 slugs + 13 links
src/content/docs/0.2/index.mdx     # only 2 href changes (F2)
src/components/Footer.astro        # version-aware badge (F1)
astro.config.mjs                   # editLink suppressed on /0.2/*
src/pages/[...slug].md.ts          # archived-version line for versioned ids (F3)
scripts/verify-archive.mjs         # hash + link manifest for 0.2/**
```

1. **Close the two human exits.** Change `0.2/index.mdx:52` to
   `/0.2/getting-started/` and line 54 to `/0.2/apps/`. This is the only edit
   to an archived page, and it repairs an isolation defect rather than a fact.
2. **Make the chrome version-aware.** The footer reads the route version and
   prints `v0.2.0` on `/0.2/*`; the "Edit page" link is suppressed there. Both
   are site-code changes and touch no archive file.
3. **Mark the Markdown twins.** In `src/pages/[...slug].md.ts`, prepend a line
   such as `> Archived version 0.2.0 — current documentation: /<slug>/` when
   `entry.id` matches the version regex. HTML already has the notice; this makes
   the agent surface honest.
4. **Make the freeze enforceable.** Add a SHA-256 manifest for
   `src/content/docs/0.2/**` and fail `npm run check` when a hash differs. The
   two unversioned splash links are evidence that the "never edit" rule is
   currently a comment; a manifest turns it into a test.
5. **Use one link scanner for both syntaxes.** The manifest check should reject
   any internal target in `0.2/**` that is not `/0.2/...`, scanning Markdown
   `](`, MDX `href=`, `LinkCard href=` and frontmatter `link:`. The sibling
   report's Markdown-only check would not have caught F2.

Do **not** add per-page "see the current page" links beyond the existing version
selector; that would create a second navigation model inside a frozen snapshot.
Do **not** delete `guias/mqtt.md`: it is a correct 0.2 record. If the owner
wants an explicit removal signal, add one line to the version notice rather than
editing 33 MQTT mentions.

## 7. Risks and open questions

- **No build was run.** `node_modules/` and `dist/` are absent; the rendered
  footer, the `::\:` admonitions and the actual Pagefind index were not observed.
  Search scoping and the version notice were verified from
  `starlight-versions@0.10.2` source and Pagefind's documented filter
  semantics, not from this site's output.
- **The archive's provenance is not settled.** `0.2.json` looks plugin-generated
  (`excluded: []`, prefixed sidebar links), but the splash hardcodes `/0.2/`
  links and two of them are unprefixed. That pattern fits a hand-maintained or
  hand-edited archive, not a pure `ensureNewVersion` copy. Git history was out
  of scope.
- **Freeze versus erratum.** F4–F8 are wrong for 0.4 but correct for 0.2. The
  version notice is the contract; if the owner allows one erratum pass, fix F7
  first (security model) and F6 second (SQL that cannot run), then re-freeze.
  Otherwise leave the text and strengthen the notice.
- **F1 and F9 are cross-front duplicates** of `v02-api-apps.md` F1/F3. They are
  repeated here because they affect every page in this front; the executive
  report should count them once.
- **External search engines can still index `/0.2/`.** No `noindex` is set, and
  that is consistent with publishing a version selector. The archive is
  discoverable by design; the mitigation is the notice and the URL, not
  invisibility.
- **Count reconciliation.** The sibling report says "108 pages / 18,458 lines";
  that excludes the splash `index.mdx` (162 lines). Including it gives 109
  files / 18,620 lines. Both figures are correct under their stated scope.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/index.mdx
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/generate.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/info-doctor-config.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/new.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/serve-y-run.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/tenant.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/campos-virtuales.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/controladores.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/doctypes-virtuales.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/doctypes.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/permisos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/configuracion/apps.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/configuracion/base-de-datos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/configuracion/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/configuracion/servicios.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/contribuir/documentacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/contribuir/estilo.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/contribuir/pruebas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/frontend/dashboards-y-widgets.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/frontend/formularios.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/frontend/ssr-hidratacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/getting-started/estructura-proyecto.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/getting-started/inicio-rapido.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/archivos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/dashboards.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/formularios.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/integraciones.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/mqtt.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/realtime.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/trabajos-y-scheduler.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/operaciones/backup-y-migraciones.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/operaciones/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/operaciones/observabilidad.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/operaciones/seguridad.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/fieldtypes.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/glosario.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/llms.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/versionado.md
