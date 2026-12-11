# Refactor progress — evidence log

Branch: `feature/architecture-waves` in both repositories.
Baseline: `develop` @ `921aebd` (Framework) and its sibling (Core).

Each entry records what changed, where, and the command that proves it. A wave
is only marked done when its gate ran green on the committed tree.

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
| 3.1 Custom fields (two tables) | OPEN | — |
| 3.2 `tab_version` decoder | OPEN | — |
| 3.6 Retry/backoff copies | OPEN | — |
| 3.7 Notification producers | OPEN | — |
| 3.8 DDL owners | OPEN | — |
| 3.9 DocType metadata assembly | OPEN | — |
| 3.10 Permission copies | OPEN (the realtime one is fixed) | — |
| 3.11 Error→status maps | OPEN | — |

## Waves 1, 2, 4, 6, 7 — OPEN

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

## Commands run for the whole tree (final gate)

Core (`FerrisCore`) on the committed tree:

- `cargo fmt --all -- --check` → **clean**
- `cargo test --workspace -j 2` → every target green except `ferris-api` under
  **unbounded** test parallelism, where
  `store::tests::customization::a_custom_field_written_through_the_doctype_reaches_effective_meta`
  hit `Database(PoolExhausted)`; the same test passes alone and the whole crate
  passes with `--test-threads=8` (**423 passed, 0 failed**). This is a
  pre-existing harness/pool limit, not a logic failure; recorded as a known
  flake.
- `cargo clippy -p ferris-core -p ferris-auth -p ferris-api -p ferris-db -p ferris-document --all-targets` → warnings only, all pre-existing
  style categories; no error, none introduced in the touched files.

Framework (`FerrisFramework`) on the committed tree:

- `cargo fmt --all -- --check` → **clean**
- `cargo test --workspace -j 2` → all targets `ok`, no failure
- `cargo clippy -p ferris-server -p ferris-wasm -p ferris-realtime -p ferris-website -p ferris-integrations --all-targets --all-features` → warnings only, pre-existing; the touched files add none

Commits:

- Framework `1a1d43f` (wave 0 + layout), then `29a7146`, `82b35e3`.
- Core `4eb044c` (wave 0 + layout), then `982c407`, `ae47188`.

