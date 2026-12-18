# docs-site — architecture audit

## 1. Scope

`FerrisDocs` is the third repository: a standalone Astro 7 + Starlight site, 22
files in this front, 124 current pages plus 109 frozen pages under `0.2/`. It
compiles no Rust, reads no sibling checkout and is deployed as a static GitHub
Pages project page under `/FerrisDocs`.

The site is not only a renderer: it is the **publication point of a
cross-repository contract**. `astro.config.mjs` reads `project.json` and injects
the version, the crate count and the Rust toolchain into the shell
(`astro.config.mjs:18-22`, `:294-298`); `AGENTS.md` states the number must equal
the two `Cargo.toml`, both `ferris.wit` copies and `CHANGELOG.md`
(`AGENTS.md:95-103`); both code repositories name `FerrisDocs/project.json` in
their release procedures (`FerrisFramework/AGENTS.md:543`,
`FerrisCore/AGENTS.md:293`). So the repository is a **consumer and re-publisher
of facts it does not own**, which is the structural problem this report maps.

Sizes: `astro.config.mjs` 311 lines (sidebar 195 of them, `:94-288`), the six
stylesheets 899 lines, three Markdown/LLM endpoints, two components, one data
file (`src/data/footer.ts`), one build script, `project.json` 11 lines.

**Who owns what, today:**

| Fact | Published from | Actually owned by | Enforced by |
|---|---|---|---|
| Version 0.4.5 | `project.json:2` → `HeroMeta`, `Footer`, version picker | both `Cargo.toml`, `ferris.wit` | nothing across repos (`wit_version.rs` never reads the docs repo) |
| Crate count 25 | `project.json:3` → sidebar label, hero pill | `[workspace] members` in two `Cargo.toml` | nothing (the true count is 26) |
| Toolchain 1.100.0 | `project.json:4` → hero pill | two `rust-toolchain.toml`, two CI files | nothing (Core pins 1.98.1) |
| WIT package | `project.json:5` (no consumer) | `ferris-wasm/wit/ferris.wit:73` | `wit_version.rs:24` inside Framework only |
| Sidebar / route set | `astro.config.mjs:94-288` (124 literal entries) | `src/content/docs/**` (124 pages) | nothing |
| Page titles | sidebar `label` | page frontmatter `title` | nothing (29/122 differ) |
| Language | `astro.config.mjs:40-43` + `AGENTS.md:126` | nobody; it is a constant and a rule | nothing |
| Site origin and base | `astro.config.mjs:25-26` **and** `scripts/prefix-base.mjs:13` | duplicate literals | nothing |
| Repository URLs | `astro.config.mjs:12`, `src/data/footer.ts:47-52` | `project.json:6-10` (no consumer) | nothing |

## 2. Published API surface

What this repository exports to the outside world, and who consumes it:

- `https://openferris.github.io/FerrisDocs/llms.txt` — index of every current
  page with an absolute Markdown link (`src/pages/llms.txt.ts:24-72`).
  Consumers: LLM agents (linked from every page via `astro.config.mjs:61-70`).
- `…/llms-full.txt` — every current page concatenated
  (`src/pages/llms-full.txt.ts:18-56`).
- `…/<slug>.md` — the raw Markdown twin of every page
  (`src/pages/[...slug].md.ts:18-45`).
- The built HTML tree, with every root-relative `href`/`src` rewritten to
  `/FerrisDocs/…` by `scripts/prefix-base.mjs:23-31`.
- Build-time defines `__FERRIS_VERSION__`, `__FERRIS_CRATES__`,
  `__FERRIS_TOOLCHAIN__` (`src/env.d.ts:9-15`), consumed by
  `src/components/Footer.astro:6` and
  `src/components/landing/HeroMeta.astro:10-12`.
- `project.json` as the machine-readable contract named by both code
  repositories' release sections.

No HTTP endpoint, no database, no secret: the artifact is static
(`AGENTS.md:210-211`).

## 3. Internal structure map

```
FerrisDocs/
├── project.json              11  the cross-repo facts (3 used, 2 dead fields)
├── package.json              30  name, an independent "version": "0.3.0"
├── astro.config.mjs         311  site/base, i18n, sidebar (195 lines), defines
├── src/content.config.ts     11  `docs` + `versions` collections
├── src/env.d.ts              15  ambient types for the three defines
├── src/components/
│   ├── Footer.astro          48  Starlight footer + version badge + link columns
│   └── landing/HeroMeta.astro 25  four project-fact pills
├── src/pages/
│   ├── llms.txt.ts           72  index, own slug/archive filter, sections from slugs
│   ├── llms-full.txt.ts      56  concatenation, own copy of the same filter
│   └── [...slug].md.ts       45  Markdown twin, own copy of the slug rule
├── src/data/footer.ts        56  link tree with hardcoded repo URLs
├── scripts/prefix-base.mjs   51  post-build rewrite, own copy of the base
└── src/styles/              899  tokens/base/shell/content/landing/footer + entry
```

The build has one source of truth per **rendered** number (the defines) and no
source of truth at all for the **raw** numbers the pages write themselves:
`referencia/versionado.md:13,18` re-types `0.4.0`, `arquitectura/crates.md:2,14`
re-types `25`, and 30 current pages contain a literal `0.4.0` (67 occurrences).

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P0 | duplication | `FerrisDocs/project.json:2` vs `FerrisFramework/AGENTS.md:285` | The version has four copies and no cross-repo guard; the docs claim one exists | Make the docs number generated or validated; the CI job that fails on mismatch |
| F2 | P1 | duplication | `FerrisDocs/project.json:3` | Published crate count is 25; the workspaces have 26 | Derive the count; delete the literal |
| F3 | P1 | contract-drift | `FerrisDocs/project.json:4` | One `toolchain` field cannot describe two differently pinned workspaces | Publish two numbers or none |
| F4 | P1 | coupling | `FerrisDocs/astro.config.mjs:42` | Language is a build constant and 124 URL slugs are Spanish | Decide URL policy, add the i18n layer |
| F5 | P1 | duplication | `FerrisDocs/AGENTS.md:172` | The route set has two owners and the claimed gate does not exist | Generate or validate the sidebar |
| F6 | P2 | docs-drift | `src/env.d.ts:4` | Provenance says `Cargo.toml`; the real source is `project.json` | Fix the docblocks |
| F7 | P2 | duplication | `scripts/prefix-base.mjs:13` | The deploy base is a second literal beside `astro.config.mjs:26` | One module, two importers |
| F8 | P2 | docs-drift | `astro.config.mjs:46` | "Edit page" points at `master`; work happens on `develop` | Point at `develop` or the default branch |
| F9 | P2 | dead-code | `project.json:5-10` | `wit` and `repositories` have no consumer; URLs are hardcoded elsewhere | Delete them or consume them |
| F10 | P2 | duplication | `src/pages/llms.txt.ts:22` | Slug/archive rule copied in three endpoints | One `lib/slugs.ts` |
| F11 | P2 | duplication | `astro.config.mjs:112` | Sidebar label owns the page title; dynamic label + static title | Titles from frontmatter only |
| F12 | P3 | naming | `package.json:4` | A third version literal, `0.3.0`, unconsumed | Remove the field |
| F13 | P3 | docs-drift | `README.md:47` | Names `.github/workflows/pages.yml`; the file is `deploy-pages.yml` | Fix the path |
| F14 | P3 | docs-drift | `src/styles/shell.css:90` | Comment cites `v0.3.0 (dev)` | Replace with the token |
| F15 | P3 | duplication | `src/components/Footer.astro:43` | `MIT` and `Node 24` restated as prose | Cite the manifest |

### P0 / P1

- **F1 [P0] The published version is a hand copy with no guard, and the
  contract says otherwise.** — `FerrisFramework/AGENTS.md:285`
  Quote: `` `FerrisDocs/project.json`, guarded by `ferris-wasm/tests/wit_version.rs`. ``
  Why: `wit_version.rs` reads exactly two things — `ferris-wasm/wit/ferris.wit`
  and `CARGO_PKG_VERSION` (`FerrisFramework/ferris-wasm/tests/wit_version.rs:24`,
  `:49-73`); `grep -n "FerrisDocs\|project.json" ferris-wasm/tests/wit_version.rs`
  exits 1 with no output. Neither code-repo CI mentions the docs repo
  (`grep -rn "FerrisDocs" FerrisFramework/.github FerrisCore/.github` → no
  matches). So the guard covers WIT↔Cargo inside Framework; the fourth copy —
  the one the site actually prints — is unguarded.
  The copies today agree only by luck: `project.json:2` `"version": "0.4.5",`,
  `FerrisFramework/Cargo.toml:44` `version = "0.4.5"`,
  `FerrisCore/Cargo.toml:30` `version = "0.4.5"`,
  `ferris-wasm/wit/ferris.wit:73` `package ferris:framework@0.4.5;`.
  Two stale copies already sit in the same repository:
  `AGENTS.md:263` still instructs "version `0.4.0` … WIT
  `ferris:framework@0.4.0`", and `package.json:4` carries `"0.3.0"`.
  A release that bumps the Rust workspaces and forgets `project.json` breaks
  nothing; a release that bumps `project.json` only breaks nothing either. The
  site then advertises a contract the binaries do not implement.
  Fix: the release workflow of the code repos emits the facts (version, crates,
  toolchain) into a small `contract.json`; `project.json` either *is* that file
  or is generated from it, and a docs CI step fails when it lags. Short of
  automation, remove the number from the site and link to the tagged release.

- **F2 [P1] The site publishes a crate count that is wrong by one and a crate
  list that omits a crate.** — `FerrisDocs/project.json:3`
  Quote: `"crates": 25,`
  Why: `FerrisFramework/Cargo.toml:3-28` declares 17 members (verified by
  parsing the array: `ferris-desk-core`, `ferris-desk-ports`,
  `ferris-desk-wasm`, `ferris-website`, `ferris-realtime`, `ferris-jobs`,
  `ferris-scheduler`, `ferris-files`, `ferris-email`, `ferris-print`,
  `ferris-report`, `ferris-script`, `ferris-integrations`, `ferris-wasm`,
  `ferris-appd`, `ferris-server`, `ferris-cli`) and `FerrisCore/Cargo.toml:3-13`
  declares 9. The true total is **26**, not 25. `FerrisFramework/AGENTS.md:126`
  already says "It contains 17 crates". The docs side repeats the wrong number
  in four places: `AGENTS.md:99` ("**25** (9 Core + 16 Framework)"),
  `AGENTS.md:134`, `README.md:12` (a 16-name list that omits `ferris-appd`),
  and the sidebar interpolates it into a page title
  (`astro.config.mjs:112`, `Las ${crates} crates`), so the site renders "Las 25
  crates" above a table that lists 26.
  This is a duplicated source of truth: the number is authored in the repo that
  cannot see the manifests, and the page that explains it
  (`arquitectura/crates.md:2,14`) hardcodes it a second time.
  Fix: drop `crates` from `project.json`, derive the count at build time from a
  committed members list, and make the page label static ("Crates") so the
  count has one owner.

- **F3 [P1] A single `toolchain` field cannot describe two workspaces that pin
  different Rust versions; the published value is false for Core.** —
  `FerrisDocs/project.json:4`
  Quote: `"toolchain": "1.100.0",`
  Why: `FerrisFramework/rust-toolchain.toml:6` is `channel = "1.100.0"` but
  `FerrisCore/rust-toolchain.toml:6` is `channel = "1.98.1"`, and Core CI runs
  `toolchain: 1.98.1` (`FerrisCore/.github/workflows/ci.yml:30`) while Framework
  CI runs `1.100.0` (`FerrisFramework/.github/workflows/ci.yml:59`). Core's
  `rust-version = "1.98"` (`FerrisCore/Cargo.toml:34`) confirms the split is
  intentional, not a forgotten bump. The site collapses both into one pill:
  `HeroMeta.astro:20` renders "Rust {toolchain} · edición 2024", and
  `AGENTS.md:100` calls it "the" toolchain. A reader following the docs on a
  Core checkout installs the wrong channel.
  Fix: publish `toolchains: { core, framework }` or remove the fact from the
  site; either way the docs contract must stop asserting a single pin.

- **F4 [P1] The language is a build constant plus a prose rule, and the URL
  space is already Spanish — so "English by default" is a route migration, not
  a translation.** — `FerrisDocs/astro.config.mjs:42`
  Quote: `root: { label: 'Español', lang: 'es' },`
  Why: there is exactly one locale, mounted at the root
  (`astro.config.mjs:40-43`), with Spanish as the site description
  (`:33-34`), Spanish content required by contract (`AGENTS.md:126-128`), a
  Spanish README (`README.md:1-13`), Spanish package description
  (`package.json:6`) and Spanish `llms.txt` section names (`llms.txt.ts:37`,
  `'Inicio'`). The route set is Spanish too: 124 current pages live under
  directories such as `conceptos/`, `guias/`, `configuracion/`,
  `arquitectura/`, mixed with English ones (`getting-started/`, `apps/`,
  `api/`). Nothing in the repository can translate or serve a second locale:
  there is no `src/content/docs/en/`, no `locales` entry beyond `root`, no
  `i18n` map, and `scripts/prefix-base.mjs:25-31` rewrites URLs by regex, so a
  locale prefix would have to be understood there too.
  Blockers for the owner's "English default" in priority order: (a) decide
  whether the existing Spanish URLs stay (they are indexed and linked from the
  frozen `0.2/` archive, 109 pages); (b) if they must stay, English becomes a
  second locale and `defaultLocale` flips, which changes `llms.txt` and every
  link; (c) the sidebar, footer data and `editLink` base are all keyed to the
  Spanish slugs. Rewriting prose is the cheap part; the slugs, sidebar and
  LLM endpoints are the structural cost.

- **F5 [P1] The route set has two owners and the gate the contract promises
  does not exist.** — `FerrisDocs/AGENTS.md:172`
  Quote: `` `npm run build` is the release gate: it fails on a missing sidebar entry, a ``
  Why: the sidebar is a 195-line literal in the build config
  (`astro.config.mjs:94-288`: 111 `slug` entries plus 13 section `link`
  entries) while the real route set is the content collection (124 current
  pages). Today they match exactly — 124 entries for 124 pages — because a
  human keeps them in sync. Nothing checks it: `grep -rn "sidebar"` across
  `src/`, `scripts/` and `.github/` (excluding `astro.config.mjs`) exits 1 with
  no output, and `ci.yml:29-31` runs only `npm ci`, `npm run check`, `npm run
  build`. Astro's manual `sidebar` does not validate its own entries, so a page
  added without a sidebar row builds green and ships unreachable; the same
  absence is asserted twice more (`AGENTS.md:141-145`, `:169`).
  `astro check` validates types and the content schema, not navigation.
  Fix: derive the sidebar from frontmatter (`sidebar.order`/`group`) or keep
  the data file but add a CI step that enumerates the `docs` collection and
  fails on any page that is not referenced exactly once — the gate the contract
  already claims.

### P2 / P3

- **F6 [P2]** `src/env.d.ts:4` says the version is "injected by
  `astro.config.mjs` from `Cargo.toml`"; `src/components/landing/HeroMeta.astro:5-7`
  says the same and adds "so the pills cannot drift from the workspace they
  document". The actual source is `project.json` (`astro.config.mjs:18-19`), a
  hand-maintained copy — so the pills *can* drift, exactly as F1/F2/F3 show.
- **F7 [P2]** The deploy base is declared twice:
  `astro.config.mjs:26` (`base: '/FerrisDocs'`) and
  `scripts/prefix-base.mjs:13` (`const BASE = '/FerrisDocs'`). The rewrite step
  is what makes links resolve, so a base change in one place silently produces
  404s; `AGENTS.md:119-120` warns about the consequence but not the duplication.
- **F8 [P2]** `astro.config.mjs:46` builds the "edit this page" link against
  `master` (`` `${repo}/edit/master/src/content/docs/` ``) while the contract
  says every working PR targets `develop` (`AGENTS.md:188`) and the repo's own
  `develop` is the default. Contributors land on the production branch.
- **F9 [P2]** `project.json:5` (`"wit": "ferris:framework@0.4.5"`) and
  `:6-10` (`repositories`) have no consumer: `HeroMeta.astro:22` rebuilds the
  WIT string from `version`, and repository URLs are literals in
  `astro.config.mjs:12` and `src/data/footer.ts:47-52`. The file advertised as
  "one source of truth" (`astro.config.mjs:14-17`) therefore owns three of six
  fields and two of them are dead — while the live ones are duplicated.
- **F10 [P2]** The slug/archive rule exists three times:
  `[...slug].md.ts:13-16` (`slugOf`), `llms.txt.ts:22` + `:32`,
  `llms-full.txt.ts:16` + `:24`. All three must agree on stripping `/index`,
  mapping `index`, and excluding `/^\d+(\.\d+)+/` archives; a fourth copy of
  the archive convention is the version picker (`astro.config.mjs:55`).
- **F11 [P2]** Page titles have two owners: the sidebar `label` and the page
  frontmatter `title`. Measured against the 122 label↔page pairs, 29 differ
  (`Resumen` vs `Primeros pasos`, `Formularios` vs `Receta — formularios`,
  `Autenticación` vs `Autenticación (API)`). The crate page is the sharp case:
  the label is interpolated (`astro.config.mjs:112`) while the title is
  hardcoded (`arquitectura/crates.md:2`), so fixing F2 alone makes the sidebar
  and the H1 disagree.
- **F12 [P3]** `package.json:4` `"version": "0.3.0"` is a third version
  literal that nothing reads (no `import package.json` in `src/`, `scripts/` or
  `astro.config.mjs`). Either drop it or make it the docs package version and
  bump it with the site.
- **F13 [P3]** `README.md:47` names `.github/workflows/pages.yml`; the file is
  `.github/workflows/deploy-pages.yml` and `AGENTS.md:198` names it correctly.
  `README.md:13` also reduces the runtime statement to "Solo necesita Node 24"
  while `package.json:28` allows `>=22.23.4`.
- **F14 [P3]** `src/styles/shell.css:90` justifies a control width with
  "`v0.3.0 (dev)`", a version that no longer exists anywhere except
  `package.json:4`; the label is now built from `project.json`
  (`astro.config.mjs:54`).
- **F15 [P3]** Licence and runtime are restated as prose: `MIT` in
  `Footer.astro:43` and `HeroMeta.astro:24`, while the source is
  `license = "MIT"` in both workspaces; `AGENTS.md:19` restates the Node pin of
  `Dockerfile:11` and `package.json:28`. Harmless today, one more copy to check
  at release.

## 5. Duplication and overlapping ownership

Concrete pairs, docs side first:

| Fact | Docs owner | Second owner | State |
|---|---|---|---|
| Version | `project.json:2` | `FerrisFramework/Cargo.toml:44`, `FerrisCore/Cargo.toml:30`, `ferris-wasm/wit/ferris.wit:73`, `CHANGELOG.md` | equal today; stale in `AGENTS.md:263` and `package.json:4` |
| Version guard | none | `ferris-wasm/tests/wit_version.rs:24` | covers WIT↔Cargo only; docs excluded |
| Crate count | `project.json:3` | `FerrisFramework/Cargo.toml:3-28` (17), `FerrisCore/Cargo.toml:3-13` (9) | **wrong**: 25 vs 26 |
| Crate list | `README.md:12` | same arrays | `ferris-appd` missing |
| Crate table | `arquitectura/crates.md:7-14` | same arrays | repeated prose, not data |
| Toolchain | `project.json:4` | `FerrisFramework/rust-toolchain.toml:6`, `FerrisCore/rust-toolchain.toml:6` | **wrong for Core** |
| WIT package | `project.json:5` | `ferris-wasm/wit/ferris.wit:73` | duplicated, unread |
| Repo URLs | `project.json:6-10` | `astro.config.mjs:12`, `src/data/footer.ts:47-52` | duplicated, unread |
| Site origin/base | `astro.config.mjs:25-26` | `scripts/prefix-base.mjs:13` | duplicated, untested |
| Route set | `astro.config.mjs:94-288` | `src/content/docs/**` | manual, validated by nobody |
| Page title | sidebar `label` | frontmatter `title` | 29/122 differ |
| Archive list | `astro.config.mjs:55` | `src/content/versions/0.2.json` | manual |
| Language | `astro.config.mjs:40-43` | `AGENTS.md:126` | constant + rule, no mechanism |

The pattern is consistent: **the docs repository is the only repository that
prints these facts, and the only repository that cannot read their source.**
Every fact it repeats is therefore a second owner, and the "single source of
truth" in `project.json` is a third copy of numbers whose first owner lives two
checkouts away.

## 6. Proposed target structure

Structure-level moves only; no page rewrites.

1. **Facts enter the repo, they are not retyped.** The release of the code
   repositories emits `contract.json` (`version`, `crates` as a list,
   `toolchains.core`, `toolchains.framework`, `wit`). `project.json` either is
   that artifact or is generated from it. `astro.config.mjs` validates the
   fields it consumes and fails the build when one is missing — the pattern it
   already uses for three fields (`astro.config.mjs:20-22`), extended to the
   whole file.
2. **One site module.** `src/data/site.ts` (or `site.json` for the `.mjs`
   script) owns `origin`, `base`, `repo` and the locale list. `astro.config.mjs`,
   `scripts/prefix-base.mjs` and `src/data/footer.ts` import it; the footer
   stops carrying GitHub URLs.
3. **One slug module.** `src/lib/slugs.ts` exports `VERSIONED`, `slugOf` and
   `isArchived`; the three endpoints import it. Section labels for `llms.txt`
   come from a map in the same module, not from the slug's first segment.
4. **The sidebar is generated or checked, not both hand-written and trusted.**
   Preferred: frontmatter carries `sidebar.order` and `sidebar.group`; a small
   integration builds the tree. Acceptable: keep `astro.config.mjs` and add a
   CI job that enumerates the collection and fails when a page is unreferenced
   or a `slug` has no page — this is the gate `AGENTS.md:172` already promises.
5. **Titles have one owner.** The sidebar label is omitted when it would equal
   the frontmatter `title`; where a short label is genuinely needed, it lives in
   frontmatter (`sidebar.label`), not in build config.
6. **Language becomes a decision recorded in code.** Add the locale map
   (`{ root: 'en', es: … }` or the inverse), an `i18n` map for the existing
   Spanish slugs, and a test that every page exists for every declared locale
   or falls back explicitly. Until that exists, `AGENTS.md` must not state a
   language the config cannot enforce.
7. **`AGENTS.md` splits facts from procedure.** The version/count/toolchain
   checklist moves into a generated `docs/contract.md` (or disappears), so the
   contract file cannot disagree with `project.json`; the procedural half stays
   in `AGENTS.md`.

## 7. Risks and open questions

- **URL policy is the owner's call, not the audit's.** If existing Spanish
  slugs are a stable public URL, English is a second locale (cheap in config,
  expensive in content). If they are not, an English rewrite is one migration
  plus redirects, and the frozen `0.2/` archive keeps the old shape regardless.
- **Standalone vs connected.** `AGENTS.md:13-15` treats "no sibling checkout"
  as a feature; the contract correctness in F1 wants the opposite. The
  resolution is an artifact (`contract.json`), not a path dependency — but that
  is a release-process change in the two code repositories, outside this front.
- **`crates: 25` may be deliberate** if `ferris-appd` is excluded on purpose.
  Nothing in the docs says so; `FerrisFramework/AGENTS.md:126` counts it. If it
  is intentional, the exclusion needs a stated rule, not a silent omission.
- **Starlight/Astro upgrade risk.** The sidebar shape, `docsLoader` and
  `starlight-versions` are all version-sensitive (`package.json:19-21`,
  `content.config.ts:7-10`); generating the sidebar must not pin the site to
  the current major. Not verified: whether an Astro integration can enumerate
  the collection before `defineConfig` resolves — a prototype is needed before
  committing to move 4.
- **Content volume is the real cost of F1.** 30 current pages contain a literal
  `0.4.0`. Whatever mechanism wins, those pages must stop asserting the
  release number in prose; that is a content change, deferred here.

## 8. Verification notes

- Files read: all 22 in the front, in full; plus `FerrisFramework/Cargo.toml`
  (`:1-80`), `FerrisCore/Cargo.toml` (`:1-80`), both `rust-toolchain.toml`,
  `ferris-wasm/wit/ferris.wit` (`:1-80` and the `package` line),
  `ferris-wasm/tests/wit_version.rs` (full),
  `FerrisDocs/.github/workflows/{ci,deploy-pages}.yml` (full),
  `FerrisDocs/Dockerfile` and `compose.yaml`, and the cited release sections of
  both `AGENTS.md`; `VERSIONING.md` and the full `FerrisCore/AGENTS.md` were
  consulted by grep only.
- Counts were measured, not estimated: 17 Framework members and 9 Core members
  (parsed from the manifests); 124 current pages, 109 archived; 124 sidebar
  entries (111 `slug` + 13 `link`); 122 label↔page pairs with 29 title
  mismatches; 30 pages / 67 occurrences of `0.4.0` outside `0.2/`.
- Negative claims are backed by an empty grep: `sidebar` outside
  `astro.config.mjs` (exit 1), `FerrisDocs|project.json` in
  `ferris-wasm/tests/wit_version.rs` (exit 1), `FerrisDocs` in either
  repository's CI (no matches).
- **Not verified:** no build, `npm`, `astro check` or `git` command was run, per
  the audit rules. Consequently the claim that a page missing from a manual
  Starlight sidebar still builds green rests on the absence of any check in the
  repository plus Astro's documented behaviour; it was not demonstrated by a
  build. The claim that `wit_version.rs` covers the docs repo is disproved by
  reading the test, not by running it.
- **Rejected claims:** (a) "AGENTS are Spanish" — `FerrisDocs/AGENTS.md` is
  English prose; what is Spanish is its §3 content rule, the README, the
  descriptions and the slug space. (b) "The release process bumps
  `project.json` together with the two workspaces" (`AGENTS.md:102`) — no
  workflow, script or test in any of the three repositories does this; it is a
  manual step stated as a process. (c) "`npm run build` fails on a missing
  sidebar entry" — see F5. (d) "The pills cannot drift from the workspace they
  document" (`HeroMeta.astro:5-7`) — they read a copy, and F2/F3 show the copy
  already drifted.

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/astro.config.mjs
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content.config.ts
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/package.json
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/project.json
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/tsconfig.json
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/AGENTS.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/README.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/env.d.ts
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/components/Footer.astro
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/components/landing/HeroMeta.astro
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/pages/llms-full.txt.ts
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/pages/[...slug].md.ts
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/pages/llms.txt.ts
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/data/footer.ts
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/scripts/prefix-base.mjs
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/styles/content.css
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/styles/landing.css
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/styles/tokens.css
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/styles/shell.css
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/styles/base.css
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/styles/footer.css
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/styles/custom.css
