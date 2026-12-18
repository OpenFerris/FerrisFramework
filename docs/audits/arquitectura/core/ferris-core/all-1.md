# ferris-core/all-1 — architecture audit

Status: read-only audit. No code was changed, no build, test or git command was
run. Every `file:line` below was read today; quotes are verbatim from the cited
line.

## 1. Scope

This front covers 28 files, 5 406 lines of `FerrisCore/ferris-core/src`:
`audit.rs`, `notifications.rs`, `password.rs`, `secret.rs` (plus `secret/tests.rs`),
`value.rs`, the `config/models` half of the config model (`apps`, `database`,
`mod`, `redact`, `root`), `hooks` (`mod`, `point`), `i18n/keys.rs`, `permissions`
(`mod`, `permission`, `principal`, `resource`, `scope_tests`), `ports` (`handles`,
`mailer`, `queue`), `registry/tests.rs`, `site` (`fsx`, `manager`) and the
declaration specs of `ui_extensions` (`mod`, `specs`) and `workspaces/specs.rs`.

**The three questions this front was asked.**

1. *Is `ferris-core` the base world?* Yes on the dependency axis: `Cargo.toml`
   declares only third-party edges (`serde`, `figment`, `ring`, `toml`, …), and
   every `ferris_` occurrence in the source is a doc comment naming a crate
   *above* it (e.g. `permissions/engine.rs:117`, `themes.rs:5`), a
   `ferris_core::` path, or the `ferris_folder` helper
   (`workspaces/specs.rs:194`) — grep found no dependency edge to another
   workspace crate. Nothing above is depended on; nothing above is reachable
   from here.
   Not pure, though: the crate owns process-wide boot I/O (`site/manager.rs`,
   `tenant.rs`, `config/load.rs`), AEAD crypto (`secret.rs`), an Argon2 hasher
   hook (`password.rs`) and the Desk's presentation vocabulary
   (`ui_extensions/`, `workspaces/specs.rs`, `i18n/keys.rs`). It is the base
   *world* of the server, not a pure kernel, and its own docs understate that
   (F11).
2. *Does it depend on anything above it?* No. `ferris-auth` and
   `ferris-document` depend on it, and `ferris-auth/src/permissions.rs:10-15`
   re-exports the engine rather than reimplementing it, so the authorization
   direction is correct. See §5 for the concepts it owns twice, none of which is
   a reverse edge.
3. *Is one concept owned twice inside the crate?* Yes, and the three the brief
   named are all real: the installed-app list (F1), the deployment unit with
   host resolution (F2, site vs tenant), the reserved route namespace (F4),
   plus the owner-only file policy (F3) and three configuration surfaces (F12).
   The permissions engine itself is *not* duplicated: `ferris-auth` re-exports
   it (`ferris-auth/src/permissions.rs:10-15`) and `ferris-document` wraps the one
   `check_permission` (`engine/support/perm.rs:453`). Details in §4 and §5.

## 2. Published API surface

The crate publishes **no HTTP routes**. It publishes types, traits and
process-wide hooks, re-exported from `lib.rs:18-61` (or reachable through a
public submodule). Consumers found by grep:

| Surface | Where defined | Consumers (grep) |
|---|---|---|
| `Value`, `Map`, `canonical_decimal`, `value!` | `value.rs:22`, `:227`, `:394`, `:398` | `ferris-document/src/filters.rs:14`, `ferris-api/src/aggregate.rs:887`, `ferris-api/src/data/mod.rs:718`, `ferris-api/src/dashboards/convert.rs:171` |
| `Permission`, `PermissionRule`, `PermissionEngine`, `ReadScope`, `Policy`, `doc_type_policy`, `check_permission`, `read_scope`, `set_global_engine` | `permissions/permission.rs:13`, `:448`, `:513`; `permissions/policy.rs:235`; `permissions/engine.rs:72` | re-exported wholesale by `ferris-auth/src/permissions.rs:10-15`; called by `ferris-document/src/engine/support/perm.rs:4-5`, `:433-458`; `ferris-api/src/router/doctype.rs:30-55`, `ferris-api/src/authz/install.rs:287` |
| `Principal`, `Resource` | `permissions/principal.rs:5`, `permissions/resource.rs:5` | `ferris-document/src/engine/support/perm.rs:455`, `ferris-api/src/action/facts.rs:55` |
| `SecretKey`, `SecretKeyring`, `SecretValue`, `encrypt_secret`, `decrypt_secret`, `install_keyring_from_config` | `secret.rs:80`, `:149`, `:227`, `:367`, `:418`, `:338` | `ferris-auth/src/user_store/mod.rs:208`, `ferris-server/src/server/boot.rs:42`, `ferris-cli/src/main.rs:119`, `ferris-integrations/src/runtime/testing.rs:282` |
| `set_password_hasher`, `hash_password`, `PASSWORD_MASK`, `is_password_mask` | `password.rs:45`, `:74`, `:19`, `:26` | `ferris-auth/src/doctypes/metas.rs:49`, `ferris-auth/src/user_store/mod.rs:247`, `ferris-server/src/server/run.rs:179`, `ferris-document/src/engine/tests/mod.rs:181` |
| `AuditEvent`, `set_sink`, `record` | `audit.rs:22`, `:113`, `:118` | `ferris-api/src/session/support.rs:107`, `:267`; `ferris-api/src/session.rs:703`; `ferris-files/src/http.rs:236`, `:512`; `ferris-server/src/server/run.rs:333`; `ferris-cli/src/commands/lifecycle.rs:90` |
| `Publisher`, `set_publisher`, `publish` | `notifications.rs:18`, `:26`, `:31` | `ferris-api/src/panel/notifications.rs:80`, `ferris-api/src/notifications.rs:64`, `ferris-wasm/src/host_impl/context.rs:231`, `ferris-email/src/inbound/store.rs:304`, `ferris-integrations/src/runtime/state.rs:214` |
| `ServiceHandles`, `QueuePort`, `MailerPort`, `JobRequest`, `EmailMessage` | `ports/handles.rs:13`, `ports/queue.rs:41`, `ports/mailer.rs:37` | `ferris-api/src/module.rs:27`, `:109`; `ferris-api/src/router/state.rs:40`; `ferris-api/src/session.rs:84`, `:206` |
| `SiteManager`, `SiteConfig`, `is_valid_site_name`, path constants | `site/manager.rs:92`, `site/config.rs:79` (other front), `site/manager.rs:80` | `ferris-cli/src/commands/init.rs:52`, `ferris-cli/src/commands/site/mod.rs:106`, `ferris-cli/src/commands/app/mod.rs:26` |
| `MetaTranslate` and the key builders | `i18n/keys.rs:134`, `:53-129` | `ferris-api/src/doc_meta.rs:77-93`, `ferris-api/src/desk/layout.rs:129-158`, `ferris-api/src/action.rs:287` |
| `Hook`, `HookPoint`, `HookRegistry`, `DocStatus`, `HookContext` | `hooks/point.rs:5`, `:73`; `hooks/registry.rs:120` (other front) | `ferris-document/src/engine/support/hooks.rs:10-13`, `sink.rs:313-322` |
| `UiExtensionSpec`, `DashboardSpec`, `WidgetDefSpec`, `StyleSpec`, `WebsiteSpec`, `register_app_ui` | `ui_extensions/specs.rs:36-522`, `ui_extensions/mod.rs:51-55` | `ferris-api/src/ui.rs:35-400`, `ferris-api/src/widgets/mod.rs:42`, `ferris-api/src/dashboards.rs:42`, `ferris-wasm/src/descriptor/registries.rs:10` |
| `WorkspaceSpec`, `WorkspaceItemSpec`, `AppWorkspaces` | `workspaces/specs.rs:42`, `:71`, `:327` | `ferris-api` `/api/modules` (per `workspaces/specs.rs:99`), `ferris-wasm` descriptor |
| `Config` and the section models | `config/models/root.rs:18`, `mod.rs:21-34` | `ferris-cli`, `ferris-server` boot; `DatabaseConfig::connection_url` (`config/models/database.rs:92`) used by `tenant.rs:75` |

Notable non-exports: `hooks::HookFn` is exported from `hooks/mod.rs:8` but not
from `lib.rs`; `registry::OwnerRegistry` is crate-private by design
(`registry/mod.rs:27`), so `workspaces` and `ui_extensions` share it without
publishing it. That is the correct shape and must not be disturbed.

## 3. Internal structure map

```
audit.rs                 191   event enum + process-wide sink (OnceLock) + tests
notifications.rs          35   publisher hook (OnceLock), no tests
password.rs              159   Password-field mask + hasher hook + tests
secret.rs                519   AES-256-GCM envelope, keyring, SecretValue + `mod tests`
secret/tests.rs          273   10 tests for the envelope/rotation/config
value.rs                 516   Value/Map/canonical_decimal + macro + tests
config/models/mod.rs      36   declares 11 sections, re-exports
config/models/root.rs     50   Config root struct
config/models/apps.rs     58   AppsConfig + tls_port_for
config/models/database.rs 149  DatabaseConfig/Type/SslMode + URL builder + percent_encode
config/models/redact.rs   18   Redacted Debug marker
hooks/mod.rs              10   0 logic: declares point/registry/tests, re-exports
hooks/point.rs           142   DocStatus + HookPoint (20 variants) + as_str
i18n/keys.rs             412   key convention, MetaTranslate + tests (124 lines)
permissions/mod.rs        31   0 logic: declares 8 modules, re-exports
permissions/permission.rs 531  Permission/Rule, roles, global engine, check_permission, read_scope
permissions/principal.rs   47  Principal/PrincipalType
permissions/resource.rs    35  Resource + Display
permissions/scope_tests.rs 323 ReadScope classification tests
ports/handles.rs         110   ServiceHandles + tests
ports/mailer.rs           45   MailerPort + EmailMessage
ports/queue.rs            50   QueuePort + JobRequest
registry/tests.rs         44   OwnerRegistry behaviour tests
site/fsx.rs              108   0700/0600 writers, atomic rename, symlink-refusing copy
site/manager.rs          589   sites/ layout, config read/write, host resolution, lifecycle
ui_extensions/mod.rs      58   0 logic: module docs + declarations + re-exports
ui_extensions/specs.rs   533   slot/dashboard/widget/website/AppUi spec types + reserved routes
workspaces/specs.rs      334   folder/workspace/item specs + builders + Ferris logo SVG
```

Layout rule (README §2) is respected everywhere except `secret.rs` + `secret/`
(F8). `hooks/mod.rs`, `permissions/mod.rs`, `ui_extensions/mod.rs` and
`config/models/mod.rs` hold only declarations and re-exports, as the rule
requires. `site/manager.rs` is the only file close to the 600-line gate (F17).

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | duplication | `site/manager.rs:454` | installed apps live in `apps.txt` **and** `site_config.json.apps` | two sources of truth for the boot-critical app list | keep `apps.txt`, delete `SiteConfig::apps` |
| F2 | P1 | duplication / layering | `site/manager.rs:409` | `SiteManager` and `TenantManager` are two deployment registries with the same lifecycle | one concept ("what serves this host") owned twice | one registry; delete or fold `tenant` |
| F3 | P2 | duplication | `site/fsx.rs:25` | owner-only file policy implemented again in `tenant.rs:473/492` | a security invariant with two implementations can drift | crate-private shared helper |
| F4 | P1 | duplication | `ui_extensions/specs.rs:11` | reserved Desk routes in core vs `ferris-server/src/router/process_routes.rs:32`, already divergent | the client route namespace has two owners and two answers | generate one list, or move it out of core |
| F5 | P1 | contract-drift | `ui_extensions/specs.rs:39` | core publishes slot anchors that `AGENTS.md:400-401`/ADR 0007 ban; the SPA mounts only `form.view` | contract and code contradict each other | decide slots; then delete the losing half |
| F6 | P2 | error-handling | `site/manager.rs:437` | host uniqueness checked before an empty `host_name` is defaulted to the site name | a duplicate host can be created, defeating the documented guard | default the host first, then check |
| F7 | P2 | error-handling | `site/manager.rs:240` | a corrupt `site_config.json` is silently skipped by `list()` | "no silent success"; asymmetry with `TenantManager::load` | return `SiteLoad { sites, skipped }` |
| F8 | P2 | fragmentation | `secret.rs:519` | `secret.rs` + `secret/` in one directory | README §2 forbids the mixed pattern | `secret/mod.rs` + `secret/tests.rs` |
| F9 | P2 | fragmentation | `value.rs:411` | 5 source files carry inline `#[cfg(test)]` suites | AGENTS §2: a file holds code or tests, not both | `foo/tests.rs` fragments |
| F10 | P2 | error-handling | `secret.rs:275` | four "install once" hooks with divergent contracts; only this one is `#[must_use]` | a refused re-install can be ignored silently | one install primitive, one contract |
| F11 | P2 | docs-drift | `lib.rs:6` | crate docs say the only I/O is *reading* bootstrap files | `site/` writes, deletes and copies trees | correct the crate docs |
| F12 | P2 | layering | `site/manager.rs:112` | typed `Config` (figment + `FERRIS_*`) coexists with raw env reads for paths | two configuration surfaces for one process | one resolver, referenced by `Config` |
| F13 | P3 | docs-drift | `site/manager.rs:270` | `common_config()` claims to return the known keys; `extra_values` drops them | the `redis_url` this very module writes is invisible to it | reword or return the typed layer |
| F14 | P3 | docs-drift | `permissions/permission.rs:312` | doc comments cite `permissions.rs:NNN` of the pre-split file | line references resolve nowhere | drop the line numbers |
| F15 | P3 | naming | `workspaces/specs.rs:99` | names `ferris-web`, a crate that no longer exists | misleading doc | say `ferris-desk-web` |
| F16 | P3 | docs-drift | `ui_extensions/mod.rs:6` | "iframe, in a later phase" while `specs.rs:44` already implements it | stale module doc | update the sentence |
| F17 | P3 | fragmentation | `site/manager.rs:486` | 589 lines: layout + config + host + lifecycle in one file | 11 lines from the hard gate | split before the next edit |
| F18 | P3 | naming | `permissions/permission.rs:215` | `Manage` means r+w+d on a row, every action in a policy | one word, two meanings, in one module | keep the test; name them apart |

### P0/P1 detail

- **F1 [P1] The installed-app list is stored twice and kept in step by hand** —
  `FerrisCore/ferris-core/src/site/manager.rs:454`
  Quote: `        write_private(&dir.join(APPS_FILE), "")?;`
  The other half is written immediately after: `site/manager.rs:510`
  `write_private(&path, &config.to_json()?)?;`, and `SiteConfig::to_json` emits
  `apps: self.apps.clone()` (`site/config.rs:312`). `site/apps.rs:324-329` exists
  only to reconcile the two: "Keep `site_config.json`'s `apps` and `app_versions`
  in step with `apps.txt`, the file the boot path reads." Both halves have live
  readers — `config.apps.enabled.clone_from(&site.apps)` at
  `ferris-cli/src/commands/site/mod.rs:941` and `discover(&plugins,
  &site_config.apps)` at `:743` on one side, `catalogue.installed_apps(site)` at
  `ferris-cli/src/commands/app/mod.rs:762` on the other.
  Why: two readers of two files that `install_app`, `uninstall_app` and
  `sync_site_state` must keep identical; `create` writes `apps.txt` empty while
  persisting whatever `config.apps` held (`manager.rs:454` then `:455`), so the
  two disagree at birth for any caller that seeds the list.
  Fix: `apps.txt` is the file the boot path reads; delete `apps: Vec<String>` from
  `SiteFile`/`SiteConfig` and expose `installed_apps()` as the only accessor.

- **F2 [P1] The deployment unit is modelled twice: site and tenant** —
  `FerrisCore/ferris-core/src/site/manager.rs:409`
  Quote: `    pub fn resolve_host(&self, host: &str) -> Result<Option<SiteConfig>> {`
  The twin is `tenant.rs:418` `pub fn resolve_host(&self, host: &str) ->
  Result<Option<TenantConfig>> {`. Both are file-backed registries of JSON
  configs with `create`/`update`/`delete`/`get`/`exists`/`list`/`set_enabled`,
  an `enabled` flag, host resolution and owner-only writes. `TenantManager` has
  exactly one consumer left: the CLI's `tenant` commands
  (`ferris-cli/src/commands/tenant.rs:10`, `:61`), while `SiteManager` is the
  product model used by `ferris init`, `site` and `app`.
  Why: "what config serves this host" has two answers and two file layouts; an
  operator can create both and neither component knows about the other.
  `tenant.rs:79-89` even states the opposite hosting model ("one instance per
  tenant", host list is a refusal list) from `site/manager.rs:400-417`
  (host → site routing).
  Fix: keep `site` (Frappe's unit, referenced by `AGENTS.md` and the CLI) and
  delete `tenant` in the same change that removes `ferris tenant`; or, if
  one-process-per-tenant is still a product mode, put both behind one
  `DeploymentRegistry` and one host-resolution entry point.

- **F4 [P1] The reserved route namespace is owned twice and the copies already
  disagree** — `FerrisCore/ferris-core/src/ui_extensions/specs.rs:11`
  Quote: `pub(super) const RESERVED_ROUTE_PREFIXES: &[&str] = &[`
  The other copy is
  `FerrisFramework/ferris-server/src/router/process_routes.rs:32`
  `const RESERVED_PREFIXES: &[&str] = &[`. They overlap (`/desk`, `/api`,
  `/plugins`, `/login`, `/settings`, `/report`, `/kanban`, `/calendar`,
  `/events`) but each has exclusive entries: core also reserves `/app`,
  `/dashboard`, `/pkg`, `/static`, `/socket.io`; the server also reserves `/`,
  `/assets`, `/health`, `/tree`, `/gantt`. So an app-declared dashboard may
  currently claim `/tree` or `/gantt` (unreserved in core) while a process app
  may claim `/dashboard` (unreserved in the server) — the same class of shadowing
  each list was written to prevent.
  Why: the Desk's route table is a product fact; a new client route must be added
  to `App.tsx:169-187` (Framework), this constant (Core) and the server list
  (Framework) or it silently loses protection. One concept, three edit sites,
  two repositories.
  Fix: one list, owned where the routes are (a contract type consumed by both),
  generated rather than hand-copied.

- **F5 [P1] The base crate still publishes the slot anchors the product
  contract bans, and the product no longer mounts them** —
  `FerrisCore/ferris-core/src/ui_extensions/specs.rs:39`
  Quote: `    pub slot: String,`
  Its own doc at `:37-38` names `form.toolbar.right`, `list.before_table`,
  `shell.sidebar.bottom`, exactly the anchors `FerrisFramework/AGENTS.md:400-401`
  says are "deliberately not ported (ADR 0007)" and must never be reintroduced.
  The shipped SPA resolves one slot only: `ferris-desk-web/src/lib/ui-feed.tsx:112`
  `extension.slot === "form.view"`.
  Why: a load-bearing contract and the code cannot both be right. Today the crate
  advertises three mount points nothing mounts, and the SPA sets `data-slot`
  attributes (`ferris-desk-web/src/lib/ext-mount.ts:173`) that the same contract
  forbids — so the audit cannot tell whether this is dead surface in core or a
  contract that is stale.
  Fix: decide (see §7). If `form.view` is the only supported slot, reduce
  `UiExtensionSpec` to that one and delete the rest of the vocabulary; if slots
  are wanted, delete the ban from `AGENTS.md` and document the mounted set.

### P2/P3 detail

- **F3 [P2] Owner-only file policy implemented twice** — `site/fsx.rs:25`
  Quote: `pub(super) fn restrict_dir(dir: &Path) -> Result<()> {`
  `site/fsx.rs:44` and `tenant.rs:492` are two `write_private` functions with the
  same 0600 + re-chmod logic; `tenant.rs:473` repeats `restrict_dir`. `fsx.rs:9`
  admits it: "This mirrors the tenant store, whose helpers are private to its
  module." They have already drifted — only the site copy has
  `write_private_atomic` (`fsx.rs:70`).
- **F6 [P2] Host uniqueness is checked before the host is defaulted** —
  `site/manager.rs:437` Quote: `        self.ensure_host_unique(&config)?;`
  `create` then defaults an empty `host_name` to the site name at `:441-444`
  (`if config.host_name.trim().is_empty() {`), and `update` repeats the order at
  `:470` then `:472`. `ensure_host_unique` documents at `:526-527` that "A
  duplicate `host_name` would make [`resolve_host`] answer with an arbitrary one
  of two sites, so it is refused" — it is not, for the defaulted value. Create
  site `bar` with empty `host_name` while a site `foo` already serves host `bar`
  and both end up with host `bar`.
- **F7 [P2] A corrupt site disappears from `list()` without a diagnostic** —
  `site/manager.rs:240` Quote: `            if let Ok(config) = self.get(&name) {`
  The intent is stated at `:219-221` ("one broken site cannot take the whole host
  down"), but there is no `skipped` channel: `resolve_host` (`:409`) and
  `default_site` (`:361`) simply do not see the site. `TenantManager::load`
  already models the right shape (`tenant.rs:196-200`, `TenantLoad { tenants,
  skipped }`). AGENTS: "No silent success".
- **F8 [P2] Mixed module layout** — `secret.rs:519` Quote: `mod tests;`
  `secret.rs` and `secret/tests.rs` coexist, which README §2 forbids
  ("Never both `foo.rs` and `foo/`"). No other mixed pair exists in the crate.
- **F9 [P2] Test suites inline with code** — `value.rs:411` Quote: `#[cfg(test)]`
  Four more: `audit.rs:124`, `password.rs:91`, `ports/handles.rs:64`,
  `i18n/keys.rs:288`. FerrisCore `AGENTS.md` §2: "A `#[cfg(test)]` suite moves to
  `foo/tests.rs`; a file holds code or tests, not both." `secret/`,
  `permissions/` and `hooks/` already follow it, so the crate is internally
  inconsistent.
- **F10 [P2] Four install-once hooks, more than one contract** —
  `secret.rs:275` Quote: `#[must_use]`
  `secret::install_keyring` is `#[must_use]` and accepts the *same* material
  twice; `password::set_password_hasher` (`password.rs:45`) is not `#[must_use]`
  and accepts the same function pointer; `audit::set_sink` (`audit.rs:113`) and
  `notifications::set_publisher` (`notifications.rs:26`) reject any second call
  and let the `bool` be dropped. Real callers drop it —
  `ferris-auth/src/doctypes/metas.rs:49` and `ferris-auth/src/user_store/mod.rs:247`
  call `set_password_hasher` for effect, `ferris-api/src/notifications.rs:64`
  ignores `set_publisher`'s result. A boot that installs a *different* hasher
  keeps the old one and is told nothing.
- **F11 [P2] The crate's self-description understates its I/O** —
  `lib.rs:6` Quote: `//! taxonomy. The single exception is reading the *bootstrap* files, which cannot`
  `site/manager.rs:486` `pub fn delete(&self, site: &str) -> Result<()> {` removes
  a site tree; `:432` creates directories, `:510` rewrites `site_config.json`;
  `site/apps.rs:68` copies app packages. The doc's "Everything here is pure"
  (`lib.rs:5`) is not true of `site/`, `secret/` or `tenant.rs`.
- **F12 [P2] Two configuration surfaces** — `site/manager.rs:112`
  Quote: `        let project = std::env::var_os("FERRIS_PROJECT_DIR")`
  `Config` is the typed, merged, validated surface (`config/load.rs:51-56`
  merges `ferris.toml`/`ferris.yaml`/`FERRIS_*`), yet where the data lives is
  decided by raw env reads in three places: `site/manager.rs:111-121`
  (`FERRIS_PROJECT_DIR`, `FERRIS_SITES_DIR`, `FERRIS_APPS_DIR`),
  `tenant.rs:234-241` (`FERRIS_TENANTS_DIR`), `config/load.rs:58-61`
  (`FERRIS_CONFIG_DIR`). None of those paths is a field of `Config`, so no
  deployment can be validated as a whole.
- **F13 [P3]** `site/manager.rs:270` —
  `/// The values are arbitrary keys (\`frappe.conf\`) plus the known Frappe` —
  but `extra_values` (`site/config.rs:399-404`) deserializes into `SiteFile` and
  returns only `extra` + `extra_config`, i.e. every *undeclared* key. The
  `redis_url` that `ensure_common_config` writes at `:522-523` is therefore not
  visible through `common_config()`; only `from_json_with_common` sees it.
- **F14 [P3]** `permissions/permission.rs:312`
  ``/// (`permissions.rs:391-399`), and every production call site passed an empty``
  — the file is `permissions/permission.rs`; there is no `permissions.rs`. Same
  stale references at `permissions/policy.rs:115`, `:117`, `:213`, `:231`,
  `:234`, `:269` and `permissions/engine.rs:268`, `:284` (the last two cite
  `permissions.rs:437-440`, which is now `permissions/engine.rs:415-439`).
- **F15 [P3]** `workspaces/specs.rs:99`
  ``/// `/api/modules`: `ferris-api` sends it, `ferris-web` switches on it. The``
  — `ferris-web` no longer exists (the Desk is `ferris-desk-web`; there is no
  `ferris-web` crate in either workspace). `themes.rs:16` repeats it.
- **F16 [P3]** `ui_extensions/mod.rs:6` —
  `//! (or, in a later phase, an iframe) to mount there.` — while
  `specs.rs:44` already documents `"iframe"` as the shipped escape hatch.
- **F17 [P3]** `site/manager.rs:486` — the file is 589 lines (`wc -l`) and holds
  the directory layout, `common_site_config` merge, `currentsite.txt`,
  host resolution and the create/update/delete/enable lifecycle. It is compliant
  today and will not be after the next field.
- **F18 [P3]** `permissions/permission.rs:215` —
  `Permission::Manage => self.read && self.write && self.delete,` — versus
  `:48-50` where `Manage` covers every action. Documented at `:184-197` and
  pinned by a test, so this is a naming trap, not a bug; keep the test.

## 5. Duplication and overlapping ownership

Concrete pairs, with the owner of each half:

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| Apps installed in a site | `apps.txt` (`site/manager.rs:454`, `site/apps.rs:288-322`) | `SiteConfig::apps` (`site/config.rs:312`, `site/manager.rs:510`) | F1 — collapse to `apps.txt` |
| Deployment unit + host resolution | `SiteManager` (`site/manager.rs:92`, `:409`) | `TenantManager` (`tenant.rs:172`, `:418`) | F2 — one registry |
| 0700/0600 file writes | `site/fsx.rs:25`, `:44` | `tenant.rs:473`, `:492` | F3 — one helper |
| Reserved Desk routes | `ui_extensions/specs.rs:11` | `ferris-server/src/router/process_routes.rs:32` | F4 — one list |
| Extension slots | `ui_extensions/specs.rs:39` + `ferris-schema/src/contract/ui/feed.rs:31` | `AGENTS.md:400-401` (bans them) / SPA (`ui-feed.tsx:112`) | F5 — contract decision |
| Install-once hook | `audit.rs:113` | `notifications.rs:26`, `password.rs:45`, `secret.rs:276`, `tenant.rs:97` | F10 — one primitive |
| Process-wide registry | `registry/mod.rs:27` (`OwnerRegistry`) | `permissions/permission.rs:375` (`RwLock<PermissionEngine>`), `hooks/registry.rs:429` (`Mutex<HookRegistry>`) | accepted: different swap semantics; do not merge blindly |
| Masked credential | `password::PASSWORD_MASK` (`password.rs:19`) | `secret::SECRET_MASK` (`secret.rs:60`) | accepted and documented (`secret.rs:54-59`): one literal, two field types |
| Widget/board style | `ui_extensions::StyleSpec` (`specs.rs:86`) | `ferris-schema` contract `StyleSpec` | accepted and documented (`specs.rs:72-84`): core cannot name the contract type; round-trip test owns the parity |
| App website routes | `ui_extensions::WebsiteSpec` (`specs.rs:478`) | stored `Web Page`/`Web Form` in `ferris-website` | no arbitration found: `registered_websites()` (`ui_extensions/access.rs:83`) is published by `/api/ui-extensions` with no check against stored pages. Not graded (would need the website front). |
| Host-unique rule | `SiteManager::ensure_host_unique` (`manager.rs:528`) | `ferris-cli`'s `ensure_host_free` (`commands/site/mod.rs:231`) | accepted: the CLI says it is a pre-flight ("`SiteManager::create` enforces the same rule again"), deliberately before provisioning an admin |
| `Manage` semantics | `PermissionRule::check` (`permission.rs:215`) | `Permission::grants` (`permission.rs:48`) | accepted (documented + tested); see F18 |

## 6. Proposed target structure

No code. The plan this slice implies:

```
ferris-core/src/
  audit/mod.rs        ← installs through the shared slot primitive
  audit/tests.rs
  notifications.rs    ← installs through the same primitive
  secret/mod.rs       ← was secret.rs (F8)
  secret/tests.rs
  password/mod.rs     ← was password.rs
  password/tests.rs
  value/mod.rs        ← was value.rs (code + tests)
  value/tests.rs
  config/models/…     ← unchanged
  hooks/…             ← unchanged
  i18n/keys/mod.rs    ← was i18n/keys.rs
  i18n/keys/tests.rs
  permissions/…       ← unchanged layout; drop `permissions.rs:NNN` refs
  ports/mod.rs
  ports/handles/mod.rs ← was ports/handles.rs
  ports/handles/tests.rs
  registry/…          ← unchanged; the crate's one process-wide store
  site/
    mod.rs
    fsx.rs            ← pub(crate), the only 0700/0600 writer in the crate
    layout.rs         ← dirs, currentsite.txt, common config
    registry.rs       ← list/get/create/update/delete/set_enabled, host resolution
    config.rs         ← SiteConfig (apps removed)
    apps.rs
    manifest.rs
    tests.rs
  tenant/…            ← deleted, unless §7 says otherwise
  ui_extensions/
    specs.rs          ← slot vocabulary reduced to the mounted set (F5)
  workspaces/specs.rs
```

Moves and visibility changes:

1. `secret.rs` → `secret/mod.rs`; no other file changes its `use` path.
2. Inline test suites move out for `value`, `password`, `audit`, `ports/handles`
   and `i18n/keys`. Because `foo.rs` + `foo/` is forbidden, each becomes
   `foo/mod.rs` + `foo/tests.rs` (the shape `secret/`, `permissions/` and
   `hooks/` already use). `mod.rs` keeps only declarations and re-exports.
3. One install-once primitive (`registry::OnceSlot<T>` or a
   `hooks::install_once`) with a single documented contract — first call wins,
   `#[must_use] bool`, same-value re-install idempotent — and make `audit`,
   `notifications`, `password`, `secret` and `tenant::install_allowed_hosts`
   call it. Call sites that install a hasher "for effect" must then either check
   the result or use a dedicated idempotent entry point.
4. `site/manager.rs` split along the table above (layout / registry / config),
   before the next field pushes it past 600 lines.
5. `SiteConfig` stops carrying `apps`; `installed_apps()` reads `apps.txt` only.
   `to_json` drops the key (a file still carrying it must be ignored, not
   migrated: this is 0.x).
6. `RESERVED_ROUTE_PREFIXES` leaves `ui_extensions` for the one place that owns
   the Desk route table; `ferris-server`'s process-route guard consumes the same
   value instead of restating it.
7. `tenant` deleted with its CLI surface, or both registries behind one
   `DeploymentRegistry` trait with one host-resolution entry point. This is a
   two-repository change; it must be one PR per repository, Core first.
8. `ui_extensions` slot types: keep `form.view`, delete the rest of the anchor
   vocabulary (or the contract paragraph, see §7).

## 7. Risks and open questions

- **Is one-process-per-tenant a supported deployment mode?** `tenant.rs:79-89`
  describes it as the documented model while `site/` implements host routing.
  Deleting `tenants` touches `ferris-cli/src/commands/tenant.rs` and any
  deployment script; only the Framework owner can answer.
- **Are extension slots wanted?** `AGENTS.md:400-401` says no; the Solid Desk
  mounts `form.view` and sets `data-slot` (`ext-mount.ts:173`). F5 cannot be
  closed inside this slice. The audit's reading: the contract paragraph is the
  stale half, because the wire type, the SPA and the wasm descriptor all agree
  with the code — but that is a judgment, not a proof.
- **Where does the Desk's route table belong?** If it moves to
  `ferris-schema`/the contract, F4's fix crosses `ferris-core`, `ferris-server`,
  `ferris-api` and the SPA. The route list is a product fact in a base crate;
  that is the deeper issue F4 only samples.
- **`apps.txt` vs `site_config.json.apps`:** dropping the JSON field is a
  storage-shape change for existing benches. Greenfield policy says do it, but a
  deployed bench with `apps` only in `site_config.json` (written by an older
  `create`) would lose its list; the fix should read both once and write one.
- **Not verified:** no compile, no test, no clippy run (out of scope for this
  phase). Line counts are `wc -l` today. The claim that no other crate
  reimplements authorization rests on
  `ferris-auth/src/permissions.rs:10-15` (a re-export) and
  `ferris-document/src/engine/support/perm.rs:433-458` (a wrapper over
  `ferris_core::permissions::check_permission`); the full auth front is not this
  one.
- **Already correct, do not disturb:** `ferris-auth` re-exports the engine
  instead of forking it; `OwnerRegistry` is crate-private and shared by
  `workspaces` + `ui_extensions`; `secret.rs` binds DocType+field as AEAD
  associated data and fails closed with no keyring; `Value` is the only `Value`
  type in the workspace (`grep -rn "pub enum Value" FerrisCore` returns
  `ferris-core/src/value.rs:22` alone); `hooks/mod.rs` and the other `mod.rs`
  files hold no logic.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/audit.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/notifications.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/password.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/secret.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/value.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/apps.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/database.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/redact.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/root.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/hooks/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/hooks/point.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/i18n/keys.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/permission.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/principal.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/resource.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/scope_tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ports/handles.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ports/mailer.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ports/queue.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/registry/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/secret/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/site/fsx.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/site/manager.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ui_extensions/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ui_extensions/specs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/workspaces/specs.rs
