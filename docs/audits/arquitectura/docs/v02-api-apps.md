# FerrisDocs/0.2 (`api`, `arquitectura`, `apps`) — architecture audit

## 1. Scope

This slice is 31 pages (5,638 lines) of the frozen 0.2 documentation archive:

| Directory | Pages | Lines | What it publishes |
|---|---:|---:|---|
| `0.2/api/` | 7 | 1,207 | The HTTP contract: auth/session, resources, metadata, methods/JSON-RPC/GraphQL, errors, OpenAPI |
| `0.2/arquitectura/` | 6 | 996 | The 0.2 system map: crate graph, module seam, storage model, document lifecycle, HTTP trace |
| `0.2/apps/` | 18 | 3,435 | The 0.2 WASM app contract: WIT, descriptor, capabilities, lifecycle, world/routes, data, UI, build, distribution, five languages |

The archive it belongs to is 108 pages / 18,458 lines; this front is the API,
architecture and app-contract third of it. The pages are not a separate site
build: they live in the same `docs` collection
(`FerrisDocs/src/content.config.ts:7`) and `starlight-versions` serves them under
`/0.2/` (`FerrisDocs/astro.config.mjs:49-56`, version entry at line 55). Every
page pins a prefixed slug (`FerrisDocs/src/content/docs/0.2/api/index.md:5`,
`slug: 0.2/api`), internal links are rewritten to `/0.2/…` (verified: 0 broken
`/0.2/` targets across the 108 pages), the sidebar is the frozen
`FerrisDocs/src/content/versions/0.2.json` (95 slugs, all resolving), and the
archive is excluded from the LLM index
(`FerrisDocs/src/pages/llms.txt.ts:17-20` and the `VERSIONED` filter at line 27).

**Verdict: a legitimate snapshot, not dead weight.** It is versioned, separately
navigated, clearly marked as outdated by the plugin chrome, and it does not
compete with the current docs by slug or by search. The defects are two
version-boundary leaks in the *chrome* and *one* backported 0.4 fact inside the
frozen text; the rest of the 0.2-only content is correctly scoped. There is no
P0 finding.

The yardstick applied here is the audit's own target, translated to docs: one
owner per fact, no second source of truth for a published contract, and a
version boundary that a reader (or an agent) cannot cross by accident.

## 2. Published API surface

The archive publishes eight contracts, each of which the current tree also
publishes. The pairs below are the ownership map; the right column is the
current owner and the fact it now states.

| Contract | 0.2 owner | Current owner / current fact |
|---|---|---|
| Route groups and error envelope | `0.2/api/index.md:83-104`, `0.2/api/errores-y-permisos.md:27-40` | `api/index.md`, `api/errores-y-permisos.md` |
| Resource CRUD and list semantics | `0.2/api/recursos.md:12-19` | `api/recursos.md:14` adds `PATCH` |
| 22-crate workspace incl. `ferris-web` (Leptos) and `ferris-mqtt` | `0.2/arquitectura/crates.md:15-38` | 25 crates, 9 Core + 16 Framework (`FerrisDocs/AGENTS.md:99`) |
| JSON-blob storage, six columns | `0.2/arquitectura/modelo-de-datos.md:39-52` | columnar, no JSON `data` column (`FerrisFramework/AGENTS.md:171-173`) |
| 19 document hooks | `0.2/arquitectura/ciclo-de-vida.md:15-39` | 20 hooks (`arquitectura/ciclo-de-vida.md:11`) |
| WIT package `0.2.0`: 6 imports, 8 exports | `0.2/apps/wit.md:12-34` | 16 interfaces, 9 exports (`FerrisFramework/AGENTS.md:273`) |
| Descriptor as a flat record | `0.2/apps/descriptor.md:16-38` | flat `declarations` list (`apps/descriptor.md:21`) |
| Extension slots (`form.*`, `shell.*`) | `0.2/apps/ui-extensions.md:45-57` | no slots (ADR 0007) |

Who consumes this surface: the version selector configured at
`FerrisDocs/astro.config.mjs:55` (label `v0.2.0`), the frozen 0.2 sidebar, and
external readers of `/0.2/<slug>.md`. The current pages are the working copy and
the LLM surface; the archive is a release record. No current page links into the
archive except through the version selector, so the archive is reachable but not
interleaved.

The 0.2 API pages are the most version-neutral part of the slice: auth, error
mapping, resource routes and OpenAPI still describe the same shape, with small
0.2-era differences (for example `0.2/api/recursos.md:59-60` says a submitted
document returns `409`; the current page documents `400` plus the real engine
message). The architecture and app pages are where the 0.2 architecture is
stated as fact.

## 3. Internal structure map

```text
0.2/
├── api/                         7 files, 1,207 lines
│   ├── index.md                 135  conventions, route groups, error envelope
│   ├── autenticacion.md         202  cookie session, CSRF, MFA, JWT, OAuth/PKCE
│   ├── recursos.md              202  CRUD, list filters, pagination, lifecycle, singles
│   ├── metadatos.md             201  effective metadata, permissions, desk, desired-state
│   ├── metodos-rpc-graphql.md   170  method registry, JSON-RPC, batch, GraphQL subset
│   ├── errores-y-permisos.md    160  taxonomy→HTTP, if_owner, permlevel, diagnostics
│   └── openapi.md               137  what the spec covers and deliberately omits
├── arquitectura/                6 files, 996 lines
│   ├── index.md                 156  principles, system map, where to start
│   ├── crates.md                130  the 22-crate table and two-speed default-members
│   ├── modulos-nativos.md       140  the `Module` seam and the notification port
│   ├── modelo-de-datos.md       194  `tab<DocType>`, JSON blob, child tables, indexes
│   ├── ciclo-de-vida.md         193  19 hook points, ordering, WASM forwarding
│   └── peticion-http.md         183  axum layers → DocStore → engine → SQL
└── apps/                        18 files, 3,435 lines
    ├── index.md                 141  what an app is, where it lives, what it gets
    ├── wit.md                   188  6 imports, 8 exports, error/doc types, compatibility
    ├── descriptor.md            232  the descriptor record, section by section
    ├── capacidades.md           176  10 primordial + 8 specific capabilities
    ├── ciclo-de-vida.md         163  19 events, ordering, abort, write-disposition
    ├── mundo-y-rutas.md         198  `/world`, URL namespaces, route auth, method chain
    ├── data.md                  232  WIT data operations, transactions, HTTP mirror
    ├── ui-extensions.md         232  UI feed, slots, widgets, dashboards, website
    ├── getting-started.md       232  language-neutral path from WIT to loaded component
    ├── building.md              196  per-toolchain build matrix and acceptance checks
    ├── depuracion.md            200  hot reload, log lines, load failures, checklist
    ├── distribution.md          183  packaging, version, secrets, atomic update, rollback
    └── languages/               6 files, 1,062 lines
        ├── index.md             111  comparison and selection criteria
        ├── rust.md              231  wit-bindgen 0.62, descriptor example
        ├── python.md            176  componentize-py
        ├── javascript.md        186  jco / componentize-js
        ├── go.md                187  componentize-go
        └── other.md             171  C/C++/C#/Zig and WASI rules
```

The three directories have distinct jobs: `api/` is the wire contract,
`arquitectura/` is the engine contract, `apps/` is the guest contract. That
split matches the current site's section split, which is why every file has a
current twin at the same relative path (31/31, see §5).

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P1 | duplication / docs-drift | `FerrisDocs/src/components/Footer.astro:25` | Global footer stamps the current site version on every archived page | Make the badge version-aware or hide it on versioned routes |
| F2 | P1 | contract-drift | `FerrisDocs/src/content/docs/0.2/arquitectura/ciclo-de-vida.md:192` | A 0.4 fact ("WIT 16") inside the 0.2 snapshot, contradicted by the same snapshot's WIT page | One-time erratum (or a recorded errata note) and a freeze check |
| F3 | P2 | process / docs-drift | `FerrisDocs/astro.config.mjs:45-47` | The "Edit page" link points at the frozen archive copy | Suppress `editUrl` on `/0.2/*` |
| F4 | P2 | docs-drift | `FerrisDocs/src/content/docs/0.2/api/index.md:9` | "All routes live under `/api`" is false in the same snapshot | Correct the sentence or scope it to API-role data routes |
| F5 | P3 | docs-drift | `FerrisDocs/src/content/docs/0.2/apps/data.md:188` | List envelope omits `limit`/`offset` promised by the API page | Add the two keys to the example |
| F6 | P3 | docs-drift | `FerrisDocs/src/content/docs/0.2/apps/getting-started.md:203-207` | "Check it is alive" write example carries no session or CSRF token | Add `-b cookies.txt` and `X-CSRF-Token`, or use a GET |

### P0

None. The archive is separated by a route prefix, a frozen sidebar and an
explicit version label; it is not a second source of truth for the *current*
contract.

### P1

- **F1 [P1] The global footer stamps the current version onto every archived page**
  — `FerrisDocs/src/components/Footer.astro:25`
  Quote: `<span class="ferris-footer__badge">v{version} · pre-1.0</span>`
  Why: `version` is `__FERRIS_VERSION__` (`Footer.astro:6`), injected from
  `project.json` (`FerrisDocs/project.json:2`, `"version": "0.4.5"`), and the
  component is installed as Starlight's `Footer` for the whole site
  (`FerrisDocs/astro.config.mjs:58-60`). Starlight Versions overrides `Banner`,
  `PageTitle`, `Search` and `ThemeSelect`, not `Footer`, so a `/0.2/apps/wit/`
  page simultaneously shows the v0.2.0 selector, the "outdated" notice and a
  footer badge reading v0.4.5. That is two owners for the page's version claim,
  and the wrong one wins in the most visible chrome. It also means the "frozen
  snapshot" is not visually self-consistent on any of the 31 pages.
  Fix: read the route version in the footer (the plugin exposes it through
  `Astro.locals.starlightRoute`/the version config) and print `v0.2.0` on
  archived routes, or omit the badge there. No archive content changes.

- **F2 [P1] A 0.4 WIT fact was backported into the 0.2 architecture page**
  — `FerrisDocs/src/content/docs/0.2/arquitectura/ciclo-de-vida.md:192`
  Quote: `` `data::write-disposition.silent` de WIT 16; los demás hooks globales (etiquetas, ``
  Why: the same snapshot states the 0.2 contract as six imports and eight exports
  (`0.2/apps/wit.md:33-34`: "Ese bloque es el contrato entero desde el punto de
  vista del host: seis imports"), and its own version table pins
  `ferris:framework@0.2.0` (`0.2/arquitectura/index.md:20-24`). "WIT 16" is the
  0.4 interface count (`FerrisFramework/AGENTS.md:273`, "sixteen interfaces") and
  is copied from the current page (`arquitectura/ciclo-de-vida.md:221`). So the
  archive contradicts itself on the one fact an app author must get right. The
  line proves the freeze has already been violated once, which is worse than the
  sentence itself: a frozen record with an undetectable edit cannot be cited as
  the 0.2 contract.
  Fix: treat it as an erratum. Either one owner-approved correction plus a
  re-freeze, or an explicit `0.2 ERRATA` entry referenced from the page; then add
  the archive manifest in §6 so the next leak is caught.

### P2

- **F3 [P2] The archive is offered for editing although it is frozen.**
  `FerrisDocs/astro.config.mjs:45-47` sets a global `editLink` to
  `.../edit/master/src/content/docs/`, and no page under `0.2/` sets
  `editUrl: false` (grep: no matches). Starlight therefore renders "Edit page"
  on `/0.2/*`, pointing at the frozen file, while the contract says
  "**Edit the current copy, never the archive.**" (`FerrisDocs/AGENTS.md:157`).
  The link is how F2 happens again. Fix: disable the edit link for versioned
  routes (route middleware or `editUrl: false` in the version pages).

- **F4 [P2] The API page overstates the route namespace.**
  `FerrisDocs/src/content/docs/0.2/api/index.md:9` says all routes live under
  `/api` except `/health` and static assets, but the same snapshot documents
  `/login`, `/files/{*path}`, `/api/oauth/*` and `/socket.io` in
  `0.2/arquitectura/peticion-http.md:35-38`, and `/plugins/<app>/*` and
  `/desk/<app>/*` in `0.2/apps/mundo-y-rutas.md:95-100`. The current page was
  rewritten to list the extra mounts; the 0.2 sentence is the stale version.
  Fix: scope the sentence to data routes or list the mounts; archive erratum
  pass.

### P3

- **F5 [P3] Inconsistent list envelope.** `0.2/apps/data.md:188` shows
  `{ data, total, page, page_size }` while `0.2/api/index.md:44` promises
  `data`, `total`, `limit`, `offset`, `page`, `page_size` for every list. The
  two pages describe the same response. One example is incomplete.

- **F6 [P3] An unauthenticated write in the smoke-test step.**
  `0.2/apps/getting-started.md:203-207` tells the reader to `POST
  /api/resource/Nota` with no cookie and no `X-CSRF-Token`. With the fail-closed
  engine this cannot succeed for a cookie session, and anonymously it is a
  `403`; the example cannot confirm what the step claims to confirm. A GET on a
  declared route (line 204) already does the job.

## 5. Duplication and overlapping ownership

**Page duplication is total and intentional, slug duplication is zero.** All 31
files have a current twin at the identical relative path (`api/…`, `arquitectura/…
`, `apps/…`); the only difference is the `0.2/` directory. Slugs are prefixed
(`0.2/api/index.md:5`, `slug: 0.2/api`), so there is no route or slug collision:
108 archive slugs, 108 unique values, 0 duplicates. The sidebars are separate
objects: `astro.config.mjs:94-288` (current) versus
`src/content/versions/0.2.json` (frozen). The LLM index excludes archived ids
(`llms.txt.ts:27`), and Pagefind is filtered per version by
`starlight-versions` 0.10.2, so an archive hit carries a version filter and an
"outdated" notice rather than competing with the current page.

The ownership conflicts that remain are concrete:

1. **Version number.** `FerrisDocs/project.json:2` owns the current version
   (0.4.5) and is injected into the global footer; `astro.config.mjs:55` owns
   the archive label (v0.2.0). On `/0.2/*` both are painted at once (F1).
2. **WIT interface count.** `0.2/apps/wit.md:33-34` owns "six imports / eight
   exports"; `0.2/arquitectura/ciclo-de-vida.md:192` owns "WIT 16". Same
   snapshot, two answers (F2).
3. **Route namespace.** `0.2/api/index.md:9` owns "everything under `/api`";
   `0.2/arquitectura/peticion-http.md:35-38` and
   `0.2/apps/mundo-y-rutas.md:95-100` own the non-`/api` mounts (F4).
4. **List envelope.** `0.2/api/index.md:44` and `0.2/apps/data.md:188` own the
   same response shape with different keys (F5).

There is no cross-version link leak: every internal link in the archive is
prefixed with `/0.2/` (grep for `](/` outside `/0.2/` returns only a literal
example inside `contribuir/documentacion.md:135`). A reader cannot fall from
0.2 into 0.4 through a body link; only the footer (F1) crosses the boundary.

## 6. Proposed target structure

Keep the folder-based archive exactly where it is; do not merge, prune or
relocate pages. The target is the current layout plus three boundary fixes:

```text
src/content/docs/0.2/          # unchanged, 108 pages, frozen
src/content/docs/<current>/    # unchanged, the working copy
src/content/versions/0.2.json  # unchanged, frozen sidebar
src/components/Footer.astro    # version-aware badge
astro.config.mjs               # editLink suppressed for versioned routes
scripts/verify-archive.mjs     # new: hash manifest for 0.2/**
```

1. **Chrome becomes version-scoped.** The footer reads the route's version and
   prints the archive label on `/0.2/*`; the "Edit page" link is removed there.
   This is the only code change and it touches no archived page.
2. **The freeze becomes enforceable.** Add a manifest of SHA-256 hashes for
   `src/content/docs/0.2/**` and fail `npm run check` when a hash differs. The
   manifest is regenerated only by an explicit release/erratum step. Without
   this, the invariant "frozen, never edit" is a comment, and F2 shows it has
   already been broken.
3. **One erratum pass, then re-freeze.** F2 and F4 are content errors that a
   reader cannot work around; fix them once with owner approval, record the
   change in the manifest, and leave every other 0.2-only statement alone. If
   the owner prefers a byte-frozen archive, add a short `0.2 ERRATA` page
   instead and link it from the version notice.
4. **No third copy.** Do not "fix" the 0.2 API pages by linking each one to its
   current twin beyond the existing version selector; that would create a second
   navigation model inside a frozen snapshot.

## 7. Risks and open questions

- **0.2 fidelity is not verifiable inside this repository.** There is no 0.2
  source checkout, and git history was out of scope for this audit. The JSON-blob
  data model in `0.2/arquitectura/modelo-de-datos.md:39-52` is the clearest
  example: it is internally consistent and clearly pre-columnar, but I cannot
  prove it ever shipped as 0.2.0 rather than 0.1.x. If it did not, that page is a
  P1 false snapshot, not a legitimate archive.
- **Search and banner behaviour was read, not executed.** `node_modules` is not
  present in the checkout and no build was allowed. The per-version Pagefind
  filter and the outdated notice were verified from the `starlight-versions`
  0.10.2 upstream source, not from this site's built output.
- **The origin of the `WIT 16` line is unknown.** It matches the current page
  word for word; whether it was a copy-paste during archiving or a later edit
  cannot be decided without history.
- **Link checking covered only internal `/0.2/` links** (0 broken). External
  URLs, anchors and the generated `.md` twins were not exercised.
- **The archive's 0.2-only pages are correct to be different.** The 22 crates,
  Leptos `ferris-web`, `ferris-mqtt`, six-interface WIT, extension slots and
  19 hooks are not defects; they are what makes this a snapshot. The audit
  counts them as legitimate, and only the facts that contradict the snapshot
  itself or the current chrome are reported.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/api/metadatos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/api/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/api/metodos-rpc-graphql.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/api/errores-y-permisos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/api/autenticacion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/api/recursos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/api/openapi.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/arquitectura/ciclo-de-vida.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/arquitectura/modelo-de-datos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/arquitectura/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/arquitectura/peticion-http.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/arquitectura/modulos-nativos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/arquitectura/crates.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/ciclo-de-vida.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/building.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/depuracion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/distribution.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/mundo-y-rutas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/capacidades.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/descriptor.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/wit.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/data.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/getting-started.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/ui-extensions.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/languages/other.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/languages/python.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/languages/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/languages/go.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/languages/rust.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/0.2/apps/languages/javascript.md
