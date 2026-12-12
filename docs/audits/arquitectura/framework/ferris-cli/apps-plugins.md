# ferris-cli/apps-plugins — architecture audit

Slice: `front fw-cli-apps` — `ferris-cli/src/commands/{app,app_*,plugin_*,new/*}`.
17 files, 6,676 lines. Paths are repo-relative; `FerrisCore/...` paths are
relative to the sibling `FerrisCore` checkout, as in the audit README.

## 1. Scope

The slice owns everything the CLI does with a WASM app **as an artifact**: the
scaffold that creates one (`new/`), the package lifecycle (`app/`), the
lifecycle hooks that call the guest (`app_hooks.rs`), the translation
catalogues a package ships (`app_catalogues.rs`), the boot that publishes the
apps into a `PluginStore` (`plugin_boot.rs`) and the world metadata that is
applied from files (`plugin_world.rs`).

Wiring, by consumer (grep-verified):

| Consumer | Uses |
|---|---|
| `ferris-cli/src/commands/serve.rs:299` | `plugin_boot::bootstrap` |
| `ferris-cli/src/commands/dev/project.rs:144` | `plugin_boot::load` |
| `ferris-cli/src/commands/dev/run.rs:109` | `plugin_boot::new_store` |
| `ferris-cli/src/commands/site/mod.rs:633,747` | `app_hooks::run_all`, `plugin_boot::validate_dependencies` |
| `ferris-cli/src/commands/migrate.rs:14,83,116` | `plugin_world::{plugins_dir, apply_all_metadata}`, `app_hooks::run_all` |
| `ferris-cli/src/commands/build.rs:125` | `plugin_world::ship_metadata` |
| `ferris-cli/src/commands/init.rs:51,61` | `new::{write_bench_config, write_bench_gitignore}` |
| `ferris-cli/src/commands/doctor/checks.rs:116` | `app_catalogues::validate` |

Feature gating (`ferris-cli/src/commands/mod.rs:6-32`): `app`, `app_hooks` and
`plugin_boot` are behind `wasm`; `app_catalogues`, `plugin_world` and `new` are
always compiled because `site`, `migrate`, `init` and `doctor` need them.

## 2. Published API surface

`plugin_boot.rs`
- `AppComponent { name, path }` — the unit every caller builds (`app/mod.rs:656`,
  `app_hooks.rs:194`, `dev/project.rs:144`).
- `discover(dir, enabled)` — `app/mod.rs:33`, `app_hooks.rs:283`,
  `site/mod.rs:743`; own tests.
- `order_by_dependencies` — internal (`bootstrap`, `validate_dependencies`) plus
  unit tests; no external caller.
- `new_store(pool, worlds, project_dir, wasm)` — `app/mod.rs:647`,
  `app_hooks.rs:185`, `serve.rs:644`, `dev/run.rs:109`.
- `load(store, app)` — the "compile, wire and publish one component" seam
  (`app/mod.rs:654`, `app_hooks.rs:191`, `dev/project.rs:144`).
- `bootstrap(...)` — the serve boot (`serve.rs:299`), the only caller.
- `read_world_config`, `seed_config` — `app_hooks.rs:181-182`; `seed_config`
  is the CLI's writer for the host's `tabAppConfig` (see F1).
- `validate_dependencies` — `site/mod.rs:747`.
- `pub use plugin_world::plugins_dir` — `app/mod.rs:33`.

`plugin_world.rs`
- `plugins_dir` (`migrate.rs:14`), `METADATA_ENTRIES` (`app/mod.rs:692`),
  `Customizations` / `AppliedWorld` (consumed by `plugin_boot`, `migrate`,
  `site`), `read_world_metadata` (`app/mod.rs:689,696`, `site/mod.rs:676`,
  `new/tests.rs:467`), `apply_world_metadata` (`plugin_boot:501,936`,
  `site/mod.rs:718`), `doctype_definitions` (`plugin_boot:514,949`),
  `apply_all_metadata` (`migrate.rs:83`, `site/mod.rs:603`), `ship_metadata`
  (`app/mod.rs:522,523,904`, `build.rs:125`), `counters_line`
  (`migrate.rs:96`, `site/mod.rs:617,728`).
- `apply_all` and `apply_world_customizations` have **no production caller**;
  both are reached only from this module's tests (F9).

`app_catalogues.rs`
- `validate(package, declared)` — `app/mod.rs:507` (with the descriptor),
  `site/mod.rs:666` and `doctor/checks.rs:116` (both pass `None`).

`app_hooks.rs`
- `run_standalone` (`app/mod.rs:564,813,970`), `run_all`
  (`migrate.rs:116`, `site/mod.rs:633`), `run_component` (tests and `run_all`),
  `run_best_effort` (`app/mod.rs:813,1006`).
- `is_not_implemented` and `request` are **test-only** (F8).

`app/mod.rs`
- `run(args, config)` — the `Commands::App` dispatcher
  (`ferris-cli/src/commands/mod.rs:70`).
- Everything else (trust, grants, signing, both installers, `[apps]` editing)
  is private to the module but is the slice's real surface.

`new/`
- `run` (`Commands::New`), `write_bench_config`, `write_bench_gitignore`
  (`init.rs:51,61`), `render_*` helpers are test-only.

## 3. Internal structure map

```
ferris-cli/src/commands/
  app/mod.rs            1178  dispatcher, trust/sign/verify, grant approval,
                              catalogue installer, flat installer, [apps] editing
  app/tests.rs           367  grant approval, catalogue install, enable/disable
  app_catalogues.rs      261  locales/<tag>.toml validation vs descriptor.locales
  app_hooks.rs           495  reserved-id lifecycle calls + throwaway-store loader
  plugin_boot.rs        1449  discovery, dependency order, store, config seed,
                              metadata apply, publish, process spawn
  plugin_world.rs       1192  bundle apply, customizations, world enumeration,
                              ship_metadata  (≈490 lines are tests)
  new/mod.rs              18  child declarations
  new/command.rs         154  validate name, create tree, rollback, git, next steps
  new/lib_rs.rs          404  one `format!` template for the guest src/lib.rs
  new/metadata.rs        147  Task DocType, fixture, hooks.json, empty dirs
  new/config_files.rs    163  bench/standalone ferris.toml, locales/en.toml,
                              docperm.toml
  new/cargo_files.rs      71  Cargo.toml, .cargo/config.toml
  new/toolchain.rs        66  rust-toolchain.toml pin + rustup probe
  new/structure.rs        24  directories + WIT copy
  new/project_docs.rs    167  .gitignore, bench .gitignore, README template
  new/git.rs              43  git init/add/commit (best effort)
  new/tests.rs           477  string assertions on the templates
```

The `new/` tree **is** a code generator: every file is a `format!`/`&str`
template plus one writer function. `app/`, `plugin_boot` and `plugin_world` are
the opposite: they hold logic and only the files listed above as `pub` are
meant to leave the module.

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P0 | duplication | `ferris-cli/src/commands/plugin_boot.rs:32` | `tabAppConfig` schema and writer owned by three crates |
| F2 | P1 | layering | `ferris-cli/src/commands/plugin_boot.rs:716` | the composition root (`ferris-server`) cannot boot apps; the CLI does |
| F3 | P1 | fragmentation/duplication | `ferris-cli/src/commands/plugin_boot.rs:392` | 1,449-line file, two publish pipelines that already diverge |
| F4 | P1 | duplication | `ferris-cli/src/commands/app/mod.rs:497` | two installers; the flat one drops `locales/`, `docperm.toml`, `assets/` and skips the instantiate probe |
| F5 | P1 | fragmentation | `ferris-cli/src/commands/app/mod.rs:43` | 1,178-line command module with four unrelated responsibilities |
| F6 | P1 | fragmentation | `ferris-cli/src/commands/plugin_world.rs:205` | 1,192-line file with three responsibilities |
| F7 | P1 | duplication | `ferris-cli/src/commands/app_catalogues.rs:43` | locale catalogues have three owners and one of them cross-checks nothing |
| F8 | P2 | dead-code | `ferris-cli/src/commands/app_hooks.rs:29` | the `404` "no hook" branch is unreachable; the host already maps it |
| F9 | P2 | dead-code | `ferris-cli/src/commands/plugin_world.rs:691` | `apply_all` / `apply_world_customizations` have no production caller |
| F10 | P2 | duplication | `ferris-cli/src/commands/new/toolchain.rs:27` | the Rust channel is a second copy of the framework pin |
| F11 | P2 | docs-drift | `ferris-cli/src/commands/new/project_docs.rs:62` | the WIT version is hardcoded in the README template, outside the version guard |
| F12 | P2 | duplication | `ferris-cli/src/commands/new/metadata.rs:31` | the package-layout list exists in four places |
| F13 | P2 | duplication | `ferris-cli/src/commands/app/mod.rs:1138` | `[apps] enabled` is edited as raw TOML, silently dropping non-strings |
| F14 | P2 | test-gap | `ferris-cli/src/commands/app/tests.rs:1` | the flat installer, `remove`, `sign_package`, `verify_package` are untested |
| F15 | P2 | duplication | `ferris-cli/src/commands/new/command.rs:137` | two "valid app name" rules with different results |
| F16 | P2 | test-gap | `ferris-cli/src/commands/new/tests.rs:38` | the scaffold is asserted by substring, never compiled by these tests |
| F17 | P2 | error-handling | `ferris-cli/src/commands/app/mod.rs:640` | each probe builds its own runtime and temp world |
| F18 | P3 | dead-code | `ferris-cli/src/commands/plugin_boot.rs:749` | redundant clone; the directory is read twice in `discover` |
| F19 | P3 | naming | `ferris-cli/src/commands/mod.rs:7` | `app_catalogues`/`app_hooks` are siblings of `app/`, not its fragments |
| F20 | P3 | dead-code | `ferris-cli/src/commands/app/mod.rs:1171` | a test-only helper that asserts a tautology |
| F21 | P3 | docs-drift | `ferris-cli/src/commands/plugin_boot.rs:1` | the module doc narrates a fixed bug instead of the seam |
| F22 | P3 | fragmentation | `ferris-cli/src/commands/new/lib_rs.rs:32` | one 404-line template with a clippy allowance |

### Findings in detail

- **F1 [P0] The host-owned per-app config table is defined in three crates and written by the CLI** — `ferris-cli/src/commands/plugin_boot.rs:32`
  Quote: `const CONFIG_TABLE: &str = "tabAppConfig";`
  The same table name also exists at `ferris-wasm/src/host_impl/config.rs:64`,
  `ferris-server/src/router/process_routes.rs:48` and
  `ferris-server/src/router/plugin_routes/mount.rs:32`, and its **schema** is
  declared a second time by the CLI:
  `ferris-cli/src/commands/plugin_boot.rs:673` → `Column::new("plugin", "VARCHAR(255)")`.
  The module comment admits the duplication (`plugin_boot.rs:31`: "duplicated
  from `ferris-wasm` so a rename breaks both writers"), but "breaks both" is
  exactly the problem: a rename or a column change is a 3-crate edit
  (ferris-wasm + ferris-cli + ferris-server), and the CLI is issuing DDL for a
  table that `ferris-wasm` owns behind the WIT `config` interface.
  Why: README §3 — P0 is "duplicated source of truth for a core concept" and a
  change that "cannot be made without touching 3+ crates". Both hold.
  Fix: publish the table name and a `seed`/`upsert` primitive from
  `ferris-wasm` (`PluginStore::seed_config(app, map)`), delete `CONFIG_TABLE`
  and `ensure_table` from the CLI, and make `ferris-server` import the same
  constant instead of redeclaring it.

- **F2 [P1] App boot lives in the CLI, so the declared composition root cannot start an app** — `ferris-cli/src/commands/plugin_boot.rs:716`
  Quote: `pub async fn bootstrap(`
  `bootstrap` composes the whole runtime: it creates the store (716-750), prepares
  worlds and seeds config (754-758), applies metadata bundles (771), decides
  process apps (775-798), publishes (799), releases instances (800-837) and
  spawns `ferris-appd` workers (815-823). `ferris-server` has no equivalent:
  `grep -rn "preload_component\|publish_component\|register_app_doctypes\|apply_world_metadata\|read_world_metadata" --include="*.rs" ferris-server ferris-appd`
  returns 0 matches, and only `ferris-cli/src/commands/serve.rs:299`
  calls `bootstrap`; `ferris-server` receives the already-built store.
  Why: README §1 rule 2 — "`ferris-server` (the composition root) publishes the
  seams and initializes verticals". Here the binary initializes the Wasm
  vertical and the server is a passive consumer, so an embedded server, a test
  harness or a future headless host must re-implement ordering, metadata apply
  and process spawning to get apps at all.
  Fix: move `bootstrap` (and `spawn_process_apps`) into `ferris-server` as a
  published seam (`ferris_server::apps::bootstrap(pool, apps, wasm, appd)`),
  leaving the CLI to pass config only. This also lets `PluginStore` creation be
  server-owned rather than `serve.rs:644`/`dev/run.rs:109` each building one.

- **F3 [P1] `plugin_boot.rs` is 1,449 lines and publishes components through two different pipelines that already disagree** — `ferris-cli/src/commands/plugin_boot.rs:392`
  Quote: `pub async fn load(store: &Arc<PluginStore>, app: &AppComponent) -> Result<bool> {`
  `load` (392-485) and the `bootstrap` path (`prepare_worlds` 847,
  `preload_all` 1012, `apply_metadata_files` 925, `publish_ordered` 978)
  implement the same sequence independently: apply files → bind identity →
  preload → describe → mark process-only → publish → register DocTypes →
  validate hook targets. Their differences are behavioural, not cosmetic:
  `load` calls `bind_service_user` itself (396) while `bootstrap` binds earlier
  and separately (758, 904); `load` rewires live hooks through
  `install_if_live` (451-460) and `bootstrap` never does; `load` seeds no
  config (callers do, `app_hooks.rs:181`) and `bootstrap` seeds all worlds
  (857). The `needs_process` policy is written twice (`419-426` and `775-795`)
  and so is the bundle predicate (`bundle_needs_process`, 887).
  Why: README §3 P1 — 600+ line god file and two owners for one responsibility.
  A hot-reload and a boot can already produce different registries for the same
  artifact, which is what the module doc promises cannot happen
  (`plugin_boot.rs:10-13`).
  Fix: one `publish(app, mode)` used by both; `bootstrap` = discover + order +
  loop over it; `load` = the same with `mode = Reload`. Split discovery/order
  (`discovery.rs`), config (`world_config.rs`), publish (`publish.rs`) and
  process spawn (`process.rs`).

- **F4 [P1] Two installers for one app artefact; the flat one loses files the catalogue one keeps** — `ferris-cli/src/commands/app/mod.rs:497`
  Quote: `let described = validate_component(&package.wasm, &package.name)?;`
  The catalogue installer (`install_package`, 462-589) validates trust, the
  manifest, the metadata bundle, the component (instantiate probe) and the
  locales before copying. The flat installer (`install`, 862-950) repeats
  trust, manifest and metadata, then only checks the binary shape:
  `ferris-cli/src/commands/app/mod.rs:892` → `if !ferris_wasm::is_component(&bytes) {`
  — no `validate_component`, no `app_catalogues::validate`. Worse, it copies
  only the component, the world dirs, the metadata entries, the manifest,
  the signature and `grants.toml`; `locales/`, `docperm.toml` and `assets/`,
  which `SiteManager::install_global_app` preserves
  (`FerrisCore/ferris-core/src/site/apps.rs:85,94,106`), are **never copied**.
  The boot merges translations from `<plugins>/<app>/locales`
  (`ferris-cli/src/config/i18n.rs:113`), so an app installed through the flat
  path boots untranslated and without its access rules.
  Why: README §3 P1 — two owners for one responsibility, and the weaker path is
  the one that still mutates a live deployment. The doc comment at 473-475
  ("a component that cannot instantiate against this binary must not replace a
  working one") is false on this path.
  Fix: make `install` build the same one-app package `install_component` builds
  (703) and call `SiteManager::install_global_app`-equivalent logic, or delete
  the flat layout and migrate `[apps] wasm_dir` (greenfield rule allows it).

- **F5 [P1] `app/mod.rs` is a 1,178-line command module with four unrelated responsibilities** — `ferris-cli/src/commands/app/mod.rs:43`
  Quote: `pub fn run(args: AppArgs, config: &CliConfig) -> Result<()> {`
  One file holds: the two-scope dispatcher (43-121), trust/signature/grant
  approval (127-449), the package signing and verification commands (396-449),
  the catalogue installer (462-825), the legacy installer (862-1045) and a
  TOML editor for `[apps] enabled` (1101-1170). The trust and grant half is
  reused by `site install-app` through `InstallOptions`, but it is private to
  `app`.
  Why: README §2 — a module with children is a folder, and a 600+ line file
  with several unrelated concerns must be split. The installer needs trust and
  grants; `ferris site install-app` needs the same two without the catalogue
  half (`site/mod.rs:713-728` re-implements the apply step around it).
  Fix: `app/mod.rs` (dispatcher), `app/trust.rs` (verify + approve + describe),
  `app/catalogue.rs`, `app/legacy.rs` (or delete), `app/config.rs` (enabled
  list). Move `InstallOptions` next to the trust code it feeds.

- **F6 [P1] `plugin_world.rs` is 1,192 lines with three responsibilities** — `ferris-cli/src/commands/plugin_world.rs:205`
  Quote: `pub async fn apply_world_metadata(`
  The file mixes the bundle pipeline (134-348), a customization store that
  duplicates what `ferris-schema::CustomizationStore` already is (558-678),
  file shipping (`ship_metadata`, 390-446) and world enumeration (485-517);
  lines 706-1192 are tests.
  Why: README §3 P1 — god file; and `plugins_dir` (115) is a pure path helper
  whose presence here is documented as a feature-gate accident (112-114).
  Fix: `plugins/world/{mod,metadata,customizations,ship,dirs}.rs`; keep
  `mod.rs` to re-exports. `ship_metadata` belongs next to `build`, which is its
  only writer besides install.

- **F7 [P1] A locale catalogue has three owners and one of them never cross-checks the declaration** — `ferris-cli/src/commands/app_catalogues.rs:43`
  Quote: `pub fn validate(package: &Path, declared: Option<&[String]>) -> Result<Vec<String>> {`
  Core copies `locales/` during a global install
  (`FerrisCore/ferris-core/src/site/apps.rs:94`) and again on `install_app`
  (171-172); the CLI validates the files (this function) and merges them at
  boot (`ferris-cli/src/config/i18n.rs:95,113`) with a **second** cap and key
  check whose doc says "matching the installer's cap"
  (`ferris-cli/src/config/i18n.rs:81` vs `app_catalogues.rs:31`). Only
  `app/mod.rs:507` passes the descriptor; `site/mod.rs:666` and
  `doctor/checks.rs:116` pass `None`, so the rule "declared tags == shipped
  tags" — the one AGENTS §2 states — is enforced on exactly one of the three
  install surfaces.
  Why: README §3 P1 — two owners for one responsibility; the split also makes
  the contract depend on which command installed the app.
  Fix: one `ferris_core::site` function that owns the catalogue set (size cap,
  tag/key validation, declaration agreement) and is called by `app install`,
  `site install-app`, `doctor` and the boot merge; the CLI keeps only the
  error wording.

### P2/P3 detail

- **F8 [P2]** `ferris-cli/src/commands/app_hooks.rs:29` — `is_not_implemented`
  can never be true for a `Some(response)`: `ferris-wasm` already maps both a
  `404` and the typed `not-found` to `Ok(None)`
  (`ferris-wasm/src/plugin/lifecycle.rs:134-139`), and `call_named` handles
  `None` at `app_hooks.rs:79-86`. The function and its branch (87-94) are dead,
  and its doc (24-27) keeps the duplicate contract alive.
- **F9 [P2]** `ferris-cli/src/commands/plugin_world.rs:691` — `apply_all` is
  called only by its own test (806); `apply_world_customizations` (595) only by
  `apply_all`. `migrate` uses `apply_all_metadata` with
  `Customizations::Apply` (`migrate.rs:83-87`), so the customization-only pass
  is leftover surface.
- **F10 [P2]** `ferris-cli/src/commands/new/toolchain.rs:27` hardcodes
  `channel = "1.100.0"` and comments "keep `channel` in sync with the
  framework's rust-toolchain.toml". That is a manual second source of truth for
  the toolchain pin, asserted again by `new/tests.rs:275`. Read it from the
  framework's `rust-toolchain.toml` (already located through
  `crate::framework`) or from a build-time `env!`.
- **F11 [P2]** `ferris-cli/src/commands/new/project_docs.rs:62` hardcodes the
  contract version inside the scaffold README ("The app contract is
  ferris:framework@0.4.0"), and `new/tests.rs:307` asserts it. The WIT version
  also lives in `ferris-wasm/tests/wit_version.rs`'s guard, which covers only
  the manifests and the WIT copies, so a release bump leaves every new app
  documenting the old contract.
- **F12 [P2]** `ferris-cli/src/commands/new/metadata.rs:31` (`EMPTY_DIRS`)
  re-lists five of the eight entries that `plugin_world.rs:47`
  (`METADATA_ENTRIES`) and the README block (`project_docs.rs:99-108`) list
  again; the canonical count lives in `ferris-api`'s `app_metadata`. One list
  derived from the `app_metadata` constants (filtering what the scaffold writes
  explicitly) removes the drift.
- **F13 [P2]** `ferris-cli/src/commands/app/mod.rs:1138` — `enabled_array`
  rebuilds `[apps] enabled` from `toml_edit`, ignoring
  `ferris_core::AppsConfig`; `filter_map(Value::as_str)` (1146)
  silently drops a non-string entry and the next write persists the loss.
- **F14 [P2]** `ferris-cli/src/commands/app/tests.rs` covers grants, the
  catalogue path, enable/disable and metadata travel. Nothing calls `install`
  (862), `remove` (991), `sign_package` (396) or `verify_package` (436), which
  is exactly the path with the divergent validation of F4.
- **F15 [P2]** `ferris-cli/src/commands/new/command.rs:137`
  (`validate_project_name`) and `ferris_core::plugins::is_valid_app_name`
  (`FerrisCore/ferris-core/src/plugins.rs:35`) disagree: `1app` is refused by
  `new` and accepted by install/remove; an empty string and `.`/`..` are
  refused by both but by different code. The Cargo-name rule belongs in Core
  next to the app-name rule, or `new` should call it and add its own extra
  check with a comment.
- **F16 [P2]** `ferris-cli/src/commands/new/tests.rs:38` asserts the guest
  template by `contains("async fn handle_request(route_id: String, ...")`; a
  WIT type change that keeps the substring compiles the assertion green while
  the generated app no longer builds. AGENTS §5 keeps a real scaffold build
  (`test/`) outside the workspace; nothing in this crate proves the template
  against the current WIT.
- **F17 [P2]** `ferris-cli/src/commands/app/mod.rs:640` and
  `app_hooks.rs:248` each build a fresh tokio runtime per probe
  (`block_on_runtime(Some(2))`), and `validate_component` additionally creates
  a UUID temp world (645) and an in-memory pool per call; `install_component`
  (620) adds a second UUID temp directory protocol. An install therefore pays
  three store builds and two temp trees.
- **F18 [P3]** `ferris-cli/src/commands/plugin_boot.rs:749` clones
  `all_discovered` into an identical `discovered`; `discover` reads the same
  directory twice (74 and 99) to serve the flat and world layouts.
- **F19 [P3]** `ferris-cli/src/commands/mod.rs:7` declares
  `pub mod app_catalogues` next to `mod app/`, although the catalogue validator
  exists for the `app` command; per README §2 those are fragments of `app`.
  `plugin_boot`/`plugin_world` are shared by `serve`, `dev`, `site` and
  `migrate`, so they belong in a `plugins/` folder rather than at the command
  root.
- **F20 [P3]** `ferris-cli/src/commands/app/mod.rs:1171` (`fn world`) exists
  only so `app/tests.rs:189` can assert `world(&dir, "a") == dir.join("a")`.
- **F21 [P3]** `ferris-cli/src/commands/plugin_boot.rs:1-13` documents the bug
  the module fixed (`ServerSettings.plugins == None`) instead of the seam it
  is; the durable statement ("this module is the one seam") is at 10-13.
- **F22 [P3]** `ferris-cli/src/commands/new/lib_rs.rs:32` is a single 404-line
  `format!` with `#[allow(clippy::too_many_lines)]`; acceptable for a
  generator, but the template is the crate's largest string and has no
  structure to split along, which is why F16 cannot be fixed by extraction.

## 5. Duplication and overlapping ownership

**Who owns what, today**

| Concept | Owner | Second/third owner |
|---|---|---|
| Package copy (wasm, manifest, world, docperm, locales, assets) | `FerrisCore/ferris-core/src/site/apps.rs:68-120` (`install_global_app`) | `ferris-cli/src/commands/app/mod.rs:862` (flat install, partial) and `:703` (`build_package`) |
| World layout (`customizations/`, `data/`, `files/`, `secrets/`) | `FerrisCore/ferris-core/src/plugins.rs:27` (`WORLD_DIRS`) + `ensure_world_at:103` | `ferris-cli/src/commands/new/project_docs.rs:26` re-lists the world dirs in `.gitignore`; `build.rs:104` iterates `WORLD_DIRS` |
| Secrets | `FerrisCore/ferris-core/src/site/apps.rs:371-372` ("`secrets` => {}" — never copied, created empty) | CLI never writes `secrets/`; `app/mod.rs:1027` claims `--purge` deletes "data, files and secrets" by deleting the whole world (`fs::remove_dir_all`) |
| Locale catalogues | `ferris-cli/src/commands/app_catalogues.rs:43` (validate) | `FerrisCore/.../site/apps.rs:94` (copy), `ferris-cli/src/config/i18n.rs:95` (merge + own cap) |
| `tabAppConfig` schema/rows | `ferris-wasm/src/host_impl/config.rs:64` | `plugin_boot.rs:32,673` (DDL + upsert), `ferris-server/src/router/process_routes.rs:48`, `ferris-server/src/router/plugin_routes/mount.rs:32` |
| `needs_process` policy | `ferris-wasm/src/descriptor/mod.rs:281` (descriptor half) | `plugin_boot.rs:887` + the two call sites 419/775 (bundle half), written twice |
| WIT copy for `ferris new` | `ferris-cli/src/commands/new/structure.rs:19` (`write_wit`, a byte copy) | `ferris-wasm/wit/ferris.wit` (source), `test/wit/ferris.wit` (cmp guard), `ferris-cli/src/framework.rs` (locator) |
| Lifecycle "no hook" | `ferris-wasm/src/plugin/lifecycle.rs:134-139` | `app_hooks.rs:29-31` (dead duplicate, F8) |
| Metadata tree list | `ferris-api::app_metadata` constants | `plugin_world.rs:47`, `new/metadata.rs:31`, `project_docs.rs:99-108` |
| `docperm.toml` shape | `ferris-cli/src/commands/site/docperm.rs:21` (parser + apply) | `new/config_files.rs:141` (writer), `FerrisCore/.../site/apps.rs:85` (copy) |

**Is the install logic duplicated between `new/` and `app/`?** No, and that is
the right split: `new/` writes *source* (metadata tree at the app root,
`docperm.toml`, `locales/en.toml`, no `plugin.toml` and no `.wasm`), `ferris
build` turns it into the package (`build.rs:91-126` writes `plugin.toml` and the
`world/` template), and `app/` installs that package. What is duplicated is the
**package-layout knowledge**: the entry list (F12), the docperm shape, and the
locale rule. A new metadata directory therefore has to be added in five places
(`app_metadata` constant, `METADATA_ENTRIES`, `EMPTY_DIRS`, the README block,
and the `.gitignore` if it holds runtime data).

**Does the CLI re-implement validation that `ferris-wasm`/`ferris-server`
own?** Mostly no — and this is the slice's strength: `read_world_metadata`
delegates to `app_metadata::load/validate`, hook methods to
`ferris_server::app_hooks::check_methods`, hook scripts to
`check_server_scripts`, schedules to `ferris_server::app_schedules::plan`, and
the instantiate probe to `PluginStore::preload_component_owned` + `describe`.
The exceptions are F1 (`tabAppConfig` DDL), F8 (the `404` mapping) and the
twice-written `needs_process` combination (F3). `app::validate_component`
(639) is not a re-implementation of validation; it is the only place that
*uses* the host to validate before publishing, which is correct.

## 6. Proposed target structure

```
ferris-cli/src/commands/
  app/
    mod.rs            dispatcher only (`ferris app`)
    trust.rs          verify_source, approve_grants, GrantSet output,
                      describe_grants, write_grants
    package.rs        sign_package, verify_package, build_package
    install.rs        ONE installer (catalogue + flat resolved by SiteManager)
    enabled.rs        [apps] enabled through ferris_core::AppsConfig
  plugins/
    mod.rs
    discovery.rs      AppComponent, discover, order_by_dependencies
    store.rs          new_store, cache_directory, appd binary resolution
    config.rs         read_world_config, seed_config -> delegate to ferris-wasm
    publish.rs        ONE publish(app, Mode) for boot and reload
    process.rs        spawn_process_apps
  world/
    mod.rs
    metadata.rs       read/apply bundle, doctype_definitions
    customizations.rs (or delete; Core already owns the store)
    ship.rs           ship_metadata, remove_entry
    dirs.rs           plugins_dir
  locales.rs          validate + merge, one cap, one agreement rule
  hooks.rs            lifecycle calls, no `404` branch
  new/                unchanged layout; templates read the toolchain and the
                      WIT version from the framework instead of hardcoding
```

Ownership moves:

1. `plugins::publish` and `plugins::process` move to `ferris-server` (F2); the
   CLI keeps `plugins::discovery` (a directory contract of the deployment) and
   `world::*` (file metadata is a CLI/deploy concern today) until the server
   also owns deploy-time apply.
2. `tabAppConfig` moves to `ferris-wasm` as a published writer (F1);
   `ferris-server` imports the constant.
3. One installer (F4); the flat layout is deleted, since `0.x` allows it and
   `[apps] wasm_dir` is a dev contract.
4. Locale rules move to `ferris_core::site` (F7), one licence for `app`,
   `site`, `doctor` and the boot merge.

## 7. Risks and open questions

- **Deleting the flat layout is a data question, not only code**: a deployment
  with `wasm_dir = "plugins"` keeps its worlds (data, files, secrets) there.
  The move needs a `plugins/<app>/` → `apps/<app>/` copy plus a config rewrite;
  this slice cannot decide whether the audit's greenfield rule covers live
  benches. Unverified: no migration code exists (grep for `wasm_dir` writers
  finds only the scaffold, `new/config_files.rs:66`).
- **F2's move is large**: `bootstrap` needs `WasmConfig`, the `ferris-appd`
  path and `host_features`, all of which the CLI currently owns; the server
  seam must take them as parameters to avoid a server→CLI dependency.
- **`--purge` on the catalogue prints a note and deletes nothing**
  (`app/mod.rs:804-810`) while the flat `remove --purge` deletes the whole
  world including `secrets/` (`1027`). Whether a catalogue `--purge` should be
  an error instead of a note is a product decision.
- **`app sign` mutates `plugin.toml` in place** (`app/mod.rs:413-415`) before
  hashing; a crash between the two writes leaves a manifest with a `key_id`
  and no `app.sig`, which `verify_source` then treats as "signed, needs
  `--trust`" (152-174). Not tested (F14).
- **Not verified**: whether `site install-app` applies `docperm.toml` from the
  catalogue or from the instance (`site/mod.rs:713` suggests the catalogue);
  and whether the `test/` scaffold is built in CI on every WIT change (AGENTS
  §5 says it is manual). Both are outside this front.
- The five P1 refactors touch `serve.rs`, `dev/`, `site/`, `migrate.rs`,
  `build.rs` and `doctor/` — i.e. other fronts must be sequenced after this
  one.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/app_catalogues.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/app_hooks.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/plugin_boot.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/plugin_world.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/app/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/app/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/cargo_files.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/command.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/config_files.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/git.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/lib_rs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/metadata.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/project_docs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/structure.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/new/toolchain.rs
