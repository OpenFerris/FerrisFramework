# ferris-core/all-2 — architecture audit

## 1. Scope

`FerrisCore/ferris-core/src` slice `core-core-all-2`: 22 files, 5413 lines. It
holds five of the crate's cross-cutting concepts rather than one vertical:

| Area | Files | What it owns |
|---|---|---|
| i18n | `i18n/mod.rs` | `Locale`, `Catalog`, `I18n`, `Accept-Language` negotiation, the embedded `en`/`es` catalogue assembly |
| themes | `themes.rs` | the registry of app-registered extra themes and its `Registration` outcome |
| ui_extensions | `ui_extensions/validation.rs` | validation/collection rules for app-declared slots, dashboards, widgets, website routes |
| config | `config/load.rs`, `config/models/{auth,features,observability,server}.rs` | the `ferris.toml` model, its loader and the defaults |
| site apps | `site/{mod,apps,manifest,tests}.rs` | `sites/<site>/` layout, the global `apps/` catalogue, `plugin.toml` |
| supporting | `error.rs`, `user.rs`, `permissions/user_permission.rs`, `ports/mod.rs`, `registry/mod.rs`, `workspaces/*`, `hooks/tests.rs` | error taxonomy, identity, the user-permission port, service ports, the shared owner registry, the workspace store |

It is the bottom of the graph: `ferris-schema` (native feature), `ferris-auth`,
`ferris-document`, `ferris-api`, `ferris-server`, `ferris-wasm` and `ferris-cli`
all depend on it, so anything declared here is a de-facto contract for six
crates in two repositories.

Verdict for this slice: **no P0**. The genuinely duplicated concepts are either
dead on one side (the core config loader) or split by a real crate-graph
constraint (the wire-contract twins). The two findings that matter are P1: the
`ferris.toml` schema has two owners, and `plugin.toml` is parsed by two
independent manifest types in two crates. The module-layout rule (§2 of the
audit README) is respected: every folder module has `mod.rs`, every leaf is
`Name.rs`, and there is no `Name.rs` + `Name/` collision in this front (verified
with the directory listing, §3).

## 2. Published API surface

| Item | Declared | Consumers (verified) |
|---|---|---|
| `I18n`, `Catalog`, `Locale`, `negotiate` | `i18n/mod.rs:261`, `:147`, `:65`, `:527` | `ferris-api/src/doc_meta.rs:17`, `ferris-api/src/themes.rs:32`, `ferris-server/src/router/i18n.rs:18`, `ferris-cli/src/commands/serve.rs:4` |
| `I18n::new` / `with_catalog` / `Catalog::from_toml` | `i18n/mod.rs:276`, `:343`, `:169` | `ferris-cli/src/commands/serve.rs:201`, `ferris-cli/src/config/i18n.rs:146`, `ferris-cli/src/commands/app_catalogues.rs:80`, `ferris-api/src/doc_meta.rs:327` |
| `MetaTranslate` (+ key builders) | `i18n/keys.rs:134` (re-exported `i18n/mod.rs:31`) | `ferris-api/src/doc_meta.rs:77`, `ferris-api/src/desk/layout.rs:129`, `ferris-api/src/action.rs:287`, `ferris-api/src/ui.rs:77` |
| `themes::{ThemeSpec, Registration, register_theme(s), registered_themes}` | `themes.rs:35,55,75,101,116` | `ferris-wasm/src/store/doctypes.rs:264`, `ferris-wasm/src/descriptor/json.rs:12`, `ferris-api/src/themes.rs:20` |
| `ui_extensions::{Registration, register_app_ui, registered_*, dashboard_route_problem}` | `ui_extensions/registry.rs:17,36`; `validation.rs:87` | `ferris-wasm/src/store/doctypes.rs:298`, `ferris-wasm/src/descriptor/json.rs:13`, `ferris-api/src/ui.rs:139`, `ferris-api/src/dashboard_layout/layout.rs` (route rule) |
| `workspaces::{register_app_workspaces, WorkspaceSet, WorkspaceRegistration, specs}` | `workspaces/registry.rs:22`; `set.rs:13,35` | `ferris-wasm/src/store/doctypes.rs:275`, `ferris-server/src/workspaces.rs`, `ferris-print/src/workspaces.rs`, `ferris-email/src/workspaces.rs`, `ferris-website/src/workspaces.rs`, `ferris-integrations/src/workspaces.rs`, `ferris-api/src/desk/layout.rs` |
| `site::{SiteManager, SiteConfig, AppManifest}` | `site/mod.rs:22-26` | `ferris-cli/src/commands/app/mod.rs:476,515`, `ferris-cli/src/commands/site/mod.rs:652,682`, `ferris-cli/src/commands/plugin_boot.rs` (`CONFIG_FILE`, `LOCALES_DIR`) |
| `User`, `UserType`, `CreateUserInput`, `UpdateUserInput`, `UserFilters`, `UserRole` | `user.rs:25,33,42,269,283,297` | `ferris-auth/src/user.rs:8-11` re-exports them; no other consumer (§4 F13) |
| `UserPermissionRule`, `UserPermissionSource`, `user_permissions_for`, `value_denied_by_user_permissions` | `permissions/user_permission.rs:51,161,196,226` | `ferris-document/src/engine/support/perm.rs:5`, `ferris-api/src/authz/install.rs:267`, `ferris-api/src/doc_meta.rs:400`, `ferris-wasm/src/host_impl/tests/docstore.rs:642` |
| `ServiceHandles`, `QueuePort`, `MailerPort` | `ports/mod.rs:17-19` | `ferris-jobs/src/ports.rs`, `ferris-server/src/server/run.rs`, `ferris-api/src/router/state.rs` |
| `Config` + its sections + `TlsMinVersion` | `config/load.rs`, `config/models/*` | `ferris-server/src/server/boot.rs:7`, `ferris-cli/src/commands/serve.rs:5`, `ferris-cli/src/features.rs:41` |
| `Error` + 17 variant enums | `error.rs:5` | `ferris-api/src/router/error.rs:19`, every vertical |
| `OwnerRegistry<T>` | `registry/mod.rs:31` | crate-private (`mod registry;` in `lib.rs:29`), used by `workspaces/registry.rs:10` and `ui_extensions/registry.rs:9` |

## 3. Internal structure map

```
config/             load.rs 357   figment loader (dead) + Default impls for 14 sections
  models/           auth 110, features 97, observability 45, server 116
i18n/               mod.rs 920 (576 code + 344 inline tests); keys.rs (metadata keys)
themes.rs           215   ThemeSpec, Registration, private global Vec, 5 tests
user.rs             373   User + 3 DTOs + UserRole + 6 tests
error.rs            510   17 error enums, one root enum
permissions/        user_permission.rs 361   rule type + process port + 3 predicates
ports/              mod.rs 19 (3 submodules re-exported)
registry/           mod.rs 118   OwnerRegistry<T> + tests/
site/               mod 27, apps 468, manifest 110, tests 627
ui_extensions/      validation.rs 131   collect/validate helpers
workspaces/         mod 45, registry 88, set 78, tests 300
hooks/              tests.rs 298 (2 duplicate mock docs)
```

Layout check (README §2): `i18n/`, `site/`, `workspaces/` and `registry/` use
`mod.rs` + children; `themes.rs`, `user.rs`, `error.rs`,
`ui_extensions/validation.rs` are leaves; no directory in this front carries
both `X.rs` and `X/`. `mod.rs` files only declare/ re-export (checked
`site/mod.rs:14-26`, `workspaces/mod.rs:30-45`, `registry/mod.rs:117-118`);
logic lives in the fragments.

## 4. Findings

| ID | Sev | Type | One line |
|---|---|---|---|
| F1 | P1 | duplication/layering | `ferris.toml` model and defaults declared in core and again in the CLI |
| F2 | P1 | duplication | `plugin.toml` parsed by two independent `ManifestFile` types |
| F3 | P2 | dead-code | core's config loader has no caller; the CLI loads the same file |
| F4 | P2 | dead-code | `[logging]`/`[telemetry]` modelled but unreachable and unconsumed |
| F5 | P2 | duplication | three unrelated `Registration`-shaped outcomes |
| F6 | P2 | duplication | themes keeps the private registry plumbing `OwnerRegistry` exists to remove |
| F7 | P2 | duplication | theme/style/grid spec twins with a one-way guard and drifting serde defaults |
| F8 | P2 | duplication | the shipped locale set is declared three times |
| F9 | P2 | duplication | catalogue acceptance rules live in two CLI functions, not in `Catalog` |
| F10 | P2 | test-gap | the ten catalogue fragments are never parsed by a test |
| F11 | P2 | test-gap | the theme registry is a global outside the documented test lock |
| F12 | P2 | duplication | the user identity has three shapes; `allow_modules` travels untyped |
| F13 | P2 | dead-code | four user DTOs are kept only as a "historical path" re-export |
| F14 | P2 | dead-code | `app_prefix` is a documented rule with no caller and no enforcement |
| F15 | P2 | dead-code | eight error variants are never named; link failure classified twice |
| F16 | P2 | coupling | `ConfigError::Parse` publishes `figment::Error` for a dead loader |
| F17 | P2 | error-handling | uninstall bypasses the one apps/config sync helper |
| F18 | P2 | duplication | the catalogue-copy rule is written twice in `site/apps.rs` |
| F19 | P2 | contract-drift | `docperm.toml` is a CLI constant re-typed as a literal in core |
| F20 | P2 | duplication | the `[features]` vocabulary exists in four lists |
| F21 | P2 | duplication | two identical `DocumentHook` mocks in one test file |
| F22 | P2 | bug | the reserved dashboard-route list misses `/tree`, `/gantt`, `/workspace` |
| F23 | P2 | fragmentation | `i18n/mod.rs` is 920 lines with three responsibilities |
| F24 | P3 | docs-drift | `themes::Registration` doc names the wrong twin field |
| F25 | P3 | docs-drift | `FeatureFlags` doc claims every flag is compile-checked at boot |
| F26 | P3 | error-handling | `TlsConfig::min_version` returns a bare `String` error |
| F27 | P3 | duplication | two `serde_json::Error → Error` conversion paths |
| F28 | P3 | fragmentation | `User::new` and `User::guest` repeat the same 22-field initialiser |

- **F1 [P1] The `ferris.toml` schema has two owners** — `FerrisCore/ferris-core/src/config/models/auth.rs:9`; `FerrisFramework/ferris-cli/src/config/auth.rs:7`
  Quote: `pub struct AuthConfig {`
  Quote: `pub struct AuthConfig {`
  Why: `AuthConfig`, `ServerConfig`, `DatabaseConfig` and `FilesConfig` are
  declared field-for-field in both crates (including the default constants:
  `ferris-cli/src/config/auth.rs:100-113` repeats 5/15/60/30/5/`"Ferris"` from
  `config/load.rs:145-164`), while `EmailConfig`, `SearchConfig`,
  `RealtimeConfig`, `JobsConfig`, `SchedulerConfig`, `RetentionConfig`,
  `FeatureFlags`, `AppsConfig` and `SecretsConfig` are the same type
  (`ferris-cli/src/config/types.rs:4-6,41-72`). `ferris-cli` then transcribes
  one model into the other by hand in `serve.rs:208-262`. There is no rule
  saying which side owns a key, so the split has already drifted: the CLI
  `RedisConfig` has two fields where core has four
  (`config/models/runtime.rs:9-14`), and `serve.rs:214-215` therefore hardcodes
  `connection_timeout_secs: 5` / `command_timeout_secs: 30`, which an operator
  cannot configure although core documents them. Adding a `[auth]` or
  `[server]` key means touching two crates and three files, and a key added to
  core alone is silently unconfigurable.
  Fix: one model for the file. Keep the sections in `ferris-core` (or a
  dedicated `ferris-config` leaf), let the CLI deserialize `ferris_core::Config`
  directly and add only its own `[project]`/`[cli]`/`[runtime]` tables; delete
  the four copies and `build_core_config`.

- **F2 [P1] `plugin.toml` is parsed by two independent manifest types** — `FerrisCore/ferris-core/src/site/manifest.rs:47`; `FerrisFramework/ferris-wasm/src/trust.rs:176`
  Quote: `struct ManifestFile {`
  Quote: `struct ManifestFile {`
  Why: the catalogue (`ferris-core`) reads `name`/`version`/`[config]`; the
  trust layer (`ferris-wasm`) re-reads `name`/`version` plus
  `publisher`/`key_id`/`capabilities`/`http_hosts`/`process_bins`/
  `service_roles` from the same file, with a second `default_version`
  (`site/manifest.rs:55`, `trust.rs:194`) and a second
  `is_valid_app_name`/missing-wasm validation (`manifest.rs:80-94`,
  `trust.rs:251-259`). Neither type can see the other's keys, so "what
  `plugin.toml` declares" has no single definition: a key added to the signed
  subset is invisible to the catalogue and vice versa, and the two parsers can
  disagree about a package. `service_identity.rs:105-116` shows the third
  reader (a hand-built manifest in tests).
  Fix: one `PluginManifest` in `ferris-core::site::manifest` with every key and
  `#[serde(default)]`; `ferris-wasm::trust` takes `&PluginManifest`, hashes
  `<name>.wasm` and projects only the signed subset. Delete `trust::ManifestFile`.

- **F3 [P2] Core's config loader is dead;** the CLI owns the live one —
  `config/load.rs:14` `    pub fn load() -> Result<Self> {` and
  `FerrisFramework/ferris-cli/src/config/load.rs:14`
  `    pub fn load(config_file: Option<&str>, project_dir: Option<&str>) -> Result<Self> {`.
  `grep -rn --include='*.rs' "Config::load_from\|Config::load()"` over both
  repositories returns only `ferris-core/src/config/load.rs:15`,
  `config/tests.rs:226` and a comment in `ferris-cli/src/config/load.rs:118`:
  no production caller. `config_dir()` / `FERRIS_CONFIG_DIR` are likewise only
  used inside `load.rs`. The 15 `impl Default` blocks it carries exist to feed
  a loader nobody calls. This dead owner is what lets the duplicate model of F1
  look legitimate.
  Fix: either delete `load.rs`/`config_dir`/`ConfigError::Parse` and let the CLI
  own the only loader, or move the CLI loader into core and have the CLI call
  it. Do not keep both.

- **F4 [P2] `[logging]` and `[telemetry]` are modelled but unreachable** —
  `config/models/observability.rs:7` `pub struct LoggingConfig {`. `CliConfig`
  has no `logging`/`telemetry` field (`ferris-cli/src/config/types.rs:25-93`),
  so the CLI's TOML→`CliConfig` conversion drops an operator's `[logging]`
  table silently, and `serve` fills the core field with
  `logging: Default::default(),` (`ferris-cli/src/commands/serve.rs:255`).
  No code reads `LoggingConfig`, `LogFileConfig`, `LogFormat`, `LogOutput` or
  `TelemetryConfig` outside their definition and the `lib.rs:41-44` re-export
  (grep over both repositories); the CLI configures `tracing` from `RUST_LOG` in
  `ferris-cli/src/main.rs:95-96`. This is a documented knob that does nothing.
  Fix: wire `[logging]`/`[telemetry]` through the final config owner (F1) and
  consume them at boot, or delete the section and stop advertising it.

- **F5 [P2] Three unrelated registration outcomes** —
  `themes.rs:55` `pub struct Registration {` (`names`, `warnings`),
  `ui_extensions/registry.rs:17` `pub struct Registration {` (`components`,
  `warnings`), `workspaces/set.rs:13` `pub struct WorkspaceRegistration {`
  (`names`, `warnings`). Same concept ("what was kept, what was rejected in
  place"), three types, two of them exported with the same name from the same
  crate, and three copies of the "registration never fails, warnings describe
  the drop" policy. `ferris-api/src/themes.rs:20` re-exports one of them as
  public API.
  Fix: one `Registration { kept: Vec<String>, warnings: Vec<String> }` in
  `registry` (or `themes` reusing `WorkspaceRegistration`'s shape); alias the
  field per store only at construction.

- **F6 [P2] `themes` still hand-rolls the registry primitive** —
  `themes.rs:63`
  `static EXTRA_THEMES: OnceLock<RwLock<Vec<ThemeSpec>>> = OnceLock::new();`
  plus its own `registry()` accessor and its own
  `PoisonError::into_inner` recovery (`themes.rs:84-90`). `registry/mod.rs:3-6`
  opens "`workspaces` and `ui_extensions` each keep their app declarations in a
  process-wide `OnceLock<RwLock<Vec<T>>>` … This module owns it once so the two
  stores cannot drift apart again". Themes is a third store with a fourth copy of the
  policy, keyed by theme id instead of owner, so it is not covered by the
  shared poison/lock rule.
  Fix: `static THEMES: OwnerRegistry<ThemeSpec>` and do the id-replace inside
  `write` (the replace policy stays local, the storage does not).

- **F7 [P2] The theme/style/grid spec twins are guarded one way only** —
  `themes.rs:35` `pub struct ThemeSpec {` vs
  `FerrisCore/ferris-schema/src/contract/theme.rs:29` `pub struct ThemeSpec {`.
  The same twin family continues with `ui_extensions::StyleSpec` /
  `contract::StyleSpec`, `DashboardStyle` / `contract::DashboardStyle` and
  `GridSizeSpec` / `contract::GridSize`, plus the `MAX_*` constants duplicated
  (`ui_extensions/specs.rs:162-166` vs `contract/style.rs:42-48`). The split is
  forced by the graph (`ferris-schema` depends on `ferris-core`), but the
  guard is a single core→contract serialization test
  (`ferris-api/src/themes.rs:143`, `ferris-api/src/ui.rs:404`) and the shapes
  already disagree on serde: the contract defaults `label`/`dark`/`vars`
  (`contract/theme.rs:31-36`), core requires `label`/`dark`
  (`themes.rs:36-41`). An app's `describe()` theme without a `label` is
  accepted by the wire type and rejected by the registry type.
  Fix: introduce a dependency-free `ferris-style` (or `ferris-contract`) leaf
  crate under both, move the four types and the `MAX_*` constants there, and
  re-export from `ferris-schema::contract` and `ferris-core`. (Moving them into
  `ferris-core` is not an option: that crate carries `ring`, `figment` and
  `dirs` unconditionally — see §7.)

- **F8 [P2] The shipped locale set is declared three times** —
  `i18n/mod.rs:279` `        let en = Locale("en".to_string());` (and line 286
  for `es`), `site/config.rs:47`
  `    vec![DEFAULT_LOCALE.to_string(), "es".to_string()]`,
  `ferris-cli/src/config/i18n.rs:23`
  `const BUILTIN_LOCALES: [&str; 2] = ["en", "es"];`. Adding a `pt.toml` to
  `ferris-core/src/i18n` does not advertise it: `I18n::new` parses the two
  hardcoded catalogues but only puts `en` (plus the caller's list) into
  `supported`, and both config layers keep their own copy of the pair. The
  same policy also has two config shapes (`site/config.rs:91,93`
  `default_locale`/`supported_locales` vs
  `ferris-cli/src/config/i18n.rs:30,35` `default_locale`/`supported`, copied in
  both directions at `ferris-cli/src/commands/site/mod.rs:177-178,955-956`)
  and three normalizers (`i18n/mod.rs:293-302`, `site/config.rs:51`,
  `ferris-cli/src/config/i18n.rs:62`).
  Fix: one `LocalePolicy` in `ferris-core::i18n` (`default`, `supported`) plus
  one `SHIPPED_LOCALES` constant built from the embedded fragments; both config
  layers deserialize into it instead of re-declaring it.

- **F9 [P2] Catalogue acceptance is enforced outside the catalogue type** —
  `ferris-cli/src/config/i18n.rs:167`
  `    if catalog.is_empty() || catalog.messages().any(|(key, _)| !is_valid_key(key)) {`
  and `ferris-cli/src/commands/app_catalogues.rs:86`
  `                if !is_valid_key(key) {`, each with its own 512 KiB cap
  (`i18n.rs:82`, `app_catalogues.rs:31`). `Catalog::from_toml`
  (`i18n/mod.rs:169`) validates TOML and string leaves only, so the type that
  represents "a catalogue" accepts keys the install path refuses, and the boot
  merge silently drops what the installer would have rejected with a message.
  Two copies of the rule must be kept in sync by hand.
  Fix: `Catalog::from_toml` calls `keys::is_valid_key` and enforces a
  `MAX_CATALOGUE_BYTES`; the CLI keeps only its error wording.

- **F10 [P2] No test parses the catalogue fragments** —
  `i18n/mod.rs:484`
  `    Catalog::from_toml(locale.clone(), text).unwrap_or_else(|_| Catalog {`
  turns a broken fragment into an empty catalogue at runtime, and
  `embedded_catalogues_parse` (`i18n/mod.rs:778-783`) parses only `EN_TOML` and
  `ES_TOML`:
  `        let en = Catalog::from_toml(locale("en"), EN_TOML).expect("en.toml is valid");`.
  The ten `en.*`/`es.*` fragments (`i18n/mod.rs:44-57`) are covered only
  indirectly by `catalogues_share_keys` (which passes if both twins break the
  same way) and by a hand-listed set of ~25 keys. A typo in `en.views.toml` +
  `es.views.toml` empties a whole Desk area with a green suite.
  Fix: assert every `EN_FRAGMENTS`/`ES_FRAGMENTS` entry parses and is
  non-empty, and that each fragment's key set matches its twin.

- **F11 [P2] The theme registry is a global outside the documented test lock** —
  `themes.rs:63` (quoted in F6). `lib.rs:68` says
  `/// The workspace and UI-extension registries are globals with no full reset`
  and line 71 "Every test that mutates them takes this lock instead"; the five
  theme tests (`themes.rs:127-214`) and the `ferris-api` theme tests mutate the
  same kind of global without `test_scope::lock()`, and
  `ferris-api/src/themes.rs:104` replaces the built-in `dark` theme for the
  rest of the binary. Ordering-dependent by construction.
  Fix: take `crate::test_scope::lock()` in every theme test and add themes to
  the doc sentence.

- **F12 [P2] The user identity has three shapes and an untyped escape hatch** —
  `user.rs:64` `    pub metadata: HashMap<String, Value>,`; `user.rs:152`
  `        let Some(value) = self.metadata.get("allow_modules") else {`. The
  `User` DocType declares `allow_modules` as a JSON field
  (`ferris-auth/src/doctypes/user.rs:67`), `StoredUser` keeps it typed
  (`ferris-auth/src/user_store/mod.rs:60`), and core keeps no field: the store
  packs the value into `metadata` (`user_store/mod.rs:107-116`) and core parses
  it back with a match over six `Value` variants (`user.rs:155-166`). `email_verified`
  has the same split. Any identity field has to be threaded through the
  DocType, the store struct, the metadata bag and this parser.
  Fix: typed fields on `User` (`allow_modules: Vec<String>`,
  `email_verified: bool`) and drop the metadata projection.

- **F13 [P2] Four user DTOs are a dead compatibility path** —
  `user.rs:33` `pub struct UserRole {`, `user.rs:269`
  `pub struct CreateUserInput {`, `:283` `UpdateUserInput`, `:297`
  `UserFilters`. `grep -rn --include='*.rs' "CreateUserInput\|UserFilters\|UpdateUserInput\|UserRole"`
  returns only their definitions, `lib.rs:60` and the re-export in
  `ferris-auth/src/user.rs:8-11` whose doc says they "keep their historical
  path". No store constructs or consumes them.
  Fix: delete them (0.x greenfield rule: no compatibility aliases).

- **F14 [P2] `app_prefix` is a rule with no enforcement** —
  `i18n/keys.rs:127` `pub fn app_prefix(app: &str) -> String {`; the doc above
  it says "Prefix every key an app owns for its own UI must carry". It has zero
  callers (grep over both repositories: only definition + test at
  `keys.rs:334`), so an app catalogue can declare `doctype.X.label` and
  override another owner's metadata label. Either the rule is real and must be
  enforced at install, or the function and its paragraph are noise.
  Fix: enforce in `app_catalogues::validate` (keys not starting with a
  metadata prefix must start with `app.<app>.`), or delete `app_prefix`.

- **F15 [P2] Dead error variants, and one failure classified twice** —
  `error.rs:306` `    LinkValidation { field: String, target: String },` is
  never produced (the engine emits `ValidationError::LinkNotFound`,
  `ferris-document/src/engine/support/links.rs:269`), and
  `grep -rn --include='*.rs' "DocumentError::Submitted\|DocumentError::Cancelled\|DocumentError::ChildTable\|DocumentError::NotSingle\|DocumentError::LinkValidation"`
  returns nothing; `error.rs:137` `    AccountDisabled,`
  (and `MfaRequired`, `OAuthStateMismatch`) are likewise never named. The
  taxonomy promises eight states no code can reach, and two variants claim the
  same failure.
  Fix: delete the unreachable variants; keep one link-error variant.

- **F16 [P2] `ConfigError::Parse` publishes a third-party type** —
  `error.rs:90` `    Parse(#[from] figment::Error),`. The bottom crate's public
  enum therefore names `figment` in its API, while the only producer is the
  dead loader of F3 and no crate matches the variant. Removing F3 removes the
  dependency and the leak in one step.
  Fix: `Parse(String)` or delete the variant with the loader.

- **F17 [P2] Uninstall bypasses the apps/config sync helper** —
  `site/apps.rs:210` `        self.write_apps(site, &apps)?;` writes `apps.txt`
  first and updates `site_config.json` afterwards (`apps.rs:211-216`), while
  install goes through `apps.rs:329`
  `    fn sync_site_state(` whose doc says "One write for both: a failure must
  not leave a version recorded for an app that is not in the list (or the
  reverse)". A failed `update` in uninstall leaves the two files disagreeing,
  which is exactly the state the helper exists to prevent.
  Fix: one private writer used by both verbs.

- **F18 [P2] The catalogue-copy rule is written twice** —
  `site/apps.rs:94` `        let locales = dest.join(LOCALES_DIR);` and
  `site/apps.rs:171`
  `        let catalogue_locales = self.global_app_dir(app)?.join(LOCALES_DIR);`.
  The same 12-line "if the package has `locales/`, replace; otherwise clear the
  old directory" block (with the same rationale comment) appears in
  `install_global_app` and `install_app`. The second copy is the one that can
  drift (it addresses a different root).
  Fix: `fn sync_catalogue_dir(source: &Path, destination: &Path) -> Result<()>`.

- **F19 [P2] `docperm.toml` is owned by the CLI, re-typed in core** —
  `site/apps.rs:85` `        let docperm = package.join("docperm.toml");` (and
  line 86) while the constant lives in
  `ferris-cli/src/commands/site/docperm.rs:21`
  `pub const DOCPERM_FILE: &str = "docperm.toml";`. Renaming the constant in the
  CLI leaves the core installer (which runs first) copying the old name, and
  the CLI's "apply the catalogue's docperm" step (`site/mod.rs:732`) then finds
  nothing — with no error. Every other shared file name is a core constant
  (`LOCALES_DIR`, `CONFIG_FILE`, `APPS_FILE`).
  Fix: `pub const DOCPERM_FILE` in `ferris-core::site`, imported by the CLI.

- **F20 [P2] The `[features]` vocabulary exists in four lists** —
  `config/models/features.rs:32` `pub struct FeatureFlags {` (9 booleans),
  `ferris-server/src/host_features.rs:23` `FEATURES: [&str; 13]`,
  `ferris-cli/src/features.rs:55` `enum Feature` (12 variants + `name()`), and
  the 7-entry table at `ferris-server/src/server/gating.rs:86` `    let flags = [`.
  The CLI and the server each validate the same `[features]`→compiled mapping,
  and the CLI module says so:
  `ferris-cli/src/features.rs:33`
  `//!   The server's boot check draws the same line` — "when that list changes,
  this one changes with it". A subsystem added to `FeatureFlags` is not
  recognised by three of the four lists until each is edited.
  Fix: one table `[(flag_name, cargo_feature, getter)]` in `ferris-core`
  (next to `FeatureFlags`), consumed by both gates and by
  `host_features::FEATURES`.

- **F21 [P2] Two identical `DocumentHook` mocks in one test file** —
  `hooks/tests.rs:13` `    struct TestDoc {` and `hooks/tests.rs:72`
  `struct CountingDoc {` implement the same 14 methods with the same constant
  bodies; only the name differs. A new trait method must be added twice, and
  the two mocks can diverge silently.
  Fix: one mock with a constructor.

- **F22 [P2] The reserved dashboard-route list misses three live Desk routes** —
  `ui_extensions/validation.rs:97` `    if RESERVED_ROUTE_PREFIXES.iter().any(|prefix| {`
  guards against shadowing, but the list (`ui_extensions/specs.rs:11-26`) has
  `/desk`, `/report`, `/kanban`, `/calendar`, `/settings`, `/login`… and not
  `/tree`, `/gantt`, `/workspace`, which are routed in the Desk
  (`ferris-desk-web/src/App.tsx:179,183,184`). An app dashboard declared at
  `/tree` or `/gantt` passes validation and shadows the Desk view the
  validation exists to protect.
  Fix: derive the list from the Desk route table (or add the missing prefixes
  and a test that every `App.tsx` static route is reserved).

- **F23 [P2] `i18n/mod.rs` is 920 lines with three responsibilities** —
  `i18n/mod.rs` holds locale parsing (`:67-135`), the catalogue type and TOML
  flattener (`:145-253`), and the policy/negotiation/interpolation
  (`:255-575`), plus 344 lines of inline tests. The concepts are related, so
  this is not a god file, but it breaks the "large things are fragmented
  deliberately" rule and makes the fragment-validation gap (F10) live in the
  same file as the type that should enforce it.
  Fix: `i18n/{mod,locale,catalog,negotiate}.rs` + `i18n/tests.rs`.

- **F24 [P3] Theme registration doc names the wrong twin field** —
  `themes.rs:51` reads:

      /// Mirrors [`crate::ui_extensions::Registration`] / the workspace registration

  but the UI type carries `components` (`ui_extensions/registry.rs:19`), not
  `names` (`themes.rs:57`), so the three are not mirror-shaped (see F5).

- **F25 [P3] `FeatureFlags` doc overpromises the boot check** —
  `config/models/features.rs:27`
  `/// These are **runtime** gates. They are checked against the compiled Cargo`
  says every flag is checked; both gates deliberately skip `search` and
  `webhooks` (`ferris-server/src/server/gating.rs:73-76`,
  `ferris-cli/src/features.rs:30-35`).

- **F26 [P3] A bare-`String` error in the crate that owns the taxonomy** —
  `config/models/server.rs:78`
  `    pub fn min_version(&self) -> std::result::Result<TlsMinVersion, String> {`
  forces every caller to stringify instead of landing in
  `ConfigError::Invalid`.

- **F27 [P3] Two conversion paths for the same JSON error** —
  `error.rs:60` `impl From<serde_json::Error> for Error {` duplicates the
  chained `SerializationError::Json(#[from] serde_json::Error)`
  (`error.rs:471-472`) already reachable through `Error::Serialization`.

- **F28 [P3] `User::new` and `User::guest` repeat the same 22-field initialiser** —
  `user.rs:75-100` vs `:115-141`; only five values differ, and `guest()` is already
  used as the base in `ferris-auth` (`user_store/mod.rs:100`), so a field added
  to `User` is a three-site edit.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B (and C) | Verdict |
|---|---|---|---|
| `ferris.toml` schema + defaults | `ferris-core/src/config/models/*` | `ferris-cli/src/config/{auth,server,database,files,redis}.rs` + `serve.rs:208` transcription | F1 — live duplicate, drifted |
| `ferris.toml` loader | `ferris-core/src/config/load.rs` (dead) | `ferris-cli/src/config/load.rs` (live) | F3 — one dead owner |
| `plugin.toml` | `ferris-core/src/site/manifest.rs:47` | `ferris-wasm/src/trust.rs:176` | F2 — live duplicate |
| `docperm.toml` name | `ferris-cli/src/commands/site/docperm.rs:21` | `ferris-core/src/site/apps.rs:85` (literal) | F19 |
| Registration outcome | `themes.rs:55` | `ui_extensions/registry.rs:17`, `workspaces/set.rs:13` | F5 |
| Process-wide store | `registry::OwnerRegistry` | `themes.rs:63` private `OnceLock<RwLock<…>>` | F6 |
| Theme/style/grid types | `ferris-core::{themes,ui_extensions}` | `ferris-schema::contract::{theme,style,ui}` | F7 — forced by the graph, guard one-way |
| Shipped locale set | `i18n/mod.rs:279-291` | `site/config.rs:47`, `ferris-cli/config/i18n.rs:23` | F8 |
| Locale policy shape | `SiteConfig.default_locale/supported_locales` | `I18nConfig.default_locale/supported` | F8 |
| Catalogue acceptance | `ferris-cli/config/i18n.rs:167` | `ferris-cli/commands/app_catalogues.rs:86` (neither in `Catalog`) | F9 |
| User identity | `core::User` + `metadata` bag | `auth::StoredUser`, `User` DocType | F12 |
| `[features]` vocabulary | `FeatureFlags` | `host_features::FEATURES`, `cli::Feature`, `gating.rs:86` | F20 |

What is **not** duplicated (checked, do not disturb): the catalogue *content*
is single-owned (embedded TOML + `Catalog`; the CLI only merges through
`I18n::with_catalog`), the built-in `light`/`dark` palette is single-owned in
`ferris-schema::contract::theme` and only composed by `ferris-api`, the
dashboard route rule is deliberately shared via
`ui_extensions::dashboard_route_problem` (documented `validation.rs:80-85`), and
`OwnerRegistry` itself is correctly crate-private (`lib.rs:29`).

## 6. Proposed target structure

```
ferris-core/src/
  config/
    models/…                 one schema; no loader here unless the CLI delegates
  i18n/
    mod.rs                   only re-exports + LocalePolicy
    locale.rs  catalog.rs  negotiate.rs  keys.rs
    tests.rs
  themes.rs                  ThemeSpec + register* over OwnerRegistry
  registry/mod.rs            OwnerRegistry + Registration { kept, warnings }
  site/
    manifest.rs              PluginManifest (all keys), DOCPERM_FILE
    apps.rs                  one sync_state(), one sync_catalogue_dir()
  ui_extensions/
    specs.rs  validation.rs  registry.rs   (specs re-exported from ferris-contract)
ferris-contract/ (new leaf, serde only)   ThemeSpec, StyleSpec, DashboardStyle, GridSize, MAX_*
```

Moves and visibility changes, no code:

1. One config model (F1): core owns the sections; the CLI deserializes it and
   keeps only `project`/`cli`/`runtime`; delete the four CLI copies and
   `build_core_config`; delete or adopt `config/load.rs` (F3) together with
   `ConfigError::Parse` (F16) and the dead `[logging]`/`[telemetry]` section
   (F4) — whichever half survives is the loader.
2. One `PluginManifest` (F2) with `publisher`/`key_id`/`capabilities`/…
   defaulted and unknown keys preserved; `ferris-wasm::trust` projects it.
   `DOCPERM_FILE` moves to `site` (F19).
3. One registration outcome + `OwnerRegistry` for themes (F5, F6), and the
   process lock extended to theme tests (F11).
4. A `ferris-contract` leaf for the four wire types (F7), re-exported by both
   sides; delete the four `into_contract`/`style_spec` conversion functions in
   `ferris-api` and the `*Spec` mirrors.
5. `LocalePolicy` + `SHIPPED_LOCALES` in `i18n` (F8); `Catalog::from_toml`
   enforces keys/size (F9); split `i18n/mod.rs` (F23) and add the fragment
   parity test (F10).
6. Typed `User` fields for identity, remove the metadata projection (F12) and
   the four dead DTOs (F13); enforce or delete `app_prefix` (F14).
7. `error.rs`: delete the eight unreachable variants and the duplicate
   conversion (F15, F27); `min_version` returns `ConfigError` (F26).
8. `site/apps.rs`: one writer for `apps.txt`+config (F17), one catalogue-dir
   sync (F18); `validation.rs` derives the reserved prefixes (F22).

## 7. Risks and open questions

- **The contract twins cannot move into `ferris-core`.** `ferris-schema` with
  `default-features = false` is compiled for `wasm32` by the Desk, and
  `ferris-core` depends unconditionally on `ring`, `figment`, `dirs`, `toml`
  and `uuid` (`ferris-core/Cargo.toml:14-29`). Re-exporting `ferris-core` from
  `contract` would drag that stack into the hydrate build. Hence the proposal of
  a dependency-free leaf crate rather than "move it down".
- **Deleting `Config::load` is a public-API break.** `lib.rs:5-9` presents the
  loader under "The one piece of I/O", so the docs site and `ferris doctor`
  output may mention it. 0.x allows the break, but the FerrisDocs page must
  change in the same wave.
- **`Catalog::from_toml` refusing invalid keys (F9)** changes boot behaviour
  for a site that already installed a bad catalogue with an older build: it
  would now be skipped with a warning instead of loaded. The installer message
  must remain the actionable one.
- **F1's target owner is a decision, not a detail**: core-owned model + CLI
  extension requires `ferris-core` to know nothing about `[project]`/`[cli]`;
  the alternative (a `ferris-config` crate) adds an edge both repositories must
  agree on. Same question for `SiteConfig`'s locale fields, which currently
  mirror `I18nConfig`.
- **F12's typed fields** must keep `User::guest()` as the base used by
  `ferris-auth`; adding a field to `User` without touching
  `user_store::StoredUser` silently loses it (the `..User::guest()` spread
  hides it).
- **F22 is the only user-visible defect in this front** (route shadowing); it
  is cheap to fix but needs a test that reads the Desk route table, which is a
  cross-repository check no current test performs.
- Not verified: no build or test was run (read-only audit). The `ferris-desk-web`
  i18n audit script was not executed, so the state of the Desk-side catalogue
  is outside this front.

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/error.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/themes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/user.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/load.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/auth.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/features.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/observability.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/server.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/hooks/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/i18n/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/user_permission.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ports/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/registry/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/site/apps.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/site/manifest.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/site/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/site/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ui_extensions/validation.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/workspaces/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/workspaces/registry.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/workspaces/set.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/workspaces/tests.rs
