# FerrisDocs/docs-cur-a — architecture audit

## 1. Scope

The front covers the *current* (non-archived) explanatory documentation of the
framework: `api/`, `arquitectura/`, `conceptos/`, `referencia/` and the landing
page. **38 files, 6,998 lines** — 27% of the site's 124 current pages and 25,800
lines. The frozen `0.2/` archive (108 pages, 18,458 lines) is out of scope but is
counted in §4 because it constrains the language migration.

| Section | Files | Lines | What it owns |
|---|---:|---:|---|
| `api/` | 8 | 1,571 | The HTTP contract: auth, CRUD, metadata, methods, errors, OpenAPI |
| `arquitectura/` | 7 | 1,296 | Workspace topology, crate graph, lifecycle, request path, native modules, ADRs |
| `conceptos/` | 11 | 2,364 | Vocabulary and rules: DocType, fieldtype, naming, docstatus, hooks, workflow, authz, virtuals, actions |
| `referencia/` | 11 | 1,618 | Catalogues: DocTypes, fieldtypes, errors, features, env vars, rules, parity, versioning, glossary, LLM output |
| `index.mdx` | 1 | 149 | Landing page and portal routing |

Wiring: Astro 7 + Starlight, explicit sidebar in `astro.config.mjs`, facts injected
from `project.json`, `llms.txt` / `llms-full.txt` / `<slug>.md` generated from the
same collection. There is no Rust dependency: every claim about the two Rust
workspaces is hand-written and checked only by a human gate
(`FerrisDocs/AGENTS.md:162-179`). The audit target (`README.md` §1) treats a crate
as a world with one owner; this front is the only place where that world map is
published for humans and agents.

## 2. Published API surface

For documentation the "API" is the URL slug, its anchors, and the facts it
asserts. All 38 pages are in the sidebar, so none is unreachable; cross-content
inbound links (current pages only) are the real coupling:

| Page | Inbound | Page | Inbound |
|---|---:|---|---:|
| `conceptos/` | 18 | `arquitectura/` | 9 |
| `referencia/` | 17 | `arquitectura/ciclo-de-vida/` | 5 |
| `api/` | 12 | `api/autenticacion/`, `conceptos/*` (4 pages) | 4 |
| `conceptos/actions-links-customize/` | 9 | `referencia/versionado/` | 8 |
| `api/metodos-rpc-graphql/` | 0 | `api/doctype-builder/` | 0 |
| `api/openapi/` | 0 | `referencia/llms/` | 0 |

Consumers found by grep: the other documentation pages, the four generated LLM outputs,
and `FerrisFramework/AGENTS.md` / `FerrisDocs/AGENTS.md`, which restate the same
facts independently (§5). The facts that behave as a published contract are: the
crate inventory and count (F1), the release version (F3), the feature matrix, the
`Module` trait signature, the 20 hook points, the error→HTTP map (F4) and the
base-method catalogue (F5).

Verified **true** against code (do not disturb): `Module` signature
(`FerrisCore/ferris-api/src/module.rs:140-206` vs `arquitectura/modulos-nativos.md:35-51`),
20 `HookPoint` variants (`FerrisCore/ferris-core/src/hooks/point.rs:73-108`),
eight system columns (`FerrisCore/ferris-schema/src/migration/schema.rs:32-43`),
`document_table` name derivation (`schema.rs:14-24`), FNV-1a name-only migration
version (`schema.rs:61-84`), default feature set
(`ferris-server/Cargo.toml:25-39`), `x-ferris-methods` and the
`operationName`/`operation_name` caveat (`ferris-api/src/openapi.rs:395-402`),
and the `DocumentError`/`SchemaError` messages quoted in `api/index.md:129`.

## 3. Internal structure map

```text
api/            route-grouped; the owner is ferris-api plus whoever mounts the route
  index           1,140  route index, 22 route groups, CSRF and error envelope
  autenticacion    327  ferris-auth surface (sessions, MFA, OAuth, API keys)
  recursos         264  ferris-document CRUD + lifecycle + singles
  errores-y-permisos 178  error map + ferris-authz policy model
  metadatos        230  ferris-schema contract + ferris-website singles + ferris-core themes
  metodos-rpc-graphql 206  ferris-api method registry, JSON-RPC, batch, GraphQL
  doctype-builder   87  ferris-schema runtime DDL
  openapi          139  ferris-api spec shape
arquitectura/   crate-and-concept grouped
  crates           175  workspace topology (the crate map)          <- F1, F2
  index            167  system map + principles + version table    <- F3, F13
  ciclo-de-vida    221  ferris-core + ferris-document + ferris-wasm  <- F8
  modelo-de-datos  189  ferris-schema + ferris-db
  peticion-http    190  ferris-server + ferris-api + ferris-document + ferris-db
  modulos-nativos  227  ferris-api Module + ferris-server composition
  decisiones       127  ADR summaries (14)
conceptos/      concept-grouped, mostly Core
  doctypes 199 · campos-y-fieldtypes 196 · naming 201 · docstatus 194
  controladores 270 · workflows 200 · permisos 221 · campos-virtuales 347
  doctypes-virtuales 221 · actions-links-customize 235 · index 80
referencia/     catalogue-grouped, cross-crate by construction
  fieldtypes 118 · errores 172 · host-features 168 · doctypes-incluidos 173
  variables-entorno 221 · versionado 116 · glosario 224 · paridad-frappe 157
  reglas 120 · index 86 · llms 63
```

Owner alignment: `conceptos/` and `arquitectura/` are concept-oriented and mostly
land on the correct crate, except the three cases in F8/F9/F13. `api/` is
route-oriented, which is legitimate for an HTTP surface but means one page
routinely asserts behaviour of five crates (`api/metadatos.md:165-173` mixes
`ferris-website` singles, `ferris-core` themes, `ferris-api` search,
`ferris-schema` customization and `ferris-wasm` widgets). `referencia/` is a
catalogue of everything and owns no crate. The crate *map itself* is the weakest
artefact: it is hand-maintained, stale, and not the same map the repository
contract publishes (F1, F2).

## 4. Findings

- **F1 [P0] The crate map omits `ferris-appd` and undercounts the workspace** —
  `FerrisDocs/src/content/docs/arquitectura/crates.md:12`
  Quote: ``| **FerrisFramework** | 16 | Fachada pública: Desk puro, CMS, verticales, host wasm, servidor y CLI. Depende de FerrisCore por `path`. |``
  The real members are 9 Core + 17 Framework = 26
  (`FerrisCore/Cargo.toml:3-13`, `FerrisFramework/Cargo.toml:3-28`); `ferris-appd`
  is a workspace member, a binary, and a dependency of `ferris-server` under
  `wasm` (`ferris-server/Cargo.toml:98`). No page in this front mentions it
  (`grep -rn appd api arquitectura conceptos referencia` → empty). The same
  wrong count is repeated at `crates.md:2`, `crates.md:14`,
  `arquitectura/index.md:20,135,154`, `referencia/index.md:27`,
  `FerrisDocs/project.json:3`, and it reaches the rendered sidebar
  (`astro.config.mjs:112` interpolates it).
  Why: this is the only published map of the crate graph. A crate that owns the
  process-per-app runtime has no owner page, and the documented dependency graph
  hides a real edge, so a contributor cannot tell where app isolation lives.
  Fix: generate the inventory from the two `Cargo.toml` files (or a checked
  fixture) and derive the count from it; add the `ferris-appd` row and the
  `server --wasm--> appd` edge.

- **F2 [P1] The crate-responsibility contract has two hand-maintained owners that already disagree** —
  `FerrisDocs/src/content/docs/arquitectura/crates.md:12`
  Quote: ``| **FerrisFramework** | 16 | Fachada pública: Desk puro, CMS, verticales, host wasm, servidor y CLI. Depende de FerrisCore por `path`. |``
  Second owner: `FerrisFramework/AGENTS.md:126`
  Quote: `FerrisFramework is the product layer. It contains 17 crates and **depends on`
  The docs table (`crates.md:21-47`) and the AGENTS table
  (`FerrisFramework/AGENTS.md:131-150`) state the same 25 responsibilities in two
  languages; one says 16, the other 17, and both are stale against 26. A reader
  following one gets a different graph than a reader following the other.
  Why: the audit target makes the contract in `AGENTS.md` load-bearing, but the
  public docs restate it instead of pointing at it, so the two drift silently.
  Fix: one machine-generated inventory; every other surface (docs page, AGENTS
  table, sidebar label) renders or links to it.

- **F3 [P1] The release version is hardcoded nine times and is two patches behind** —
  `FerrisDocs/src/content/docs/referencia/versionado.md:13`
  Quote: `version = "0.4.0"`
  `project.json` and both workspaces are `0.4.5`
  (`FerrisDocs/project.json:2`, `FerrisFramework/Cargo.toml:44`,
  `FerrisCore/Cargo.toml:30`); `project.json:5` says
  `ferris:framework@0.4.5`. The stale literal also appears at
  `api/index.md:32`, `api/openapi.md:20`, `arquitectura/index.md:18,21`,
  `arquitectura/crates.md:7`, `referencia/glosario.md:113`,
  `referencia/versionado.md:18,33,36,63`, and — the contract itself — at
  `FerrisDocs/AGENTS.md:263`, which simultaneously forbids hardcoding. The site
  shell injects the real number (`astro.config.mjs:19-24`), so the same page can
  show `v0.4.5 (dev)` in the header and `0.4.0` in the body.
  Why: version and WIT identity are a public contract; a consumer that pins what
  the page says instantiates the wrong interface. The rule already exists and the
  checker that would enforce it does not.
  Fix: add a build-time guard that fails when a version-shaped literal appears in
  `src/content/docs`, and replace the literals with prose that defers to the
  injected value.

- **F4 [P1] The error→HTTP table contradicts `error_response` on 422, 502 and 504** —
  `FerrisDocs/src/content/docs/api/errores-y-permisos.md:30`
  Quote: ``| `ValidationError`, `AuthzError::InvalidPolicy` | `400` |``
  Code: `FerrisCore/ferris-api/src/router/error.rs:23-24` maps
  `ValidationError::LinkNotFound` to `UNPROCESSABLE_ENTITY` *before* the generic
  `Validation(_)` arm, and `error.rs:59-63` maps
  `VirtualDoctypeProviderFailed` to `BAD_GATEWAY` and
  `VirtualDoctypeProviderTimeout` to `GATEWAY_TIMEOUT`. The page's table omits
  all three (and the `VersionConflict`/`IdempotencyConflict` → 409 arms). The
  same incomplete table is repeated at `arquitectura/peticion-http.md:135-145`.
  Why: this page is linked as "la tabla completa de mapeos" (`api/index.md:138`)
  and is the one place a client author is told to trust. A client that retries a
  400 instead of a 422, or treats a 502 as a 500, is following the docs.
  Fix: generate the table from the match arms, or reduce the page to the shape
  and link to the single source; fix both copies.

- **F5 [P1] The base-method catalogue is false: it says one method, eighteen are registered** —
  `FerrisDocs/src/content/docs/api/metodos-rpc-graphql.md:33`
  Quote: ``- **Bases del framework:** hoy solo `files.list` (montada cuando la feature``
  `FerrisFramework/ferris-server/src/router/base_methods/mod.rs:39-70` registers
  `search.query`, `workspace.list`, `workspace.get`, `data.export`,
  `data.import`, `data.versions`, `data.restore`, `data.activity`, `tour.list`,
  `collab.comment`, `collab.comments`, `collab.share`, `collab.assign`,
  `collab.attachments`, `email.send`, `report.list` and `report.run`, in addition
  to `files.list` (`ferris-files/src/http.rs:50`). The page then tells the reader
  that `x-ferris-methods` is the only way to discover what exists, which is true,
  but its own list is wrong.
  Why: the method chain is an extension contract (`method.overrides` +
  `data.call`); an app that wants to override `data.export` is told there is
  nothing underneath. This is the same class of error as F4: a negative claim
  about the binary.
  Fix: derive the list from the registry (one checked fixture) and state that the
  runtime list is authoritative.

- **F6 [P1] Two pages give opposite answers on whether the engine enforces `mandatory_depends_on`** —
  `FerrisDocs/src/content/docs/conceptos/campos-y-fieldtypes.md:40`
  Quote: `las evalúa el Desk.`
  `FerrisDocs/src/content/docs/referencia/reglas.md:94` says
  ``| Motor de documentos | `mandatory_depends_on`, `read_only_depends_on` al escribir |``
  and the code enforces both
  (`FerrisCore/ferris-document/src/validation/mod.rs:146` `Enforce
  mandatory_depends_on`, `:185` for `read_only_depends_on`);
  `referencia/paridad-frappe.md:41` (A4) agrees with the code.
  Why: a field author who reads `campos-y-fieldtypes` concludes that only `reqd`
  is a server rule, and puts a write invariant in presentation metadata. The
  fieldtype page is the one linked from the landing page and from `doctypes.md`.
  Fix: correct the caution to `depends_on` only, and make `reglas.md` the single
  owner of which rule is evaluated where.

- **F7 [P1] The corpus is Spanish by contract while the repository default is English** —
  `FerrisDocs/AGENTS.md:126`
  Quote: `- **Spanish** prose and headings. Identifiers, commands, endpoint names and`
  The site also declares Spanish at the framework level:
  `FerrisDocs/astro.config.mjs:42` Quote: `        root: { label: 'Español', lang: 'es' },`
  Scale: **124 current pages / 25,800 lines / ~165k words**, of which this front
  is 38 pages and 6,998 lines; identifiers, code blocks and comments are already
  English. Structural blockers, in order of cost:
  1. **Slugs and filenames are Spanish** (`arquitectura/modelo-de-datos`,
     `conceptos/campos-y-fieldtypes`, `referencia/doctypes-incluidos`). English
     prose with Spanish URLs is a half-migration; renaming breaks every absolute
     link (`](/…/)`, 38 pages of them), the sidebar (`astro.config.mjs:96-230`),
     the `editLink` base, and any external bookmark.
  2. **Locale is declared, not configured for translation**: `defaultLocale:
     'root'` with only an `es` entry means Starlight emits `lang="es"`; there is
     no `en` locale, no per-locale content tree and no fallback routing.
  3. **The frozen archive** (108 pages, 18,458 lines under `src/content/docs/0.2/`)
     must stay Spanish by policy (`FerrisDocs/AGENTS.md:152-158`), so the version
     selector would switch language, not just version.
  4. **Generated agent surfaces**: `/llms.txt`, `/llms-full.txt` and `/<slug>.md`
     emit whatever the collection holds, so the language change also changes the
     agent-facing corpus and its links.
  5. **Governance**: the Spanish rule is a written contract; the English-default
     rule lives only in the owner's head/this audit. Until `FerrisDocs/AGENTS.md`
     changes, a contributor who translates is violating the contract.
  Fix (architecture, not page-by-page): decide the locale model first (English at
  `root`, Spanish as an `es` locale or frozen), then rename slugs with redirects,
  then translate in section order. The mechanical pass is 25.8k lines; the
  blocker is the slug/locale decision, not the prose.

- **F8 [P2] `ciclo-de-vida` owns three crates' behaviour and is copied four times** —
  `arquitectura/ciclo-de-vida.md:193` (the `ferris-wasm` forwarding half),
  duplicated at `conceptos/controladores.md:257-270`, and the
  `set_docstatus` order is restated at `conceptos/docstatus.md:64-75`,
  `conceptos/workflows.md:109-125` and `referencia/paridad-frappe.md:59`.
  The page also embeds the `ferris-core` enum, the `ferris-document` pipeline
  and the `ferris-wasm` translation table under one owner.

- **F9 [P2] One API page asserts five crates with no attribution** —
  `api/metadatos.md:165-173` (`/api/site-settings` reads three `ferris-website`
  Singles, `/api/themes` is `ferris-core`, `/api/search` is `ferris-api`,
  customization is `ferris-schema`) and `:221-230` (`ferris-wasm` widget assets).
  Legitimate for a route index, but nothing tells the reader which crate to open.

- **F10 [P2] `doctypes-incluidos` is a cross-crate catalogue with no owner column** —
  `referencia/doctypes-incluidos.md:99` already carries a code-level retirement
  note (`Role Profile`/`Module Profile`) inside a DocType table. The page spans
  Core (`User`, `Role`), `ferris-server` (`RQ Job`), `ferris-email`, `ferris-print`,
  `ferris-files`, `ferris-integrations`, `ferris-website` and `ferris-schema`.
  It is the most drift-prone page in the front: a row cannot be validated without
  knowing which crate declares it.

- **F11 [P2] `paridad-frappe` is a second restatement of ~20 pages and has already drifted** —
  `referencia/paridad-frappe.md:11-16` frames 71 rows; A4 (`:41`), A6 (`:43`),
  A9/A10 (`:46-47`), B2 (`:59`), C2/C3 (`:71-72`), D14 (`:100`) and F1/F4
  (`:130-133`) each re-assert a fact owned by another page. F6 proves the drift:
  the matrix is right where `campos-y-fieldtypes.md` is wrong. It is also the only
  page that publishes a product audit (A1–F4 IDs) as documentation, which
  `FerrisDocs/AGENTS.md:129-133` forbids ("Not a roadmap, changelog or audit").

- **F12 [P2] The OpenAPI coverage table is stale** —
  `api/openapi.md:33-43` lists nine paths. The generator also emits
  `/api/resource/{doctype}/aggregate`, `/api/workspaces`,
  `/api/workspace/{name}` and `/api/workspace/{name}/reset`
  (`FerrisCore/ferris-api/src/openapi.rs:111-186`). A client generated from the
  page's list misses four routes that the spec does contain.

- **F13 [P3] `ferris-auth` is called a vertical** —
  `arquitectura/index.md:126`: "Alrededor del núcleo viven las verticales:
  `ferris-auth`, …". `ferris-auth` is a Core crate
  (`FerrisCore/Cargo.toml:10`), listed as such in `crates.md:29`.

- **F14 [P3] The module migration table omits the modules the text names** —
  `arquitectura/modulos-nativos.md:146-156` omits `backups` and the framework
  method module, while `:203` and `:158-166` say they implement `Module`.
  `ferris-server/src/router/modules.rs:97` registers `BackupsModule` and `:89`
  the framework methods.

- **F15 [P3] A code quote is abridged without marking it** —
  `arquitectura/modelo-de-datos.md:17-21` pastes two lines of
  `document_table` as one snippet, dropping the name-validation block that sits
  between them (`ferris-schema/src/migration/schema.rs:15-18`), so the snippet
  reads as the whole function.

## 5. Duplication and overlapping ownership

| Fact | First owner | Second owner | State |
|---|---|---|---|
| Crate responsibilities | `arquitectura/crates.md:21-47` | `FerrisFramework/AGENTS.md:131-150` | Diverged (16 vs 17) — F2 |
| Crate count | `crates.md:14`, `index.md:20`, `referencia/index.md:27` | `FerrisDocs/project.json:3`, sidebar label | Diverged (25 vs 26) — F1 |
| Release version | `project.json` + `astro.config.mjs:19` | 9 page literals, `FerrisDocs/AGENTS.md:263` | Diverged (0.4.0 vs 0.4.5) — F3 |
| Boot/feature matrix | `referencia/host-features.md:12-40` | `FerrisFramework/AGENTS.md:222-241`, `crates.md:137-154` | Three copies |
| Native `Module` contract | `arquitectura/modulos-nativos.md:31-70` | `FerrisFramework/AGENTS.md:314-328`, `ferris-api/src/module.rs:140` | Three copies |
| Columnar storage | `arquitectura/modelo-de-datos.md:6-96` | `FerrisFramework/AGENTS.md:171-190`, `conceptos/doctypes.md:169-183` | Three copies |
| Hook order / submit order | `arquitectura/ciclo-de-vida.md:40-154` | `controladores.md:94-129`, `docstatus.md:64-75`, `workflows.md:109-125`, `paridad-frappe.md:59` | Five copies |
| Error body + error map | `api/errores-y-permisos.md:8-53` | `api/index.md:124-140`, `api/recursos.md:241-264`, `peticion-http.md:131-149` | Four copies, one wrong — F4 |
| Bulk permissions (`Import`/`Export`/`Email`) | `api/errores-y-permisos.md:127-136` | `api/recursos.md:249-264` | Two copies |
| `DocType Action` field list | `conceptos/actions-links-customize.md:17-45` | `api/metadatos.md:80-89`, `referencia/doctypes-incluidos.md:55-60` | Three copies |
| Naming methods | `conceptos/naming.md:16-27` | `conceptos/doctypes.md:107-121`, `referencia/glosario.md:46-50`, `paridad-frappe.md:43` | Four copies |
| Virtual fields/DocTypes | `conceptos/campos-virtuales.md`, `conceptos/doctypes-virtuales.md` | `paridad-frappe.md:46-47`, `glosario.md:41-44` | Four copies |

Pattern: **no fact has a single owner.** The pages that own a fact are written as
prose and copied where needed; the repository contracts (`AGENTS.md`) copy the
same facts in English. Nothing in the build compares two copies, so every drift
found above (F1–F6, F12) is a divergence between copies rather than an error in
one isolated page.

## 6. Proposed target structure

Documentation should mirror the crate graph instead of restating it.

1. **One generated inventory.** A `docs` build step reads the two workspace
   manifests (`cargo metadata` or a checked JSON fixture) and renders the crate
   table, the count, the per-crate responsibilities and the dependency edges.
   `crates.md` becomes a template over that data; `project.json.crates`, the
   sidebar label and `AGENTS.md` link to it. `ferris-appd` enters the graph.
2. **Three lifecycle pages, one owner each.** `ferris-core` owns the
   `HookPoint` catalogue; `ferris-document` owns the write pipeline
   (insert/update/submit/delete/rename order); `ferris-wasm` owns the
   point→event translation. `conceptos/controladores` keeps only "how to register
   a hook", and `docstatus`/`workflows` link to the pipeline instead of pasting
   it. One anchor per fact.
3. **One error contract.** Generate the taxonomy→HTTP table from the match arms
   in `ferris-api/src/router/error.rs` (a test fixture is enough); the API page
   keeps the envelope shape and links to the generated table.
4. **One method registry view.** Publish `x-ferris-methods` (or a checked
   snapshot) as the base-method reference; never enumerate bases by hand.
5. **Reference pages carry an owner column.** Each table row names the crate that
   declares the DocType/field/error/env var, so a reader can open the world and a
   reviewer can validate one row against one path.
6. **Version facts are injected, and the build fails on literals.** Extend the
   existing `project.json` injection with a content check (the docs site already
   has a build gate; this is one more rule).
7. **Language: decide locale before translating.** Target layout:
   English at `root`, `es` as a Starlight locale (or the frozen archive only),
   English slugs with redirects from the Spanish ones, archive pinned to the
   language it was published in. Do not translate slug-by-slug.

## 7. Risks and open questions

- **Doc language is a governance decision, not a docs decision.** F7 cannot be
  resolved inside this front: `FerrisDocs/AGENTS.md:126` mandates Spanish and
  the required checks do not include a language rule. Someone must change the
  contract first.
- **Slug renames are a breaking public change** for bookmarks, `llms.txt`
  consumers and external links; a redirect map is mandatory and has no owner
  today.
- **The archive** (108 pages) is Spanish and frozen. A bilingual site needs
  either an `es` locale or an accepted asymmetry; that choice changes the
  sidebar and the version selector.
- **Where docs are allowed to describe Core internals.** Several pages quote
  `ferris-schema`/`ferris-document` private modules (`migration/schema.rs`,
  `engine/support/hooks.rs`). If the audit's target moves those modules, the
  quotes become stale; prefer symbols over paths in prose.
- **Which surface is authoritative** for crate responsibilities: the docs table
  or `AGENTS.md`. This audit treats `AGENTS.md` as load-bearing (README §1.5) and
  therefore the docs table as the duplicate, but the reverse is defensible if the
  public site is the intended contract.
- **Not verified:** no `npm run check` / `npm run build` was run (read-only, no
  installs); only the 38 files of this front were read, not the other 86 current
  pages; no check exists yet for version/crate literals, so the count of stale
  literals is from grep over this front only.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/api/metadatos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/api/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/api/metodos-rpc-graphql.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/api/errores-y-permisos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/api/autenticacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/api/recursos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/api/doctype-builder.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/api/openapi.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/arquitectura/decisiones.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/arquitectura/ciclo-de-vida.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/arquitectura/modelo-de-datos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/arquitectura/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/arquitectura/peticion-http.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/arquitectura/modulos-nativos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/arquitectura/crates.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/permisos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/actions-links-customize.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/naming.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/campos-y-fieldtypes.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/docstatus.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/workflows.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/controladores.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/campos-virtuales.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/doctypes.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/conceptos/doctypes-virtuales.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/fieldtypes.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/glosario.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/doctypes-incluidos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/host-features.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/versionado.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/llms.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/paridad-frappe.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/errores.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/variables-entorno.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/referencia/reglas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/index.mdx
