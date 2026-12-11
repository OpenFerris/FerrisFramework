# docs/apps (second half) + docs/cli + docs/configuracion (docs-cur-b-2) — architecture audit

Status: read-only audit. No build, test, `npm`, container or `git` command was
run. Every `path:line` below was read in place; every P0/P1 quote was copied
from the cited line. Scope is the 22 pages of
`/tmp/opencode/audit/fronts/docs-cur-b-2.txt` (5,198 lines).

## 1. Scope

This half of the `docs-cur-b` front is the author-facing contract for three
different worlds:

- **`apps/` (second half, 11 pages):** the WASM app contract and its runtime —
  WIT `data` and async execution, capabilities/grants, UI extensions, packaging
  and distribution, base methods, and the Python/Go/JavaScript language guides.
- **`cli/` (6 pages):** the `ferris` binary — global flags, config discovery,
  `new`, `app`, `build`/`deploy`, `serve`/`run`, bench/site zones.
- **`configuracion/` (5 pages):** `[apps]`, `[database]`, `[i18n]`, `[server]`
  and the site scope of `ferris.toml` / `site_config.json`.

None of these pages publishes code; each publishes **claims** about a WIT
signature, a CLI flag, an HTTP route, a config default or an install rule. The
owner crate is nearly always implicit ("el host", "el motor", "el Desk"), which
is the structural problem this report measures: a reader cannot tell whether a
claim belongs to `ferris-wasm`, `ferris-appd`, `ferris-server`, `ferris-cli` or
Core, and several pages consequently describe two eras of the same subsystem.

### Language situation (structure level)

- **22/22 pages are Spanish prose**, with Spanish headings, sentences and
  frontmatter (`title` + `description` present on all 22). There is no
  English-prose page and no bilingual page in the front.
- Identifiers, WIT types, commands, flags, routes, error variants and config
  keys stay in their real English spelling inside backticks, as
  `FerrisDocs/AGENTS.md:126-128` requires. Code fences and their comments are
  English throughout.
- Headings are Spanish except for technical nouns used as product vocabulary
  (`Bindings`, `Widgets`, `Dashboards`, `Website`, `Assets` in
  `apps/ui-extensions.md:103-253`; `Bindings` in `apps/languages/go.md:39`).
  This is consistent with the identifiers-in-backticks rule, not a language
  mix.
- The pages are written for an English-contract target: the reader is expected
  to consume English WIT/CLI output while the explanatory text is Spanish.
  This report is in English, so the quoted evidence is Spanish by design.
- The one language-level defect is **version prose**: 11 pages hardcode a
  contract wave (`0.4.0`) that the workspace and the WIT no longer ship
  (`0.4.5`), including three "validate that the component shows
  `ferris:framework/*@0.4.0`" instructions that now fail (F1).
- **Page size is a structural signal:** 9 of 22 pages exceed the site's own
  80–220 line rule (`FerrisDocs/AGENTS.md:146`): `apps/data` 534,
  `configuracion/apps` 409, `configuracion/sites` 405, `apps/ui-extensions` 323,
  `configuracion/i18n` 306, `apps/distribution` 262, `apps/capacidades` 260,
  `configuracion/base-de-datos` 256, `apps/async-y-hilos` 244.

## 2. Published API surface

The surface each page group documents, its real owner, and the pages that
consume the claim. Paths are repository-relative (`FerrisFramework/`,
`FerrisCore/`, `FerrisDocs/`).

| Surface | Owner (code) | Documented in | Consumer pages |
|---|---|---|---|
| WIT package `0.4.5`, 16 interfaces, 9 `async` exports, 62 imports | `FerrisFramework/ferris-wasm/wit/ferris.wit:73`, `:1614`, `:1646` | `apps/index`, `apps/async-y-hilos`, `apps/capacidades`, `apps/data`, `apps/languages/*`, `cli/new`, `cli/build-y-deploy` | every app page |
| `data` interface: typed query, `list-json`, `write`, `apply`, `$ref`, `next-name` | `FerrisFramework/ferris-wasm/wit/ferris.wit:383-660`; host imports `ferris-wasm/src/host/imports/data.rs:48`, `:203` | `apps/data` | `apps/index`, `apps/wit` (outside front) |
| `descriptor` declarations incl. `form-view`, widgets, dashboards, website | `FerrisFramework/ferris-wasm/wit/ferris.wit:1526-1596` | `apps/index`, `apps/ui-extensions` | `apps/descriptor` (outside front) |
| `GET /api/ui-extensions` feed + slot records | `FerrisCore/ferris-schema/src/contract/ui/feed.rs:9-96`; route `FerrisCore/ferris-api/src/router/routes.rs:222` | `apps/ui-extensions` | `frontend/dashboards-y-widgets` (outside front) |
| Widget assets `/api/widgets/{app}/{name}/{script.js,style.css}` | `FerrisCore/ferris-api/src/router/routes.rs:226-227`, `router/widget_assets.rs:11` | `apps/ui-extensions` | — |
| Plugin HTTP `/plugins/{name}`, `/asset/*`, `/widget/*`, dev-only forwarding/streams | `FerrisFramework/ferris-server/src/router/build.rs:755-771` | `apps/index`, `apps/ui-extensions`, `configuracion/apps` | `apps/depuracion` (outside front) |
| `/api/method` base methods (`print.*`, `email.send`, `collab.*`, `data.*`, `report.*`) | `FerrisFramework/ferris-server/src/router/base_methods/mod.rs:34-69`; `ferris-print/src/http/methods.rs:33` | `apps/metodos-base` | `apps/data`, `configuracion/apps` |
| `/api/resource/*`, `/api/single/*`, `/api/data/{export,import,jobs}` | `FerrisCore/ferris-api/src/router/routes.rs:132-167` | `apps/data` | `api/recursos` (outside front, duplicate) |
| Exact-decimal DDL and JSON representation | `FerrisCore/ferris-schema/src/doctype_columns.rs:122-124`; `ferris-document` | `apps/data`, `configuracion/base-de-datos` | `referencia/fieldtypes` (outside front) |
| `[database]` pool, URL builder, error taxonomy | `FerrisCore/ferris-db/src/pool.rs:21`, `driver.rs:322-341`, `src/error.rs`; CLI `ferris-cli/src/config/database.rs:14` | `configuracion/base-de-datos` | `configuracion/sites` |
| `[apps]` discovery, worlds, TLS ports | `FerrisCore/ferris-core/src/config/models/apps.rs:35-57`; `Core/ferris-core/src/plugins.rs:27-110` | `configuracion/apps`, `apps/distribution`, `cli/app` | `cli/serve-y-run`, `configuracion/sites` |
| App process supervisor (`ferris-appd`) and host-instance release | `FerrisFramework/ferris-cli/src/commands/plugin_boot.rs:383-480`; `ferris-appd` | `configuracion/apps` | `apps/async-y-hilos` (contradicts) |
| `[server]` listener/roles/TLS/PKI | `FerrisFramework/ferris-cli/src/config/server.rs:6-30`; `ferris-server/src/server/run.rs:91`, `router/build.rs:913-923` | `configuracion/servidor`, `cli/serve-y-run` | `configuracion/sites` |
| `site_config.json`, `apps.txt`, `currentsite.txt`, `--all-sites` dispatcher | `FerrisCore/ferris-core/src/site/manager.rs:43-390`; `ferris-cli/src/commands/multi_site.rs:280-355` | `configuracion/sites`, `cli/init-y-contexto`, `cli/serve-y-run` | `apps/distribution`, `cli/app` |
| i18n policy, catalogues and public endpoints | `FerrisCore/ferris-core/src/i18n/mod.rs:36-53`; `ferris-server/src/router/i18n.rs:22-40`, `build.rs:481-482` | `configuracion/i18n` | `apps/distribution` |
| `ferris new/build/app/deploy/serve/run` flags | `FerrisFramework/ferris-cli/src/commands/mod.rs:121-360`; `commands/app/mod.rs:462-520` | `cli/*` | `apps/distribution`, `apps/index` |
| Desk `form.view` mount, shadow root, `ferris-document` event, DOM hooks | `FerrisFramework/ferris-desk-web/src/lib/ext-mount.ts:30-220`; `components/ext/DocViewHost.tsx:186-232` | `apps/ui-extensions` | `apps/index`, `guias/formularios` (outside front) |

## 3. Internal structure map

| Page | LOC | `##` sections | Owner crate(s) | Mixes owners? |
|---|---:|---:|---|---|
| `apps/data.md` | 534 | 13 | WIT `data` (`ferris-wasm`), Core document engine, Core HTTP router, Core schema/decimal | **Yes, 4** (F5) |
| `configuracion/apps.md` | 409 | 10 | Core config model, Core worlds, `ferris-cli` boot, `ferris-appd` | **Yes, 4** (F2/F6) |
| `configuracion/sites.md` | 405 | 12 | Core site manager, `ferris-cli` site commands, appd install copy | Yes, 3 |
| `apps/ui-extensions.md` | 323 | 10 | Core UI feed, `ferris-server` plugin routes, Desk SPA, WIT descriptor | **Yes, 4** (F6/F7) |
| `configuracion/i18n.md` | 306 | 12 | Core i18n catalogues, `ferris-server` routes, Desk `text.ts`, CLI install | Yes, 4 |
| `apps/distribution.md` | 262 | 9 | `ferris-cli build/install`, Core catalogue, appd world | Yes, 3 (F3/F20) |
| `apps/capacidades.md` | 260 | 10 | WIT `capability`, `ferris-wasm` grants, `ferris-server` net, CLI approval | Yes, 4 |
| `configuracion/base-de-datos.md` | 256 | 10 | Core `ferris-db`, Core `ferris-document`, `ferris-cli migrate` | Yes, 3 |
| `apps/async-y-hilos.md` | 244 | 8 | WIT async/streams, `ferris-wasm` pool/outbox, `ferris-appd` | **Yes, 3** (F2) |
| `cli/serve-y-run.md` | 203 | 7 | `ferris-cli serve/run`, `ferris-server` gating, multi-site dispatcher | Yes, 3 |
| `configuracion/servidor.md` | 201 | 8 | `ferris-cli` config, `ferris-server` listener/TLS, Core PKI | Yes, 3 |
| `cli/new.md` | 194 | 7 | `ferris-cli new`, WIT scaffold, Cargo/target | No |
| `cli/index.md` | 191 | 7 | `ferris-cli` only (plus build path assumptions) | No |
| `apps/languages/python.md` | 190 | 9 | external `componentize-py` + WIT | No |
| `apps/index.md` | 188 | 7 | WIT + `ferris-server` + Desk (index of everything) | Yes, 3 |
| `apps/languages/javascript.md` | 185 | 8 | external `jco`/`componentize-js` + WIT | No |
| `apps/languages/go.md` | 184 | 7 | external `componentize-go` + WIT | No |
| `cli/build-y-deploy.md` | 183 | 6 | `ferris-cli build/deploy` + Core catalogue + docker/k8s | Yes, 2 |
| `cli/init-y-contexto.md` | 145 | 7 | `ferris-cli` context + Core site layout | No |
| `apps/metodos-base.md` | 116 | 4 | `ferris-server` method registry + Core engine + `ferris-report`/`ferris-print` | Yes, 3 (F12) |
| `apps/languages/index.md` | 116 | 5 | external toolchains + WIT | No |
| `cli/app.md` | 103 | 5 | `ferris-cli app` + Core catalogue + trust/signature | Yes, 3 (F3) |

Only 7 of 22 pages map to one owner; the rest are cross-crate narratives. That
is acceptable for a product docs site, but it means the docs are the only place
where the `[apps]`/`site_config.json`/appd seams are reconciled — and today two
of them are reconciled in **contradictory** ways (F1, F2, F8-F10).

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | **P0** | docs-drift / duplication | `FerrisDocs/src/content/docs/apps/async-y-hilos.md:3`; `FerrisFramework/ferris-wasm/wit/ferris.wit:73` | 11 pages hardcode contract `0.4.0`; the workspace, WIT and `project.json` are `0.4.5` | duplicated source of truth for the version; validation instructions fail | strip the number from pages (AGENTS rule) or bump every occurrence to 0.4.5 |
| F2 | P1 | docs-drift | `FerrisDocs/src/content/docs/apps/async-y-hilos.md:143-163,195-199`; `FerrisFramework/ferris-wasm/src/runtime.rs:256` | pool/instance narrative does not describe the shipped appd runtime; 64 MiB shared-memory default is `usize::MAX` | documents a concurrency and memory guarantee the host does not provide | decide the model, then rewrite one page |
| F3 | P1 | docs-drift | `FerrisDocs/src/content/docs/cli/app.md:33-37`; `FerrisFramework/ferris-cli/src/commands/app/mod.rs:153` | bare `.wasm`/unsigned package is documented as installable; the CLI now requires `app.sig` + `--trust` or `--allow-unsigned` | a copy-paste install path fails closed | document signing in `cli/app` and the publish checklist |
| F4 | P1 | docs-drift | `FerrisDocs/src/content/docs/configuracion/servidor.md:29-31`; `FerrisFramework/ferris-cli/src/config/defaults.rs:56` | three reference defaults are wrong: `workers` is applied, timeout 0 (not 60), body limit 0 (not 50) | a false 50 MiB cap / 60 s timeout guarantee | correct the table from the loader defaults |
| F5 | P1 | fragmentation / duplication | `FerrisDocs/src/content/docs/apps/data.md:477-487`; `FerrisCore/ferris-api/src/router/routes.rs:132` | 534-line page owns WIT data + HTTP CRUD + export/import + decimal + links | two sources of truth for `/api/resource`; god page crosses 2 crates | split the HTTP half to `api/recursos`, keep WIT calls here |
| F6 | P2 | contract-drift | `FerrisDocs/src/content/docs/apps/ui-extensions.md:43-45`; `FerrisCore/ferris-schema/src/contract/ui/feed.rs:31-37` | page says one slot; Core publishes an arbitrary `slot` catalogue, Desk mounts only `form.view` | reader cannot tell which layer owns slots | make `slot` a closed enum or document the narrowing in Core |
| F7 | P2 | docs-drift | `FerrisDocs/src/content/docs/apps/ui-extensions.md:287` | `[data-name="ListRow"]` documented as a stable hook; no such attribute exists | app JS written against it silently never matches | delete the hook or add the attribute |
| F8 | P2 | duplication / contradiction | `FerrisDocs/src/content/docs/apps/data.md:50`; `FerrisDocs/src/content/docs/configuracion/base-de-datos.md:51` | one page says substring search, the other tokens/phrases; the FTS index does tokens | two search contracts for the same `search` field | one owner for search semantics |
| F9 | P2 | contradiction | `FerrisDocs/src/content/docs/configuracion/base-de-datos.md:27`; `FerrisDocs/src/content/docs/apps/data.md:338-339` | SQLite `Currency` storage said `NUMERIC` and `TEXT` on two pages | storage shape is an engine contract | fix `base-de-datos` to `TEXT` (code is `TEXT`) |
| F10 | P2 | docs-drift | `FerrisDocs/src/content/docs/cli/serve-y-run.md:102`; `FerrisDocs/src/content/docs/configuracion/sites.md:375` | `--all-sites` says routing by `Host`; the dispatcher prefers `X-Frappe-Site-Name` | operational routing rule split across two pages | document the header in the CLI page |
| F11 | P2 | contract-drift | `FerrisDocs/src/content/docs/apps/capacidades.md:174-176` | `platform::features()` list omits `cms`, which the host advertises | a guest branching on features misses a real vertical | add `cms` (13 features) |
| F12 | P2 | docs-drift | `FerrisDocs/src/content/docs/apps/metodos-base.md:6-8` | "Existen en todo arranque" but `email.send` / `report.*` / print are feature-gated | a minimal build documents methods it does not compile | mark the gates |
| F13 | P2 | fragmentation | `FerrisDocs/AGENTS.md:146`; `FerrisDocs/src/content/docs/apps/data.md:1-534` | 9 of 22 pages exceed the 80–220 line rule; `apps/data` is 2.4× | unruly pages become multi-owner contracts | split per F5/F6 and trim the rest |
| F14 | P2 | naming / structure | `FerrisDocs/src/content/docs/cli/index.md:78` and `:155` | two `## Comandos` headings on one page, two command tables | duplicate anchor, two summaries that drift | merge into one section |
| F15 | P3 | docs-drift | `FerrisDocs/src/content/docs/cli/index.md:141`; `FerrisFramework/ferris-cli/src/main.rs:95` | says `RUST_LOG` is not read; `main.rs` reads it as `EnvFilter` | operator troubleshooting advice is wrong | say `RUST_LOG` overrides the filter |
| F16 | P3 | docs-drift | `FerrisDocs/src/content/docs/cli/new.md:135-136`; `FerrisFramework/ferris-cli/src/commands/new/lib_rs.rs:142` | scaffold has no `/ws` route (only `/apps/{name}`) | copy-paste websocket URL 404s | say `/apps/<name>` prefix |
| F17 | P3 | naming | `FerrisDocs/src/content/docs/cli/init-y-contexto.md:37` | calls `ferris init` "idempotente" and then says a second run refuses | misleading operator expectation | drop "idempotente" |
| F18 | P3 | docs-drift | `FerrisDocs/src/content/docs/apps/capacidades.md:235`; `FerrisFramework/ferris-wasm/src/host/imports/config.rs:27` | quoted `permission-denied` text is shorter than the real message | exact-string matching in a guest breaks | quote the full message |
| F19 | P3 | docs-drift | `FerrisDocs/src/content/docs/cli/index.md:35-40`; `FerrisFramework/AGENTS.md:69` | hardcodes `/workspace/target/release/ferris`; this repo sets `CARGO_TARGET_DIR` | canonical command points at a non-existent path here | use `$(CARGO_TARGET_DIR)/release/ferris` |
| F20 | P3 | duplication | `FerrisDocs/src/content/docs/apps/distribution.md:56-96`; `FerrisDocs/src/content/docs/configuracion/sites.md:62-113`; `FerrisDocs/src/content/docs/cli/app.md:31-55` | package/instance/`--force`/`app_versions` restated three times | three pages to edit per install change | §5 |

### P0/P1 evidence

- **F1 [P0] Eleven current-app pages still pin the contract wave `0.4.0`, while the repository ships `0.4.5`** — `FerrisDocs/src/content/docs/apps/async-y-hilos.md:3`
  Quote: `description: Las 62 funciones importadas y los nueve exports asíncronos del contrato 0.4.0, los cuerpos stream<u8>, el pool de instancias, el outbox duradero y la política opt-in de hilos.`
  — `FerrisFramework/ferris-wasm/wit/ferris.wit:73`
  Quote: `package ferris:framework@0.4.5;`
  — `FerrisDocs/project.json:2`
  Quote: `  "version": "0.4.5",`
  The same stale wave appears in `apps/index.md:21` ("El paquete
  `ferris:framework@0.4.0`"), `apps/capacidades.md:10`, `apps/data.md:12`,
  `apps/languages/index.md:86`, `apps/languages/go.md:150`,
  `apps/languages/javascript.md:174`, `apps/languages/python.md:97,143`,
  `cli/build-y-deploy.md:62`, `cli/new.md:25` and `configuracion/apps.md:102`.
  The validation instructions are the hard failure: a component built today
  with the scaffold reports `ferris:framework/*@0.4.5`, so "Deben aparecer los
  imports `ferris:framework/*@0.4.0`" (`go.md:150`, `javascript.md:174`,
  `python.md:143`) rejects a correct component. `FerrisDocs/AGENTS.md:263-264`
  and `FerrisFramework/AGENTS.md:149,272` carry the same stale number, so the
  pages are faithful to a stale contract. The site injects
  `__FERRIS_VERSION__` from `project.json` precisely so pages do not write the
  number (`FerrisDocs/AGENTS.md:97-103`).
  Why: the contract wave is the single fact a guest and a host must agree on; a
  duplicated, stale value silently turns a correct artifact into a "wrong WIT
  version" diagnosis.
  Fix: state the wave once (generated from `project.json`) or remove it from
  prose; then bump every "contrato 0.4.0" and every validation expectation to
  the current release in one change, including both `AGENTS.md` files.

- **F2 [P1] `apps/async-y-hilos.md` describes an in-process instance pool that the shipped boot path releases; its shared-memory cap is also 64 MiB on paper and unlimited in code** — `FerrisFramework/ferris-cli/src/commands/plugin_boot.rs:474`
  Quote: `"process app metadata projected; live instance released"`
  — `FerrisDocs/src/content/docs/apps/async-y-hilos.md:143`
  Quote: `El runtime **no expone el tamaño del pool**. El host sirve una instancia por app`
  — `FerrisFramework/ferris-wasm/src/runtime.rs:256`
  Quote: `max_shared_memory_bytes: usize::MAX,`
  The page says "El host sirve una instancia por app (dos si declara
  `doc_events`/`patch`) y elige *least-busy*" (`async-y-hilos.md:143-145`) and
  "una app con `doc_events` o `patch` … tiene un **mínimo de dos instancias**"
  (`:157-159`). The boot path decides handlers run in `ferris-appd`
  (`plugin_boot.rs:383-414`), then unloads the host instance unless a virtual
  `DocType` provider needs it (`:470-480`); `configuracion/apps.md:289-298`
  documents exactly that and explicitly says the two-instance floor "ya no se
  aplica". Both pages cannot be true. The same page also says the shared-memory
  cap "vale `64 * 1024 * 1024` por defecto" (`:197-198`); the runtime field is
  `usize::MAX` and the test asserts it (`runtime.rs:771`). `AGENTS.md:307`
  repeats "default 64 MiB", so the contract is wrong too.
  Why: concurrency and memory limits are capacity/security contracts. An
  operator sizing replicas from the pool story, or trusting a 64 MiB ceiling,
  plans against behaviour the binary does not have.
  Fix: decide whether the pool is a live host mechanism or dead store API; keep
  one page (probably `configuracion/apps` for appd, a new runtime page for the
  store) and delete the other narrative. Restore the real cap in code or delete
  the cap claim from the page and `AGENTS.md`.

- **F3 [P1] `ferris app install` is documented as accepting an unsigned package or a bare `.wasm`, but the command now requires a signature (or an explicit escape hatch)** — `FerrisFramework/ferris-cli/src/commands/app/mod.rs:153`
  Quote: `if !signature.is_file() {`
  `cli/app.md:33-37` says "Un **paquete** es un directorio con `plugin.toml`,
  `<app>.wasm` y `world/` … También se acepta un componente `.wasm` suelto, que
  se envuelve en un paquete mínimo". `apps/distribution.md:37-39` repeats it.
  The code bails when `app.sig` is absent unless `--allow-unsigned`
  (`app/mod.rs:153-167`), and a signed package additionally needs `--trust`
  (`:169-174`). `ferris build` never signs (`grep -n "sign" commands/build.rs`
  returns nothing), so the documented bench loop `ferris build` → `ferris app
  install apps/<app>` fails on the very first install. The `sign`/`verify`
  subcommands (`mod.rs:499-514`) and the `--trust`/`--allow-unsigned` flags
  (`:477-486`) are documented in none of the 22 pages.
  Why: install is the gate that publishes code to every site; if the page and
  the gate disagree, an operator either cannot publish or learns to bypass the
  signature with `--allow-unsigned` as the "normal" path.
  Fix: make `apps/distribution` own the signing/trust flow (build → sign →
  install with `--trust`), state the dev escape hatch explicitly, and link
  `cli/app` to it instead of restating an incomplete package shape.

- **F4 [P1] The `[server]` reference table documents three defaults the loader does not use** — `FerrisFramework/ferris-cli/src/config/defaults.rs:56`
  Quote: `request_timeout_secs: 0,`
  — `FerrisFramework/ferris-server/src/router/build.rs:919`
  Quote: `if settings.body_limit_mb > 0 {`
  — `FerrisFramework/ferris-cli/src/commands/serve.rs:286`
  Quote: `config.server.workers,`
  `configuracion/servidor.md:29-31` says `workers` "hoy no fija los hilos de
  Tokio", `request_timeout_secs` defaults to `60`, and `body_limit_mb` to `50`.
  The CLI default is `0` for both limits (`defaults.rs:56-57`,
  `config/server.rs:44-45`), and `build_router` only installs the timeout and
  body-limit layers when the value is greater than zero
  (`router/build.rs:913-923`), so the default deployment has **no** global
  timeout and **no** body cap. `workers` is passed to
  `server_runtime_with_stack_and_workers` and becomes Tokio's
  `worker_threads` (`runtime.rs:92-95`), so the "dead config" note is also
  false.
  Why: a reference table is what operators copy into production; a 50 MiB cap
  that does not exist is a security/robustness assumption, and a 60 s timeout
  that does not exist changes retry and load-shedding design.
  Fix: correct the three rows from the loader defaults and add a note that `0`
  disables the global limit; keep `workers` semantics in one sentence.

- **F5 [P1] `apps/data.md` is one page with two owners and a duplicate route table: WIT `data` belongs to `ferris-wasm`, the HTTP resource API belongs to Core `ferris-api`** — `FerrisFramework/ferris-wasm/wit/ferris.wit:383`
  Quote: `interface data {`
  — `FerrisCore/ferris-api/src/router/routes.rs:132`
  Quote: `.route("/api/resource/{doctype}", get(list).post(create))`
  The page's own frontmatter says "desde una app o por HTTP"
  (`apps/data.md:2`) and it carries the full `/api/resource`, `/api/single` and
  `/api/data/jobs` tables (`:477-492`) that `api/recursos.md:11-15,255-258`
  already owns, plus the decimal/DDL rules that `configuracion/base-de-datos`
  and `referencia/fieldtypes` also restate. It is 534 lines, 2.4× the site
  limit (`FerrisDocs/AGENTS.md:146`).
  Why: a WIT signature change and an HTTP route change now edit the same page
  even though different crates publish them; the duplicated route table has
  already drifted (`expected_version` is only in `apps/data`, not in
  `api/recursos`).
  Fix: keep `apps/data` for the WIT calls (`list`, `list-json`, `write`,
  `apply`, `$ref`, `next-name`) and move every HTTP path, status and query
  parameter to `api/recursos`; move the decimal/DDL block to one storage page
  and link from here.

### Negative checks

- F7's missing hook — `grep -rn 'data-name="ListRow"' FerrisFramework/ferris-desk-web/src` prints nothing (exit 1); `FormField` and `DocPicker` are present, `ListRow` is not.
- F3's unsigned build — `grep -n "sign" FerrisFramework/ferris-cli/src/commands/build.rs` prints nothing; `ferris build` has no signing step.
- F2's config surface — `FerrisFramework/ferris-cli/src/config/wasm.rs:44-56` defines only `backtraces` and `[wasm.apps]`; there is no `instances_per_app` key to set, even though `RuntimeConfig` still has the field (`runtime.rs:184`).

## 5. Duplication and overlapping ownership

Concrete pairs; "owner" is the page that should keep the content.

| Concept | Owners today | Proposed owner |
|---|---|---|
| `/api/resource` route table, `expected_version`, export/import | `apps/data.md:426-492`; `api/recursos.md:11-15,255-258` | `api/recursos` |
| Exact decimals / SQLite storage shape | `apps/data.md:331-350`; `configuracion/base-de-datos.md:18-29`; `referencia/fieldtypes.md`; `arquitectura/modelo-de-datos.md` | `configuracion/base-de-datos` + `referencia/fieldtypes` |
| Package layout, version, instance copy, `--force`, rollback | `apps/distribution.md:11-96,194-235`; `configuracion/sites.md:62-113`; `cli/app.md:31-55` | `apps/distribution` (concept) + `cli/app` (commands) |
| `form.view` contract and mounting | `apps/ui-extensions.md:76-101`; `frontend/formularios.md:146`; `guias/formularios.md:143-165`; `frontend/componentes-ui.md:29` | `apps/ui-extensions` (contract) + `frontend/*` (Desk behaviour) |
| Widget/dashboard declarations | `apps/ui-extensions.md:103-251`; `apps/descriptor.md`; `frontend/dashboards-y-widgets.md` | `apps/descriptor` (WIT) + `frontend/dashboards-y-widgets` (grid) |
| Instance pool / concurrency / outbox | `apps/async-y-hilos.md:141-178`; `configuracion/apps.md:287-298`; `apps/ciclo-de-vida.md:101`; `guias/trabajos-y-scheduler.md:263-264` | one runtime page |
| Threads: opt-in, scan, cap | `apps/async-y-hilos.md:180-228`; `FerrisFramework/AGENTS.md:299-311`; `configuracion/apps.md` (none) | `apps/async-y-hilos` (public) + one contract source |
| App discovery/world layouts | `apps/index.md:68-93`; `configuracion/apps.md:34-82`; `apps/distribution.md:11-50`; `cli/serve-y-run.md:162-173` | `configuracion/apps` |
| `serve --site` / `--all-sites` semantics | `cli/serve-y-run.md:76-125`; `configuracion/sites.md:351-381`; `cli/init-y-contexto.md:73-88` | `cli/serve-y-run` + `configuracion/sites` |
| Capability tiers | `apps/capacidades.md:18-87`; `apps/index.md:107-109`; `apps/wit.md` (outside front) | `apps/capacidades` |

The duplication is not cosmetic: F8, F9 and F10 are **contradictions** produced
by pairs that each restate the other's fact. `apps/distribution` and
`configuracion/sites` already repeat the exact `--force` message
(`distribution.md:80-87`, `sites.md:77-93`), so the next change has to be made
twice or it drifts.

## 6. Proposed target structure

No code changes; the page map this slice should have, with the owner each page
speaks for:

- `apps/index.md` — index only. Keep the one-paragraph contract summary and the
  navigation table; delete the declaration table, the capability list and the
  layout description that `descriptor`, `capacidades` and `configuracion/apps`
  own.
- `apps/async-y-hilos.md` — WIT async, stream bodies, WASIp3 and threads only.
  Move the pool/outbox story out (to one runtime page) and delete the
  "64 MiB" claim or make it match `RuntimeConfig`.
- `apps/capacidades.md` — sole owner of the primordial/specific capability
  tables and `permission-denied`; add the missing `cms` feature and the full
  secret-key error text.
- `apps/data.md` — WIT `data` only: query, `list-json`, `write`, `apply`,
  `$ref`, `next-name`, `meta`. HTTP and decimal blocks move out.
- `apps/distribution.md` — sole owner of package/version/copy/upgrade/rollback,
  including the signature/trust flow. `configuracion/sites` links to it for the
  instance copy and keeps only `site_config.json`/`apps.txt`.
- `apps/ui-extensions.md` — the app-facing contract (`form.view`, widget
  definitions, assets, the trust boundary). Desk mounting details move to
  `frontend/formularios` and `frontend/dashboards-y-widgets`; drop the
  non-existent `ListRow` hook or add it in the Desk.
- `apps/metodos-base.md` — the `/api/method` registry, with a per-method
  feature gate column.
- `apps/languages/*` — external toolchain guides; no Ferris crate ownership
  claims beyond the WIT they copy.
- `cli/*` — commands and flags only. `cli/serve-y-run` keeps the multi-site
  dispatcher (including `X-Frappe-Site-Name`); `cli/app` links to
  `apps/distribution` for signing; `cli/index` merges its two `Comandos`
  sections.
- `configuracion/apps.md` — `[apps]` discovery, world, metadata bundle and the
  appd process model. Delete the obsolete pool section; own the "process vs
  metadata" decision.
- `configuracion/sites.md` — `site_config.json`, `apps.txt`,
  `common_site_config.json`, `currentsite.txt` and site commands. Link, do not
  restate, install semantics.
- `configuracion/servidor.md` — `[server]` keys with loader-accurate defaults;
  TLS/PKI stay here.
- `configuracion/base-de-datos.md` — `[database]` keys, pool and driver errors;
  one storage/type table referenced by `apps/data` and `referencia/fieldtypes`.
- `configuracion/i18n.md` — policy, catalogues and endpoints; keep the Desk
  `st()`/`tOr()` note as a short implementation pointer.

## 7. Risks and open questions

- **F1 is a contract decision, not a typo.** If `0.4.0` is meant as the "async
  contract generation" label, pages must say so and the validation
  instructions still have to name `0.4.5`. Both `AGENTS.md` files and
  `FerrisDocs/AGENTS.md` repeat the stale number, so the fix touches contract
  documents as well as pages.
- **F2 cannot be resolved in the docs slice alone.** `ferris-wasm` still has a
  real pool API (`instances_per_app`, per-app overrides, `plugin-busy`), while
  `plugin_boot` releases the host instance for appd apps. Which one is the
  supported concurrency story? Until that is decided, any pool prose is
  half-true.
- **F3 may mean the developer workflow is broken, not just undocumented.**
  `ferris build` produces an unsigned package; `ferris app install` rejects it
  without `--allow-unsigned`; `ferris site install-app` does not verify a
  signature. Either `build` should sign with a dev key or the docs must make
  `--allow-unsigned` the explicit local-development step.
- **F4 default semantics:** `0` means "no global limit" in code. Confirm that
  this is intentional before the page calls it a default; if the product wants
  50 MiB/60 s, change the loader, not the prose.
- **Undocumented public surface found while checking:** `ferris app
  sign`/`verify`, `--trust`, `--grant-role`, the `cms` feature, the
  `X-Frappe-Site-Name` header, and `/plugins/{app}/stream/*` (dev). Each needs
  one owner page.
- **Not verified:** the external toolchain commands and minimum versions in
  `apps/languages/{go,javascript,python}.md` (`componentize-go`,
  `componentize-py`, `jco`) are outside this repository; no repo manifest pins
  them. The Go 1.27.1 / Node 22.12 / Python 3.10 floors are unverified here.
  The `componentize-*` flags (`--format`, `--stub-wasi`, `--world`) were not
  executed.
- **Not verified:** runtime search behaviour with and without the FTS index
  (F8) was read from `ferris-document/src/engine/search.rs` and
  `base-de-datos.md`, not exercised against a database; the exact fallback
  result for a partial token was not tested.
- **Not verified:** `site_config.json` adoption of a pre-private-layout SQLite
  database (`cli/init-y-contexto.md:110-112`) was only located, not run; the
  `-wal`/`-shm` move path needs a fixture test.
- **Language:** the Spanish prose is internally consistent; the only
  structural language issue is that 11 pages state an English contract version
  that is wrong (F1). No page needs translation.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/async-y-hilos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/capacidades.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/data.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/distribution.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/metodos-base.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/ui-extensions.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/languages/go.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/languages/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/languages/javascript.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/apps/languages/python.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/app.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/build-y-deploy.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/init-y-contexto.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/new.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/cli/serve-y-run.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/apps.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/base-de-datos.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/i18n.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/servidor.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/configuracion/sites.md
