# Refactor plan

Execution status: **in progress**. Wave 0 (safety) and wave 5 (layout) are done
and verified; wave 3 is partial. The evidence for every executed item, with the
commands that prove it, is in [`PROGRESS.md`](PROGRESS.md). The text below is the
plan as approved; where a wave is done, the checkbox in its heading says so.

Seven waves. Each wave has a contract (what is true at the end), an order (why
this before that), and gates. Waves 0–2 remove duplication and publish the
seams; waves 3–5 use them to make each crate a world; waves 6–7 fix the surface
and the documentation.

Nothing here is applied yet. The plan is ordered so that **no wave depends on a
decision still open**, and so that every wave can be reverted on its own.

Effort: **S** ≈ 1 focused change, **M** ≈ a day of work, **L** ≈ several days
and a design review.

---

## Wave 0 — Safety fixes (S, do first, independent)

These are authorization or isolation defects. They do not need the target
architecture and they should not wait for it.

| # | Change | Where |
|---|---|---|
| 0.1 | Add `AuthenticatedUser` + `authorize_data_action(..., Permission::Delete)` to `bulk_delete` | `FerrisCore/ferris-api/src/data/mod.rs:820` |
| 0.2 | Change `bulk_update`'s gate from `Import` to `Write` | `data/mod.rs:809` |
| 0.3 | Authorize `restore` like `delete` (permission + validation + hooks) | `FerrisCore/ferris-document/src/engine/write/delete_trash.rs:404` |
| 0.4 | Use `ferris_core::permissions::is_superuser` in the realtime room gate (adds `Administrator`) | `FerrisFramework/ferris-realtime/src/handler/authz.rs:75` |
| 0.5 | Apply `admit_bind` to `dns-serve` like `udp-listen`/`raw-open` | `ferris-server/src/plugin_net/streams/dns/service.rs:44` |
| 0.6 | Make the HTTP egress rule and the streams egress rule agree on TEST-NET (one shared predicate) | `ferris-server/src/plugin_net/egress.rs` vs `ferris-wasm/src/host_impl/http/policy.rs` |
| 0.7 | Delete the two hand-written CSRF gates; call `ferris_auth::middleware::require_csrf` | `ferris-server/src/router/{plugin_app,pages}.rs` |
| 0.8 | Align the capability authorizers (403 vs 401, one SQL read) | `router/{plugin_routes/mount,process_routes}.rs` |

Gates: `cargo test -p ferris-api -p ferris-document -p ferris-realtime`,
`cargo check-cli`, one regression test per fix, `git diff` review.

---

## Wave 1 — Publish the runtime ports (M, foundation)

**Contract:** `ferris-core::ports` defines `JobRuntime`, `SchedulerRuntime`,
`Notifier`, `EgressPolicy` and `Clock`. No implementation moves yet; the traits
are the contract that wave 2 wires and wave 3 consumes.

Order:

1. Add the traits and their DTOs to `ferris-core/src/ports/` (split the current
   `ports.rs` into `ports/{mod,queue,mailer,notify,runtime,egress,clock}.rs`).
2. Make `ferris-jobs`, `ferris-scheduler`, `ferris-server` and `ferris-wasm`
   implement them over their current internals, without changing behaviour.
3. Move `Notifier` from `ferris-api/src/notify.rs` to `ferris-core`, keeping one
   implementation in the server. Delete the `NOTIFIER` process global in favour
   of the injected handle (the global is a first-wins `OnceLock`, `notify.rs:49`).
4. Move the config loader to `ferris-core` and make the CLI call it; delete the
   CLI's parser and the 57-field hand map.

**Why first:** every duplication in the fragmentation map is a place where a
crate rebuilt something it could not reach. Without these traits, waves 3–4 have
nothing to call.

Gates: `cargo check --all-targets`, `cargo check-cli`,
`cargo check -p ferris-cli --no-default-features --features api` and
`--features full` (the config/feature tables changed), `cargo test -p ferris-core
-p ferris-jobs -p ferris-scheduler`.

---

## Wave 2 — One composition root (L)

**Contract:** `ferris-server` builds a `Runtime`, calls `Module::boot(ctx)` for
every enabled module, and is the only place that knows the order. The CLI calls
`Runtime`; it no longer boots apps, migrates, or routes HTTP itself.

Order:

1. Introduce `ModuleContext` and make `Module::boot` real (today it is a no-op
   for jobs/email/scheduler).
2. Split `Server::run` (704 lines) into `boot::{features, database, schema,
   auth, modules, network, serve}`; each step is a function over `Runtime`.
3. Move `router/build.rs`'s side effects (catalogues, notifier, trusted proxies,
   app hooks) into the boot steps; `build_router` becomes pure.
4. Move app boot out of `ferris-cli/src/commands/plugin_boot.rs` into
   `ferris-server::boot::apps`; `ferris serve` and `ferris dev` call it.
5. Collapse the three install-once policies into one (`install_once` returning a
   typed error), and make the app hooks installer transactional.
6. Delete the CLI's second app-boot path (`dev/run.rs`) and its HTTP front end
   (`multi_site.rs`); the server owns `Host` routing.

**Why now:** waves 3–4 need one place to wire the ports, and the CLI is currently
the only place that can start an app.

Gates: `cargo check-cli`, full `cargo test --workspace -j 2`,
`cargo test -p ferris-server --lib router::tests::modules`, the feature matrix
checks, and a manual `ferris serve` + `ferris dev` smoke (documented as
unverified if not run).

---

## Wave 3 — One owner per concept (L, the core of the work)

Each item is an independent PR. The order is by blast radius, smallest first.

| # | Concept | Delete | Keep |
|---|---|---|---|
| 3.1 | Custom fields | `tabCustomField` + `customization_bridge.rs` | `ferris-schema::customization` with one table |
| 3.2 | `tab_version` read | decoder in `ferris-api/router/versions.rs` | `VersionManager::get_versions_page` |
| 3.3 | Login gate | gate in `ferris-api/src/session.rs` | `ferris-auth::login::Authenticate` |
| 3.4 | `tabAppConfig` | three constants | one constant in `ferris-wasm` (the schema owner) |
| 3.5 | OAuth flow | `integrations/runtime/oauth.rs` | `ferris-auth::oauth` |
| 3.6 | Retry/backoff | `wasm/store/outbox.rs` engine, `integrations/runtime/push.rs` | `ferris-jobs` `RetryPolicy` |
| 3.7 | Notifications | `integrations/runtime/state.rs`, `wasm/host_impl/context.rs` | `ferris-core` `Notifier` |
| 3.8 | DDL | `customization/mod.rs` hand-rolled DDL, `migration/runner.rs` duplicate | `doctype_columns` |
| 3.9 | DocType metadata assembly | `ferris-api/app_metadata` normalization | `ferris-schema` |
| 3.10 | Permission decision | `ferris-api/authz`, `document/shares.rs`, `realtime/authz.rs` copies | `ferris-core::permissions` |
| 3.11 | Error → status | `report`, `print`, `wasm`, `oauth` local maps | `ferris-api` single map |
| 3.12 | SHA-256 / constant-time compare | five copies | `ferris-auth::crypto` (published, documented) |

Gates per PR: the owning crate's tests plus every consumer crate's tests; the
architecture test in Core (`ferris-api/tests/architecture.rs`) if the module seam
moves; `cargo test -p ferris-print --features http` and `-p ferris-report
--features http` if a vertical adapter changes.

---

## Wave 4 — Cut the sideways edges (M)

**Contract:** the dependency graph in
[`02-target-architecture.md`](02-target-architecture.md) §2 holds; `cargo
metadata` shows no vertical→vertical edge.

1. `ferris-email` → `ferris-core::ports::queue` (drop the `ferris-jobs` edge).
2. `ferris-report` → `ferris-core::ports::queue` (same).
3. `ferris-scheduler` → `ferris-core::ports::queue` (same).
4. Move the Markdown renderer from `ferris-web-shared` into `ferris-website`;
   delete the dependency.
5. `ferris-integrations` → `ferris-core::ports::notify`; drop the `ferris-api`
   edge.
6. Publish the WIT bytes from `ferris-wasm` so the CLI stops reading
   `../../ferris-wasm/wit/ferris.wit` by source path.

Gate: a new CI check (script over `cargo metadata`) that fails on the forbidden
edges.

---

## Wave 5 — Fragmentation (M, mechanical, parallelizable per crate)

**Contract:** no `Name.rs` + `Name/` pair; files over 600 lines split along
their reasons to change; `mod.rs` holds declarations, not logic.

Order (highest value first):

1. `ferris-report/src/http.rs` (2,388) → `http/{mod,routes,module,openapi,prepare,export,tests}.rs`.
2. `ferris-api/src/workspace_store.rs` (1,806) → `workspace_store/{mod,seed,fingerprint,projection,write,tests}.rs`.
3. `ferris-cli/src/commands/plugin_boot.rs` (1,449) → `plugin_boot/{mod,load,publish,config,identity}.rs`.
4. `ferris-wasm/src/plugin/pool.rs` (1,198) and `store/registry.rs` (879).
5. `ferris-server/src/router/build.rs` (1,125), `server/run.rs` (704), `app_hooks.rs` (1,072), `plugin_process.rs` (898), `observability/mod.rs` (785), `mirrors.rs` (707).
6. `ferris-api/src/data/mod.rs` (1,195), `session.rs` (856), `doctype_admin.rs` (446 + dir).
7. `ferris-schema/src/rules.rs` (894), `customization/mod.rs` (897), `registry/stored.rs` (943).
8. `ferris-document/src/engine/read.rs` (1,233), `versioning.rs` (955), `list_sql/plan.rs` (882).
9. The ~25 layout pairs (`action`, `session`, `dashboards`, `report_filters`,
   `doctype_admin`+`delete`, `api_key`, `middleware`, `recovery`,
   `user_permission`, `user_store`, `password`, `rules`, `doctype_columns`,
   `exec`/`sql`/`dialect`/`error`/`migration`/`pool`/`row`, `args`/`doctype`/
   `field`/`util`, `background`, `features`, `grants`, `sandbox/shared_memory`,
   `store/{events,outbox}`, `runtime/{hooks,ldap,push}`, `templates`).

Gate per crate: `cargo fmt`, `cargo clippy --all-targets`, `cargo test -p <crate>`,
and the layout script (which becomes a CI gate in this wave).

---

## Wave 6 — Surface (M)

1. `lib.rs` of every crate: `pub mod` → `mod` + a documented re-export list
   (start with `ferris-api` 54, `ferris-wasm` 15, `ferris-appd` 8, `ferris-schema`).
2. Remove `sqlx`/`redis`/`wasmtime` from public signatures (`DbPool`, `DbRow`,
   `JobQueue::new`, `HostState`, `engine()`).
3. One error type per crate converting into `ferris_core::Error`.
4. Delete dead public surface found by the audit (each report lists it).
5. `#![deny(missing_docs)]` on the published modules + the surface check in CI.

Gate: `cargo doc --no-deps` warnings, the surface script, full test suite.

---

## Wave 7 — Documentation (M, independent of the code waves)

1. **Language:** English becomes the default. The migration is not a
   page-by-page rewrite: `astro.config.mjs` has one locale (`es`) and 124
   Spanish slugs, so the order is (a) add `en` as the default locale with the
   current pages as `es`, (b) translate the current set, (c) keep `/0.2/` frozen
   in Spanish with a notice. `AGENTS.md` files move to English in the same PR as
   the config change.
2. **Generated facts:** the version and the crate list come from one generator
   (`Cargo.toml` + `project.json` + WIT), and the guard that `AGENTS.md` claims
   exists is written.
3. **Wrong content:** replace `guias/formularios.md` (teaches Leptos), fix the
   `0.4.0` literals, the `--hot-reload` flag, the `[server]` defaults, the
   crate count, the toolchain pin, the error table, the base-method catalogue.
4. **Archive isolation:** version-aware footer badge, `/0.2/` links prefixed,
   `.md` twins marked, "Edit page" disabled on archived pages.

Gate: `bun ferris-desk-web/scripts/i18n-audit.mjs` (unaffected), docs build, and
a link/version check added to CI.

---

## Order and dependency summary

```
Wave 0 (safety)      ── independent, start now
Wave 1 (ports)       ── needs 0 only for a clean base
Wave 2 (composition) ── needs 1
Wave 3 (owners)      ── needs 1; 3.1/3.2/3.3 can start with 1
Wave 4 (edges)       ── needs 1 and 3
Wave 5 (fragments)   ── independent per crate; best after 3 to avoid moving code twice
Wave 6 (surface)     ── last, so it does not churn twice
Wave 7 (docs)        ── independent; 7.1 can start now
```

## Risks

| Risk | Mitigation |
|---|---|
| Wave 2 moves boot while wave 3 changes the things boot initializes | land wave 1 first; wave 2 only wires traits, no behaviour change |
| Deleting a "dead" path that a test or a deployment uses | every deletion is preceded by the `grep -rn` evidence already in the reports, and a green test run |
| The Desk (out of scope) breaks on a contract change | the SPA gate is run whenever a `ferris-schema` contract type or an `/api` shape changes |
| The 600-line rule becomes cosmetic | the layout script only allows the count to go down; splits must be along reasons to change |
| Two crates keep drifting during the refactor | the concept→owner table is the review checklist: a PR that adds a second implementation is rejected |

## Definition of done for the whole plan

- `cargo metadata` matches the graph in §2.
- The layout and surface scripts pass with no exceptions.
- The duplication table in `01-fragmentation-map.md` has one owner per row.
- The docs version and crate count are generated and guarded.
- `AGENTS.md` §2 describes the code that exists, not the code that used to.
