# Refactor progress — evidence log

Branch: `feature/architecture-waves` in both repositories.
Baseline: `develop` @ `921aebd` (Framework) and its sibling (Core).

Each entry records what changed, where, and the command that proves it. A wave
is only marked done when its gate ran green on the committed tree.

## Wave 2 — Composition root: STARTED (job registry seam)

The dispatcher the worker claims from is now built by the composition root,
installed in `ServiceHandles` as a `JobRegistry`, filled by the modules at boot,
and snapshotted only when the worker starts. A vertical registers the job types
it owns instead of the server naming their handlers.

| Piece | Where | Proof |
|---|---|---|
| `JobRegistry` port (register + fallback) | `ferris-core::ports::jobs` | `cargo test -p ferris-core --lib ports` |
| `JobDispatcher` cloneable, boxed registration | `ferris-jobs/src/dispatcher.rs` | `cargo test -p ferris-jobs --lib` → 45 passed |
| `DispatcherRegistry` + snapshot | `ferris-jobs/src/ports.rs` | same |
| Server installs the registry before boot, snapshots at worker start | `ferris-server/src/server/run.rs`, `background/mod.rs` | `cargo test -p ferris-server --lib router` → 117 passed |
| `ReportModule::boot` registers `PreparedReportJob`; the server no longer names it | `ferris-report/src/http.rs` | `cargo test -p ferris-report --features http --lib` → 53 passed |
| Integrations register through the port | `ferris-integrations/src/runtime/jobs.rs` | `cargo test -p ferris-integrations --lib --features runtime` → 72 passed |

The scheduler now starts **before** `Module::boot` and its handle is installed in
the bag the modules receive, so a vertical that needs the cron runtime sees it at
boot. Proof: `ferris-server --lib` 282 passed, `cargo check -p ferris-server
--all-targets --all-features` clean.

The wasm host no longer builds a scheduler engine: `SchedulerRuntime` gained
`add_schedule`/`remove_schedule`/`list_schedules` with a neutral `ScheduleSpec`,
the server passes its handle into `PluginStore`, and a host with no runtime
answers `Unsupported` instead of opening a second engine. Proof:
`ferris-core ports` 6, `ferris-scheduler --lib` 41, `ferris-wasm scheduler` 10,
`ferris-appd --lib` 5, `ferris-server router` 117.

The email vertical boots itself: `EmailHub`, `build_hub`, the mailer adapter and
the IMAP pollers moved into `ferris-email`, and `EmailModule::boot` builds them
from `ServiceContext` (config, db, `JobRuntime`), installs the hub once and owns
the pollers until `shutdown`. The server keeps only the worker, because it owns
`WorkerPool`. Proof: `ferris-email --lib` 57, `ferris-server --lib` 282,
`cargo check --workspace --all-features` clean.

Wave 2 is closed:

- the wasm host reuses the server's queue (`PluginStore::with_job_queue`; the
  server installs `app_queue` before the router mounts plugin methods) and only
  opens one when nothing was installed (standalone/tests);
- `ObservabilityModule` owns the mirrors' lifecycle: the composition root
  installs the `Sources`, `boot` spawns, `shutdown` aborts — `Server::run` no
  longer spawns or aborts that task;
- `files` had no boot code in `run.rs` (the attachment/email wiring moved with
  the email hub).

Proof: `ferris-wasm --lib` 257 (incl. `an_installed_queue_is_the_one_the_host_uses`),
`ferris-server --lib` 282, `ferris-server --lib router::tests::modules` 4,
`cargo check -p ferris-server --all-targets --all-features` clean.

## Wave 1 — Runtime ports: DONE

`ferris-core::ports` now publishes `JobRuntime`, `SchedulerRuntime`, `Clock`,
`EgressPolicy`, and the `Notifier` contract (moved out of `ferris-api`), on top
of the existing `QueuePort`/`MailerPort`. `ServiceHandles` has seven slots, each
first-installation-wins.

| Piece | Implementation | Proof |
|---|---|---|
| `Clock` | `ferris_core::ports::SystemClock` | `cargo test -p ferris-core --lib ports` → 6 passed (a fixed clock replaces the wall clock; a second install is refused) |
| `EgressPolicy` | `ferris-server/src/plugin_net/egress.rs` | `cargo check -p ferris-server --all-targets` |
| `Notifier` | trait in Core, `ferris-api` re-exports it, server installs the realtime adapter | `cargo test -p ferris-api --lib -- --test-threads=8` → 423 passed |
| `JobRuntime` | `ferris_jobs::ports::JobQueuePort` (enqueue + snapshot + default queue + purge) | `cargo test -p ferris-jobs --lib` → 45 passed |
| `SchedulerRuntime` | `impl for ferris_scheduler::Scheduler` (trigger + leadership) | `cargo test -p ferris-scheduler --lib` → 41 passed |
| Installation | `ferris-server/src/server/run.rs` installs clock, egress, notifier, queue+jobs before boot and the scheduler right after it starts (wave 2 moves that earlier) | `cargo check -p ferris-server --all-targets` |

## Wave 4 — Cut the sideways edges: DONE for email/report/scheduler

| Edge | Before | Now | Proof |
|---|---|---|---|
| `ferris-email → ferris-jobs` | dependency | `ferris_core::ports::JobRuntime`; dep dropped | `cargo test -p ferris-email --lib` → 55 passed |
| `ferris-report → ferris-jobs` | dependency | job vocabulary from Core; dep dropped | `cargo test -p ferris-report --features http --lib` → 53 passed |
| `ferris-scheduler → ferris-jobs` | dependency | `Arc<dyn JobRuntime>`; runtime dep dropped (dev-dep kept for the live-queue tests) | `cargo test -p ferris-scheduler --lib` → 41 passed |
| `ferris-website → ferris-web-shared` | dependency | `ferris_core::{html, markdown}`; dep dropped | `cargo check -p ferris-website --all-targets` |

Remaining vertical→vertical edges (documented, wave 2): `ferris-integrations →
ferris-jobs` (registers handlers into the concrete dispatcher; needs an erased
registration port) and `ferris-wasm → {ferris-jobs, ferris-scheduler}` (the host
builds its own engine, the duplicate the audit flagged).

`ferris-core` grew `JobRequest` provenance/knobs and `JobRuntime`'s default-queue
and terminal-purge methods so the scheduler could migrate **without** changing
behaviour; the scheduler agent stopped and reported instead of guessing, which is
why those methods exist.

## Wave 7.1 — English as the repo default: STARTED

The three repository READMEs and the audit index are now English (they were the
last Spanish files at repository level; `CONTRIBUTING.md` and every `AGENTS.md`
already were). The Docs README also stops claiming "16 crates" and names
`ferris-appd`.

Commits: Framework `47b3452`, Core `b812f4a`, Docs `2fc5646`.

DONE for the current documentation: **all 124 current pages are English**,
translated in six batches (entry 6, arquitectura+conceptos 18, api+referencia 19,
cli+configuracion+apps 44, guias+operaciones+frontend+contribuir 37). Code,
identifiers, paths and link targets stayed byte-identical, slugs keep their
Spanish spelling so every existing URL and inbound anchor still resolves, and
each inbound anchor is pinned with an explicit `{#id}` on the translated heading.
The navigation labels and the site description are English, and the root locale
is now `English / en`.

The **0.2 archive (109 pages) stays Spanish on purpose**: it is a frozen snapshot
of the 0.2 docs, and translating it would rewrite history that the archive exists
to preserve.

Commits: Docs `029691d`, `35ec78a`, `e2fabb7`, `93c4aa6`, `dafab42`, `b5e98a4`.

Verification: a scan of the 124 current pages finds Spanish prose only in the
intentional `{#anchor}` ids and inside code fences (sample data).

## Wave 6 — Public surface: STARTED

The first third-party type left the public surface: `Runtime::engine()` is
`pub(crate)` and `ferris-server` no longer depends on `wasmtime`/`wat`. The
epoch-deadline regression moved into `ferris-wasm/tests/epoch_deadline.rs`,
where the runtime owns it.

Proof: `cargo test -p ferris-wasm --test epoch_deadline` (1 passed),
`cargo test -p ferris-server --lib server::tests` (8 passed), and
`grep wasmtime ferris-server/Cargo.toml` returns nothing.

Second item done: `redis::Client` left the public API (`JobQueue::from_url` owns
it; `new` is crate-private), and `ferris-server`/`ferris-wasm` dropped the
`redis` dependency. Proof: `ferris-jobs --lib` 45, `cargo check -p ferris-server
-p ferris-wasm -p ferris-cli --all-targets` clean.

Third item done: `DbPool` and `DbRow` (the sqlx enums) are crate-private; the
published row type is the façade `ferris_db::Row` every consumer already used,
and `Db::pool()` is crate-internal. Proof: `ferris-db --lib` 93, workspace
checks clean.

Fourth item done (the two largest surfaces): `ferris-api` publishes items, not
53 modules (31 became private; `activity` stays public because a base method
reaches the feed by path), and `ferris-wasm` publishes ten fewer modules. Proof:
`ferris-api --lib` 419, `ferris-wasm --all-targets` green, workspace checks
clean.

Fifth item done (the remaining crates): `ferris-schema`'s `registry` is internal
(21 files rewritten to the crate root, `global_actions` re-exported),
`ferris-document` hides 9 modules, `ferris-auth` 3, `ferris-server` 10 and
`ferris-integrations` 3. Modules kept public are the deliberate sub-APIs
(`contract`, `doctypes`, `migration`, `host_features`, `plugin_net`,
`runtime`, …).

**Wave 6 is closed.** Proof: workspace `cargo check --all-targets
--all-features` clean in both repos; `ferris-schema` 212, `ferris-document` 315,
`ferris-auth` 142, `ferris-api` 419, `ferris-wasm` all targets, `ferris-server`
282, `ferris-integrations` 72.

## Wave 7 — Docs gate and drift: DONE

The docs gate ran for the first time in this audit:

```
npm ci                 -> 387 packages
npm run check (astro)  -> Result (11 files): 0 errors, 0 warnings, 0 hints
npm run build          -> 234 page(s) built, pagefind + sitemap + prefix-base
```

The drift the audit found is fixed, with evidence:

| Drift | Fix | Proof |
|---|---|---|
| Pages pinned the current contract as `0.4.0` while the workspace/WIT are `0.4.5` | 29 files updated; historical sentences ("older than `0.4.0`", "created before `0.4.0`", the bump examples) kept | `grep -rn 0.4.0` on current docs shows only those historical uses; the built HTML names `ferris:framework@0.4.5` |
| `guias/formularios.md` taught the retired Leptos Desk (`view!`, `ButtonSpec`, `field_renderer`) | rewritten against the Solid Desk: metadata, Server Script/`Script`, `DocType Action`, declared `form.view` | `grep` for those symbols over current docs: no match; astro check clean |
| `apps/depuracion.md` published a `--hot-reload` flag that does not exist | the real flags (`--app`, `--no-desk`), plus the Vite path for the Desk | `DevArgs` has no such flag (`ferris-cli/src/commands/mod.rs:157-186`) |
| `configuracion/servidor.md` published wrong defaults | `workers` is applied, `request_timeout_secs = 0` (off), `body_limit_mb = 0` (framework ceiling) | `ferris-cli/src/config/defaults.rs:53-57`, `ferris-server/src/router/build.rs:912-920` |

A guard now fails `make check-facts` when a current docs page names a
`ferris:framework@X` other than the workspace version; the frozen 0.2 archive is
excluded.

Commits: Docs `9c29b3e`; Framework `5a79de9`.

## Wave 7.2 — Generated facts and the missing guard: DONE (guard + facts)

The audit found the release version, the crate count and the toolchain pin
hand-copied in five places, already drifted. This wave adds the guard and fixes
the values.

`scripts/check-contract-facts.py` (stdlib only, runnable on the host) checks:

- `[workspace.package] version` in both `Cargo.toml`s is the same number;
- `ferris-wasm/wit/ferris.wit` carries that version;
- both `rust-toolchain.toml` pins agree;
- `FerrisDocs/project.json` `version`, `crates` and `toolchain` match the code;
- both `AGENTS.md` files state those literals.

`make check-facts` runs it, and `make ci` depends on it.

Fixes it drove:

| Drift | Before | After |
|---|---|---|
| Core toolchain pin | `1.98.1` (`rust-toolchain.toml`, CI ×3, README, AGENTS ×3) | `1.100.0` |
| `project.json` crate count | 25 | 26 (17 Framework + 9 Core) |
| Framework `AGENTS.md` version | 0.4.0 | 0.4.5 |
| Core `AGENTS.md` version | 0.3.0 | 0.4.5 |

Proof: `python3 scripts/check-contract-facts.py` → `ok: the published facts agree
with the code` (exit 0); before the fixes it printed the six drifts.

## Wave 0 — Safety fixes: DONE

| # | Change | Proof |
|---|---|---|
| 0.1 | `bulk_delete` now extracts `AuthenticatedUser` and calls `authorize_data_action(..., Permission::Delete)` (`ferris-api/src/data/mod.rs`) | new test `router::tests::bulk_authz::bulk_delete_needs_the_delete_right` asserts 403 for a read-only role, 200 for a role with `delete`, and that the refused request left the row intact |
| 0.2 | `bulk_update` gate changed from `Import` to `Write` | new test `bulk_update_needs_write_not_import` asserts 403 for a reader and 200 + changed document for a writer |
| 0.3 | `restore` authorizes the document write inside its own transaction (`authorize_via` + `enforce_user_permission`) | new test `restore_requires_write_on_the_document` asserts `PermissionDenied` and that the refused restore did not resurrect the row |
| 0.4 | realtime room gate uses Core's superuser rule (System Manager ∪ Administrator) | new test `an_administrator_joins_the_doctype_room_like_core_allows` |
| 0.5 | `dns-serve` applies `admit_bind` like `udp-listen`/`raw-open` (`admit_bind` made `pub(in crate::plugin_net::streams)`) | `cargo check -p ferris-server` green; rule is exercised by the udp/raw tests |
| 0.6 | One egress predicate: `ferris-core/src/net.rs` owns `is_private` (incl. TEST-NET), `is_wildcard_bind`, `parse_allow_list`; server and wasm consume it | `cargo test -p ferris-core net::` (5 passed), `cargo test -p ferris-server --lib egress` (7 passed, incl. `test_net_ranges_are_refused_on_the_stream_path`), `cargo test -p ferris-wasm --lib host_impl::http` (6 passed incl. the TEST-NET hosts) |
| 0.7 | CSRF goes through `ferris_auth::middleware::require_csrf`; the two hand-written gates deleted (`router/csrf.rs`, `plugin_app.rs`, `pages.rs`, `process_routes.rs`) | `cargo test -p ferris-server --lib router::tests` (16→117 passed, including `csrf::app_namespace_mutations_carry_the_session_csrf_token`) |
| 0.8 | One capability-token gate: `router/capability.rs` (read + constant-time compare + 403/401 policy), used by both dispatch paths | `cargo test -p ferris-server --lib router` (117 passed) |

## Wave 5 — Fragmentation / layout: DONE

All `Name.rs` + `Name/` pairs in scope removed (17 in Framework, 28 in Core).
Assets (`ferris-email`, `ferris-print`) moved to `templates_assets/` with their
`include_str!` paths updated; Rust modules became `X/mod.rs`.

Proof: a scan of both trees returns **zero** remaining pairs, and:

- `cargo test -p ferris-wasm --lib` → 252 passed
- `cargo test -p ferris-integrations --lib --features runtime` → 72 passed
- `cargo test -p ferris-files --lib` → 34 passed
- `cargo check -p ferris-cli --all-targets` → clean
- `cargo test -p ferris-server --lib router` → 117 passed
- `cargo test -p ferris-email --lib` → 55 passed
- `cargo test -p ferris-print --features http` → 62 passed
- `cargo test -p ferris-db --lib` → 93 passed
- `cargo test -p ferris-schema --lib` → 212 passed
- `cargo test -p ferris-api --lib` → 423 passed, 0 failed
- `cargo test -p ferris-auth --lib` → 144 passed
- `cargo test -p ferris-core --lib` → 187 passed
- `cargo test -p ferris-macro` → passed

One collateral fix: `router::tests::aggregate` now takes
`test_support::process_lock()`, because it reads the process-wide permission
engine and a sibling test that installs a fixture policy could interleave.

## Wave 3 — One owner per concept: PARTIAL

| Item | State | Proof |
|---|---|---|
| 3.3 Login gate | DONE — `MfaManager::verify_and_claim` owns verify+claim; `Backend::authenticate` and `ferris-api` login call it | `cargo test -p ferris-auth --lib login` (30 passed), `cargo test -p ferris-api --lib session` (31 passed) |
| 3.4 `tabAppConfig` | DONE — name, columns and DDL published by `ferris-wasm` (`CONFIG_TABLE`, `config_table_columns`, `config_table_ddl`); four copies deleted | `cargo test -p ferris-wasm --lib config` (6 passed), `cargo check -p ferris-server -p ferris-cli --all-targets` |
| 3.5 OAuth second flow | DONE — `AuthorizeState`/`start`/`exchange_code`/`user_info` deleted from `ferris-integrations` (no production caller); the config loaders stay | `cargo test -p ferris-integrations --lib --features runtime` (72 passed) |
| 3.12 Hashing | DONE — `ferris-core::crypto` owns `sha256_hex`/`constant_time_eq`; five copies deleted | `cargo test -p ferris-core --lib crypto` (3 passed) |
| 3.1 Custom fields | DONE — `CustomizationStore` reads/writes `tabCustomField`/`tabPropertySetter`; the API bridge and the twin tables are gone; legacy rows copy once at `init` | `ferris-schema customization` 32 passed, `ferris-api store::tests::customization` 3 passed (one proves a document-path write reaches `effective_meta` with no bridge) |
| 3.2 `tab_version` decoder | DONE — `ferris_document::row_to_version` published; the API mirror deleted | `cargo test -p ferris-api --lib -- versions` → 10 passed |
| 3.6 Retry/backoff | DONE — `ferris_core::retry::Backoff` owns the formula; jobs, the push sweep and the wasm outbox configure it | `ferris-core retry` 6 passed, `ferris-jobs retry` 2, `ferris-integrations push` 4, `ferris-wasm events` 9 |
| 3.7 Notification producers | DONE — the wasm host calls `ferris_api::panel::push_notification`; its own document write and payload builder are gone | `ferris-wasm --lib` 254 passed, including a test that one call stores exactly one `Notification` |
| 3.8 DDL / index owners | DONE — `classify_index`/`is_indexable_column` take the DocType, so a declared column is real DDL; the stale JSON-index test rewritten | `ferris-schema --lib` 212 passed, `ferris-document --lib` 315 |
| 3.9 DocType metadata assembly | DONE — one merge (`registry::effective_meta` → `customization::apply`); the API projects DTOs, the document store reads rows, and the `core_doctypes` alias is deleted | `ferris-api --lib` 419 passed |
| 3.10 Permission decision | DONE — `ferris_core::permissions::check_decision` owns the tri-state and the owner shortcut; `check_permission` is `== Allow`; the engine's share path delegates (no local shortcut, no second engine lock) | `ferris-core permissions` 36 passed (incl. `the_tri_state_agrees_with_the_boolean`), `ferris-document --lib` 315, `ferris-api --lib` 419 |
| 3.11 Error→status maps | DONE — `ferris_api::router::error_response` is the only status map and the guest kind decides it everywhere (`Timeout` 504, `RateLimited` 429) | test `the_guest_kind_decides_the_status` asserts 504/429/403/400/404 |

## Remaining waves

- Wave 1: the `JobRuntime`/`SchedulerRuntime`/`Notifier`/`EgressPolicy`/`Clock`
  traits in `ferris-core::ports`; the egress *predicate* is already shared, the
  trait is not.
- Wave 2: `Module::boot` is real for one module (`FrameworkMethodsModule`);
  jobs/email/scheduler still start from `server/run.rs`.
- Wave 4: `ferris-email`/`ferris-report`/`ferris-scheduler` still depend on
  `ferris-jobs`; `ferris-website` still depends on `ferris-web-shared`; the CLI
  still reads the WIT by source path.
- Wave 6: `pub mod` narrowing and third-party types in public signatures.
- Wave 7: English migration and the version/crate-list generator.

## Final gate (recorded, fourth run — closing tree)

After wave 6 was completed (schema registry internal, server/integrations
narrowed, sqlx out) and wave 7.1 finished for the current docs:

```
cargo test --workspace -j 2 -- --test-threads=1   # FerrisCore      -> no FAILED, no failures:
cargo test --workspace -j 2 -- --test-threads=1   # FerrisFramework -> no FAILED, no failures:
cargo test --workspace -j 2                       # parallel, both repos -> green
```

The parallel run is the one that found the stack limit: libtest spawns tests on
2 MiB threads and a guest call + engine + hook chain overflowed, aborting the
binary. `.cargo/config.toml` now sets `RUST_MIN_STACK=16777216`, so both the
serialised gate and a plain `cargo test --workspace` pass.

## Third gate

After wave 2 (email hub, wasm job queue, observability module), wave 6 (redis,
sqlx, the three narrowed surfaces) and the first 7.1 slice:

```
cargo test --workspace -j 2 -- --test-threads=1  # FerrisCore      -> no FAILED, no failures:
cargo test --workspace -j 2 -- --test-threads=1  # FerrisFramework -> no FAILED, no failures:
```

Touched crates re-run individually on the same tree: `ferris-db` 93,
`ferris-document` 315, `ferris-auth` 142, `ferris-api` 419, `ferris-schema` 212,
`ferris-core` 211+, `ferris-wasm` 257 + all integration targets,
`ferris-server` 282, `ferris-email` 57, `ferris-jobs` 45, `ferris-scheduler` 41,
`ferris-appd` 5, `ferris-integrations` 72.

## Earlier gate (second run)

After waves 3.6, 3.8, 3.9 and the scheduler-before-boot move:

```
cargo test --workspace -j 2 -- --test-threads=1  # FerrisCore      -> no FAILED, no failures:
cargo test --workspace -j 2 -- --test-threads=1  # FerrisFramework -> no FAILED, no failures:
```

Commits covered: Core `5d3f9b7`, `67faef0`, `831dbe4`; Framework `292d35e`,
`7546797`, `de7e6fb`, `3bbfe32`.

## Earlier gate (first run)

On 2026-12-11, branch `feature/architecture-waves`, with waves 0, 1, 3.1, 3.2,
3.3, 3.4, 3.5, 3.7, 3.11, 3.12, 4 (email/report/scheduler/website), 5, 6 (first
item) and 7.2 applied:

```
cargo test --workspace -j 2 -- --test-threads=1   # FerrisCore   -> no FAILED, no failures:
cargo test --workspace -j 2 -- --test-threads=1   # FerrisFramework -> no FAILED, no failures:
```

Both commands printed only their completion markers (the gate greps only
failures, so an empty result is a pass). Every test target compiles:
`cargo test --workspace --no-run` builds **21** executables in Core and **54** in
Framework.

## Earlier whole-tree commands

Core (`FerrisCore`) on the committed tree:

- `cargo fmt --all -- --check` → **clean**
- The canonical gate is the Makefile's: `cargo test --workspace -j $(JOBS) --
  --test-threads=1` (tests serialised, build bounded). Under **unbounded** test
  parallelism two crates flake: `ferris-api` (SQLite) and `ferris-auth`, where
  `store::tests::customization::a_custom_field_written_through_the_doctype_reaches_effective_meta`
  hit `Database(PoolExhausted)` (ferris-api) and one auth test failed once in
  two full runs but passes 3/3 alone and in the crate suite. Both are resource
  contention in the harness, not logic: the serialised gate is the one CI runs.
- `cargo clippy -p ferris-core -p ferris-auth -p ferris-api -p ferris-db -p ferris-document --all-targets` → warnings only, all pre-existing
  style categories; no error, none introduced in the touched files.

Framework (`FerrisFramework`) on the committed tree:

- `cargo fmt --all -- --check` → **clean**
- `cargo test --workspace -j 2` → all targets `ok`, no failure
- `cargo clippy -p ferris-server -p ferris-wasm -p ferris-realtime -p ferris-website -p ferris-integrations --all-targets --all-features` → warnings only, pre-existing; the touched files add none

Commits:

- Framework `1a1d43f` (wave 0 + layout), then `29a7146`, `82b35e3`.
- Core `4eb044c` (wave 0 + layout), then `982c407`, `ae47188`.

