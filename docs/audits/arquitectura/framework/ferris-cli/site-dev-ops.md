# ferris-cli/commands — site, dev and the operations slice — architecture audit

Front: `fw-cli-ops` — 23 files, 7,898 lines. Read-only audit; no production code
was changed.

## 1. Scope

This slice is the operator side of a Ferris installation: it decides where a
process points, what it builds, what it publishes at boot, how a database is
migrated, how an installation is backed up and how an app is put on a machine.

| Concern | Owner in this slice |
|---|---|
| Boot a process (`serve`, `run`, `dev`, `serve --all-sites`) | `commands/serve.rs`, `commands/run.rs`, `commands/dev/run.rs`, `commands/multi_site.rs` |
| Point a process at one site (`--site`) | `commands/site/mod.rs` (`apply_site_by_name`, `apply_site`) |
| Point a process at one tenant (`--tenant`, pre-sites) | `commands/tenant.rs` (`apply_tenant_by_id`, `apply_tenant`) |
| Create a bench / a site / a tenant | `commands/init.rs`, `commands/site/mod.rs`, `commands/tenant.rs` |
| Migrate a database | `commands/migrate.rs` (project), `commands/site/mod.rs` (site), `commands/tenant.rs` (tenant) |
| Backup / restore | `commands/backup.rs` |
| Build / deploy an app | `commands/build.rs`, `commands/deploy.rs`, `commands/dev/project.rs` |
| App lifecycle audit identity | `commands/lifecycle.rs` |
| Read/write `config/ferris.toml` | `commands/config.rs` |

Wiring: `ferris-cli/src/main.rs:139-163` dispatches every command;
`ferris-cli/src/context.rs:306-355` (`prepare`) fills `--site` from the
enclosing directory and, for `migrate`/`backup`/`restore`/`shell`/`info`/
`config`/`version`/`doctor`, calls `site::apply_site_by_name` before the command
opens a pool. `serve`, `run` and `dev` deliberately do their own rewrite there
(`ferris-cli/src/context.rs:298-300`), because they also install the `Host`
allow-list.

The slice sits on three published seams and does not reach past them:
`ferris_server::{Server, ServerSettings, ServerRoles}`,
`ferris_core::{Config, site::SiteManager, tenant}`, and
`ferris_cli::commands::plugin_boot` (same crate, the app publication seam). No
`ferris-cli` code reaches into `ferris-server` internals: `serve::start` ends in
`Server::new(settings).run()` (`ferris-cli/src/commands/serve.rs:311`).

## 2. Published API surface

| Item | Visibility | Consumed by |
|---|---|---|
| `serve::run(ServeArgs, &CliConfig)` | `pub` | `main.rs:143` |
| `serve::start(ServerSettings, &CliConfig)` | `pub(in crate::commands)` | `run.rs:50`, `dev/run.rs:288` |
| `serve::settings_for(host, port, roles, config)` | `pub(in crate::commands)` | `run.rs:44`, `dev/run.rs:94` |
| `serve::settings_for_with_features(…, compiled, catalogues)` | `pub(in crate::commands)` | `settings_for` itself (`serve.rs:120`) and tests (`serve.rs:500`) |
| `serve::apply_allowed_hosts(&CliConfig)` | `pub(in crate::commands)` | `run.rs:25` |
| `run::run(RunArgs, &CliConfig)` | `pub` | `main.rs:144` |
| `dev::run(DevArgs, &CliConfig, bool)` | `pub` | `main.rs:142` |
| `dev::dev_config(&CliConfig)` | `pub(crate)` | `dev/run.rs:32` (clone only) |
| `dev::{app_core_wasm_path, resolve_wasm_target, target_dir}` | `pub(crate)` | `build.rs:158,188,234`; `doctor/checks.rs:741` |
| `multi_site::run(ServeArgs, &CliConfig)` | `pub` | `serve.rs:14` |
| `site::run(SiteArgs, &CliConfig)` | `pub` | `main.rs:157` |
| `site::use_current(&CliConfig, &str)` | `pub` | `main.rs:158` (`ferris use`) |
| `site::apply_site_by_name(&mut CliConfig, &str)` | `pub(crate)` | `serve.rs:31`, `run.rs:16`, `dev/run.rs:39`, `context.rs:332,336` |
| `site::apply_site(&mut CliConfig, &SiteConfig, &Path)` | `pub(in crate::commands)` | tests only (`site/tests.rs:51`) |
| `site::default_site_name(&CliConfig)` | `pub(crate)` | `serve.rs:20` (only) |
| `site::{allowed_hosts_from_file, manager}` | `pub(in crate::commands)` | `serve.rs:75,135`, `multi_site.rs:64`, `app/mod.rs:47` |
| `site::site_database` | `pub(super)` | `site/docperm.rs:127` |
| `tenant::{apply_tenant, apply_tenant_by_id, manager}` | `pub(in crate::commands)` | `serve.rs:38`, `run.rs:23` |
| `build::{resolve_app_dir, package_name, build_plugin, plugin_path}` | `pub(crate)`/`pub(super)` | `dev/run.rs:46,64`, `deploy.rs:28,33,127-128,144` |
| `lifecycle::{OPERATOR_ID, operator_user, record}` | `pub` | `site/mod.rs:645,773,824`, `migrate.rs:125`, `app/mod.rs` (other front) |
| `backup::{run, restore}` | `pub` | `main.rs:151-152` |
| `config::redact_url(&str)` | `pub(super)` | `tenant.rs:310`, `site/mod.rs:462` |
| `init::run`, `migrate::run`, `deploy::run` | `pub` | `main.rs:139,149,155` |

Nothing in the slice is `#[doc(hidden)]`, and no `pub(crate)` item leaks a
third-party type across the crate boundary. `serve::settings_for*` and
`serve::start` are the only boot seam `run`/`dev` use, which is the correct
shape; the problem is that `dev` bypasses the *publication* half of that seam
(§4 F1).

## 3. Internal structure map

```
ferris-cli/src/commands/
├── serve.rs             719  (prod 1-332, tests 333-719) boot: flags→roles→settings→plugin store→Server::run
├── run.rs                90  (prod 1-51, tests 53-90)      roles from [server].roles → serve::{settings_for,start}
├── multi_site.rs        456  (prod 1-393, tests 394-456)  Host→child-process TCP splicer for `serve --all-sites`
├── migrate.rs           130  project migration (runner + metadata + app-migrate hooks)
├── backup.rs            829  (prod 1-620, tests 621-829)  SQLite VACUUM INTO snapshot, files, config, manifest
├── deploy.rs            518  (prod 1-339, tests 340-518)  docker/k8s/serverless/binary targets
├── build.rs             323  (prod 1-274, tests 276-323)  cargo build → component → plugins/<name>.wasm
├── init.rs              165  (prod 1-97, tests 98-165)    bench skeleton + Procfile
├── lifecycle.rs         168  (prod 1-67, tests 68-168)   site-operator audit principal
├── config.rs            758  (prod 1-466, tests 467-758) get/set/show/reset/edit over ferris.toml
├── tenant.rs            554  (prod 1-406, tests 407-554) pre-sites registry: create/apply/migrate
├── dev/
│   ├── mod.rs            28  children + dev_config (no logic of its own)
│   ├── run.rs           342  entry point: build, bundle, pool, seed, store, load, worker, watcher, serve::start
│   ├── project.rs       185  project check, cargo build, target dir, world/load, rebuild_and_reload
│   ├── artifact.rs       69  artifact-vs-source mtime decision
│   ├── desk.rs          143  ensure the Solid bundle exists (Bun on demand)
│   ├── seed.rs           35  ad-hoc dev operator
│   ├── watch.rs         165  notify watcher, debounce, catch-up rebuild
│   └── tests.rs         429  watcher/artifact/target tests
└── site/
    ├── mod.rs          1071  dispatch + provision + boot merge + install/uninstall + migrate + info
    ├── args.rs          101  SiteArgs/SiteCommand (clap)
    ├── docperm.rs       170  catalogue `docperm.toml` → site `DocPerm` rows
    └── tests.rs         450  boot merge, SQLite path adoption, info redaction, flags
```

Layout rule: `dev/` and `site/` both use the folder form with `mod.rs`, so the
"never both `Name.rs` and `Name/`" rule is respected in this front. The
crate does violate it elsewhere — `ferris-cli/src/features.rs` +
`ferris-cli/src/features/` (outside this front, reported for the orchestrator) —
and `site/mod.rs` violates the second half of the rule: `mod.rs` is supposed to
declare children and the public surface, while 1,071 lines of logic live in it
(§4 F5).

## 4. Findings

No **P0** finding. Nothing here makes a crate stop being a world: the slice
depends on Core and Server through published types, and no change requires
touching three crates. The debt is concentrated in one crate and is mostly
*duplicated entry points* inside it.

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | duplication | `ferris-cli/src/commands/dev/run.rs:109` | The app publication path is implemented twice (`plugin_boot::bootstrap` vs `dev`'s hand-rolled sequence) |
| F2 | P1 | duplication | `ferris-cli/src/commands/site/mod.rs:566` | The migration sequence exists three times with drifting features |
| F3 | P1 | coupling | `ferris-cli/src/commands/dev/project.rs:126` | `dev` publishes the raw cargo artifact, `build`/`serve` publish the encoded component |
| F4 | P1 | layering | `ferris-cli/src/commands/multi_site.rs:311` | A second HTTP front end (head parsing + Host routing) lives in the CLI |
| F5 | P1 | fragmentation | `ferris-cli/src/commands/site/mod.rs:551` | 1,071-line `mod.rs` owns three unrelated responsibilities |
| F6 | P2 | duplication | `ferris-cli/src/commands/run.rs:15` | `run` copies `serve`'s site/tenant preamble and diverges on the default site |
| F7 | P2 | contract-drift | `ferris-cli/src/commands/dev/run.rs:100` | `dev` ignores `[server] workers` and `[runtime] stack` |
| F8 | P2 | duplication | `ferris-cli/src/commands/dev/run.rs:328` | `default_appd_binary` and the worker spawn assembly are duplicated |
| F9 | P2 | test-gap | `ferris-cli/src/commands/backup.rs:161` | A site backup is missing the site's `site_config.json`, `apps.txt` and `plugins/` |
| F10 | P2 | error-handling | `ferris-cli/src/commands/site/mod.rs:682` | `install-app` writes the instance before validating `requires-apps` |
| F11 | P2 | duplication | `ferris-cli/src/commands/serve.rs:76` | The `Host` allow-list has two installers with different semantics |
| F12 | P2 | error-handling | `ferris-cli/src/commands/deploy.rs:49` | Docker/k8s targets act on the CWD, the binary target on the resolved app dir |
| F13 | P2 | duplication | `ferris-cli/src/commands/dev/desk.rs:81` | `--no-desk` is parsed twice: by clap and by an argv scan |
| F14 | P2 | error-handling | `ferris-cli/src/commands/serve.rs:13` | `--all-sites` silently wins over `--site`/`--tenant` |
| F15 | P2 | contract-drift | `ferris-cli/src/features.rs:157` | The `[features]` gate table is duplicated by the CLI and the server |
| F16 | P2 | duplication | `ferris-cli/src/commands/build.rs:161` | "cargo build the app" is implemented in `build.rs` and `dev/project.rs` |
| F17 | P3 | docs-drift | `ferris-cli/src/commands/dev/run.rs:45` | Comments describe a `--hot-reload front` supervisor that does not exist |
| F18 | P3 | docs-drift | `ferris-cli/src/commands/site/mod.rs:14` | "this CLI has no verified backup" is stale: `backup`/`restore` exist |
| F19 | P3 | naming | `ferris-cli/src/commands/backup.rs:11` | The single-file layout is justified by a patch manifest, not by design |
| F20 | P3 | naming | `ferris-cli/src/commands/dev/seed.rs:22` | A hard-coded dev operator password is part of the boot log |
| F21 | P3 | coupling | `ferris-cli/src/commands/lifecycle.rs:50` | One runtime per audit row; called in a loop by `site migrate` |
| F22 | P3 | duplication | `ferris-cli/src/commands/init.rs:91` | The role split is restated in the Procfile and again in supervisord |

### Findings in detail

- **F1 [P1] The app-boot path is implemented twice, and only one copy orders dependencies.** — `ferris-cli/src/commands/dev/run.rs:109`
  Quote: `let plugins = plugin_boot::new_store(`
  Why: `plugin_boot::bootstrap` is documented as the one seam that decides
  which components are published, in what order and what is fatal
  (`ferris-cli/src/commands/plugin_boot.rs:10-13`), and it does the work in a
  specific order: prepare every world and seed `config.toml`
  (`plugin_boot.rs:754`), bind service identities (`758`), preload and read
  `requires-apps` (`759`), topologically order (`760`), apply *all* metadata
  files before publishing any component (`771`), mark process-only apps
  (`796-798`), then publish (`799`) and finally spawn workers (`815`).
  `dev` instead builds its own sequence: `new_store` (`dev/run.rs:109`),
  load **one** app (`dev/project.rs:144`), trust every declared grant
  (`dev/project.rs:156`), spawn the worker by hand (`dev/run.rs:132-158`),
  then hand the store to `serve::start`, which skips `bootstrap` because the
  store is already set (`serve.rs:290,318-321`). Consequences that are visible
  in the code: dev has no dependency ordering, no `prepare_worlds` config
  seeding for the app it runs (the single-app `load_plugin` calls
  `ensure_world_at` but never `plugin_boot::read_world_config`/`seed_config`),
  and no `order_by_dependencies`, so an app that requires another one behaves
  differently in dev than in production. The same store+`load` recipe is also
  repeated by `app/mod.rs:647-660` and `app_hooks.rs:185-197`, so the
  "publication seam" has four manual callers and one orchestrated caller.
  Fix: add `plugin_boot::bootstrap_components(pool, &[AppComponent], dir,
  wasm, appd)` that runs the same prepare→preload→order→files→publish→spawn
  pipeline for an explicit list, and have `bootstrap` and `dev` both call it.

- **F2 [P1] Migration has three owners and three behaviours.** — `ferris-cli/src/commands/site/mod.rs:566`
  Quote: `let mut runner = ferris_schema::MigrationRunner::for_db(&pool);`
  Why: the same sequence (open pool → `MigrationRunner::for_db` →
  `add_schema_migrations` → `run` → per-result logging → count failures →
  `apply_all_metadata` → `LifecycleHook::Migrate` hooks → `lifecycle::record`)
  is written out three times: `migrate.rs:25-52,83-100,116-126`,
  `site/mod.rs:566-648` and `tenant.rs:356-392`. They have already drifted:
  only the project command supports `--dry-run` and `--force`
  (`migrate.rs:28-52`), so a site whose checksum drifted cannot be migrated
  with `ferris site migrate` (`site/mod.rs:569` calls plain `run`), and the
  tenant copy does not apply app metadata at all (`tenant.rs:350-393`). The
  failure policy is also duplicated rather than shared
  (`migrate.rs:73-76`, `site/mod.rs:592-598`, `tenant.rs:383-389` — the third
  one exists because the second was fixed and the first was fixed
  independently). Fix: one `ops::migrate(pool, MigrateOptions { target,
  force, dry_run, metadata_root, apps })` used by all three commands.

- **F3 [P1] `dev` and `build`/`serve` publish differently shaped artifacts.** — `ferris-cli/src/commands/dev/project.rs:126`
  Quote: `let core_wasm = app_core_wasm_path(project_dir, target, package_name, "dev");`
  Why: `build` runs `load_component(&core_wasm)` before writing
  `plugins/<name>.wasm` (`ferris-cli/src/commands/build.rs:198`), and
  `load_component` is exactly the encoder that turns a core module into a
  component (`ferris-wasm/src/component.rs:55-66`). `dev` reads the raw cargo
  output and hands it to `plugin_boot::load` → `preload_component_owned` →
  `Component::from_binary` (`ferris-wasm/src/store/prepared.rs:81`), which
  requires a component. For a `wasm32-wasip3` app (the default, and what the
  tests pin) the artifact already is one, so dev works; for a legacy
  `wasm32-wasip2` app, whose target resolution is explicitly supported
  (`ferris-cli/src/wasm_target.rs:27-32`, `dev/tests.rs:394-404`), the raw
  artifact is a core module and the dev path depends on `Component::from_binary`
  accepting something `build` thought it had to encode. Meanwhile
  `dev/project.rs:141-143` claims "Same publication path as `ferris serve`",
  which is true for the store and false for the bytes. Either way dev is
  exercising a different artifact than the one that will be deployed.
  Fix: make `dev` call the same encoder (`ferris_wasm::load_component`) before
  publishing, or make `build` publish the raw artifact too — one answer in one
  place. **Unverified at runtime**: this was not executed (§7).

- **F4 [P1] A second HTTP front end lives in the CLI and owns Host routing.** — `ferris-cli/src/commands/multi_site.rs:311`
  Quote: `async fn read_head(client: &mut TcpStream) -> Result<Option<Vec<u8>>> {`
  Why: `multi_site.rs` buffers the request head, parses `Host` and
  `X-Frappe-Site-Name` by hand (`multi_site.rs:332-371`), normalizes the host
  (`374-382`), answers `400`/`421` itself (`384-392`), binds the public
  listener and splices the TCP connection (`218-305`). The server already owns
  every one of those decisions: `ferris-server` binds the listener, and the
  `Host` allow-list installed through `ferris_core::tenant::install_allowed_hosts`
  is what produces the `421` (`serve.rs:76`, `site/mod.rs:1017-1035`). So the
  deployment now has two authorities for "which host is this process" — the
  proxy's route table and the child's allow-list — and a change to either rule
  must be repeated in the other. `multi_site.rs:9-11` explains why one site per
  process (the schema registry is global), which is a sound constraint; the
  problem is *where* the dispatcher lives. It is an HTTP routing layer in the
  CLI crate, next to `serve.rs`, with its own head parser, not a server seam.
  Fix: move the dispatcher behind a `ferris-server` feature
  (`ServerRole`-independent, e.g. a `proxy` module with a published
  `serve_multi(sites, listen)`), or ship it as a separate small binary; the CLI
  should only pass the site list.

- **F5 [P1] `site/mod.rs` is a god `mod.rs`.** — `ferris-cli/src/commands/site/mod.rs:551`
  Quote: `fn migrate_site(manager: &SiteManager, name: &str, target: Option<u32>) -> Result<()> {`
  Why: 1,071 lines in a `mod.rs`, against the README's rule that `mod.rs`
  "declares only its children and the module's public surface; logic lives in
  the fragment files" (`docs/audits/arquitectura/README.md:52-53`) and against
  the repo's 600-line gate. It owns at least four responsibilities with no
  shared state: subcommand dispatch and CRUD (`41-544`), SQLite path adoption
  (`268-353`), deploy-time app install/uninstall/migrate with hooks, metadata
  and permissions (`551-837`), and the process boot merge plus the `Host`
  allow-list (`839-1068`). The boot half is imported by four other modules
  (`serve`, `run`, `dev`, `context`), so the file cannot be read or changed
  without crossing all of them. Fix: `site/mod.rs` (dispatch only) +
  `site/provision.rs` (`new`/`delete`/`enable`/`info`) + `site/boot.rs`
  (`apply_site*`, `allowed_hosts*`) + `site/apps.rs` (`install_app`,
  `uninstall_app`, `migrate_site`, `docperm`).

### Local debt (P2/P3)

- **F6 [P2] `run` duplicates `serve`'s preamble and resolves the site differently.** — `ferris-cli/src/commands/run.rs:15`
  Quote: `if let Some(name) = args.site.as_deref() {`
  `serve.rs:29-41` and `run.rs:11-26` are the same site/tenant/allow-list
  block, copied; only `serve` adds `--cors-origin` and the
  `default_site_name` fallback (`serve.rs:19-21`). So `ferris site use acme`
  changes what a bare `ferris serve` boots but not what a bare `ferris run`
  boots, and `site/args.rs:42` documents the selection as "the site a bare
  `ferris serve` uses". Two entry points, two answers to "which site".

- **F7 [P2] `dev` silently drops two server settings.** — `ferris-cli/src/commands/dev/run.rs:100`
  Quote: `let runtime_handle = Arc::new(crate::runtime::server_runtime()?);`
  `serve` builds the runtime with the configured stack and `[server] workers`
  (`serve.rs:281-287`); `dev` uses the defaults. `settings_for` is shared, so
  every other knob reaches dev, which makes the omission look like a decision
  rather than a gap. A dev session cannot reproduce a production worker/stack
  configuration.

- **F8 [P2] The worker spawn is written twice, including a verbatim helper.** — `ferris-cli/src/commands/dev/run.rs:328`
  Quote: `fn default_appd_binary() -> anyhow::Result<std::path::PathBuf> {`
  The same function with the same `FERRIS_APPD_BIN`/sibling lookup exists at
  `plugin_boot.rs:340`, and `AppQueue::start_with` is assembled with the same
  cgroup/nice/timeout/worlds arguments at `dev/run.rs:303-324` and
  `plugin_boot.rs:297-329`. A fix to worker startup (a new limit, a new
  argument) lands in one of the two.

- **F9 [P2] A site backup is not a backup of the site.** — `ferris-cli/src/commands/backup.rs:161`
  Quote: `entries.push(copy_hashed(&config.source.config_path, &destination, dir)?);`
  Inside a site, `context::prepare` rewrites the database and files root to the
  site's (`context.rs:324-333`), but the config that is copied and restored is
  the bench's `config/ferris.toml` (`backup.rs:157-165`, `310`). The site's
  `site_config.json`, `apps.txt` and `plugins/<app>/` — the parts that make the
  directory a site, per AGENTS §2 — are never captured, so a restore into a
  fresh bench produces data without a site. Should be one backup unit per
  zone (bench or site), documented in the manifest's `dialect`/provenance
  fields that already exist.

- **F10 [P2] `install-app` validates dependencies after installing.** — `ferris-cli/src/commands/site/mod.rs:682`
  Quote: `let manifest = manager.install_app(site, app, force)?;`
  The instance world, `plugin.toml`, `apps.txt` and the app's metadata are
  already written (`682-731`) when `requires-apps` is checked at `739-752`; a
  missing dependency or a cycle then fails the command, but the comment at
  `736-738` promises it fails "instead of leaving a site that cannot boot" —
  the site is already in that state. The dependency probe also uses a throwaway
  in-memory pool (`746`), so the components are compiled twice. Validate
  (`plugin_boot::validate_dependencies`) before `manager.install_app`, on the
  components the catalogue would install.

- **F11 [P2] The `Host` allow-list has two installers.** — `ferris-cli/src/commands/serve.rs:76`
  Quote: `if !hosts.is_empty() && !ferris_core::tenant::install_allowed_hosts(hosts) {`
  `serve::apply_allowed_hosts` fails on any second install; `site::install_allowed_hosts`
  (`site/mod.rs:1017-1035`) tolerates an identical re-install because dev
  re-enters the boot path. Two callers, two policies, one process-global
  `OnceLock`. The tolerant one should be the only one, with the strict
  difference expressed at the caller.

- **F12 [P2] `deploy` mixes the resolved app directory with the CWD.** — `ferris-cli/src/commands/deploy.rs:49`
  Quote: `if !std::path::Path::new("Dockerfile").exists() {`
  `run` resolves `project_dir` (`28`) and builds from it (`33`), and
  `deploy_binary` writes from it (`126-147`), but the docker context is `.`
  (`48-76`) and the k8s manifests are `k8s/` (`81-91`), both relative to the
  process CWD. From the bench root with one app, `ferris deploy --target docker`
  builds the app and then looks for a Dockerfile in the bench.

- **F13 [P2] A flag is parsed twice.** — `ferris-cli/src/commands/dev/desk.rs:81`
  Quote: `std::env::args_os().any(|arg| arg == "--no-desk" || arg == "--api-only")`
  `DevArgs::no_desk` exists and is already in scope at the call site
  (`dev/run.rs:90`), but `ensure_desk_bundle()` takes no argument and rescans
  argv, so a future rename of the flag silently changes behaviour, and an
  `--api-only` that appears as a value of another flag would be honoured.

- **F14 [P2] Contradictory serve flags are not rejected.** — `ferris-cli/src/commands/serve.rs:13`
  Quote: `if args.all_sites {`
  `serve --all-sites --site acme` (or `--tenant x`) returns into the
  dispatcher before the site/tenant branch, so the explicit selection is
  ignored with no error. Every other CLI conflict in the slice is a typed error
  (`run.rs:29-39`, `site/mod.rs:892-904`).

- **F15 [P2] The `[features]` gate table is duplicated across the crate seam.** — `ferris-cli/src/features.rs:157`
  `features::mismatches` lists the seven gated flags by hand
  (`features.rs:165-181`) and the module tells the reader to keep it in sync
  with `ferris_server::server::validate_compiled_features`
  (`features.rs:30-35`). `serve::settings_for_with_features` calls the CLI copy
  (`serve.rs:165`) and `Server::run` calls the server copy
  (`ferris-server/src/server/run.rs:85`). One list belongs in
  `ferris-server::host_features`; the CLI should render the message, not own a
  second rule set. (The CLI end is `fw-cli-root`, outside this front.)

- **F16 [P2] The cargo invocation for an app is duplicated.** — `ferris-cli/src/commands/build.rs:161`
  Quote: `let mut cmd = std::process::Command::new("cargo");`
  `dev/project.rs:34-46` repeats the same `cargo build --target <resolved>
  --profile <p>`, the same `CARGO_PROFILE_DEV_DEBUG` policy and the same
  `--quiet` switch. `build.rs:164-167` even says "Same policy as `ferris dev`",
  which is a comment where a shared function should be.

- **F17 [P3] Comments describe a removed frontend supervisor.** — `ferris-cli/src/commands/dev/run.rs:45`
  Quote: `// and frontend supervisor all see the same crate.`
  `site/mod.rs:1014` goes further and names a `ferris dev --hot-reload front`
  invocation; `DevArgs` has no such flag (`commands/mod.rs:156-186`) and no
  child re-enters `dev::run`.

- **F18 [P3] The "no backup" rationale is stale.** — `ferris-cli/src/commands/site/mod.rs:14`
  Quote: `//! undone and this CLI has no verified backup.`
  `backup.rs` and `restore.rs` now exist (SQLite, with checksums); the same
  sentence is repeated at `tenant.rs:338-340`. The commands still only delete
  configuration, which is fine — the justification is what drifted.

- **F19 [P3] A file layout justified by an audit patch.** — `ferris-cli/src/commands/backup.rs:11`
  Quote: `//! Size note: this patch's allowed-file list names only this file, so the`
  The comment explains the single-file shape by a patch manifest, not by
  cohesion. The file is 829 lines (620 production + 209 test), i.e. over the
  repo gate, so the note documents the exception instead of the design.

- **F20 [P3] A hard-coded dev credential is printed at boot.** — `ferris-cli/src/commands/dev/seed.rs:22`
  Quote: `password = "ferrisAdmin123",`
  Dev-only and logged, but it is a literal in the boot path; an env override
  (`FERRIS_DEV_ADMIN_PASSWORD`) would keep the convenience without a constant
  in the source.

- **F21 [P3] One runtime per audit row.** — `ferris-cli/src/commands/lifecycle.rs:50`
  Quote: `let result = crate::runtime::block_on_runtime(Some(1)).map(|rt| {`
  `site::migrate_site` calls `lifecycle::record` once per app
  (`site/mod.rs:644-646`), so N apps build N runtimes. The caller already owns
  one.

- **F22 [P3] The process split is restated in three places.** — `ferris-cli/src/commands/init.rs:91`
  Quote: `let body = "web: ferris serve --api --web --realtime\n\`
  The same three commands appear in `deploy.rs:228-248` (supervisord) and in
  the docs. A role rename has to be found in three strings; one constant would
  do.

**Verified correct and not to be disturbed.** `serve::settings_for*` is the
single settings builder (`serve.rs:152-186`) and `run`/`dev` both use it
(`run.rs:44`, `dev/run.rs:94`). `serve::start` does *not* re-implement
`ferris-server::run`: it creates the runtime, publishes apps, then calls
`Server::new(settings).run()` (`serve.rs:274-312`), and the pool it may create
is handed to the server through `settings.pool` (`serve.rs:291-298`,
`ferris-server/src/server/run.rs:106-109`). `site::apply_site` documents and
honours the precedence environment > `site_config` > `common_site_config`
(`site/mod.rs:916-961`) with a test (`site/tests.rs:284-301`). The SQLite
adoption of a pre-layout file is one-shot and tested (`site/tests.rs:229-263`).

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B (and C) |
|---|---|---|
| Publish a set of app components | `plugin_boot::bootstrap` (`plugin_boot.rs:716`) | `dev/run.rs:109-171` + `dev/project.rs:118-165`; also `app/mod.rs:647-660`, `app_hooks.rs:185-197` |
| Migrate a database | `migrate.rs:25-52` | `site/mod.rs:566-648`; `tenant.rs:356-392` |
| Resolve the `ferris-appd` binary | `plugin_boot.rs:340` | `dev/run.rs:328` |
| Spawn a worker process | `plugin_boot.rs:282-337` | `dev/run.rs:293-325` |
| Build an app's wasm | `build.rs:153-208` | `dev/project.rs:26-51` |
| Point a process at a site | `site::apply_site_by_name` (`site/mod.rs:854`) | called from `serve`, `run`, `dev`, `context` — one implementation, four entry points, and each entry point repeats the surrounding site/tenant/allow-list code (`serve.rs:29-41`, `run.rs:11-26`, `dev/run.rs:38-40`) |
| Map `CoreDatabaseConfig` → CLI strings | `site::apply_database` (`site/mod.rs:969`) | `tenant::apply_tenant` (`tenant.rs:78-103`, same 13 assignments); the site copy already says tenant "should delegate here" (`site/mod.rs:963-968`) |
| Install the process `Host` allow-list | `serve::apply_allowed_hosts` (`serve.rs:74`) | `site::install_allowed_hosts` (`site/mod.rs:1017`) |
| Host → instance routing | `multi_site::route_key` (`multi_site.rs:332`) | `ferris-server` listener + allow-list (`ferris-server/src/server/run.rs:679-743`) |
| The web/worker/scheduler process split | `init.rs:91-93` (Procfile) | `deploy.rs:228-248` (supervisord) |
| The `[features]` boot gate | `ferris-cli/src/features.rs:165` | `ferris-server/src/server/gating.rs` (`validate_compiled_features`) |

The single-owner cases that are right: `build` owns the component encoding,
`deploy` owns target selection, `backup` owns the archive format, `lifecycle`
owns the operator principal, `docperm` owns the catalogue permission file.

## 6. Proposed target structure

Goal: one boot sequence, one migration, one backup unit, one host-routing
authority, and commands that stay thin.

```
ferris-cli/src/commands/
├── boot/                     NEW — the one pre-boot for serve/run/dev
│   ├── mod.rs                `boot::prepare(cli, roles, BootOptions) -> ServerSettings`
│   ├── settings.rs           moved from serve.rs:113-331 (settings_for*, build_core_config, database_config, i18n)
│   └── plugins.rs            wraps plugin_boot::bootstrap / bootstrap_components + worker spawn
├── ops/                      NEW — database lifecycle, one implementation
│   ├── mod.rs
│   ├── migrate.rs            `ops::migrate(pool, options)` used by project/site/tenant
│   └── backup.rs             zone-aware unit: bench (config+database+files) or site (site_config+apps.txt+plugins+database+files)
├── serve.rs                  only: flags -> roles -> boot::prepare -> Server::run (keeps --all-sites dispatch)
├── run.rs                    only: roles from [server].roles -> boot::prepare -> Server::run
├── dev/                      dev-specific only
│   ├── mod.rs
│   ├── run.rs                boot::prepare(dev roles) -> publish the built component via boot::plugins -> Server::run
│   ├── project.rs            build through build::build_plugin (no second cargo invocation)
│   ├── desk.rs               ensure_desk_bundle(no_desk: bool) — flag passed, not sniffed
│   ├── artifact.rs, watch.rs, seed.rs, tests.rs
├── site/
│   ├── mod.rs                dispatch only (+ `mod` declarations)
│   ├── args.rs
│   ├── provision.rs          new/list/use/info/delete/enable/disable
│   ├── boot.rs               apply_site_by_name/apply_site/allowed_hosts*/site_database
│   ├── apps.rs               install_app/uninstall_app/migrate_site
│   ├── docperm.rs
│   └── tests.rs
├── tenant.rs                 only the pre-sites registry; delegate the database mapping to site::apply_database
├── init.rs, build.rs, deploy.rs, config.rs, lifecycle.rs, multi_site.rs
└── (multi_site: propose moving the dispatcher into ferris-server as a `proxy` module; the CLI keeps the site list and the flag)
```

Visibility changes: `serve::settings_for`/`start`/`apply_allowed_hosts` become
`boot::{prepare, run, allowed_hosts}`; `plugin_boot` keeps its public API but
gains `bootstrap_components` and becomes the only store+load recipe; `dev`'s
`project::{app_core_wasm_path, resolve_wasm_target, target_dir}` stay
`pub(crate)` because `build` and `doctor` legitimately consume them. `site`
keeps exactly two `pub(crate)` exports (`apply_site_by_name`, `manager`) and
one `pub(in crate::commands)` (`default_site_name`), re-exported through the new
`site/boot.rs`.

## 7. Risks and open questions

- **Unverified at runtime**: no build, test, `cargo`, `bun` or server was run in
  this phase (README §7). F3's claim that a raw `wasm32-wasip2` module fails at
  `Component::from_binary` is read from the code (`ferris-wasm/src/component.rs:55-66`,
  `ferris-wasm/src/store/prepared.rs:81`) and is **not** reproduced. If a
  wasip2 build already emits a component, F3 shrinks to "dev and build read
  different files", still a P2.
- Whether `multi_site` can move into `ferris-server` depends on the schema
  registry remaining process-global (`multi_site.rs:5-11`). If the registry ever
  becomes per-site, the dispatcher disappears and this question is moot.
- `backup`/`restore` support SQLite only (`backup.rs:8-9`). Making a site
  backup complete (F9) is easy for SQLite (`VACUUM INTO`) and needs a
  pg_dump/mysqldump contract for the other dialects; that is a Core/ops decision,
  not a CLI one.
- `site::apply_site` deliberately ignores a legacy per-app `instances` key
  (`site/mod.rs:957-961`); do not "restore" it while refactoring.
- The crate-wide layout violation `features.rs` + `features/` is outside this
  front; it is listed here so the orchestrator does not attribute it to
  `fw-cli-root` twice.
- `context::prepare` is the only place that decides which commands get an
  implicit site (`context.rs:311-353`). Moving the boot merge must not change
  that table; it is covered by `site/tests.rs` only indirectly.
- No test in the slice asserts that `serve` and `dev` produce the same
  publication result for the same component. That is the regression test the
  F1 fix needs.

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/backup.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/build.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/deploy.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/init.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/lifecycle.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/migrate.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/multi_site.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/run.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/serve.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/tenant.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/dev/artifact.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/dev/desk.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/dev/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/dev/project.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/dev/run.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/dev/seed.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/dev/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/dev/watch.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/site/args.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/site/docperm.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/site/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-cli/src/commands/site/tests.rs
