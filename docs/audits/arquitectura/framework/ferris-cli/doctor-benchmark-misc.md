# ferris-cli/doctor-benchmark-misc — architecture audit

## 1. Scope

This front is the tail of the `ferris-cli` command tree: the health report (`doctor/`),
the benchmark command (`benchmark/`), and the seven leaf commands that did not belong to
another front (`db_map`, `generate`, `info`, `role_permissions`, `shell`, `version`, and
the command catalogue `commands/mod.rs`). 22 files, 4,009 lines.

What the slice does:

- **`commands/mod.rs`** is the whole clap surface: the `Commands` enum and every
  `*Args`/`*Command` type for all 22 subcommands (646 lines), with `mod` declarations and
  three re-exports (`SiteArgs`, `SiteCommand`, `init`-time helpers elsewhere).
- **`doctor/`** is `ferris doctor`: 19 checks (`checks.rs` 992 lines), the feature-matrix
  check (`features.rs`), the migration-directory probe (`migrations.rs`), the report
  printer (`report.rs`), the entry point (`run.rs`), the value type (`health.rs`) and the
  tests (`tests.rs` 318 lines).
- **`benchmark/`** is `ferris benchmark`: five scenarios (API HTTP, database `SELECT 1`,
  Redis publish, job enqueue, Typst render), the outcome/percentile maths (`outcome.rs`),
  the concurrency policy (`concurrency.rs`), the remote-Redis guard (`redis.rs`) and the
  dispatcher (`run.rs`).
- **`db_map.rs`** is the single string→`ferris_core` database mapping, used by `serve`,
  `migrate`, `tenant`, `doctor`, `benchmark`, `version` and `role_permissions`.
- **`info`, `shell`, `version`, `generate`, `role_permissions`** are leaf commands.

Wiring: `main.rs` dispatches every command by hand (`FerrisFramework/ferris-cli/src/main.rs:138-166`),
after the zone was resolved with `context::detect` (`main.rs:82`) and the enclosing site
was applied with `context::prepare` (`main.rs:133`). `doctor` is only reachable when the
`wasm` feature is on (`FerrisFramework/ferris-cli/src/commands/mod.rs:111-112` and
`main.rs:162-163`). Nothing outside `ferris-cli` consumes this slice: `commands::benchmark::DEFAULT_CONCURRENCY`
is used by `commands/mod.rs:436`, `commands::doctor::run` only by `main.rs:163`.

Sibling reports already own adjacent pieces and are cross-referenced instead of
re-reported: `root-config.md` F3/F11 (feature-mismatch rule, layout predicates),
`site-dev-ops.md` F8/F15 (`default_appd_binary`, `[features]` gate table),
`apps-plugins.md` F19 (`app_catalogues`/`app_hooks` naming).

## 2. Published API surface

The slice publishes almost nothing across a crate boundary; its surface is the CLI
itself. `commands` is `pub` (`ferris-cli/src/lib.rs:8`), so the `Commands` enum, the
`*Args` types and the two command `run` functions are technically public.

| Item | File:line | Real consumer |
|---|---|---|
| `Commands` + 19 `*Args` types + 8 command/value enums | `FerrisFramework/ferris-cli/src/commands/mod.rs:48-646` | `main.rs:138-166` (dispatch), `context.rs:246-415` (zone check + name) |
| `commands::db_map::{core_database, parse_database_type, parse_ssl_mode}` (`pub(crate)`) | `FerrisFramework/ferris-cli/src/commands/db_map.rs:96,58,75` | `serve.rs:326`, `migrate.rs:19,115`, `doctor/checks.rs:395,489,570,903`, `benchmark/scenarios.rs:79`, `version.rs:9`, `role_permissions.rs:21`, `tenant.rs`, `site/*` |
| `commands::db_map::{database_types, ssl_modes}` | `db_map.rs:40,45` | `config.rs` error text only |
| `commands::db_map::{is_sqlite, sqlite_file}` (`cfg(any(test, feature = "wasm"))`) | `db_map.rs:120-131` | `doctor/checks.rs:371-374` and `db_map` tests |
| `commands::benchmark::DEFAULT_CONCURRENCY` | `FerrisFramework/ferris-cli/src/commands/benchmark/mod.rs:32` | `commands/mod.rs:436` (`#[arg(default_value_t = …)]`) |
| `commands::benchmark::run` | `benchmark/mod.rs:33` | `main.rs:160` |
| `commands::doctor::run` | `FerrisFramework/ferris-cli/src/commands/doctor/mod.rs:15` | `main.rs:163` |
| `doctor::{checks,features,health,migrations,report}` | `doctor/mod.rs:8-13` | private (`mod`, `pub(super)`) — correct |
| `commands::{generate,info,role_permissions,shell,version}::run` | each file, `pub fn run` | `main.rs:150-165` |

What is correctly **not** re-implemented, and must stay so:

- The compiled feature **value** is the server's: `doctor/features.rs:18` calls
  `crate::features::compiled()`, which delegates to `ferris_server::host_features::compiled()`
  (`ferris-cli/src/features.rs:114-116`), and a test pins equality
  (`features/tests.rs:40-45`). Doctor adds no vocabulary of its own beyond the label.
- The `[features]` mismatch **rule** is `crate::features::mismatches` (`doctor/features.rs:19`),
  the same function `serve.rs:165` uses to refuse boot; doctor does not re-derive it.
- `role_permissions` writes through `ferris_auth::docperm::DocPermStore`
  (`FerrisFramework/ferris-cli/src/commands/role_permissions.rs:14,23`), the same store the
  REST builder uses — one row owner, as documented (`FerrisCore/ferris-auth/src/docperm.rs:18-29`).
- The benchmark does not talk to the database or Redis through a hand-rolled protocol: it
  uses `ferris_db::create_pool`, `ferris_jobs::JobQueue` and `redis::Client`
  (`benchmark/scenarios.rs:92,180,138`). There is **no SQL runner** in this front: `shell`
  re-executes `ferris` (`shell.rs:88-90`), `db_map` only maps config, and the only literal
  SQL is one fixed count (F7). The System Console/`ReportEngine` rule (`AGENTS.md` §2) is
  therefore not violated; it is *bypassed* once, not duplicated.

Errors: every command returns `anyhow::Result` and `main.rs:168-171` turns it into
`error!("Command failed: {e:?}")` + exit 1. Only `db_map` builds typed errors on purpose
(`anyhow::anyhow!` naming the accepted spellings, `db_map.rs:64-70,81-87`).

## 3. Internal structure map

```
ferris-cli/src/commands/
├── mod.rs                 646  clap surface: Commands + every Args/Command type
├── db_map.rs              246  string → ferris_core::DatabaseConfig (tables + tests)
├── generate.rs            304  wit/schema/typescript/templates generators
├── info.rs                195  version/features/runtime/wasm/toolchain/project report
├── role_permissions.rs     98  DocPerm list/set/delete over DocPermStore
├── shell.rs               199  REPL over the CLI itself + `sh -c` escape
├── version.rs              59  version-anchor anchor/verify (Ed25519)
├── benchmark/
│   ├── mod.rs              36  module docs + re-exports
│   ├── run.rs              43  `--what` dispatcher
│   ├── scenarios.rs       293  five measurements
│   ├── outcome.rs         111  samples/percentiles/report
│   ├── concurrency.rs      38  clamp + run id
│   ├── redis.rs            48  local-Redis guard
│   └── tests.rs           141  outcome/percentile/clamp/guard tests
└── doctor/
    ├── mod.rs              18  module docs + `pub use run`
    ├── run.rs              55  builds the 19-check vector, exit code
    ├── checks.rs          992  every check: toolchain, layout, services, secrets
    ├── features.rs         45  compiled vs configured
    ├── migrations.rs       82  migrations/ probe (enum + check)
    ├── report.rs           33  stdout report
    ├── health.rs            9  HealthCheck value
    └── tests.rs           318  tests for 4 of the checks + migrations
```

Layout rule: every module in this front is either a leaf `Name.rs` or a folder with
`Name/mod.rs`; there is no `Name.rs` + `Name/` pair anywhere under `commands/`
(`for d in */; do [ -f "${d%/}.rs" ] && echo MIXED; done` → empty). `benchmark/mod.rs` and
`doctor/mod.rs` declare children and re-export only `run` (+ `DEFAULT_CONCURRENCY`), which
is the rule applied correctly. The exception is `commands/mod.rs` itself (F9).

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | contract-drift | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:738`, `commands/mod.rs:111` | `doctor` is compiled out of `api`-only builds because it borrows `build`/`dev` helpers | The report AGENTS §2 names as the feature-matrix surface does not exist in the minimal build | Ungate doctor; move the two helpers |
| F2 | P1 | duplication/coupling | `FerrisFramework/ferris-cli/src/commands/doctor/run.rs:20` | Layout checks run against `current_dir()`, not the resolved zone dir | False critical failures in any app/site subdirectory | Pass `Zone`/`zone.dir` into doctor |
| F3 | P1 | coupling | `FerrisFramework/ferris-cli/src/commands/benchmark/scenarios.rs:200` | CLI reproduces `ferris-jobs`' private `queue:<name>` key | A rename in jobs silently leaves durable jobs in Redis | Publish a purge/`zset_key` on `JobQueue` |
| F4 | P2 | layering | `FerrisFramework/ferris-cli/src/commands/benchmark/scenarios.rs:86` | Benchmark builds its own pool and rewrites `max_connections`; writes to Redis regardless of `[features]` | The number measures a pool/queue the server never builds | Reuse the server pool policy; gate the write scenarios |
| F5 | P2 | error-handling | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:388`, `:443` | `critical` is set on success / cleared on failure | An unreachable Postgres exits 0; a passing SQLite check is "critical" | Set `critical` from "blocks boot", never from the result |
| F6 | P2 | duplication | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:21`, `FerrisFramework/ferris-cli/src/commands/info.rs:71` (and 3 more pairs) | `info` and `doctor` present the same four facts | Wording/policy changes must be made twice | One formatter per fact, two renderers |
| F7 | P2 | coupling | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:930` | Hardcodes `tab_version` and sniffs driver error strings | Core owns the table, its lazy creation and the absence semantics | `ferris_document::versioning::count(...)` |
| F8 | P2 | layering | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:591` | Secret scan runs in the CLI as a synthetic System Manager, 10k rows | A maintenance policy owned by the secret module lives in a health check | Core publishes `secret::stale_values(&Db)` |
| F9 | P2 | fragmentation | `FerrisFramework/ferris-cli/src/commands/mod.rs:43` | 646-line args hub contradicts the `site/args.rs` rule stated in it | Every command's surface is in one file, `cfg`-attributed per variant | `commands/<name>/args.rs` |
| F10 | P2 | contract-drift | `FerrisFramework/ferris-cli/src/context.rs:206`, `:322` | `benchmark` is allowed in a site zone but never gets the site's config | Same directory, two instances: doctor/info use the site, benchmark the bench | Add `Commands::Benchmark(_)` to the site rewrite arm |
| F11 | P2 | test-gap | `FerrisFramework/ferris-cli/src/commands/doctor/tests.rs:2` | 13 of 19 checks have no test, including the layout, toolchain and DB ones | F2/F5 would have been caught | Cover layout, WIT, DB skip paths, appd |
| F12 | P3 | docs-drift | `FerrisFramework/ferris-cli/src/commands/mod.rs:560`, `FerrisFramework/ferris-cli/src/commands/role_permissions.rs:82` | `--help` promises field restriction; the command warns it is skipped | Operators trust the help over the warning | Say "field-level rows are skipped" |
| F13 | P3 | test-gap | `FerrisFramework/ferris-cli/src/commands/doctor/tests.rs:248` | The SQLite test recomputes the implementation formula | Both sides can drift together and stay green | Assert literals |
| F14 | P3 | dead-code | `FerrisFramework/ferris-cli/src/commands/shell.rs:45`, `FerrisFramework/ferris-cli/src/context.rs:327` | Shell cannot express quoted args; prepare's `Shell` arm is moot | `ferris shell config set k "a b"` is impossible; the rewrite is wasted | Parse with `shlex`; drop the arm |
| F15 | P3 | dead-code | `FerrisFramework/ferris-cli/src/commands/generate.rs:3`, `:126` | `--what schema/typescript` writes empty artifacts from an empty registry | A generator that structurally cannot see app doctypes | Error like `api/models/routes`, or read the WIT |

### P1 details

- **F1 [P1] `ferris doctor` does not exist in the build where the feature matrix matters** — `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:738`
  Quote: `let package = crate::commands::build::package_name(cwd).unwrap_or_default();`
  and `FerrisFramework/ferris-cli/src/commands/mod.rs:111`
  Quote: `#[cfg(feature = "wasm")]`
  (which gates `Doctor,` at `mod.rs:112`, mirrored by `main.rs:162-163`.)
  Why: `app_component_target` borrows `commands::build::package_name` and
  `commands::dev::target_dir` (`checks.rs:738-743`), both of which only exist behind
  `wasm` (`mod.rs:15-16,21-22`), so the whole command inherits the gate. The consequence
  is that `cargo build -p ferris-cli --no-default-features --features api` — a deployment
  AGENTS §2 documents — ships a binary with no `doctor`, although §2 says "`ferris doctor`
  reports the matrix as critical" and "`ferris doctor` checks `ferris-appd`/`cgroup_root`",
  and `features.rs:17-22` lists `doctor` as one of its three callers. The minimal build is
  exactly the one whose operator needs "what did this binary compile" answered by the
  binary. Secondary drift: `context::catalogue` still lists `doctor` in every zone
  (`context.rs:194,209,213,215`) and `compiled_in` does not know about the gate
  (`context.rs:166-169`), so "Available here: …" names a command clap will reject.
  Fix: move `package_name`/`target_dir` to the non-gated `wasm_target`/`project` modules
  and drop the `cfg` from `doctor`; keep only the component-target branch of
  `check_wasm_target` behind `wasm`, or report "no app component in this build".

- **F2 [P1] `doctor` applies the layout predicates to the wrong directory** — `FerrisFramework/ferris-cli/src/commands/doctor/run.rs:20`
  Quote: `let cwd = std::env::current_dir()?;`
  and `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:12`
  Quote: `fn is_site_dir(cwd: &Path) -> bool {`
  Why: every layout check receives that `cwd` (`run.rs:26-30,43-44`) and decides "bench
  root / site / app" from it (`checks.rs:148,181-249,257-273`), while the zone that
  already answered the question — and decided that `doctor` may run here — is
  `context::detect`, which walks ancestors (`context.rs:93-124,432-444`). Because
  `main.rs:129` only `cd`s to `config.source.project_dir` (the invocation directory,
  `config/load.rs:18-21,45`), the two answers differ as soon as the operator is one level
  below the app or site root: from `apps/billing/src`, `check_cargo_toml` demands
  `Cargo.toml` (critical, `checks.rs:171-177`), `check_project_structure` demands `src/`
  inside `src/` (critical, `checks.rs:229-241`) and `check_wit_version` demands
  `wit/ferris.wit` there (critical, `checks.rs:274-282`); from `sites/acme/private` the
  same three fail because `site_config.json` is not in that directory
  (`checks.rs:12-14,207`). `ferris dev`, `ferris migrate` and `ferris serve` work in those
  directories, so `doctor` exits 1 ("3 critical checks failed", `run.rs:49-52`) on a layout
  the rest of the CLI accepts. `root-config.md` F11 already flags that the predicates are
  duplicated; this is the behavioural consequence, and F11 below is why no test caught it.
  Fix: pass `Zone` (or `zone.dir()`) to `doctor` and drop `is_site_dir`, `cwd == bench_root`
  and the `apps`+`sites` signature (`checks.rs:186`) in favour of the zone's.

- **F3 [P1] The benchmark reproduces `ferris-jobs`' private Redis key to clean up after itself** — `FerrisFramework/ferris-cli/src/commands/benchmark/scenarios.rs:200`
  Quote: `let key = format!("queue:{queue_name}");`
  and `FerrisFramework/ferris-jobs/src/queue/core/mod.rs:106`
  Quote: `format!("queue:{queue}")`
  Why: `zset_key` is a private method of `JobQueue` (`ferris-jobs/src/queue/core/mod.rs:105-106`);
  the CLI never sees it, so it re-types the format to `DEL` the sorted set it just filled
  (`scenarios.rs:200-212`). That is a cross-crate reach-in through a naming convention, not
  an API: rename the key, add a prefix, or shard by database and the benchmark leaves
  `iterations` durable jobs in whatever Redis it was pointed at — the exact outcome the
  module's own docs say it fixed (`benchmark/mod.rs:20-24`), reachable again by an
  unrelated change in another crate. The queue name is per-run (`concurrency.rs:33-38`),
  so a leaked set is also unreachable by name. Fix: give `JobQueue` a `purge()` (or an
  `enqueue_probe()` that registers for deletion), and let the benchmark call it.

### P2/P3 details

- **F4 [P2] The benchmark measures a database pool and a Redis the server would not configure** —
  `FerrisFramework/ferris-cli/src/commands/benchmark/scenarios.rs:86`,
  `FerrisFramework/ferris-cli/src/commands/serve.rs:329`. `benchmark_database` rewrites the
  pool size to the worker count (`max_connections.max(concurrency)`) and never sets the
  server minimum or consults `effective_max_connections`, while `serve::database_config`
  does (`serve.rs:326-330`). A `--what database` p95 therefore describes a pool that no
  `ferris serve` builds. On the Redis side, `benchmark_realtime` and `benchmark_jobs` write
  whenever a URL is configured, without consulting `config.features.realtime/jobs`
  (`scenarios.rs:122-136,158-173`); turning a subsystem off in `[features]` does not stop
  the benchmark from publishing into it. The write guard that does exist is only about
  locality (`benchmark/redis.rs:34-47`).
- **F5 [P2] `critical` is inverted in `check_database`** —
  `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:388`
  (`critical: existed` for the SQLite branch) and
  `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:443` (`critical: false`
  when a configured Postgres/MySQL is unreachable), against `run.rs:49-51`, which exits
  non-zero only for `!passed && critical`. The module doc says external services are
  "reported without failing the run" (`doctor/mod.rs:4-6`), so `false` is the intent and the
  SQLite `existed`/Postgres success branch is the outlier: a *passing* check cannot be
  "critical", and the summary's "Critical failures" count (`report.rs:21,26`) changes with
  the file's existence rather than with a problem. One predicate, one meaning.
- **F6 [P2] `info` and `doctor` are two renderers of four identical facts** — budgets
  (`FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:21-32` vs
  `FerrisFramework/ferris-cli/src/commands/info.rs:71-75`), worker stack
  (`checks.rs:38-64` vs `info.rs:31-45`), toolchain versions (`checks.rs:66-98` vs
  `info.rs:91-105`), feature matrix (`doctor/features.rs:17-44` vs `info.rs:53-64`). Both print
  `config.wasm.policy_summary()` + `backtraces` and both print
  `worker_stack_mb`/`bytes`/`below_default_warning`. A wording or policy change has to be
  made in two files whose only difference is `✓ PASS` versus `  `. Fix: one
  `diagnostics` value rendered by `report.rs` and `info.rs`.
- **F7 [P2] The version-log check owns Core's table name and absence semantics** —
  `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:930` embeds
  `"SELECT COUNT(*) AS n FROM tab_version"` and
  `doctor/checks.rs:940` matches the driver's error text against four substrings
  (`"exist"`, `"such table"`, `"undefined"`, `"no such"`) to mean "not created yet". Core
  keeps `pub(crate) const TAB_VERSION` (`FerrisCore/ferris-document/src/versioning.rs:10`)
  and creates the table lazily, and it already exposes `collect_tips(&Db)`
  (`FerrisCore/ferris-document/src/version_anchor.rs:37`). The 1,000,000-row / `version_days
  == 0` threshold (`checks.rs:968`) is a retention policy number that exists only here.
  Fix: `ferris_document::versioning::count_versions(&Db) -> Result<Option<u64>>` plus a
  Core-owned "too many rows, no retention" predicate.
- **F8 [P2] The secret maintenance scan is implemented inside a health check** —
  `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:590-592` registers the compiled catalogue and fabricates
  `User::system_user("doctor", "Doctor")` with `roles = ["System Manager"]`, then lists up
  to 10,000 rows of every DocType with a `Secret` field (`checks.rs:598-633`). Three
  problems in one: the role name is a CLI literal (Core's RBAC owns it), the limit means an
  install with >10k rows can report "every stored secret is encrypted" while stale rows
  remain past the cap, and the process is mutated for a read-only report
  (`register_compiled_doctype_catalog`). The answer belongs to
  `ferris_core::secret` (which already owns `is_secret_envelope` and
  `keyring_from_config`, used at `checks.rs:560,625`).
- **F9 [P2] `commands/mod.rs` is a 646-line argument hub that violates its own rule** —
  `FerrisFramework/ferris-cli/src/commands/mod.rs:43` states the rule — "the site
  subcommand tree lives with its module (`site/args.rs`): this file declares the command
  surface, not each command's whole argument list" — and the
  `site` module does keep its tree in `commands/site/args.rs`; every other command's
  arguments are still declared in `mod.rs:121-646` (19 `*Args` structs + 8 enums), each
  preceded by its own
  `#[cfg(feature = "wasm")]` for the five `wasm` commands. Adding a flag to `benchmark`
  or `doctor` edits the hub, not the command. Fix: `commands/<name>/args.rs` (or
  `commands/args/<name>.rs`), leaving `mod.rs` with `mod` declarations, the `Commands`
  enum, `pub use` and the cross-command helpers it already owns.
- **F10 [P2] A site zone advertises `benchmark` but never points it at the site** —
  `FerrisFramework/ferris-cli/src/context.rs:206` lists `"benchmark",` in `Zone::Site`, and `prepare`'s rewrite arm
  (`context.rs:322-337`) covers `migrate`, `backup`, `restore`, `shell`, `role-permissions`,
  `info`, `config`, `version` and `doctor` — not `benchmark`. From `sites/acme`,
  `ferris benchmark --what database` therefore measures the bench's database and Redis
  while `ferris doctor` two lines later checks the site's. Fix: add
  `Commands::Benchmark(_)` to the arm (or remove `benchmark` from the site catalogue).
- **F11 [P2] Thirteen of nineteen checks have no test** —
  `FerrisFramework/ferris-cli/src/commands/doctor/tests.rs:2` imports only
  `check_logs_dir, check_redis, check_sqlite_single_writer, check_worker_stack,
  redis_required` (plus `check_features` and the migrations probe), so
  `grep -c '<check>' ferris-cli/src/commands/doctor/tests.rs` returns 0 for
  `check_rust_toolchain`, `check_cargo`, `check_cargo_toml`, `check_project_structure`,
  `check_config_files`, `check_wit_version`, `check_locales`, `check_wasm_budgets`,
  `check_process_apps`, `check_database`, `check_version_log`, `check_secret_fields` and
  `check_wasm_target`. Those include the three layout checks, the toolchain checks, the WIT
  contract, budgets, appd and both DB-scanning checks — every check that answers
  differently per directory, which is why F2 and F5 are unnoticed. `check_database`
  and `check_secret_fields` also have skip paths (`checks.rs:397-404,581-588`) that no test
  exercises.
- **F12 [P3] `--permlevel`'s help contradicts the command's own warning** —
  `FerrisFramework/ferris-cli/src/commands/mod.rs:560` says `restricts the fields declared at that level (read and write)`,
  while `role_permissions.rs:81-83` warns "permlevel {permlevel} rows are stored but not
  translated by the engine (field-level checks do not exist yet)", and Core agrees that a
  non-zero `DocPerm` level is skipped (`FerrisCore/ferris-api/src/authz/tests/install.rs:167-184`,
  "permlevel_rules_are_reported_not_translated"). The help text should describe the row
  that is written, not a restriction the boot ignores.
- **F13 [P3] The SQLite test mirrors the implementation instead of asserting a value** —
  `FerrisFramework/ferris-cli/src/commands/doctor/tests.rs:248-249` recomputes `ferris_db::effective_max_connections(..)` and
  `SERVER_MIN_CONNECTIONS.min(effective)` and then asserts the message built from those
  same values (`tests.rs:250-263`). If both the check and the test are edited together the
  test still passes; the clamp contract (§5, row "Pool policy") needs literals.
- **F14 [P3] The shell cannot express a quoted argument, and its site rewrite is wasted** —
  `FerrisFramework/ferris-cli/src/commands/shell.rs:45` tokenises with `split_whitespace()`, so
  `ferris shell config set key "a b"` becomes three arguments and a path with a space is
  unusable; `context.rs:327` rewrites the config for `Commands::Shell(_)`, but the REPL
  dispatches by spawning `current_exe` (`shell.rs:88-90`) in the same working directory,
  which re-derives the zone and re-applies the site itself. The editorial comment above the
  arm (`context.rs:322-323`) is true for the DB commands and false for the shell.
- **F15 [P3] `generate schema|typescript` writes an empty artifact by design** —
  `FerrisFramework/ferris-cli/src/commands/generate.rs:3-10` advertises "Real generators" and then documents that the registry is
  empty in the CLI process; `generate.rs:125-131` warns and writes
  `config/schema.json` with `"doctypes": []` and a `generated.ts` with no interfaces
  (`generate.rs:270-272`). `--what all` includes both (`generate.rs:25-30`). `api`, `models`
  and `routes` already fail loudly (`generate.rs:58-66`); these two should take the same
  path, or be generated from the app's WIT descriptor, which is where the doctypes are.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Also owns it | Verdict |
|---|---|---|---|
| Compiled feature set | `FerrisFramework/ferris-server/src/host_features.rs:84` | `ferris-cli/src/features.rs:114` (delegates) | Correct: one source, pinned by `features/tests.rs:40-45`. Doctor's `features.rs` consumes it. |
| Feature→flag rule | `FerrisFramework/ferris-cli/src/features.rs:164` | `FerrisFramework/ferris-server/src/server/gating.rs:86` | Already `root-config.md` F3 / `site-dev-ops.md` F15. **No new finding here**: `doctor/features.rs:19` calls the CLI function, so doctor is not a third owner. |
| Database type / SSL-mode spelling | `FerrisCore/ferris-core/src/site/config.rs:468,492` | `FerrisFramework/ferris-cli/src/commands/db_map.rs:16,29` | **Two vocabularies.** db_map accepts `pg`, `verify_full`, `true` and strips separators; Core accepts only `verify-ca`/`verify-full`, defaults `""` to Postgres/Prefer and refuses `pg`. Same operator spelling works in `config/ferris.toml` and fails in `site_config.json`. Fix: Core publishes the parser and the CLI drops its two tables (§6). |
| Pool policy (min/effective) | `FerrisFramework/ferris-cli/src/commands/serve.rs:326-330` | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:488-499` | Doctor predicts the server's `min(SERVER_MIN_CONNECTIONS, effective)` and its own message describes the pool the server *will* build. Shared constant, duplicated formula (F6/F4). |
| `ferris-appd` location | `FerrisFramework/ferris-cli/src/commands/plugin_boot.rs:340`, `commands/dev/run.rs:328` | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:833-844` | Third copy (the first two are `site-dev-ops.md` F8). Doctor's variant also differs: it treats a non-file `FERRIS_APPD_BIN` as "missing" and falls back, where the spawn paths return it anyway and fail at spawn. Low impact, same fix. |
| "Where am I" (bench root / site / app) | `FerrisFramework/ferris-cli/src/context.rs:93-124` | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:12-14,181-194` | `root-config.md` F11 plus F2 here: context accepts a bench with `apps/` **or** `sites/` (`context.rs:113`), doctor demands both (`checks.rs:186`) and its logs check accepts either (`checks.rs:323`). |
| `tab_version` | `FerrisCore/ferris-document/src/versioning.rs:10` | `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:930` (and `ferris-api/src/router/versions.rs:136` inside Core) | Core keeps the constant private, so every reader re-types it (F7). |
| Job queue key layout | `FerrisFramework/ferris-jobs/src/queue/core/mod.rs:105-106` | `FerrisFramework/ferris-cli/src/commands/benchmark/scenarios.rs:200` | F3: a private convention copied to delete it. |
| `DocPerm` rows | `FerrisCore/ferris-auth/src/docperm.rs:20-29` | `commands/role_permissions.rs:23` (same store) and `/api/authz/role-permissions` | Correct: one store, one row shape; only the reload boundary differs and is documented (`role_permissions.rs:3-9,85-88`). |
| SQL execution | `/api/console/*` via `ferris_report::ReportEngine::run` (AGENTS §2) | `commands/doctor/checks.rs:930` (one fixed `SELECT COUNT(*)`) | Not a second runner: no user-supplied SQL, no DDL/DML, no evaluation. It should still go through Core's version-log API (F7). `shell` does not execute SQL; `db_map` maps config only. |

## 6. Proposed target structure

```
ferris-cli/src/commands/
├── mod.rs                    # mod decls + `Commands` enum + `pub use` only
├── args/<name>.rs            # one clap surface per command (site/args.rs precedent)
├── db_map.rs                 # thin shim over Core parsers (no spelling tables)
├── generate.rs               # leaf (unchanged), host-only variants error like api/models
├── info.rs                   # renders shared diagnostics
├── role_permissions.rs       # leaf (unchanged), --permlevel help matches the engine
├── shell.rs                  # shlex tokenisation; no site rewrite in context::prepare
├── version.rs                # leaf (unchanged)
├── diagnostics.rs            # NEW: worker stack, wasm policy, features, toolchain as values
├── benchmark/
│   ├── mod.rs                # `mod` + `pub use DEFAULT_CONCURRENCY, run`
│   ├── run.rs                # dispatch (unchanged)
│   ├── scenarios/            # api.rs, database.rs, realtime.rs, jobs.rs, print.rs
│   ├── pool.rs               # build the pool through the serve policy
│   ├── outcome.rs            # (unchanged)
│   ├── concurrency.rs        # (unchanged)
│   ├── redis.rs              # (unchanged)
│   └── tests.rs              # + scenario-level tests against a scratch pool
└── doctor/
    ├── mod.rs                # `pub use run`, no wasm gate
    ├── run.rs                # takes `&Zone` (or zone dirs), not `current_dir()`
    ├── checks/
    │   ├── toolchain.rs      # rustc/cargo/rustup/wasm target (target branch cfg'd)
    │   ├── layout.rs         # consumes Zone; no is_site_dir / bench signature
    │   ├── services.rs       # database, redis, sqlite single-writer
    │   ├── features.rs       # (unchanged) delegates to crate::features
    │   └── secrets.rs        # calls Core's stale-secret scan, no synthetic user
    ├── migrations.rs         # (unchanged)
    ├── report.rs             # one renderer, also used by `info`
    ├── health.rs             # (unchanged)
    └── tests.rs              # one test per check, at least per critical check
```

Visibility changes: `doctor::{checks,features,migrations,report}` stay `pub(super)`;
`doctor::run` stays the only export; `db_map` stays `pub(crate)` and loses the duplicate
tables once `ferris-core` publishes `DatabaseType::parse` / `SslMode::parse`
(single spelling set, one error taxonomy). `benchmark` keeps publishing only
`DEFAULT_CONCURRENCY` and `run`.

Ordering: F2 and F11 first (they are the same change — feed `Zone` in and test it), then
F1 (ungate), then F3/F4 (benchmark APIs), then F7/F8 (Core-owned facts), then F9/F6
(mechanical splits), then the P3s.

## 7. Risks and open questions

- **F2 is reasoned from the code path, not executed.** I read `main.rs:129`,
  `config/load.rs:18-45` and the three checks, and the conclusion (cwd = invocation dir,
  not zone dir) follows, but no `ferris doctor` was run (audit rules: no builds, no test
  suites). A one-line reproduction is `cd apps/<app>/src && ferris doctor`.
- **Which failures should be critical is a product decision.** `doctor` reports an
  unreachable configured Postgres and an unreachable Redis as non-critical
  (`checks.rs:443,709-717`) while `serve` will fail on both; if the intent is "doctor
  passes when serve would boot", both become critical and `check_database`'s `existed`
  flag disappears. AGENTS §2 does not settle it; F5 only demands one meaning for the flag.
- **Whether the CLI should own a string-typed `DatabaseConfig` at all** is
  `root-config.md` F1/F2's territory. The db_map duplication's cleanest fix (Core publishes
  the parser) is compatible with both outcomes, but if the CLI type is deleted the mapping
  disappears with it.
- **The benchmark could be a separate binary/crate.** It owns a tokio runtime, a database
  pool and a Redis client, none of which the command surface needs; keeping it in
  `ferris-cli` is what forces the third appd copy and the queue-key reach-in. Out of scope
  to decide here.
- **`role_permissions`' restart boundary is documented, not defended.** The command writes
  `tabDocPerm` while a server is running and says so (`role_permissions.rs:3-9,85-88`); the
  only risk is that a CLI edit and a concurrent REST edit race on the same
  `(doctype, role, permlevel)` key. Core's store upserts by natural key
  (`FerrisCore/ferris-auth/src/docperm.rs:118-123`), so the last writer wins — acceptable,
  worth stating in the docs page instead of the module.
- **Not verified:** no command was executed; the Core/ferris-jobs claims are read-only
  (files cited), and the `--no-default-features --features api` doctor absence is inferred
  from the `cfg` attributes, not from a build.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/db_map.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/generate.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/info.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/role_permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/shell.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/version.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/benchmark/concurrency.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/benchmark/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/benchmark/outcome.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/benchmark/redis.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/benchmark/run.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/benchmark/scenarios.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/benchmark/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/doctor/checks.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/doctor/features.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/doctor/health.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/doctor/migrations.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/doctor/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/doctor/report.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/doctor/run.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/doctor/tests.rs
