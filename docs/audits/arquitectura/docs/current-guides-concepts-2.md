# FerrisDocs/docs — getting-started + guias + operaciones + frontend + contribuir (docs-cur-c-2) — architecture audit

Status: read-only audit of 21 content pages (4,550 lines). No page was edited and
no build, test, container command or `git` write was run.

## 1. Scope

Front `docs-cur-c-2` is the operational core of the current (unversioned) docs
tree: how a bench is created and served, how an installation is deployed,
hardened, observed and migrated, how a tenant is provisioned, how jobs, reports,
print, scripts and the Desk surfaces are used, and how a contributor builds and
tests the workspace.

| Fact | Value |
|---|---|
| Path | `/home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/` |
| Pages | 21 (`getting-started/` 3, `guias/` 7, `operaciones/` 4, `frontend/` 4, `contribuir/` 3) |
| Lines | 4,550 (`wc -l`, 68…508 per page) |
| Site | Astro 7 + Starlight, deploy base `/FerrisDocs` (`FerrisDocs/astro.config.mjs`) |
| Sidebar | all 19 non-index pages are in the explicit `sidebar`; both `index.md` use `link:` |
| Language | Spanish prose, English identifiers and code comments (`FerrisDocs/AGENTS.md:126`) |
| Version the pages should track | `0.4.5` (`FerrisDocs/project.json:2`, `FerrisFramework/Cargo.toml:44`, `ferris-wasm/wit/ferris.wit:73`) |

The pages describe three different worlds and the audit treats them as such:
**CLI operations** (`ferris-cli`), **server surfaces** (`ferris-server`,
`ferris-api`, `ferris-report`, `ferris-print`, `ferris-scheduler`), and the
**Desk SPA** (`ferris-desk-web`, out of audit scope as code, in scope as a
documented surface).

## 2. Published API surface

Every page publishes a surface. The owning crate is what the page must not
contradict; a page that names a second owner for the same fact is a duplication
finding.

| Operation / contract | Owner (code) | Page(s) in this front | Consumers |
|---|---|---|---|
| `ferris init` (bench scaffold) | `ferris-cli/src/commands/init.rs:33` | `getting-started/index.md`, `inicio-rapido.md` | reader creating a bench |
| `ferris new` (app scaffold, `--standalone`) | `ferris-cli/src/commands/new/command.rs:21` | `inicio-rapido.md`, `primer-doctype.md` | reader creating an app |
| `ferris dev` (build wasm + SPA + serve) | `ferris-cli/src/commands/dev/`, `serve.rs:82` | `inicio-rapido.md` | local developer |
| `ferris serve` / `run`, `--site`, `--all-sites` | `ferris-cli/src/commands/serve.rs:82`, `multi_site.rs:1` | `inicio-rapido.md`, `operaciones/index.md`, `despliegue.md` | operator |
| `ferris migrate` (+ `--dry-run`, `--target`, worlds) | `ferris-cli/src/commands/migrate.rs:12`, `ferris-schema/src/migration/runner.rs:60` | `inicio-rapido.md`, `primer-doctype.md`, `multi-tenant.md`, `operaciones/index.md`, `despliegue.md`, `guias/formularios.md` | operator, contributor |
| `ferris doctor` (20 checks) | `ferris-cli/src/commands/doctor/run.rs:23` | `inicio-rapido.md`, `observabilidad.md`, `trabajos-y-scheduler.md`, `operaciones/index.md`, `seguridad.md` | operator, CI |
| `ferris info` / `config show` | `ferris-cli/src/commands/info.rs`, `config.rs` | `observabilidad.md` | operator |
| `ferris deploy` (`docker|kubernetes|serverless|binary`) | `ferris-cli/src/commands/deploy.rs:26` | `despliegue.md` | operator |
| `ferris backup` / `restore` (SQLite only) | `ferris-cli/src/commands/backup.rs:1` | **no page in this front** | operator |
| `ferris tenant *` (registry, not routing) | `ferris-cli/src/commands/tenant.rs:16`, `ferris-core/src/tenant.rs:418` | `multi-tenant.md`, `seguridad.md` | operator |
| `ferris app sign|verify|install` (+ grants) | `ferris-cli/src/commands/app/mod.rs:396`, `approve_grants:199` | `firma-de-apps.md`, `trabajos-y-scheduler.md` | operator, publisher |
| `GET/PUT/DELETE /api/dashboard-layout/*`, `/api/dashboard-settings` | `ferris-api/src/dashboard_layout/`, `dashboard_settings.rs:1` | `frontend/dashboards-y-widgets.md`, `guias/dashboards.md` | Desk |
| `/api/resource/{doctype}` CRUD, `/list`, `/aggregate` | `ferris-api/src/router/routes.rs:132` | `primer-doctype.md`, `frontend/listas.md`, `guias/informes-e-impresion.md` | API consumer |
| `/api/report/*`, prepared reports (10k / 50k rows, 30 s) | `ferris-report/src/http.rs:27`, `query/engine.rs:24` | `informes-e-impresion.md`, `trabajos-y-scheduler.md`, `frontend/listas.md` | Desk, operator |
| `/api/print/formats|preview|{doctype}/{name}` (Jinja/Typst) | `ferris-print/` (`engine/config.rs:45`) | `informes-e-impresion.md`, `frontend/formularios.md` | Desk |
| `GET /api/scripts/client/{doctype}`, `Server Script` hooks | `ferris-server/src/router/scripts/mod.rs:154`, `scripts/hook.rs:19` | `guias/scripts.md`, `guias/formularios.md`, `frontend/formularios.md` | Desk |
| `hooks.json` scheduler → `schedules` table | `ferris-scheduler/src/persistence/store.rs:13` | `trabajos-y-scheduler.md` | app author |
| `GET /health`, `/api/system/health|storage`, `/api/log/client`, `/backups/*` | `ferris-server/src/router/build.rs:586`, `ferris-api/src/log.rs:1`, `router/backups.rs:1` | `operaciones/*.md` | operator, monitor |
| Session/CSRF/CSP/mTLS contract | `ferris-auth/src/login/config.rs:18`, `ferris-server/src/router/security.rs:59` | `seguridad.md` | operator |
| `POST /api/log/client` limits (2 KiB / 4 KiB, `target=ferris_client`) | `ferris-api/src/log.rs:40-45` | `observabilidad.md` | Desk |
| Image / compose / devcontainer | `Dockerfile:20-68`, `compose.yaml`, `.devcontainer/devcontainer.json` | `contribuir/entorno.md` | contributor |
| Test gates (`make test/check/lint/ci/smoke`, `-j 2`) | `Makefile:142-168` | `contribuir/pruebas.md` | contributor |

Verified correct and not to be disturbed: the dashboard edit gate (`Create` on
`Dashboard Layout`, `ferris-api/src/dashboard_layout/access.rs:19`), the CSP
header block (`ferris-server/src/router/security.rs:59-69` vs
`seguridad.md:140-156`), the script limits table (`ferris-script/src/engine.rs:59-73`
vs `guias/scripts.md:377-385`), the print limits
(`ferris-print/src/engine/config.rs:45-48` vs `informes-e-impresion.md:437-442`),
the seven filter operators (`ferris-schema/src/contract/list.rs:130-138` vs
`frontend/listas.md:54`), the image inventory (`Dockerfile:20,22,57,66-68` vs
`contribuir/entorno.md:15-34`), and the `ferris tenant create` password
precedence (`tenant.rs:171-183` vs `multi-tenant.md:68-70`).

## 3. Internal structure map

```text
getting-started/  (513 lines)
  index.md               94   hub + piece→crate table + conventions
  inicio-rapido.md      222   bench → migrate → dev → login → build/site → doctor
  primer-doctype.md     197   DoctypeMeta, plugins doctypes/*.json, CRUD, permissions
guias/           (1,947 lines)
  dashboards.md         131   Dashboard doc + describe() seed, style, builder, permissions
  firma-de-apps.md       68   sign / verify / install / grants
  formularios.md        260   field, fieldtype branch, validation, top bar, form.view, Client Script, email
  informes-e-impresion.md 508 Report types, CSV, prepared, Print Format, engines, routes
  multi-tenant.md       163   tenants/*.json registry, create/list/migrate/delete, isolation
  scripts.md            448   Client Script, Server Script, Script Report, limits, permissions
  trabajos-y-scheduler.md 320  roles, job identity, hooks.json cron, exports, retries
operaciones/     (907 lines)
  index.md              103   deployment map + production checklist + "what does not exist"
  despliegue.md         275   ferris deploy targets, server build, desk bundle, proxy, health, env
  observabilidad.md     226   tracing, Path Log/API Request Log, mirrors, client log, doctor, retention
  seguridad.md          303   auth/session, TOTP, OAuth, audit, CSRF, CSP, secrets, sandbox, mTLS
frontend/        (579 lines)
  dashboards-y-widgets.md 163 fixed 48-cell grid, layout APIs, style layers, builder, workspace
  formularios.md        150   FormPage pipeline, FormView, rules, validation, actions, extras
  listas.md             132   ListPage, columns, filters, virtual scroll, bulk ops, views
  theming.md            134   tokens.css / solid-ui.css / app.css / components.css, themes
contribuir/      (604 lines)
  entorno.md            217   image stages, UID/GID, compose services, devcontainer, cleanup
  estilo.md             201   Rust/error/modularity/frontend rules, the language rule itself
  pruebas.md            235   cargo/bun gates, determinism, testcontainers status, WIT fixture
```

Structural observations:

- **Nine of 21 pages exceed the site's own 80–220 line rule**
  (`FerrisDocs/AGENTS.md:146`): `scripts.md` 448, `informes-e-impresion.md` 508,
  `trabajos-y-scheduler.md` 320, `seguridad.md` 303, `despliegue.md` 275,
  `guias/formularios.md` 260, `pruebas.md` 235, `observabilidad.md` 226,
  `inicio-rapido.md` 222. Two of them are “two pages in one” by the same rule
  (`informes-e-impresion.md` = Report + Print; `guias/scripts.md` = three script
  kinds).
- **Language at structure level**: Spanish prose and headings throughout; every
  identifier, command, path and type in backticks; code blocks English-commented
  (`FerrisDocs/AGENTS.md:126`). No page is bilingual and none needs to be. Two
  structural exceptions: `contribuir/estilo.md:12,33` still calls the site “esta
  wiki”, and `guias/formularios.md` interleaves Spanish prose with Rust from a
  *retired* crate (findings F1) — a language/reality mismatch rather than a
  translation issue. `contribuir/*` is the only contributor-facing register;
  the rest is product-facing.
- **Frontmatter** is complete (`title` + `description`) in all 21 pages, and every
  internal link target used by the front resolves (spot-checked 17 targets).

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P0 | docs-drift | `FerrisDocs/src/content/docs/guias/formularios.md:61` | Recipe for a field type, a validation and a top-bar action is written against the retired Leptos Desk (`view!`, `ButtonSpec`, `field_renderer.rs`); none of those files or types exist | The page is unexecutable and re-introduces an architecture the tree deleted (AGENTS §3); a contributor following it touches 3 files that do not exist | Rewrite §2–§4/§8 against `ferris-desk-web` (Solid: a `FieldState` branch + `components/ui`, `useTopBar`); keep §1 and §6, which are correct |
| F2 | P1 | contract-drift | `FerrisDocs/src/content/docs/operaciones/index.md:44` | Prose pins `0.4.0`; workspace, WIT and `project.json` are `0.4.5` | Release number has two owners; same class as `current-guides-concepts-1.md` F1 | Drop the literal; link `/referencia/versionado/`; also `getting-started/index.md:78`, `guias/multi-tenant.md:10` |
| F3 | P1 | docs-drift | `FerrisDocs/src/content/docs/operaciones/observabilidad.md:30` | Says `RUST_LOG` is not read; the CLI builds its filter from it | Operator cannot raise a subsystem's level exactly when debugging a boot failure | Document `RUST_LOG` as the escape hatch (`ferris-cli/src/main.rs:91-96`) and `--verbose` as the shorthand |
| F4 | P1 | docs-drift | `FerrisDocs/src/content/docs/guias/multi-tenant.md:64` | `ferris tenant create` shown with `--host` | The command fails: `host` is positional (`ferris-cli/src/commands/mod.rs:381`) | `ferris tenant create acme acme.example.com --admin-email …` |
| F5 | P1 | contract-drift | `FerrisDocs/src/content/docs/guias/trabajos-y-scheduler.md:264` | Names `[wasm] instances_per_app`, `[wasm.app_instances]`, `plugins.<app>.instances`; none exist, and the same page's limits table says “no configurable” | Invents configuration; a reader edits a key that is silently ignored | Delete the keys; state one instance per app and the two-process exception |
| F6 | P1 | docs-drift | `FerrisDocs/src/content/docs/operaciones/seguridad.md:213` | States every guest call has a CPU deadline; the default runtime has epoch interrupts off and all budgets `u64::MAX` | Security posture is overstated; the scheduler page states the opposite 200 lines later | Say “no CPU quota by default; the process is the failure unit”, and delete the budget paragraphs in `trabajos-y-scheduler.md:231-236,303` |
| F7 | P1 | duplication | `FerrisDocs/src/content/docs/guias/informes-e-impresion.md:134` | Script Report (Rhai, `query(sql)`, 10k rows, 30 s, `filters`, read-only lexer) is fully specified again in `guias/scripts.md:294-311` | Two owners for one contract; already divergent in wording and field order | One owner (`scripts.md`); the report page links to it |
| F8 | P1 | docs-drift | `FerrisDocs/src/content/docs/operaciones/index.md:71` | Checklist requires a backup of “base de datos, ficheros y `<wasm_dir>/<app>/`”; `ferris backup` writes `database.sqlite`, `files/` and `config/` only, and no page in the front names it | A backup that omits the app worlds (their data, files and secrets) reads as complete | Document `ferris backup/restore`, its SQLite-only scope, and the manual world/sites copy |
| F9 | P1 | duplication | `FerrisDocs/src/content/docs/guias/dashboards.md:72` | Says each row is 72 px; `frontend/dashboards-y-widgets.md:26-32` says cells are square and row height follows column width | Two owners for the grid model, contradicting each other | Keep the contract in `frontend/dashboards-y-widgets.md:19-37`; the recipe states span/rows only |
| F10 | P1 | docs-drift | `FerrisDocs/src/content/docs/operaciones/index.md:93` | “no multi-tenant-by-host orchestration in the server” while the same front documents `ferris serve --all-sites` (Host dispatch, one child per site) | Two opposite facts about host routing in one front | Distinguish tenants (registry, not routed) from sites (`--all-sites`) and name `--all-sites` |
| F11 | P2 | docs-drift | `FerrisDocs/src/content/docs/operaciones/observabilidad.md:130-148` | doctor table omits `Process-isolated apps` and `Version log` (`checks.rs:819,899`) | Incomplete diagnostic reference | Add both rows |
| F12 | P2 | duplication | `FerrisDocs/src/content/docs/getting-started/index.md:39-40` vs `primer-doctype.md:112-114` | First says `ferris migrate` creates the table; second says the table is created lazily and migrate only prepares “the rest” | Reader cannot tell which step creates a DocType table (`runner.rs:60-90` shows migrate does) | One statement: migrate creates it; lazy `ensure_table` covers runtime registrations |
| F13 | P2 | docs-drift | `FerrisDocs/src/content/docs/guias/dashboards.md:19` | Lists `DashboardStyle` fields `padding_px` and `border_radius`; the type has neither (`ferris-schema/src/contract/style.rs:141-166`; both belong to `StyleSpec`) | Example at line 43 sends `padding_px`, which is ignored | Use the real fields (`gap_px`, `background`, `title_full_screen`, …) |
| F14 | P2 | docs-drift | `FerrisDocs/src/content/docs/operaciones/despliegue.md:48` | Ships a Dockerfile with `COPY . .` from `FerrisFramework/` and then a caution saying that build fails (`:63-68`) | Example is known-broken as printed | Show a two-repo context (or a `--build-context`) that works |
| F15 | P2 | docs-drift | `FerrisDocs/src/content/docs/getting-started/inicio-rapido.md:20` | Says the Makefile prints the exact paths, then hardcodes `/workspace/target/release/ferris` six times (`:34,36,89,97,106,197`) | Breaks whenever `CARGO_TARGET_DIR` is set, which AGENTS §0 mandates for agents | Use `$(make -s bin-dir)`-style output or a shell variable defined once |
| F16 | P2 | duplication | `FerrisDocs/src/content/docs/frontend/formularios.md:113-115` | Client Script `ferris` API is listed three times with different membership (11 members here, 15 in `scripts.md:109-124`, 10 in `guias/formularios.md:182-195`) | Three partial owners of one public API | One table (in `scripts.md`), the others link |
| F17 | P2 | contract-drift | `FerrisDocs/src/content/docs/contribuir/estilo.md:195` | Requires `testcontainers`; `pruebas.md:82-87` says it is not a dependency | The style page asserts a rule the repo cannot follow | Point at `pruebas.md`; describe the current `wiremock`-only status |
| F18 | P2 | docs-drift | `FerrisDocs/src/content/docs/getting-started/index.md:53` | The only piece→crate table lists CLI as `new, dev, serve, migrate, doctor`; omits `backup`, `deploy`, `tenant`, `site`, `run`, `app`, `config`, `info` | The front's operational commands have no home in the ownership map | List them with their owning modules |
| F19 | P2 | fragmentation | 9 of 21 pages over 220 lines (§3) | The site's own page rule is routinely exceeded | Reading and maintenance cost; the rule is the contract | Split `informes-e-impresion.md` (Report/Print) and `scripts.md` (three script kinds) first |
| F20 | P3 | naming | `FerrisDocs/src/content/docs/contribuir/estilo.md:12,33` | Calls the site “esta wiki” | Stale name | “esta documentación” |
| F21 | P3 | docs-drift | `FerrisDocs/src/content/docs/guias/firma-de-apps.md:34-36` | Says every install requires `--yes`/`--grant`; a package that requests nothing installs without them (`app/mod.rs:204-206`) | Over-strict instruction | “si el manifiesto pide grants, …” |
| F22 | P3 | docs-drift | `FerrisDocs/src/content/docs/operaciones/observabilidad.md:222-225` | Comma splice (“`tabPathLog`”, El motor) and an unfinished sentence about quoting | Reads as an unedited note in a production page | Fix the sentence |

### Detail — P0 / P1

- **F1 [P0] The form recipe documents the retired Leptos Desk** —
  `FerrisDocs/src/content/docs/guias/formularios.md:61`
  Quote: `"Rating" => view! {`
  Why: §2–§4 and §8 of the page teach a Rust RSX renderer
  (`components/views/form/field_renderer.rs`, `components/views/form/field_types.rs`,
  `views/services/form_service/layout.rs`, `ButtonSpec`/`TopBarAction`, `Effect::new`).
  `find` returns none of those files and `grep -rn "ButtonSpec\|use_top_bar_actions"`
  across the workspace returns nothing; the product Desk is SolidJS over
  `ferris-desk-core` with `useTopBar` (`ferris-desk-web/src/components/form/form-bar.tsx:244`).
  The same page's §6 (Client Script) is Solid-era and correct, so the page
  contradicts itself as well as the tree. This is the one page of the front a
  contributor cannot execute at all — three files and two APIs that no longer
  exist — which is the docs analogue of the README's P0 (“a change that cannot be
  made”).
- **F2 [P1] The release number is hardcoded and stale in three pages** —
  `FerrisDocs/src/content/docs/operaciones/index.md:44`
  Quote: `1. **Fija la versión.** Ferris `0.4.0` es pre-1.0: hasta `1.0.0` una minor`
  Why: `FerrisDocs/project.json:2`, `FerrisFramework/Cargo.toml:44` and
  `ferris-wasm/wit/ferris.wit:73` all say `0.4.5`. The site is designed so the
  shell injects `__FERRIS_VERSION__` (`FerrisDocs/AGENTS.md:97`); writing the
  literal defeats that and has already drifted. Repeats at
  `getting-started/index.md:78` and `guias/multi-tenant.md:10`. Same class as
  `docs/current-guides-concepts-1.md` F1, so the drift is systematic, not a
  one-off.
- **F3 [P1] `RUST_LOG` is documented as ignored and is not** —
  `FerrisDocs/src/content/docs/operaciones/observabilidad.md:30`
  Quote: `El filtro es fijo: `RUST_LOG` no se lee en el arranque del CLI. Tampoco se leen`
  Why: `ferris-cli/src/main.rs:95` is
  `let filter = tracing_subscriber::EnvFilter::try_from_default_env()`, with the
  comment “`RUST_LOG` is the escape hatch for a one-off session”. The page then
  tells the operator to use `--verbose` and redirect stdout, i.e. it removes the
  only per-target filter from a document whose subject is diagnosing a boot
  failure. The second half of the note (`[logging]`/`[telemetry]` not wired) is
  correct and should stay.
- **F4 [P1] `ferris tenant create` is shown with a flag the CLI does not have** —
  `FerrisDocs/src/content/docs/guias/multi-tenant.md:64`
  Quote: `  --host acme.example.com \`
  Why: `TenantCommand::Create { name: String, host: String, … }`
  (`ferris-cli/src/commands/mod.rs:379-381`) has no `#[arg(long)]` on `host`, so
  the documented command exits with a clap error. `ferris site new` does take
  `--host` (`ferris-cli/src/commands/site/args.rs`), which is how the two pages
  came to disagree — `inicio-rapido.md:170` is right, this one is wrong.
- **F5 [P1] The scheduler page invents `[wasm]` instance keys and contradicts its
  own limits table** —
  `FerrisDocs/src/content/docs/guias/trabajos-y-scheduler.md:264`
  Quote: `(`[wasm] instances_per_app`, `[wasm.app_instances]`,`
  Why: `WasmConfig` has exactly two fields, `backtraces` and a per-app
  supervisor table (`ferris-cli/src/config/wasm.rs:44-55`); `AppRuntimeConfig`
  carries `component`, `nice`, `call_timeout_ms`, `cgroup_root` (`:26-40`). There
  is no instance-pool key to set, and the page's own table at line 298 says
  “una por app … no configurable”. A reader who follows §Concurrencia edits a key
  that is silently ignored.
- **F6 [P1] Two pages claim a per-call CPU deadline the default runtime does not
  arm** —
  `FerrisDocs/src/content/docs/operaciones/seguridad.md:213`
  Quote: `- **Recursos**: cada llamada al guest tiene un deadline de CPU (reloj de épocas`
  Why: `RuntimeConfig::default` sets `enable_epoch_interrupts: false`
  (`ferris-wasm/src/runtime.rs:248`) and every budget to `u64::MAX`
  (`:259-266`), which is why `WasmConfig::policy_summary` reports “unbounded (no
  CPU/memory quotas; the process is the failure unit)”
  (`ferris-cli/src/config/wasm.rs:71`). `guias/trabajos-y-scheduler.md:231-236`
  goes further and documents a configurable ceiling (“Cada valor tiene su
  `max_*`; pedir más que el techo falla el boot”) plus a
  `min(Job.timeout, job_call_budget_ms)` row (`:303`) that no `ferris.toml` key
  can reach. Security posture is the one thing a hardened-install page must not
  overstate.
- **F7 [P1] Script Report has two complete owners** —
  `FerrisDocs/src/content/docs/guias/informes-e-impresion.md:134`
  Quote: `otra conexión. El lexer de solo lectura no es un sandbox por tabla: una consulta`
  Why: `guias/scripts.md:294-350` documents the same contract — `ref_doctype`
  obligation, `query(sql)` through the Query Report engine, `SELECT`/`WITH`
  only, 10 000 rows, 30 s, `Report` permission, the read-only lexer not being a
  per-table sandbox, the `filters` JSON — with near-verbatim paragraphs
  (`informes:130-135` vs `scripts:304-311`). Two owners of one wire contract is
  a P1 by the README's own table; the two copies have already diverged in
  wording and in where the filter schema is described.
- **F8 [P1] The production checklist asks for a backup the backup command cannot
  produce, and no page owns backup** —
  `FerrisDocs/src/content/docs/operaciones/index.md:71`
  Quote: `- [ ] Backup de base de datos, ficheros y `<wasm_dir>/<app>/` probado.`
  Why: `ferris backup` snapshots `database.sqlite` (`backup.rs:29,115`), the
  `[files] local_path` tree (`:140-155`) and `config/ferris.toml` (`:157-165`);
  it never touches `<wasm_dir>/<app>/` — the app world, which holds the app's own
  `data/`, `files/` and `secrets/` (AGENTS §2 “Plugin worlds”) — and it refuses
  any non-SQLite database (`backup.rs:104-108`). `ferris backup`/`restore` exist
  (`ferris-cli/src/main.rs:151-152`) and the server even downloads them
  (`ferris-server/src/router/backups.rs:1`), yet no page in this front names the
  command: the reader is told to “probar” a backup set that is not what the tool
  writes. This is the front's only operational gap with a data-loss path.
- **F9 [P1] The dashboard grid has two contradicting owners** —
  `FerrisDocs/src/content/docs/guias/dashboards.md:72`
  Quote: `- `span` va de 1 a 12; `rows` de 1 a 64; cada fila mide 72 px.`
  Why: the contract is a fixed 48-cell board whose cells are square and whose
  row height is derived from the board width
  (`ferris-schema/src/contract/layout.rs:28-49`;
  `frontend/dashboards-y-widgets.md:26-32` states exactly that and says row
  height is no longer configurable). `CELL_HEIGHT_PX = 72` survives only as a
  historical constant for callers that still read it (`layout.rs:43-46`). The
  recipe teaches a geometry the renderer does not implement, in the same front.
- **F10 [P1] The front says host routing does not exist while documenting it** —
  `FerrisDocs/src/content/docs/operaciones/index.md:93`
  Quote: `- **No hay orquestación multi-tenant por host** en el servidor; el gestor de`
  Why: `getting-started/inicio-rapido.md:181-186` documents
  `ferris serve --all-sites` (“sirve todos los sitios habilitados desde un solo
  puerto y despacha por `Host`”), and `ferris-cli/src/commands/multi_site.rs:1-28`
  implements it: one public port, one child process per site, `421` for an
  unknown host. The strictly true statement is about the *tenant registry*
  (`multi-tenant.md:15-16`, `seguridad.md:244-248`); stating it in the
  “what Ferris does not do” list makes an operator skip a flag the CLI ships.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| Script Report contract | `guias/scripts.md:294-350` | `guias/informes-e-impresion.md:102-161` | F7 — one owner, link |
| Client Script `ferris` API | `guias/scripts.md:109-124` | `guias/formularios.md:182-195`, `frontend/formularios.md:113-115` | F16 — one table |
| Dashboard layout/geometry | `frontend/dashboards-y-widgets.md:13-71` | `guias/dashboards.md:14-83` | F9/F13 — contract vs recipe |
| “Migrate before serving” | `operaciones/index.md:56-57,69-81` | `operaciones/despliegue.md:187-198`, `inicio-rapido.md:85-98`, `multi-tenant.md:100-108` | four copies of one deployment step; keep the operator copy, link the rest |
| DocType table creation | `getting-started/index.md:39-40` (`migrate`) | `primer-doctype.md:63-64,112-114` (`lazy`) | F12 — one sentence |
| Export/import endpoints | `frontend/listas.md:75-90` | `guias/trabajos-y-scheduler.md:238-259`, `guias/informes-e-impresion.md:186-217` | three partial owners of `/api/data/export|import`, `/api/data/jobs`, `/api/report/prepare` |
| Backup | `operaciones/index.md:71,91` | (no page) | F8 — gap, not duplication |
| Multi-tenant-by-host | `operaciones/index.md:93`, `seguridad.md:262` | `multi-tenant.md:13-16`, `inicio-rapido.md:181-186` | F10 — same front, opposite claims |
| Definition of Done | `contribuir/pruebas.md:216-228` | `FerrisFramework/AGENTS.md` §4 | acceptable (mirrors the contract) but must be re-checked when gates move |

Pages that mix owners (acceptable as narrative, listed so the split is explicit):

- `operaciones/despliegue.md` owns five crates in 275 lines: `ferris deploy`
  (`ferris-cli/src/commands/deploy.rs`), building `ferris` + `ferris-appd`,
  shipping the Desk bundle (`ferris-desk-web`), running migrations
  (`ferris-schema`), and the reverse proxy/health/env surface
  (`ferris-server`). The migration section duplicates the operator page and the
  proxy section is the only place the `trusted_proxies` limitation is written
  (`:251-255`), which belongs with `observabilidad.md:60-63` (same fact, two
  pages).
- `inicio-rapido.md` owns scaffold, config, migrate, dev, login, build, site and
  doctor — the whole lifecycle in 222 lines. It is the only page that documents
  `ferris build` artefacts (`:144-156`) and `ferris site *` (`:158-186`), both
  owned by `ferris-cli`.
- `guias/trabajos-y-scheduler.md` mixes `ferris-scheduler` (cron, `schedules`),
  `ferris-jobs` (queue, retries, dead-letter), `ferris-server` (worker dispatch,
  job identity) and the framework jobs of `ferris-report`/`ferris-api`. Its
  “Recibir el trabajo” section is the only description of the two-level
  dispatcher (`:212-219`); the report page also describes `report.prepare`
  ownership, so the job table is split across two pages.

## 6. Proposed target structure

Docs are not code, but the same rule applies: one owner per fact, one page per
responsibility.

1. **Split the two 400+ line pages at their seam.**
   `guias/informes-e-impresion.md` → `guias/informes.md` (Report: Query/List/
   Script, filters, totals, prepared) and `guias/impresion.md` (Print Format,
   engines, template dir, routes, limits), each ≤ 220 lines.
   `guias/scripts.md` → keep `guias/scripts.md` (Client Script) and move
   `Server Script` + `Script Report` with their limits/permissions table into
   `guias/scripts-de-servidor.md`; delete the Script Report copy from the report
   page (F7).
2. **Rebuild `guias/formularios.md` for the Solid Desk.** Keep §1 (metadata) and
   §6 (Client Script); replace §2–§4 and §8 with: a `FieldState` branch and the
   `components/ui` primitives, a `ferris-desk-core` validation rule, and
   `useTopBar` from `form-bar.tsx`. The recipe must not name a `.rs` file that
   does not exist (F1).
3. **Create the missing owner: `operaciones/backup-y-restauracion.md`** (the
   sidebar already links `operaciones/backup-y-migraciones/`, so fold into it):
   `ferris backup --out|--verify`, `ferris restore --from --yes`, SQLite-only
   scope, the exact artefact list, the manual copies (`<wasm_dir>/<app>/`,
   `sites/`), and `/backups/*` for the download. Reduce
   `operaciones/index.md:71` to that link (F8).
4. **One owner for the grid**: `frontend/dashboards-y-widgets.md` keeps the
   constants, the three style layers and the layout API table;
   `guias/dashboards.md` keeps only “declare, seed, edit, verify” and links the
   model (F9, F13).
5. **One owner for deployment facts**: `operaciones/despliegue.md` keeps
   `ferris deploy` and the artefact layout; move the `trusted_proxies` note next
   to the log-IP paragraph in `observabilidad.md`; move “migrate before serving”
   to `operaciones/index.md` and link it from the other three pages; fix the
   Dockerfile example (F14).
6. **Ownership table**: extend `getting-started/index.md:46-53` to every command
   the front documents (`run`, `build`, `app`, `site`, `tenant`, `deploy`,
   `backup/restore`, `info`, `config`, `benchmark`) with its owning module, so a
   reader can find the source for each operation (F18).
7. **Version and language hygiene**: delete every literal version (F2); replace
   “wiki” with “documentación” (F20); fix the `observabilidad.md` note (F22).

## 7. Risks and open questions

- **Cannot be decided in this front.** The `describe()`/`form.view` matching rule
  (“sin `doctype` nunca coincide”, `guias/formularios.md:163-166`) lives in the
  Desk feed, which the audit README excludes; I did not verify it. The
  `%stream`/UI-asset RPC paths behind `trabajos-y-scheduler.md:261-268` are in
  `ferris-appd`, also out of scope.
- **Cross-front duplication the orchestrator must reconcile.** `cli/serve-y-run.md`,
  `cli/build-y-deploy.md` and `cli/init-y-contexto.md` (front docs-cur-c-1/other)
  own the same commands as `inicio-rapido.md` and `despliegue.md`; the
  `--all-sites` limits were promised to the CLI page (`inicio-rapido.md:188-189`)
  and exist in two places. The version literal also appears in
  `referencia/versionado.md:13,18` and `frontend/index.md:117`, outside this
  front.
- **The `70/220` page rule is not enforceable by a gate.** `npm run build` does
  not measure length, so F19 will recur unless the orchestrator adopts a check.
- **Target-dir drift (F15) is environment-dependent.** The repo `Makefile`
  honours `CARGO_TARGET_DIR` (`Makefile:38-45`) while the page hardcodes
  `/workspace/target`; on this machine AGENTS §0 forces the shared cache, so
  every copyable command in `inicio-rapido.md` is wrong here and right in a
  fresh container. Pick one story (print the path, then use a variable).
- **Not verified:** `ferris doctor` needs the `wasm` feature
  (`ferris-cli/src/main.rs:162-163`); no page says so. Two commands are
  therefore absent from a `--no-default-features --features api` build while
  `observabilidad.md:126` presents `ferris doctor` unconditionally. I did not
  decide whether that is a doc defect or a build note for `operaciones/produccion/`
  (out of front).
- **Not verified:** the `hooks.json` scheduler determinism claims
  (`trabajos-y-scheduler.md:168-186`) were read in the page and matched against
  the `schedules` table name only (`ferris-scheduler/src/persistence/store.rs:13`);
  the id derivation itself was not traced.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/contribuir/entorno.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/contribuir/estilo.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/contribuir/pruebas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/dashboards-y-widgets.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/formularios.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/listas.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/frontend/theming.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/getting-started/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/getting-started/inicio-rapido.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/getting-started/primer-doctype.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/dashboards.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/firma-de-apps.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/formularios.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/informes-e-impresion.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/multi-tenant.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/scripts.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/guias/trabajos-y-scheduler.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/operaciones/despliegue.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/operaciones/index.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/operaciones/observabilidad.md
- [x] /home/stvll/environments/rust/ferris/FerrisDocs/src/content/docs/operaciones/seguridad.md
