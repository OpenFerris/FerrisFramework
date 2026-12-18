# ferris-cli/root-config — architecture audit

## 1. Scope

`ferris-cli` is the `ferris` binary plus a library surface (`ferris-cli/Cargo.toml:14-16`,
`FerrisFramework/ferris-cli/src/lib.rs:1-22`). This front covers the root modules of the
crate (`context`, `features`, `framework`, `project`, `runtime`, `wasm_target`), the whole
`config/` tree and its tests, and the two integration tests. 26 files, 4,547 lines.

What the slice does:

- **`config/`** parses `config/ferris.toml` into `CliConfig`, applies environment
  overrides, and is the only place the *file* schema is declared.
- **`context.rs`** decides which commands exist in the directory the process stands in
  (`Zone`), before clap parses.
- **`features.rs`** is the CLI-side view of the compile-time feature matrix.
- **`runtime.rs`** builds every tokio runtime the CLI uses.
- **`framework.rs`** locates the framework installation to copy `ferris.wit` from.
- **`wasm_target.rs`** resolves the component target triple for one app.
- **`project.rs`** is the shared filesystem helper set for the commands.

Wiring: `main.rs` is the only caller of the root modules, in this order — zone from argv
(`main.rs:80-82`), clap restriction and check (`main.rs:83-89`), `CliConfig::load`
(`main.rs:102`), worker stack (`main.rs:108-112`), core keyring (`main.rs:119`),
`context::prepare` (`main.rs:133`), dispatch (`main.rs:138-166`). The crate depends on
`ferris-core`, `ferris-api`, `ferris-schema`, `ferris-document`, `ferris-jobs` and
`ferris-server` (`default-features = false`), with `wasm` adding `ferris-wasm` +
`ferris-appd` (`FerrisFramework/ferris-cli/Cargo.toml:66-86`). No other crate in either
workspace depends on `ferris-cli`; its only external consumers are its own integration
tests (`grep -rn "ferris_cli::" FerrisFramework FerrisCore` → 14 hits: 12 in
`ferris-cli/src/main.rs` and `ferris-cli/tests/*.rs`, 1 doc comment in
`ferris-server/src/server/settings.rs:33`).

## 2. Published API surface

`lib.rs` publishes eight modules plus argument re-exports:

| Item | File:line | Real consumer |
|---|---|---|
| `commands` (args + `run`) | `FerrisFramework/ferris-cli/src/lib.rs:8` | `main.rs:138`, `tests/plugins.rs:11`, `tests/process_apps.rs:15` |
| `config::CliConfig` | `FerrisFramework/ferris-cli/src/lib.rs:9,22` | every command, `tests/*` (`WasmConfig`, `AppRuntimeConfig`) |
| `context::{invocation_dir,detect,restrict,check,prepare,allowed,label,site_name,Zone}` | `FerrisFramework/ferris-cli/src/lib.rs:10` | `main.rs:81-133` only |
| `features::{compiled,describe,mismatches,validate,configured_summary,Feature,FeatureMismatch}` | `FerrisFramework/ferris-cli/src/lib.rs:11` | `serve.rs:125,165`, `doctor`, `info`, `config show` |
| `framework::{framework_root,FRAMEWORK_WIT}` | `FerrisFramework/ferris-cli/src/lib.rs:12` | `commands/new/command.rs:35`, `commands/generate.rs:91-93` |
| `project::{check_project_exists,parent_dir,copy_dir_all}` | `FerrisFramework/ferris-cli/src/lib.rs:13` | six commands (per its own docs, `project.rs:3-7`) |
| `runtime::{server_runtime*,block_on_runtime*,set/get_worker_stack_bytes}` | `FerrisFramework/ferris-cli/src/lib.rs:14` | `main.rs:112`, `serve.rs:281`, `migrate`, `doctor`, `benchmark` |
| `wasm_target` (all items `pub(crate)`) | `FerrisFramework/ferris-cli/src/lib.rs:15` | `commands/dev/project.rs:54`, `commands/build.rs` |

What is *not* re-implemented (correct, and must stay so):

- The compiled feature **value** is delegated: `features::compiled()` calls
  `ferris_server::host_features::compiled()` (`FerrisFramework/ferris-cli/src/features.rs:114-116`),
  and a test pins equality (`FerrisFramework/ferris-cli/src/features/tests.rs:40-45`).
- Roles are deliberately not validated (`features.rs:26-29`); the server owns `gate_roles`.
- The keyring is `ferris_core::secret::install_keyring_from_config` (`main.rs:119`).
- The server is started through `ServerSettings`/`Server::run`; the CLI does not mount
  routes or open its own listener (`serve.rs:172-186,274`).

What *is* re-implemented: the config **schema** and a second **loader** (F1/F2), the
feature-mismatch **rule** (F3), the **zone** question inside `doctor` (F11), and "is this a
project" in three places (F11).

## 3. Internal structure map

```
ferris-cli/src/
├── lib.rs            22   eight pub modules + arg re-exports
├── main.rs          232   clap `Cli`, malloc arena cap, boot order, dispatch
├── context.rs       637   argv `--dir` scan, Zone detect, allowance catalogue,
│                          restrict/check, per-command prepare, 148 lines of tests
├── features.rs      253   `Feature` enum, mismatch rule, operator wording
├── features/tests.rs 146  name-list sync, mismatch fixtures
├── framework.rs     105   framework root search + embedded WIT fallback
├── project.rs       143   Cargo.toml probe, parent_dir, recursive copy
├── runtime.rs       214   process-global worker stack + three runtime builders
├── wasm_target.rs   281   component triple precedence + artifact paths
└── config/
    ├── mod.rs        37   declares 13 siblings, re-exports, `mod tests`
    ├── types.rs     193   `CliConfig`, `EnvOverrides`, `ConfigSource`, redacting Debug
    ├── defaults.rs  100   the whole default tree in one literal
    ├── load.rs      443   discovery, `[db]` fold, toml merge, env overrides,
    │                      `DATABASE_URL` parser, `find_bench_root`
    ├── auth.rs      114   `[auth]` + redacting Debug + serde default fns
    ├── server.rs     46   `[server]` (host/port/workers/body/cors/tls/pki/url)
    ├── database.rs   51   `[database]`, `SERVER_MIN_CONNECTIONS`
    ├── files.rs      81   CLI `[files]` mirror + `to_core()`
    ├── redis.rs      37   `[redis]` + `redact_url`
    ├── runtime.rs   141   `[runtime] worker_stack_mb` + validation
    ├── wasm.rs       73   `[wasm] backtraces` + `[wasm.apps]` supervisor overrides
    ├── i18n.rs      284   `[i18n]` + merge of installed app catalogues
    ├── cli.rs        20   `[cli] unlock_source`
    ├── project.rs    13   `[project]` metadata
    └── tests.rs     337   merge/round-trip/redaction/URL fixtures
tests/
├── plugins.rs       332   boot publishes components, metadata, hooks refusals
└── process_apps.rs  212   appd spawn + RPC + hot replacement
```

`config/mod.rs` is the correct folder form (`mod.rs` declares children, logic in the
fragments). `features.rs` + `features/tests.rs` is the forbidden mixed form (F6).

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P0 | duplication/layering | `FerrisCore/ferris-core/src/config/load.rs:32`, `FerrisFramework/ferris-cli/src/config/load.rs:14` | Two loaders for one file format | One loader, published by Core |
| F2 | P1 | duplication | `FerrisFramework/ferris-cli/src/config/server.rs:6`, `commands/serve.rs:225` | Schema declared twice, joined by a 57-field hand map | Core models become `#[serde(flatten)]`-embedded or the only schema |
| F3 | P1 | duplication | `FerrisFramework/ferris-cli/src/features.rs:164`, `ferris-server/src/server/gating.rs:86` | Same rule twice, two wordings, mapping unpinned | One `FeatureFlags` iterator of enabled verticals |
| F4 | P1 | coupling | `FerrisFramework/ferris-cli/src/context.rs:213` | Standalone project cannot serve/run/migrate | Zone gains `Project` or app-in-bench vs standalone |
| F5 | P1 | coupling | `FerrisFramework/ferris-cli/src/framework.rs:71` | Cross-crate source-path reach-in + stale temp copy | `ferris-wasm` publishes the WIT bytes |
| F6 | P2 | fragmentation | `FerrisFramework/ferris-cli/src/features.rs:253` | `features.rs` + `features/` | `features/mod.rs` |
| F7 | P2 | dead-code | `FerrisFramework/ferris-cli/src/lib.rs:11`, `context.rs:128` | Public surface with no consumer | `pub(crate)` + real `pub use` |
| F8 | P2 | duplication | `FerrisFramework/ferris-cli/src/context.rs:168` | wasm-gated names listed twice | Derive from `Commands` variants |
| F9 | P2 | duplication | `FerrisFramework/ferris-cli/src/config/i18n.rs:23` | Locale list duplicates Core catalogues | Core publishes the built-in set |
| F10 | P2 | fragmentation | `FerrisFramework/ferris-cli/src/context.rs` (637 lines) | One command known in four places | `context/{mod,zone,catalogue,prepare}.rs` |
| F11 | P2 | duplication | `FerrisFramework/ferris-cli/src/context.rs:448`, `project.rs:17`, `commands/doctor/checks.rs:13` | Three "is this a project/site" predicates; doctor re-derives the zone | One predicate set on `Zone` |
| F12 | P2 | coupling | `FerrisFramework/ferris-cli/src/config/load.rs:24`, `main.rs:82` | Zone from `--dir`, config from `--config`; bench root derived twice | One `ConfigSource` produced by `context` |
| F13 | P2 | test-gap | `FerrisFramework/ferris-cli/tests/process_apps.rs:173` | Test rebuilds the worker by hand, bypassing `bootstrap` | Assert through `registry.replace` fed by `bootstrap` |
| F14 | P3 | docs-drift | `FerrisDocs/src/content/docs/cli/init-y-contexto.md:49-54` | Zone table is a manual copy of `catalogue()` | Generate or gate it |
| F15 | P3 | naming | `FerrisFramework/ferris-cli/src/features.rs:121`, `FerrisCore/ferris-core/src/host_features.rs:78-82` | Two renderings of one set | Use `Display` |
| F16 | P3 | docs-drift | `FerrisFramework/ferris-cli/src/framework.rs:15-22,54,70` | Documented order ≠ code order; duplicate comment | Fix the doc |
| F17 | P3 | portability | `FerrisFramework/ferris-cli/src/project.rs:52` | Unix-only call without `cfg` | `#[cfg(unix)]` or `fs::copy` fallback |
| F18 | P3 | fragmentation | `FerrisFramework/ferris-cli/src/runtime.rs:61-142` | Three near-identical builders | One builder + options struct |
| F19 | P3 | hygiene | `FerrisFramework/ferris-cli/src/lib.rs:1`, `main.rs:1` | Blanket `allow(unused_crate_dependencies)` | Per-item allow or none |

- **F1 [P0] Two config loaders for one file format** — `FerrisCore/ferris-core/src/config/load.rs:32`
  Quote: `pub fn load_from(dir: &std::path::Path) -> Result<Self> {`
  and `FerrisFramework/ferris-cli/src/config/load.rs:14`
  Quote: `pub fn load(config_file: Option<&str>, project_dir: Option<&str>) -> Result<Self> {`
  Why: the same `config/ferris.toml` is loaded by two independent implementations with
  different precedence (`FerrisCore` merges `ferris.toml` → `ferris.yaml` →
  `FERRIS_*` with `__` nesting, `load.rs:51-56`; the CLI merges a serialized default tree
  over one file and then applies ~14 flat variables plus two spellings of the secret key,
  `FerrisFramework/ferris-cli/src/config/load.rs:64,89-189`). The README's target §1.3
  names "a config loader" as a concept two crates must not both own. The Core loader has
  no caller in this repository (`grep -rn "load_from(" FerrisFramework FerrisCore` → the
  only non-test hit is `FerrisCore/ferris-core/src/config/load.rs:15`, `Config::load`
  calling it), so the dead one is the one in the bottom crate — the opposite of where the
  contract puts a primitive. The `[db] → [database]` alias exists only in the CLI
  (`load.rs:308`), so a file that is valid for the CLI is rejected by the Core loader, and
  the CLI's `FERRIS_SECRETS__KEY` special case (`load.rs:120-122`) exists only to paper
  over the second convention.
  Fix: keep one loader. Either `ferris-core` owns `load` and the CLI calls it (with
  `[cli]`/`[runtime]`/`[source]` as extra sections), or the Core loader is deleted and
  `ferris-core::Config` becomes a plain `Deserialize` type the CLI fills. Delete the
  other; no shim.

- **F2 [P1] The config schema is declared twice and joined by hand** — `FerrisFramework/ferris-cli/src/config/server.rs:6`
  Quote: `pub struct ServerConfig {`
  and `FerrisFramework/ferris-cli/src/commands/serve.rs:225`
  Quote: `trusted_proxies: vec![],`
  Why: every `[section]` of the file is a CLI-local struct (`config/{server,auth,database,files,redis}.rs`)
  that mirrors `ferris_core::Config`'s models, and `serve::build_core_config`
  (`serve.rs:208-265`) maps ~57 fields by hand. The mapping is lossy in a way no test can
  see: Core fields with no CLI counterpart are **hardcoded**, so they can never come from
  the config file — `trusted_proxies: vec![]` (`serve.rs:225`), `logging: Default::default()`
  and `telemetry: Default::default()` (`serve.rs:255-256`). A new Core field silently
  keeps its default, and a new CLI field silently never reaches the server. `FilesConfig`
  is the only section that admits the duplication and pays for it with a converter
  (`config/files.rs:35-52`) and an equality test (`config/tests.rs:182-194`).
  Fix: one schema. Make the CLI reuse the Core section types (`#[serde(default)]` on the
  Core structs) and keep only the genuinely CLI-only sections (`[cli]`, `[runtime]`,
  `[i18n]`, `[custom]`, `[source]`). A field can then never be unreachable.

- **F3 [P1] The feature-mismatch rule is implemented twice, with two vocabularies** — `FerrisFramework/ferris-cli/src/features.rs:164`
  Quote: `pub fn mismatches(config: &CliConfig, compiled: &HostFeatures) -> Vec<FeatureMismatch> {`
  and `FerrisFramework/ferris-server/src/server/gating.rs:86`
  Quote: `let flags = [`
  Why: the *value* is correctly delegated (F-note in §2), but the *rule* — which
  `[features]` flag is compared against which feature name, and what the operator is told
  — exists twice: `Feature::*` + `reason()` (`features.rs:70-152`) and gating.rs's
  `flags` array + `anyhow::bail!` (`gating.rs:86-111`). The names are pinned
  (`features/tests.rs:30-38`), but the **flag→feature mapping is not**: adding a vertical
  to `Feature::ALL`/`FEATURES` and forgetting `features.rs:165-181` (or `gating.rs:86-94`)
  leaves one of the two checks silently passing, which is exactly the failure the test
  comment warns about (`features/tests.rs:12-15`). Two wordings for one condition also
  means `ferris serve` and the embedded server explain the same operator mistake
  differently. AGENTS §2 sanctions "wording and mismatch check" in the CLI, so the
  contract — not only the code — is the thing to tighten here.
  Fix: publish the enabled verticals from Core, e.g.
  `FeatureFlags::enabled_verticals() -> impl Iterator<Item = (&'static str, &'static str)>`
  (key, feature), and let both layers iterate it. Then the two messages cannot disagree
  about *which* flags exist, only about prose.

- **F4 [P1] The zone model cannot represent the standalone project it scaffolds** — `FerrisFramework/ferris-cli/src/context.rs:213`
  Quote: `"dev", "build", "generate", "shell", "info", "doctor", "config",`
  Why: `detect` maps a standalone project to `Zone::App` (`context.rs:116-121`), and
  `ferris new --standalone` creates exactly that layout — its own `config/ferris.toml`,
  no `apps/`, no `sites/` (`commands/new/command.rs:50-58`,
  `commands/new/structure.rs:7-16`). Because `check` rejects any command missing from
  `allowed(zone)` (`context.rs:254-257`), a standalone project cannot run `ferris serve`,
  `ferris run` or `ferris migrate` at all: the layout that has a database config is the
  one zone whose command list omits every command that opens it. The comment in the module
  header only promises `dev` and `build` (`context.rs:13-15`), so this is a decision, but
  it makes the zone the wrong abstraction for the question "may this command run here".
  Fix: distinguish `Zone::App { bench: Some(..) }` from `Zone::Standalone` (or add a
  `project: bool`), and let the standalone zone carry `serve`, `run`, `migrate`.

- **F5 [P1] The CLI reaches into another crate's source tree for the WIT contract** — `FerrisFramework/ferris-cli/src/framework.rs:71`
  Quote: `const EMBEDDED_WIT: &str = include_str!("../../ferris-wasm/wit/ferris.wit");`
  Why: `ferris-wasm` owns `wit/ferris.wit`; the CLI binds itself to a *path inside that
  crate* at compile time, outside any published API, so moving the file breaks
  `ferris-cli` while `ferris-wasm` itself is unchanged. The fallback then materialises it
  in the system temp dir — `framework.rs:72-79` writes `$TMPDIR/ferris-framework/...`
  only `if !wit_file.is_file()`, so an upgraded binary keeps the **first** WIT it ever
  extracted and `ferris new` scaffolds a stale contract with no version key. Two
  processes extracting concurrently race on the same file.
  Fix: `ferris-wasm` publishes the contract as data (e.g.
  `ferris_wasm::WIT: &str` or a `CONTRACT` module), and the CLI writes it per-version
  (`<tmp>/ferris-framework-<version>`) or copies it from a path the installer records,
  instead of probing the source tree.

- **F6 [P2] Mixed module layout: `features.rs` + `features/`** — `FerrisFramework/ferris-cli/src/features.rs:253`
  Quote: `mod tests;`
  Why: the file owns a submodule directory, which README §2 forbids (`Name.rs` and
  `Name/` in the same parent). The crate does it correctly one directory over
  (`FerrisFramework/ferris-cli/src/config/mod.rs:36-37`), so two sibling modules follow
  two conventions. Fix: `features/mod.rs` declaring `mod tests;`, or move the tests
  inline.

- **F7 [P2] Public surface with no external consumer** — `FerrisFramework/ferris-cli/src/lib.rs:11`
  Quote: `pub mod features;`
  Why: `grep -rn "ferris_cli::" FerrisFramework FerrisCore` returns only `main.rs` and the
  crate's own tests, so the eight `pub mod`s and the arg re-exports (`lib.rs:8-22`) are
  API in name only. Inside them, `context::site_name` (`context.rs:128`) has no caller,
  and `Zone::Site.bench`/`Zone::App.bench`/`*::dir` are written by `detect` and read only
  by tests (`context.rs:97-121` vs `context.rs:543,562,580`). `Feature::Api/Web/Cms/
  Integrations/Wasm` are constructed only in `Feature::ALL` and never matched in any
  check (`features.rs:72-85` vs `features.rs:165-181`).
  Fix: `pub(crate)` for the internals, a deliberate `pub use` list for what `main` and
  the tests need, and delete the unused field/function.

- **F8 [P2] The wasm-gated command list is written twice** — `FerrisFramework/ferris-cli/src/context.rs:168`
  Quote: `!matches!(name, "dev" | "build" | "app" | "deploy")`
  Why: the same four names are gated one by one in `main.rs:141-155` with
  `#[cfg(feature = "wasm")]`. A fifth wasm-gated command added to `Commands` without
  editing `compiled_in` gets advertised by `--help` in a minimal build whose clap command
  does not contain it; the reverse leaves a real command hidden from `allowed`. Fix:
  derive both from one `Commands::name()` + `Commands::needs_wasm()` pair, or read the
  real subcommand list from `Cli::command()`.

- **F9 [P2] The built-in locale list duplicates Core's embedded catalogues** —
  `FerrisFramework/ferris-cli/src/config/i18n.rs:23`
  Quote: `const BUILTIN_LOCALES: [&str; 2] = ["en", "es"];`
  Why: `ferris-core` embeds exactly `EN_TOML`/`ES_TOML`
  (`FerrisCore/ferris-core/src/i18n/mod.rs:38-39`) and publishes no "which catalogues
  ship" query, so the CLI keeps the list by hand. A third embedded catalogue would be
  translatable by the engine but never advertised by `[i18n] supported` defaults or
  `ferris config show`, and the fallback in `normalized()` (`i18n.rs:74-76`) would keep
  returning two locales. Fix: Core exposes the built-in set; the CLI reads it.

- **F10 [P2] `context.rs` is a 637-line file with one command known in four places** —
  `FerrisFramework/ferris-cli/src/context.rs:172-415`
  Why: adding a command means editing `catalogue` (172), `command_name` (385),
  `prepare` (306) and, for wasm-gated ones, `compiled_in` (160) — four parallel matches
  over `Commands`, none exhaustive over the same concern. The file also mixes argv
  scanning (55), zone detection (93), the allowance catalogue (152-217), clap mutation
  (220), validation (246) and per-command site wiring (306). README §4 ("a 600+ line file
  with several unrelated concerns must be split") applies.
  Fix: `context/{mod,zone,catalogue,prepare}.rs`, with the catalogue keyed by a
  `Commands::name()` single match.

- **F11 [P2] "Is this a project / app / site" has three definitions, and `doctor`
  re-derives the zone** — `FerrisFramework/ferris-cli/src/context.rs:448`
  Quote: `let is_app_dir = dir.join("plugin.toml").is_file() || dir.join("Cargo.toml").is_file();`
  also `FerrisFramework/ferris-cli/src/project.rs:17`
  Quote: `if !dir.join("Cargo.toml").exists() {`
  and `FerrisFramework/ferris-cli/src/commands/doctor/checks.rs:13`
  Quote: `cwd.join("site_config.json").is_file()`
  Why: `context` calls an app directory one with `Cargo.toml` **or** `plugin.toml`,
  `project::check_project_exists` one with `Cargo.toml` only, and `doctor` rebuilds its own
  layout branch (`checks.rs:12-14,164,181-194`) instead of consuming `Zone` — including a
  second copy of the bench signature (`apps/` + `sites/`, `checks.rs:186`) and of the
  site marker. A directory can therefore be an app for `detect` and not a project for
  `build`, and `doctor` can disagree with the zone that decided what `doctor` may run.
  Fix: one `Zone` with the predicates as methods, consumed by `doctor`.

- **F12 [P2] Zone and config can describe two different benches** —
  `FerrisFramework/ferris-cli/src/config/load.rs:24`
  Quote: `let bench_root = config_path`
  and `FerrisFramework/ferris-cli/src/main.rs:82`
  Quote: `let zone = ferris_cli::context::detect(&invocation);`
  Why: the zone comes from `--dir`/cwd (and decides the allowed commands and the implicit
  site name), while the config — and its `bench_root`, used to resolve a relative SQLite
  name (`load.rs:74-84`) — comes from `--config` when given, with a *different* bench-root
  rule (parent of a directory literally named `config`, `load.rs:24-28`). `ferris --config
  /other/bench/config/ferris.toml serve` therefore resolves the site name from one bench
  and the database from another, and `apply_site_by_name` (`context.rs:332`) rewrites the
  config it was handed.
  Fix: derive `ConfigSource` (including `bench_root`) from the `Zone`, or make `--config`
  a zone input too; one computation, one owner.

- **F13 [P2] The hot-reload test rebuilds the worker instead of exercising the boot
  seam** — `FerrisFramework/ferris-cli/tests/process_apps.rs:173-191`
  Why: the test constructs `AppQueue::start_with` with nice/timeout/cgroup arguments of
  its own and calls `registry.replace` directly, so it proves the registry swap but not
  that `plugin_boot::bootstrap` wires a replacement the same way. If `bootstrap` changes
  its supervisor arguments, this test keeps passing. Fix: drive the replacement through
  the production entry point (or a `plugin_boot::replace`) and assert on its result.

- **F14 [P3] The docs' zone table is a hand copy of `catalogue()`** —
  `FerrisDocs/src/content/docs/cli/init-y-contexto.md:49-54` vs
  `FerrisFramework/ferris-cli/src/context.rs:172-217`; AGENTS §2 requires both to be
  updated together, and no gate compares them (the App and Outside rows currently match
  exactly; the Bench and Site rows end in "…" and already omit `tenant`, `benchmark`,
  `role-permissions`, `version`). Fix: generate the table from `allowed()` in a docs check,
  or add the matrix to `ferris info`.

- **F15 [P3] Two renderings of the compiled set** —
  `FerrisFramework/ferris-cli/src/features.rs:121-127` joins with `", "` and special-cases
  `none`, while `FerrisCore/ferris-core/src/host_features.rs:80` joins with `","`. `ferris
  doctor` (CLI) and `platform::features()` (WIT) therefore print the same set two ways.
  Fix: one `Display`, with the CLI adding only the `none` case if the WIT wire needs it.

- **F16 [P3] `framework_root` documents an order it does not follow** —
  `FerrisFramework/ferris-cli/src/framework.rs:15-22` lists 1 `FERRIS_HOME`, 2 exe layout,
  3 `FERRIS_DATA_DIR`, 4 embedded, 5 workspace; the code does `FERRIS_HOME` (29), exe (40),
  `FERRIS_DATA_DIR` (55), **workspace (64)**, **embedded (70)** — 4 and 5 swapped — and
  labels the `FERRIS_DATA_DIR` block "Embedded WIT" (54) as well as the real one (70).
  Fix: reorder the doc or the code; drop the duplicated comment.

- **F17 [P3] `project::copy_dir_all` is Unix-only without a `cfg`** —
  `FerrisFramework/ferris-cli/src/project.rs:52` calls `std::os::unix::fs::symlink`
  unconditionally (the test is `#[cfg(unix)]`, the function is not), so the crate does not
  compile on a non-Unix target at all. Fix: `#[cfg(unix)]`/`#[cfg(not(unix))]` branches, or
  fall back to `fs::copy` with a warning.

- **F18 [P3] Three runtime builders with near-identical bodies** —
  `FerrisFramework/ferris-cli/src/runtime.rs:61-142`: `server_runtime`,
  `server_runtime_with_stack`, `server_runtime_with_stack_and_workers`,
  `block_on_runtime`, `block_on_runtime_with_stack` differ only in
  multi/current-thread and whether `worker_threads` is set. Fix: one private builder over
  `{kind, workers, stack}` plus thin wrappers, so the zero-stack guard exists once.

- **F19 [P3] Blanket `unused_crate_dependencies` allow at both crate roots** —
  `FerrisFramework/ferris-cli/src/lib.rs:1` and `main.rs:1`. The crate has 26 direct
  dependencies (`Cargo.toml:66-102`); the blanket allow is what makes a stale edge (for
  example `reqwest` or `redis` after a command moves) invisible. Fix: allow per item where
  genuinely needed.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| Config file loader | `FerrisCore/ferris-core/src/config/load.rs:32` (figment) | `FerrisFramework/ferris-cli/src/config/load.rs:14` (toml + flat env) | **Two owners** (F1). B is the live one; A has no Framework caller. |
| Config schema | `FerrisCore/ferris-core/src/config/models/*` | `FerrisFramework/ferris-cli/src/config/*` | **Two declarations** joined by `serve.rs:208-265` (F2); Core-only fields unreachable. |
| Feature names | `ferris-server/src/host_features.rs:23` (`FEATURES`) | `ferris-cli/src/features.rs:55-105` (`Feature`) | Duplicate **pinned by test** (`features/tests.rs:30-38`) — acceptable until the enum buys nothing; it is used only for `reason()`. |
| Feature mismatch rule | `ferris-server/src/server/gating.rs:82` | `ferris-cli/src/features.rs:164` | **Two implementations**, only names pinned (F3). |
| Compiled-set rendering | `FerrisCore/ferris-core/src/host_features.rs:78` | `ferris-cli/src/features.rs:121` | Two formats (F15). |
| Zone / bench layout | `ferris-cli/src/context.rs:93-217` | `ferris-cli/src/commands/doctor/checks.rs:12-14,164,181-194`; `FerrisDocs/.../cli/init-y-contexto.md:49-54` | One owner plus two copies (F11, F14). |
| Built-in locales | `FerrisCore/ferris-core/src/i18n/mod.rs:38-39` | `ferris-cli/src/config/i18n.rs:23` | Two lists (F9). |
| Component target triples | `ferris-cli/src/wasm_target.rs:25-32` | `commands/doctor/checks.rs:798-803`; `commands/new/{cargo_files,toolchain}.rs` | Doctor's four-entry list overlaps `COMPONENT_TARGETS`; scaffolding literals are unavoidable. Harmless today. |
| "Is this a project" | `ferris-cli/src/context.rs:448` | `ferris-cli/src/project.rs:17` | Two predicates (F11). |
| Worker stack default | `ferris-cli/src/config/runtime.rs:28` | `ferris-cli/src/runtime.rs:21` (derived const) | Derived, not copied — correct. |

Correct single owners worth naming: `find_bench_root` is defined once and reused by
`context::detect` (`context.rs:110`), `merge_toml` once (`load.rs:430`), `redact_url` once
(`redis.rs:26`), and the feature *value* once (`host_features::compiled`). No crate other
than `ferris-cli` consumes this slice, so there is no sideways coupling to report.

## 6. Proposed target structure

```
ferris-cli/src/
├── lib.rs                 `pub use` of the binary's real seam only (args, run);
│                          internals `pub(crate)`
├── main.rs                clap `Cli`, boot order (unchanged)
├── context/
│   ├── mod.rs             `Zone`, `pub(crate)` surface
│   ├── zone.rs            `Zone::{Bench,Site,App,Standalone,Outside}` + predicates
│   │                      (`is_site`, `is_app`, `is_bench_root`), consumed by doctor
│   ├── catalogue.rs       one `Commands::name()`/`needs_wasm()` source, `allowed()`
│   └── prepare.rs         implicit site + config rewrite, fed by `Zone`
├── features/
│   ├── mod.rs             view over `ferris_server::host_features`; no local name table
│   └── tests.rs
├── config/
│   ├── mod.rs             declares sections, `pub(crate) use`
│   ├── load.rs            one loader, or a call into `ferris_core::Config::load`
│   ├── schema.rs          CLI-only sections ([cli], [runtime], [i18n], [custom], source)
│   └── …                  Core section types reused, not mirrored
├── framework/  (or deletion if `ferris-wasm::WIT` exists)
├── project.rs
├── runtime.rs             one builder + wrappers
└── wasm_target.rs
```

Moves and visibility changes, in order:

1. Collapse the two loaders (F1) and stop mirroring Core sections (F2). This is the only
   change that requires a decision outside this crate (Core publishes `load` or the CLI
   adopts `Config`), and it must ship Core-first per AGENTS §6.
2. Publish `FeatureFlags::enabled_verticals()` from Core and delete
   `mismatches`' local table plus gating.rs's `flags` array (F3).
3. Split `context.rs` into the folder above; add `Standalone` and the predicates; make
   `doctor` consume them (F4, F10, F11).
4. `features.rs` → `features/mod.rs` (F6); `pub(crate)` everything with no external
   consumer (F7); drop the unused `bench`/`dir`/`site_name` (F7).
5. Give `ferris-wasm` a published WIT constant and delete the source-path `include_str!`
   and the temp-dir extraction (F5).
6. Merge the runtime builders (F18); fix the small P3s (F8, F9, F12, F14-F17, F19).

## 7. Risks and open questions

- **Is the CLI config schema the product's public contract?** `FerrisDocs/configuracion/*.md`
  documents `[server]`, `[database]`, `[features]`, … as the operator surface. If Core's
  `Config` keeps a figment loader nobody calls, the "documented" schema is whichever
  loader the reader assumes. Deciding this determines F1/F2's direction, and it is a Core
  change, not a CLI one.
- **Should a standalone project be a bench of one?** F4's fix changes the command matrix
  that AGENTS §2 and the docs page describe. If the answer is "no", the `ferris new
  --standalone` help text and `docs/cli/init-y-contexto.md` must say so explicitly, because
  today nothing does.
- **Can the CLI depend on `ferris-wasm`'s WIT at compile time without the `wasm` feature?**
  `ferris-wasm` is optional (`Cargo.toml:85`). A published `WIT` constant would have to
  live in a crate that is always linked (Core), or the contract copy becomes a
  `build.rs`-generated artifact. Not resolvable inside this front.
- **Does `ferris doctor` belong to `context`?** Its layout branch (F11) is a second zone
  detector; moving it is out of this front's files (`fw-cli-rest`). Coordinate.
- Not verified: nothing was compiled or tested in this phase, so F5's stale-temp-WIT claim
  is a reading of `framework.rs:72-79`, not an observed repro; the docs comparison is the
  current checkout only.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/context.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/features.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/framework.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/main.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/project.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/runtime.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/wasm_target.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/auth.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/cli.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/database.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/defaults.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/files.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/i18n.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/load.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/project.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/redis.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/runtime.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/server.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/types.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/config/wasm.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/features/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/tests/plugins.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/tests/process_apps.rs
