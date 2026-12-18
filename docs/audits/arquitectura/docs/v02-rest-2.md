# FerrisDocs/0.2 (cli, conceptos, configuracion, contribuir, frontend, getting-started, guias, operaciones, referencia) — architecture audit

## 1. Scope

This slice is 39 pages (6,486 lines) of the frozen 0.2 documentation archive — the
part of `docs-v02-b-2` not covered by the API/architecture/apps front:

| Directory | Pages | Lines | What it publishes |
|---|---:|---:|---|
| `0.2/cli/` | 6 | 826 | `new`-era CLI: global flags, `dev`, `build`/`deploy`, `migrate`, `role-permissions`, `shell`/`benchmark` |
| `0.2/conceptos/` | 6 | 1,071 | Field metadata, DocStatus, naming, workflows, actions/links/customize |
| `0.2/configuracion/` | 4 | 791 | `[auth]`, `[features]`, `[mqtt]`/`[secrets]`, `[server]` |
| `0.2/contribuir/` | 2 | 367 | Docker image, gates, branch/PR flow |
| `0.2/frontend/` | 5 | 743 | The Leptos SSR Desk: crates, routes, components, lists, theming |
| `0.2/getting-started/` | 3 | 484 | Install, first project, first DocType |
| `0.2/guias/` | 7 | 1,121 | Email, reports/print, lists, multi-tenant, themes, widgets |
| `0.2/operaciones/` | 2 | 421 | Deployment targets, production checklist |
| `0.2/referencia/` | 4 | 662 | Included DocTypes, errors, host features, environment variables |

The archive it belongs to is **109 content files (108 `.md` plus `index.mdx`),
18,458 lines**; the sibling report counts the 108 `.md` pages. The pages are not a
separate build: they live in the same `docs` collection and
`starlight-versions` serves them under `/0.2/`
(`FerrisDocs/astro.config.mjs:49-56`; version entry at line 55). Every page pins a
prefixed slug (`FerrisDocs/src/content/docs/0.2/cli/dev.md:5`, `slug: 0.2/cli/dev`),
the sidebar is the frozen `FerrisDocs/src/content/versions/0.2.json`, and the
archive is excluded from the LLM index (`FerrisDocs/src/pages/llms.txt.ts:30`).

**Verdict: a legitimate, route-isolated snapshot, not a second current manual.**
There are no duplicate routes (109/109 archive files carry the `0.2/` prefix),
the frozen sidebar is complete (95 slug entries, 0 missing), all 110 internal links
inside this front stay under `/0.2/` and resolve, current search is version-scoped,
and no current page links into the archive. The version boundary leaks in two
chrome channels — the global footer and the raw `.md` twin — and one edit link
still invites changes to the frozen tree. The 0.2 text itself is faithful to 0.2;
its stale claims are the expected content of an archive, and only one pair of
pages contradicts itself rather than merely being old.

Evidence base: all 39 files read in full; `node` scripts for slug/sidebar/link/title
and line-set-difference checks; `grep` for the stale markers; `curl` for the
external repository URL. No build, test suite or git command was run.

Severity policy for this docs front: P0 = the archive competes with the current
docs (duplicate route, shared sidebar, unscoped search); P1 = the version boundary
fails so archived text can be read as current; P2 = a reader already inside the
archive is sent to a wrong command, crate or fact; P3 = cosmetic drift or facts
that correctly identify the snapshot.

## 2. Published API surface

The slice publishes 39 routes of the form `/0.2/<section>/<page>/`. Frontmatter is
complete on all 39 (`title`, `description`, `slug`; 0 missing). The route surface
is a pure function of the frozen sidebar: `95` `slug` entries cover every
non-index page, `13` `link` entries cover the section indexes, and the splash
`index.mdx` is the version root.

The isolation seams are the real published contract:

| Seam | Mechanism | Verified result |
|---|---|---|
| URL prefix | every archived page has `slug: 0.2/…` | 109/109 files; 0 unprefixed routes; 0 collisions with the 124 current routes |
| Sidebar | `src/content/versions/0.2.json` | 95 slug entries, 13 links, 0 missing files, 0 orphan non-index pages |
| Outdated notice | `starlight-versions` `VersionNotice`/`VersionBanner` | every archived page gets the v0.2.0 notice; the splash gets the banner (plugin source, not built) |
| Search | `starlight-versions` Pagefind filter `version` | a current-page search triggers `{ version: ['current'] }`, so the 38/39 duplicate titles do not surface 0.2 hits |
| LLM index | `VERSIONED` filter at `FerrisDocs/src/pages/llms.txt.ts:30` and `llms-full.txt.ts:22` | 0.2 is absent from both indexes |
| Raw Markdown | `FerrisDocs/src/pages/[...slug].md.ts:23` | `/0.2/…md` is generated for every page; it carries no version marker (F2) |
| Internal links | 110 `](/…)` targets in this front | 110/110 start with `/0.2/` and resolve to an archived file; 0 current→archive links |

Who consumes it: the version selector (`v0.2.0`), the frozen 0.2 sidebar, the
version-scoped search modal, and external/LLM readers of `/0.2/<slug>.md`. The
current pages are the working copy; the archive is a release record.

## 3. Internal structure map

```text
0.2/
├── cli/                 6 files,  826 lines
│   ├── index.md          165  invocation, flags, exit codes, command table
│   ├── dev.md            112  --hot-reload app|front|both, cargo-leptos frontend
│   ├── build-y-deploy.md 144  build, docker/k8s/binary/serverless deploy
│   ├── migrate.md        129  per-DocType migrations, data blob, customizations
│   ├── role-permissions.md 134  DocPerm list/set/delete
│   └── shell-benchmark.md 142  REPL/passthrough and five benchmarks
├── conceptos/           6 files, 1,071 lines
│   ├── index.md           81  reading order
│   ├── campos-y-fieldtypes.md 187  46 fieldtypes, validation
│   ├── docstatus.md      199  states, transitions, blob representation
│   ├── naming.md         203  nine methods + Series, tab_series
│   ├── workflows.md      202  workflow data model and enforcement
│   └── actions-links-customize.md 199  actions, links, customize, scripts
├── configuracion/       4 files,  791 lines
├── contribuir/          2 files,  367 lines
├── frontend/            5 files,  743 lines (Leptos SSR Desk)
├── getting-started/     3 files,  484 lines
├── guias/               7 files, 1,121 lines
├── operaciones/         2 files,  421 lines
└── referencia/          4 files,  662 lines
```

Sizes: 81–221 lines, mean 166; only `operaciones/despliegue.md` (221) is one line
past the current 80–220 guidance, which does not apply to a frozen archive.

Markup: **20 escaped aside fences (`::\:`) in 5 CLI pages** (10 asides); the whole
archive has 42 in 10 files, while the current docs have 0. Of the other 34 pages,
32 use `:::` asides and 2 have none.

How far the text has drifted from its current twin (trimmed line-set difference;
a low number does not mean every claim is current):

| Page | Divergence | Page | Divergence |
|---|---:|---|---:|
| `frontend/desk.md` | 87% | `cli/build-y-deploy.md` | 39% |
| `frontend/componentes-ui.md` | 86% | `contribuir/index.md` | 40% |
| `frontend/listas.md` | 86% | `guias/listas-y-vistas.md` | 40% |
| `frontend/index.md` | 85% | `conceptos/index.md` | 41% |
| `cli/dev.md` | 80% | `guias/index.md` | 44% |
| `conceptos/actions-links-customize.md` | 80% | `guias/informes-e-impresion.md` | 44% |
| `frontend/theming.md` | 79% | `guias/temas-y-ui.md` | 48% |
| `guias/email.md` | 57% | `getting-started/index.md` | 54% |
| `configuracion/autenticacion.md` | 60% | `conceptos/naming.md` | 6% |

The low-divergence pages (`naming` 6%, `campos-y-fieldtypes` 7%, `workflows` 8%,
`errores` 8%, `servidor` 10%, `widgets` 10%) are still substantially true today;
the high-divergence cluster is the removed Leptos/SSR frontend and the CLI modes
built around it.

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P1 | duplication / docs-drift | `FerrisDocs/src/components/Footer.astro:25` | Global footer prints the current v0.4.5 badge on every 0.2 page | Make the badge route-version-aware or hide it on `/0.2/*` |
| F2 | P1 | docs-drift | `FerrisDocs/src/pages/[...slug].md.ts:35` | The raw `.md` twin has no version marker; 38/39 titles equal a current page | Prepend an "archived from v0.2.0" line to versioned `.md` responses |
| F3 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/frontend/index.md:8` | Whole frontend section describes the removed Leptos SSR Desk | Frozen; only a re-freeze could replace it |
| F4 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/cli/dev.md:22` | Documents the removed `--hot-reload` flag and cargo-leptos `front`/`both` modes | Frozen; current page is the only usable reference |
| F5 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/cli/migrate.md:47` | Describes a JSON `data` column and shows `SELECT data` | Frozen; current storage is columnar |
| F6 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/configuracion/features.md:42` | 11 pages / 101 MQTT mentions describe a subsystem absent from 0.4 | Frozen; no `mqtt` feature or WIT interface exists |
| F7 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/contribuir/index.md:85` | Tells contributors to branch from/PR to `master`, and clones a 404 URL | Frozen; current flow is `develop` |
| F8 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/conceptos/actions-links-customize.md:176` | Says `Client Script`/`Server Script` are never executed; 0.4 executes both | Frozen; current page owns the real model |
| F9 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/cli/dev.md:48` | 20 escaped aside fences in 5 CLI pages break every caution/tip box | Regenerate `::\:` → `:::` if the archive is ever rebuilt |
| F10 | P2 | process / docs-drift | `FerrisDocs/astro.config.mjs:46` | Every archived page offers "Edit page" on the frozen file | Suppress `editUrl` on `/0.2/*` |
| F11 | P2 | duplication | `FerrisDocs/src/content/docs/0.2/referencia/host-features.md:89` | Contradicts `configuracion/features.md:132` on where `host_features` lives | One erratum, or an ERRATA note; current code says `ferris-server` |
| F12 | P3 | docs-drift | `FerrisDocs/src/content/docs/0.2/guias/index.md:11` | 1.98.1 / 22 crates / WIT 0.2.0 / wasip2 are stale but self-identify the snapshot | None while frozen |

### P0

None. Route prefix, frozen sidebar, version selector, banner, version-scoped
search and the LLM exclusion all hold; the archive does not compete with the
current docs for a URL, a sidebar slot or a search hit.

### P1

- **F1 [P1] The global footer stamps the current version onto every archived page**
  — `FerrisDocs/src/components/Footer.astro:25`
  Quote: `<span class="ferris-footer__badge">v{version} · pre-1.0</span>`
  Why: `version` is `__FERRIS_VERSION__` (`Footer.astro:6`), injected from
  `FerrisDocs/project.json:2` (`"version": "0.4.5"`), and the component is the
  site-wide Starlight footer (`FerrisDocs/astro.config.mjs:58-60`).
  `starlight-versions` overrides `Banner`, `PageTitle`, `Search` and
  `ThemeSelect`, not `Footer`, so a `/0.2/cli/dev/` page shows the v0.2.0
  selector, the "outdated" notice **and** a footer reading v0.4.5. That is two
  owners for the page's version claim, and the wrong one is in the most visible
  chrome on all 39 pages. This is also filed as F1 in `v02-api-apps.md`; it is
  repeated here because it changes this front's verdict from "fully isolated" to
  "isolated except the chrome".
  Fix: read the route version in the footer and print `v0.2.0` on `/0.2/*`, or
  omit the badge there. No archive content changes.

- **F2 [P1] The raw Markdown twin drops the version boundary**
  — `FerrisDocs/src/pages/[...slug].md.ts:35`
  Quote: `(entry.body ?? '').trim(),`
  Why: the route is generated for every entry, including `0.2/…`
  (`[...slug].md.ts:23`), and the response is only a title, a description and the
  body (lines 30–37). The HTML page gets the plugin notice; the `.md` twin does
  not. This front has 38/39 titles byte-identical to a current page (104/108
  archive `.md` pages), so a consumer that saves or quotes `/0.2/frontend/desk.md` gets
  `# El Desk` with no indication that it is v0.2. The code comment calls this the
  release-specific access path, which is exactly the case where the marker is
  required. The LLM indexes exclude 0.2, but the per-page twin is still served.
  Fix: for `VERSIONED` entries, prepend `> Archived: v0.2.0 — current docs:
  /<unprefixed-slug>/` (or return 404/redirect for versioned `.md`). No archive
  content changes.

### P2

- **F3 [P2] The frontend section documents a Desk that no longer exists**
  — `FerrisDocs/src/content/docs/0.2/frontend/index.md:8`
  Quote: `El Desk es una aplicación Leptos 0.8 que se renderiza en el servidor y se hidrata`
  Why: the 5 pages (743 lines) describe three crates
  (`ferris-web → ferris-web-ui → ferris-web-shared`, line 14), SSR/hydration,
  `cargo-leptos`, `tailwind.css` and `desk.css`. The current Desk is a SolidJS 2
  SPA over `ferris-desk-core`, with no SSR
  (`FerrisDocs/src/content/docs/frontend/index.md:5-8`); `ferris-web` does not
  exist in either workspace (the Desk crates are `ferris-desk-core`,
  `ferris-desk-ports`, `ferris-desk-wasm`, `ferris-desk-web`).
  Counts in this front: 4 pages / 8 `Leptos`, 7 pages / 52 `ferris-web`, and
  79–87% of the frontend lines differ from their current twins. A reader who
  follows the archive looks for a crate and a build mode that are gone.
  Fix: none while frozen; the version notice is the only mitigation. A future
  re-freeze must replace these five pages.

- **F4 [P2] `ferris dev` documents a removed flag and removed modes**
  — `FerrisDocs/src/content/docs/0.2/cli/dev.md:22`
  Quote: ``| `--hot-reload <MODE>` | `app` | `app`, `front` (alias `frontend`) o `both`. |``
  Why: the current `ferris dev` usage is
  `ferris dev [--app NAME] [--site NAME] [--host HOST] [--port PORT] [--open]`
  (`FerrisDocs/src/content/docs/cli/dev.md:14-16`); there is no `--hot-reload`,
  no cargo-leptos, no `front`/`both`. The archived page then spends lines 54–92
  describing the Leptos rebuild pipeline (`dev.md:56`, "Recompila el Desk
  (`ferris-web`) además de la app. Lo hace cargo-leptos: watcher"). A reader who
  copies the command gets a clap argument error before anything starts. 80% of
  the page differs from the current twin.
  Fix: none while frozen.

- **F5 [P2] The storage model still describes a JSON `data` column**
  — `FerrisDocs/src/content/docs/0.2/cli/migrate.md:47`
  Quote: ``El documento completo vive en `data`; las otras columnas se duplican porque``
  Why: `migrate.md:46` declares `data` (`TEXT NOT NULL`) and `docstatus.md:150`
  documents the "Blob `data`" representation, with the runnable example
  `SELECT data FROM tabInvoice WHERE name = 'INV-0001';`
  (`docstatus.md:157`). Current storage is columnar: a `tab<DocType>` table has
  **no JSON `data` column** (`FerrisFramework/AGENTS.md:173`). The archived SQL
  fails, and the page's explanation of indexes and migrations is built on the
  wrong shape. This is the most operationally misleading P2 even though the page
  is only 27% divergent.
  Fix: none while frozen; the current `cli/migrate.md:37` says "No hay blob que
  rellenar".

- **F6 [P2] Eleven pages describe MQTT, which is not in the 0.4 contract**
  — `FerrisDocs/src/content/docs/0.2/configuracion/features.md:42`
  Quote: ``| `mqtt` | Cliente MQTT nativo y rol `mqtt`. |``
  Why: this front has **11 pages / 101 MQTT mentions**, including
  `configuracion/mqtt-y-secretos.md` (24), `referencia/host-features.md` (23) and
  `configuracion/features.md` (18). There is no `mqtt` entry in any Framework or
  Core manifest (`grep -rn "mqtt" --include='Cargo.toml' FerrisFramework FerrisCore`
  → no matches), no `mqtt` WIT interface, no current docs page, and the scaffold
  test asserts `"MQTT is not part of the contract"`
  (`FerrisFramework/ferris-cli/src/commands/new/tests.rs:173`). A reader who adds
  `[mqtt]` or builds `--features mqtt` is following a subsystem that no longer
  exists; the failure is loud, but the time is lost.
  Fix: none while frozen. The archive is the only place `configuracion/mqtt-y-secretos.md`
  still exists; the current secrets page is `configuracion/secretos.md`.

- **F7 [P2] The contributor guide targets `master` and a repository URL that 404s**
  — `FerrisDocs/src/content/docs/0.2/contribuir/index.md:85`,
  `FerrisDocs/src/content/docs/0.2/getting-started/instalacion.md:51`
  Quote: ``1. **Parte de `master`** y crea una rama descriptiva.``
  Quote: `git clone https://github.com/Stdg001/ferris.git`
  Why: the current flow is "Parte de `develop`" and "Abre el PR contra
  `develop`" (`FerrisDocs/src/content/docs/contribuir/index.md:82,103`), matching
  the branch table in `FerrisDocs/AGENTS.md:188-190`; the archived lines 85 and
  105 send a new contributor to the protected production branch. The clone URL is
  also dead: `curl -L` returns **404** for `https://github.com/Stdg001/ferris`,
  while `https://github.com/OpenFerris/FerrisFramework` returns 200 and is what
  the current install page uses (`getting-started/instalacion.md:54-55`);
  `0.2/contribuir/index.md:110-111` repeats the same dead URL. This is the
  highest-impact P2: the very first command in the archive's install path fails.
  Fix: none while frozen; readers must use the current install/contribute pages.

- **F8 [P2] The extension model is stated backwards: scripts are said never to run**
  — `FerrisDocs/src/content/docs/0.2/conceptos/actions-links-customize.md:176`
  Quote: `cualquier documento. **No los ejecuta**: no hay intérprete de JavaScript ni de`
  Why: the page concludes that `Client Script` and `Server Script` are stored but
  never consumed (lines 172–178). In 0.4 `Client Script` is loaded as a blob
  module from `GET /api/scripts/client/{doctype}` and `Server Script` runs as
  sandboxed Rhai (`FerrisFramework/AGENTS.md:440`;
  `FerrisDocs/src/content/docs/conceptos/actions-links-customize.md:230-232`).
  A reader who wants to extend a DocType is told the mechanism does not exist,
  which is the opposite of the current design; the page is 80% divergent.
  Fix: none while frozen.

- **F9 [P2] Ten asides in the CLI pages are escaped and will not render**
  — `FerrisDocs/src/content/docs/0.2/cli/dev.md:48`
  Why: the source has `::\:caution Operador sembrado` and a matching `::\:`
  closer; Starlight's directive syntax is `:::caution`, so the block is plain
  text. The front has **20 escaped fences in 5 files** (`dev`, `build-y-deploy`,
  `migrate`, `role-permissions`, `shell-benchmark`), i.e. 10 asides; the archive
  has 42 in 10 files and the current docs 0. The content survives, but the
  warning framing is lost — including the caution about the seeded
  `admin@local` / `ferrisAdmin123` operator (`dev.md:49-51`).
  Fix: if the archive is ever regenerated, replace `::\:` with `:::`; do not
  hand-edit the frozen files.

- **F10 [P2] The archive is offered for editing although it is frozen**
  — `FerrisDocs/astro.config.mjs:46`
  Why: the site-wide `editLink` points at
  `${repo}/edit/master/src/content/docs/`, and no 0.2 page sets `editUrl: false`,
  so every archived page renders "Edit page" targeting the frozen file. The
  contract says "**Edit the current copy, never the archive.**"
  (`FerrisDocs/AGENTS.md:157`). The sibling report files the same defect as F3;
  it is repeated here because the link is the mechanism by which a future
  0.4 fact can be backported into these 39 pages.
  Fix: suppress the edit link on `/0.2/*` (route middleware or `editUrl: false`).

- **F11 [P2] Two pages disagree on where `host_features` lives**
  — `FerrisDocs/src/content/docs/0.2/referencia/host-features.md:89`
  Quote: ``La fuente única es `ferris_core::host_features`:``
  Why: the same snapshot's configuration page says
  `La fuente de verdad de "qué se compiló" es `ferris_server::host_features``
  (`0.2/configuracion/features.md:132`). One fact, two owners, inside a frozen
  record. The current contract puts it in `ferris-server`
  (`FerrisFramework/AGENTS.md:237`), so the reference page is the likely erratum,
  but the 0.2 source is not available to prove which line was right at release.
  Fix: one owner-approved erratum plus a re-freeze, or an explicit ERRATA note;
  do not silently edit one page.

### P3

- **F12 [P3] The self-identifying 0.2 facts are stale but correctly scoped.**
  `0.2/guias/index.md:11` pins `1.98.1` and `ferris:framework@0.2.0`;
  `0.2/getting-started/instalacion.md:36` pins the same toolchain;
  `0.2/getting-started/index.md:21` names `wasm32-wasip2`;
  `0.2/guias/index.md:10` says 22 crates. The current project is 0.4.5, 25
  crates, Rust 1.100.0, WIT 0.4.5 and a `wasip3` default
  (`FerrisDocs/project.json:2-5`). These are not defects of the snapshot: they
  are the reason the snapshot exists. The version selector and notice make the
  difference visible; no action is warranted while the archive is frozen.

**Verified correct and not to be disturbed**

- 109/109 archived files carry a `0.2/` route prefix; 0 route collisions.
- 95/95 sidebar slug entries resolve; 0 orphan non-index pages.
- 110/110 internal links in this front stay under `/0.2/` and resolve.
- 0 current pages link to `/0.2/` (grep across `src/content/docs`, excluding the
  archive).
- Pagefind is version-scoped and the LLM indexes exclude `0.2`; duplicate titles
  do not produce stale current-site search hits.
- All 39 pages have `title` and `description`; no 0.4 fact (`25 crates`,
  `wasip3`, `SolidJS`, `appd`, `cms`) was backported into this front's text.

## 5. Duplication and overlapping ownership

The archive is a deliberate shadow copy, and the duplication is bounded:

| Dimension | Result |
|---|---|
| Routes | 0 collisions: the 109 archive routes are `/0.2/…`, the 124 current routes are unprefixed |
| Sidebar | Separate frozen `0.2.json`; the current sidebar is not reused |
| Search | One Pagefind index, filtered by `version`; a current-page search excludes 0.2 |
| LLM index | `VERSIONED` filter; 0.2 excluded from `llms.txt` and `llms-full.txt` |
| Titles | 38/39 front pages and 104/108 archive `.md` pages have a current title twin |
| Cross-links | 0 current→0.2; 1 archive→current outside this front (`0.2/contribuir/documentacion.md:135`, `/configuracion/servidor/`) |

The concrete pairs where two pages own the same subject and disagree:

- `0.2/frontend/index.md:8-16` and `frontend/index.md:5-25` both own "the Desk".
  The archive says Leptos SSR; the current page says Solid SPA with no SSR. 85%
  divergence.
- `0.2/cli/dev.md:22` and `cli/dev.md:14-16` both own the `ferris dev` flag table;
  the archive includes `--hot-reload`, the current page does not.
- `0.2/configuracion/features.md:42` and `configuracion/features.md:29-43` both
  own the Cargo feature matrix; the archive adds `mqtt`, the current page adds
  `cms` and no `mqtt`.
- `0.2/conceptos/actions-links-customize.md:172-178` and
  `conceptos/actions-links-customize.md:230-232` both own script execution; the
  archive says "never", the current page says Client Script + Rhai.
- `0.2/configuracion/mqtt-y-secretos.md` and `configuracion/secretos.md`
  partially overlap: the secrets half is still current, the MQTT half has no
  current owner (it was removed, not moved).

No page in this front is a second source of truth for a *current* fact: every
divergent pair is separated by the route prefix and the version notice. The only
place where the two versions meet without a marker is the raw `.md` twin (F2).

## 6. Proposed target structure

Keep the folder exactly where it is. The target is the current layout plus four
boundary fixes; no archived page is rewritten:

```text
src/content/docs/0.2/           # unchanged, 109 files, frozen
src/content/versions/0.2.json   # unchanged, frozen sidebar
src/pages/[...slug].md.ts       # + "Archived: v0.2.0" header for VERSIONED
src/components/Footer.astro     # version-aware badge
astro.config.mjs                # editLink suppressed on /0.2/*
scripts/verify-archive.mjs      # new: hash manifest for 0.2/** (shared with sibling)
```

1. **Version every surface.** The HTML notice already exists; add the same marker
   to the `.md` twin and make the footer print the route's version. This closes
   F1 and F2 without touching the snapshot.
2. **Make the freeze enforceable.** A SHA-256 manifest for `0.2/**`, checked by
   `npm run check`, turns "never edit the archive" into a gate. F11 shows the
   snapshot can contradict itself; a manifest plus one recorded erratum pass is
   the only way to keep it citable.
3. **One erratum, then re-freeze.** F11 is the only internal contradiction in
   this front (the sibling's `WIT 16` is the other known one). Fix it once with
   owner approval, record the change in the manifest, and leave the stale 0.2
   facts alone.
4. **No third copy.** Do not link each archived page to its current twin beyond
   the existing version selector; that would add a second navigation model inside
   a frozen snapshot.

## 7. Risks and open questions

- **No build was allowed.** The footer/notice rendering, the Pagefind version
  filter and the `.md` response were verified from source, not from a built
  `dist/`: `node_modules` is absent, and the plugin behavior was read from
  `starlight-versions@0.10.2` upstream. A build could reveal a different
  Pagefind filter key, though the component source is explicit.
- **No git history.** The origin of the `::\:` escaping in the 10 archive files
  is unknown; it may have arrived with the archive copy. The sibling report found
  one backported 0.4 fact in `arquitectura/`; this front has none in its text,
  but the footer is a 0.4 fact in the chrome.
- **The 404 check is live, not historical.** `https://github.com/Stdg001/ferris`
  returned 404 and `https://github.com/OpenFerris/FerrisFramework` returned 200
  on 2026-12-10. The URL could have been valid at 0.2 release time.
- **Current version source.** `FerrisDocs/project.json` says 0.4.5, while
  `FerrisFramework/AGENTS.md` still says 0.4.0. This report uses `project.json`
  for "current"; the mismatch is outside this front.
- **Only 39 of 109 archive files were audited here.** The archive-wide counts
  (42 escaped fences in 10 files, 20 of them in this front) include the sibling
  front; the cross-version link at `0.2/contribuir/documentacion.md:135` belongs
  to the other front and is reported here only as an isolation observation.
- **Anchors were not checked.** The 110 internal links resolve to files; their
  `#fragments` were not verified against heading ids.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/build-y-deploy.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/dev.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/migrate.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/role-permissions.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/cli/shell-benchmark.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/actions-links-customize.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/campos-y-fieldtypes.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/docstatus.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/naming.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/conceptos/workflows.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/configuracion/autenticacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/configuracion/features.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/configuracion/mqtt-y-secretos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/configuracion/servidor.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/contribuir/entorno.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/contribuir/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/frontend/componentes-ui.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/frontend/desk.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/frontend/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/frontend/listas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/frontend/theming.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/getting-started/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/getting-started/instalacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/getting-started/primer-doctype.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/email.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/informes-e-impresion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/listas-y-vistas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/multi-tenant.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/temas-y-ui.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/guias/widgets.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/operaciones/despliegue.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/operaciones/produccion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/doctypes-incluidos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/errores.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/host-features.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/referencia/variables-entorno.md
