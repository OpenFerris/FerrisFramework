# ferris-core/all-3 — architecture audit

## 1. Scope

This slice covers 20 files / 5,405 LOC of `FerrisCore/ferris-core`: the
crate root, the process-wide registries (hooks, UI extensions, host features),
plugins, tenant, the permission engine and its policy/decision modules, site
configuration, config model fragments and workspace validation.

The slice is the bottom of the crate graph. `lib.rs` declares almost every
module `pub` and re-exports the primary types
(`FerrisCore/ferris-core/src/lib.rs:17-61`); only `registry` is private
(`lib.rs:29`). Everything above — `ferris-auth`, `ferris-document`,
`ferris-api`, `ferris-server`, `ferris-cli`, `ferris-wasm` — reaches into it.

Two questions drive this front:

1. **Who owns the effective permission decision?** Answer: one function,
   `ferris_core::permissions::check_permission`
   (`permissions/permission.rs:448`), sitting on a four-piece pipeline
   (`policy.rs` → `engine.rs` → `permission.rs` → `user_permission.rs`). It is
   **not** duplicated across the four files. One derived mirror exists
   (`read_scope`) and is reported below.
2. **Is tenant isolation a seam or a global?** Answer: a process-wide global
   (`tenant.rs:90`) plus two file-backed registries, and *no* request-time
   resolver. Tenant is the documented "pre-sites model"; site is the deployment
   unit that actually serves.

## 2. Published API surface

Everything here is public from `ferris-core`, so the consumer list is the
contract.

| Surface | Declared at | Consumers (grep) |
|---|---|---|
| `check_permission(user, Resource, Permission) -> bool` | `permissions/permission.rs:448` | `ferris-document/src/engine/support/perm.rs:453`, `ferris-document/src/engine/support/fields.rs:147`, `ferris-api/src/dashboard_layout/access.rs:21`, `ferris-report/src/http.rs:542` |
| `read_scope(user, doctype) -> ReadScope` | `permissions/permission.rs:513` | `ferris-document/src/engine/read.rs:507`, `ferris-realtime/src/handler/authz.rs:85` |
| `has_permlevel_access` | `permissions/permission.rs:335` | `ferris-document/src/engine/support/perm.rs:30`, `ferris-api/src/router/versions.rs:577` |
| `doc_type_policy` (DocPerm → statements) | `permissions/policy.rs:235` | `ferris-api/src/authz/install.rs:85`, `ferris-auth/src/docperm.rs:27` |
| `set_global_engine` / `global_engine_ref` | `permissions/permission.rs:385`, `:390` | `ferris-api/src/authz/install.rs:180` (the only production installer), `ferris-document/src/engine/shares.rs:375`, `ferris-macro/src/permission.rs:127` |
| `PermissionEngine::check_user` | `permissions/engine.rs:326` | `ferris-api/src/authz/explain.rs:32` (explain endpoint only) |
| `UserPermissionSource` / `set_user_permission_source` | `permissions/user_permission.rs:161`, `:178` | `ferris-auth/src/user_permission.rs:319-321` (`install`) |
| `HookRegistry` / `execute_global` / `replace_global` | `hooks/registry.rs:120`, `:326`, `:373` | `ferris-document/src/engine/support/hooks.rs:116`, `ferris-server/src/app_hooks.rs:795`, `ferris-auth/src/user_permission.rs:463`, `ferris-api/src/report_filters.rs:32` |
| `HostFeatures` + slot | `host_features.rs:33`, `:86` | `ferris-server/src/host_features.rs:16-23` (writer), `ferris-wasm/src/host/features.rs:28-48`, `ferris-cli/src/features.rs:114` |
| `TenantManager` / `TenantConfig` / `allowed_hosts` | `tenant.rs:172`, `:18`, `:103` | `ferris-cli/src/commands/tenant.rs:10`, `:62`; `ferris-server/src/router/build.rs:89` (allow-list middleware) |
| `SiteManager` / `SiteConfig` | `site/config.rs:68`, `site/manager.rs:92` | `ferris-cli/src/commands/site/mod.rs:24`, `ferris-cli/src/commands/app/mod.rs:26`, `ferris-cli/src/commands/init.rs:14` |
| `plugins::{is_valid_app_name, ensure_world_at, world_path}` | `plugins.rs:35`, `:103`, `:127` | `ferris-cli/src/commands/app/mod.rs:25`, `ferris-cli/src/commands/plugin_boot.rs:854`, `ferris-wasm/src/trust.rs:251` |
| `ClientIdentity` | `identity.rs:21` | `ferris-auth/src/middleware/csrf.rs:137`, `ferris-server/src/client_identity.rs:22` |

`lib.rs` re-exports 30+ config types (`lib.rs:39-45`). The wide surface is
expected for the bottom crate, but several process-wide *installers*
(`set_global_engine`, `install_allowed_hosts`, `host_features::install`,
`set_user_permission_source`) are part of it, which is what finding F3 is
about.

## 3. Internal structure map

| Path | Lines | Holds |
|---|---:|---|
| `lib.rs` | 108 | module list, re-exports, `test_scope` (the process-wide test lock) |
| `host_features.rs` | 144 | `HostFeatures` set + `OnceLock` slot; inline tests |
| `identity.rs` | 31 | `ClientIdentity` plain facts, no TLS dependency |
| `plugins.rs` | 203 | plugin world layout, name/path validation; inline tests |
| `tenant.rs` | 763 | `TenantConfig`, `ALLOWED_HOSTS` global, `TenantManager` file registry, host normalisation; inline tests from :512 |
| `config/mod.rs` | 15 | re-export of `models` |
| `config/tests.rs` | 288 | config tests (separate file, correct) |
| `config/models/{email,files,runtime}.rs` | 65/77/107 | mail accounts, storage backends, runtime sections |
| `hooks/registry.rs` | 434 | `HookContext`, `Hook`, `DocumentHook`, `HookRegistry`, global registry |
| `permissions/engine.rs` | 470 | `Decision`, `ReadScope`, policy evaluation, read-scope analysis |
| `permissions/policy.rs` | 325 | `Policy`, `PolicyStatement`, `doc_type_policy`, `DocTypeCaps` |
| `permissions/tests.rs` | 621 | engine/policy tests (separate file, correct) |
| `site/config.rs` | 505 | `SiteConfig`, flat Frappe keys ↔ `DatabaseConfig` |
| `ui_extensions/access.rs` | 154 | owner-stable read accessors, widget style resolution |
| `ui_extensions/host_widgets.rs` | 182 | host widget catalog (`stat`, `trend`, `table`) |
| `ui_extensions/registry.rs` | 142 | `OwnerRegistry` instance + `register_app_ui` |
| `ui_extensions/tests.rs` | 655 | UI extension tests |
| `workspaces/validation.rs` | 116 | declaration normalisation + warnings |

Layout rule (README §2): every folder in this slice uses `mod.rs` + leaf files.
There is no `Name.rs` + `Name/` pair **within the slice**. (The crate-level
violation `src/secret.rs` + `src/secret/` belongs to all-1, not here.) Noted so
the next agent does not re-open it.

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | coupling/contract-drift | `permissions/engine.rs:416` | The "authenticated only" rule behind `Everyone` is not owned by the decision function; call sites re-implement it differently |
| F2 | P1 | duplication | `tenant.rs:418`, `site/manager.rs:409` | Two file-backed config registries with two `resolve_host`, two host matchers, two private writers; tenant is the pre-sites model |
| F3 | P1 | coupling | `lib.rs:66`, `permission.rs:375` | The composition seam is seven process-wide `static`s; the crate cannot be instantiated twice and needs a test lock |
| F4 | P2 | duplication | `permissions/permission.rs:504` | `read_scope` hand-mirrors `check_permission`'s short-circuits |
| F5 | P2 | duplication | `permissions/permission.rs:347` | Field-level rights use a second role matcher that ignores `role_hierarchy` |
| F6 | P2 | dead-code | `permissions/engine.rs:337` | `set_role_hierarchy` has no production caller; role inheritance never applies |
| F7 | P2 | layering | `hooks/registry.rs:34` | The generic hook primitive carries plugin-event/audit metadata keys |
| F8 | P2 | layering | `ui_extensions/host_widgets.rs:65` | The Desk's widget catalog (labels, previews, layout) lives in the base crate |
| F9 | P2 | fragmentation | `tenant.rs:512` | `tenant.rs` is 763 lines and mixes code with a 250-line test module; same in 3 more files |
| F10 | P3 | docs-drift | `permissions/engine.rs:268` | Citations still point at a monolithic `permissions.rs:NNN`; the module is a folder |
| F11 | P3 | naming | `permissions/engine.rs:183` | Engine docs name `ferris_auth::permissions::check_permission` as the owner of the owner shortcut; that is a re-export |
| F12 | P3 | naming | `ui_extensions/access.rs:97` | Cross-owner extension conflicts resolve by reverse alphabetical owner, undocumented |
| F13 | P3 | duplication | `tenant.rs:38` | `WasmAppConfig` duplicates `site/manifest.rs:32 AppManifest` |
| F14 | P3 | duplication | `plugins.rs:35`, `tenant.rs:248` | Two hand-written path-segment validators for the same concern |

No P0 survived this re-read. The permission decision has a single owner; the
previous report's P0 is refuted in "Rejected claims" below.

### Findings detail

- **F1 [P1] `Everyone` is decided by three owners, and one of them admits a guest** — `FerrisCore/ferris-core/src/permissions/engine.rs:416`
  Quote: `        if pattern.principal_type == PrincipalType::Everyone {`
  Next line, `FerrisCore/ferris-core/src/permissions/engine.rs:417`:
  Quote: `            return true;`
  `principal_matches` returns `true` for an `Everyone` pattern against **any**
  principal, including `Principal::user("guest@local")`. The rule that this is
  safe is stated one crate down, at `FerrisCore/ferris-core/src/permissions/engine.rs:295`:
  Quote: ``    /// `Everyone` means "every *authenticated* caller", as it does in Frappe.``
  but `check_permission` (`permission.rs:448`) has no guest/`UserType` guard.
  The rule is therefore re-implemented at call sites, and not identically:
  `ferris-document/src/engine/support/perm.rs:439-449` treats *no user* +
  `allow_anonymous` as allow, `ferris-wasm/src/host_impl/identity.rs:33-35`
  refuses a guest in `can`, and `ferris-wasm/src/host_impl/docstore.rs:110`
  substitutes `User::guest` for an anonymous caller before the list path runs
  (`Box::pin(ferris_document::with_user(Some(ambient), …))`). A guest principal
  then matches a `doc_type_policy` statement whose role was `All`
  (`permissions/policy.rs:309-310`). Consequence: an anonymous plugin list can
  reach `ReadScope::All` on an `All`-granted DocType, which is the opposite of
  what `identity.rs:31-32` says the engine does. Not verified by execution.
  Why: three owners for one rule is the exact "two owners for one
  responsibility" the target forbids, and the disagreement is an over-grant.
  Fix: decide it in the decision function — match `Everyone` only against a
  non-guest principal (or return `Deny` early for `UserType::Guest` in
  `check_permission`/`read_scope`) — and delete the call-site workarounds.

- **F2 [P1] Site and tenant are two owners of deployment configuration and host resolution** — `FerrisCore/ferris-core/src/tenant.rs:418`
  Quote: `    pub fn resolve_host(&self, host: &str) -> Result<Option<TenantConfig>> {`
  The second owner, `FerrisCore/ferris-core/src/site/manager.rs:409`:
  Quote: `    pub fn resolve_host(&self, host: &str) -> Result<Option<SiteConfig>> {`
  `TenantConfig` (`tenant.rs:18-35`) and `SiteConfig` (`site/config.rs:68-113`)
  both carry `enabled`, `database: DatabaseConfig`, `redis_url`, `files_path`
  and the app list (`enabled_apps` / `apps + app_versions`). Both managers list
  a directory of JSON files, both write owner-only files with their own
  `write_private` (`tenant.rs:492`, `site/fsx.rs:44`), and both expose a
  host resolver. Neither resolver is on the request path:
  `rg -n "resolve_host" --glob '*.rs' FerrisCore FerrisFramework` returns only
  the two definitions and their own tests; the server reads the process-wide
  allow-list instead (`ferris-server/src/router/build.rs:89`). The CLI itself
  calls tenant the "pre-sites model"
  (`FerrisFramework/ferris-cli/src/commands/serve.rs:35`).
  Why: one concept, two implementations, one of them dead on the request path;
  a new deployment feature can pick either and drift. Fix: keep `SiteManager`
  as the only site/tenant registry (rename if needed), reduce `TenantManager`
  to a compatibility view or delete it, and keep one `normalize_host` matcher.

- **F3 [P1] The only composition seam is process-wide state** — `FerrisCore/ferris-core/src/lib.rs:66`
  Quote: `/// One process-wide lock for the tests that mutate process-wide registries.`
  Seven `static`s are the seam: `GLOBAL_ENGINE`
  (`permissions/permission.rs:375`), `SOURCE` (`permissions/user_permission.rs:171`),
  `ALLOWED_HOSTS` (`tenant.rs:90`), `INSTALLED` (`host_features.rs:86`),
  `REGISTRY` (`hooks/registry.rs:430`), `UI` (`ui_extensions/registry.rs:9`),
  `WORKSPACES` (`workspaces/registry.rs:10`). Two are one-shot
  (`install_allowed_hosts` returns `false` on a second call, `tenant.rs:97-99`;
  `host_features::install` likewise, `host_features.rs:93-95`); the rest can be
  replaced, but only `clear_user_permission_source` is a reset, and it is
  documented as test-only (`permissions/user_permission.rs:187-191`). The crate
  ships a test-only lock *because* of this (`lib.rs:66-71`).
  Why: "a crate is a world" means its state can be constructed by the
  composition root, not only installed once per process; today a second server,
  a per-test engine, or two sites in one process are impossible without
  process-global hacks. Fix: publish one `CoreServices`/registry value built by
  `ferris-server`, keep the globals as a thin default for the legacy path, and
  give each installer a `reset` for tests so `test_scope` can shrink.

- **F4 [P2] `read_scope` hand-mirrors `check_permission`** —
  `FerrisCore/ferris-core/src/permissions/permission.rs:504`
  Quote: ``/// The list counterpart to [`check_permission`], and it mirrors that function's``
  The function re-derives the superuser bypass (`:514`), the User-Permission
  fallback (`:523`) and the owner shortcut (via `engine.read_scope` →
  `ReadScope::Owner`, `engine.rs:186`). The `check_permission` owner branch also
  lists the exact actions it covers (`permission.rs:486-497`: read/write/amend);
  `ReadScope::Owner` assumes the same set without referring to it. A new
  shortcut in one function silently changes the shape promised by the other.
  Fix: derive the scope from the same predicate, or return `PerRow` unless a
  universal statement proves `All`.

- **F5 [P2] Field-level rights use a second role matcher** —
  `FerrisCore/ferris-core/src/permissions/permission.rs:347`
  Quote: `            && (rule.role == ALL_USER_ROLE || user.has_role(&rule.role))`
  Document-level matching goes through `PermissionEngine::principal_matches`
  (`engine.rs:415-439`), which honours `role_hierarchy`; `has_permlevel_access`
  (`permission.rs:344-348`) does a flat `user.has_role`. A role that inherits a
  level-1 rule through the hierarchy gets the document but not the field. Two
  role-matching rules in one module. Fix: route field levels through the same
  principal matcher.

- **F6 [P2] Role hierarchy is never populated in production** —
  `FerrisCore/ferris-core/src/permissions/engine.rs:337`
  `pub fn set_role_hierarchy(&mut self, hierarchy: HashMap<String, Vec<String>>)`
  has callers only in `permissions/tests.rs:311` and
  `permissions/scope_tests.rs:223` (`rg -n "set_role_hierarchy"`). No
  installer in `ferris-auth`/`ferris-api` sets one, so the hierarchy branch in
  `principal_matches` (`engine.rs:432-436`) is unreachable in a real process.
  Fix: either wire it from the Role metadata at install time or delete both the
  setter and the branch.

- **F7 [P2] The generic hook primitive knows product keys** —
  `FerrisCore/ferris-core/src/hooks/registry.rs:34`
  Quote: `pub const SUPPRESS_EVENTS_KEY: &str = "ferris.suppress-events";`
  plus `JUST_INSERTED_KEY` (`:42`), whose doc names the document audit, and
  `ALL_DOCTYPES` (`:11-18`), justified by "the append-only document audit". The
  hook context is the bottom crate's generic extension point, but it carries
  `ferris-server`/`ferris-wasm` policy in its type. Fix: keep typed metadata
  keys in the crate that owns the behaviour, or a namespaced `HookMetadata`
  newtype with no product constants.

- **F8 [P2] The Desk's widget catalog lives in the base crate** —
  `FerrisCore/ferris-core/src/ui_extensions/host_widgets.rs:135`
  Quote: `            label: "Recent rows".into(),`
  The file hardcodes product labels, categories, preview paths
  (`/static/previews/stat.svg`, `:96`) and grid sizes for three Desk widgets,
  then registers them as owner `"host"` (`:174-182`). `ferris-core` has no
  product UI. Fix: move the catalog to `ferris-server` (or the Desk), keep only
  `WidgetDefSpec` in Core.

- **F9 [P2] Large files with inline tests** — `FerrisCore/ferris-core/src/tenant.rs:512` `#[cfg(test)]`
  `tenant.rs` is 763 lines with ~250 lines of tests; `plugins.rs:152`,
  `host_features.rs:112` and `permissions/user_permission.rs:241` have the same
  shape. FerrisCore AGENTS.md §2: "a file holds code or tests, not both", and
  the 600-line rule. `tenant.rs` breaks both. Fix: `tenant/tests.rs` (and the
  same move in the other three), which also brings `tenant.rs` under 600.

- **F10 [P3] Stale `permissions.rs:NNN` citations** —
  `FerrisCore/ferris-core/src/permissions/engine.rs:268`
  Quote: ``    /// (`permissions.rs:437-440`), so on a path that supplies at least one``
  The cited ranges predate the split into `permissions/`: `437-440` is now
  `engine.rs:415-418`, `391-399` (`permission.rs:311-315`) is `engine.rs:402-410`,
  `340-366` (`policy.rs:213`) is `engine.rs:341-375`, `430-446`
  (`policy.rs:230-234`) is `engine.rs:441-457`, `499` (`policy.rs:117`) is
  `permission.rs:198`, `31-35` (`policy.rs:115`) is `permission.rs:48-50`.
  Fix: cite symbols, not line numbers.

- **F11 [P3] The engine names a higher crate as the decision owner** —
  `FerrisCore/ferris-core/src/permissions/engine.rs:183`
  Quote: ``        // `ferris_auth::permissions::check_permission` grants `Read` on any row``
  `ferris_auth::permissions` only re-exports
  (`FerrisCore/ferris-auth/src/permissions.rs:10-15`); the function lives at
  `permission.rs:448`. The same wording appears at `engine.rs:116-118` and
  `:293-294`, and it makes the bottom crate's docs describe a dependency
  direction that does not exist. Fix: name `permissions/permission.rs`.

- **F12 [P3] Cross-owner extension conflicts are resolved alphabetically** —
  `FerrisCore/ferris-core/src/ui_extensions/access.rs:97`
  `registered_extensions().into_iter().rev().find(…)` walks the owner-sorted
  list (`access.rs:20-23`) backwards, so with two apps declaring the same slot
  the winner is the greatest owner name, not the newest registration. No doc
  states it. Fix: document the tie-break or make it registration order.

- **F13 [P3] `WasmAppConfig` duplicates `AppManifest`** — `FerrisCore/ferris-core/src/tenant.rs:38`
  `tenant.rs:38-44` (name, version, wasm path, config) and
  `site/manifest.rs:32-41` (name, version, wasm, template world, config
  defaults) describe the same thing; the tenant copy adds
  `permissions: Vec<String>`. Fix: one type, one manifest reader.

- **F14 [P3] Two path-segment validators** — `FerrisCore/ferris-core/src/plugins.rs:35-44`
  (`is_valid_app_name`: trim, ≤64, ASCII alnum/`-`/`_`) and
  `tenant.rs:248-253` (`config_path` id check: ASCII alnum/`-`/`_`, no length
  cap). Same rule, two spellings, and one silently differs on length. Fix: share
  one validator.

### Rejected claims (previous report at this path)

The previous report carried a P0 claiming duplicate `#[test]` functions at
`permissions/user_permission.rs:196` and `:210`. Both lines are production code:

- `FerrisCore/ferris-core/src/permissions/user_permission.rs:196`
  Quote: `pub fn user_permissions_for(user: &str) -> UserPermissionRules {`
- `FerrisCore/ferris-core/src/permissions/user_permission.rs:210`
  Quote: `pub fn has_user_permissions_for(user: &str, doctype: &str) -> bool {`

The six test functions in that file start at `:277`, `:289`, `:316`, `:329`,
`:344`, `:354`, and `rg -o "fn [a-z_0-9]+" … | sort | uniq -d` reports only
`rules_for` (the trait method and its impl, which is correct). The claim was
fabricated and is withdrawn.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| Effective document decision | `permission.rs:448 check_permission` | — | single owner, pipeline below it |
| DocPerm → policy | `policy.rs:235 doc_type_policy` | `ferris-auth/src/docperm.rs` (storage) | clean split: shape vs rows |
| Policy evaluation | `engine.rs:296 check_principals` | — | single |
| User-Permission narrowing | `user_permission.rs:226` (name only) | `ferris-document` link fields | documented split, core cannot see fields |
| Owner shortcut | `permission.rs:486-497` | `engine.rs:182-186` (`ReadScope::Owner`), `engine.rs:210-218` (`is_owner`) | **three spellings of one rule** (F4) |
| Role matching | `engine.rs:415` | `permission.rs:347` | **two rules** (F5) |
| Host → config | `tenant.rs:418` | `site/manager.rs:409` | **two owners, both unused at runtime** (F2) |
| Site/tenant config shape | `tenant.rs:18` | `site/config.rs:68` | **duplicate** (F2, F13) |
| App manifest | `tenant.rs:38` | `site/manifest.rs:32` | **duplicate** (F13) |
| Private file write | `tenant.rs:492` | `site/manager.rs` twin | **duplicate helper** (F2) |
| Process-wide store | `hooks/registry.rs:430`, `ui…:9`, `workspaces…:10`, `tenant.rs:90`, `host_features.rs:86`, `permission.rs:375`, `user_permission.rs:171` | — | seven copies of one pattern (F3) |

What is already correct and must not be disturbed:

- `caller_principals`/`principals_for` (`permission.rs:404-421`) is the single
  principal-list construction point; `check_permission` and `read_scope` both
  use it, and `ferris-realtime` uses `principals_for` directly.
- `is_superuser` (`permission.rs:271-273`) is the single superuser predicate;
  the engine, `read_scope`, field levels and the WASM bridge all route through
  it instead of comparing role strings.
- `doc_type_policy` deliberately omits `Manage` from `DOC_RIGHTS`
  (`policy.rs:120-136`) so a three-right row never becomes a full grant, and
  maps `ALL_USER_ROLE` to `Principal::everyone()` in one place
  (`policy.rs:309-313`).
- `host_features` has exactly one writer (`ferris-server`), one value type and
  first-install-wins; `ferris-cli/src/features.rs:114-116` delegates instead of
  recomputing the matrix. Do not "simplify" this into per-crate lists.

## 6. Proposed target structure

```
ferris-core/src/
  permissions/
    mod.rs               # re-exports only
    permission.rs        # Permission, PermissionRule, constants, THE entry point
    decision.rs          # check_permission + read_scope, sharing one short-circuit list
    engine.rs            # Policy evaluation only (no ReadScope analysis)
    scope.rs             # ReadScope + the statement analysis, moved out of engine.rs
    policy.rs            # DocPerm → statements
    user_permission.rs   # rules + port (tests → tests/user_permission.rs)
    tests.rs
  tenant/                # delete: fold the CLI-only registry into site/
  site/
    mod.rs
    config.rs            # SiteConfig, one flat-key codec
    manager.rs           # one registry, one host matcher, one private writer
    manifest.rs
  hooks/
    mod.rs
    point.rs
    registry.rs          # no product constants; metadata keys live with their owner
    tests.rs
  registry/mod.rs        # stays private
```

Moves and visibility changes, in order:

1. Split `engine.rs`: keep `Decision`/`check`/`check_principals`/matching in
   `engine.rs`; move `ReadScope`/`reach_shape`/`reaches_doctype` to `scope.rs`.
2. Introduce `decision.rs` whose `check_permission` and `read_scope` share one
   `short_circuits(user, resource)` helper (superuser, guest, User Permission,
   owner), so F1/F4 have a single home.
3. Route `has_permlevel_access` through the engine's principal matcher (F5);
   either wire `role_hierarchy` from metadata or delete it (F6).
4. Delete `tenant.rs` after moving `normalize_host`/`host_is_allowed` to
   `site/` and `WasmAppConfig` to `site/manifest.rs`; migrate the `tenant` CLI
   commands onto `SiteManager` (F2, F13, F14).
5. Move `host_widget_defs()`/`register_host_widgets()` to `ferris-server`
   (F8); keep `WidgetDefSpec` in Core.
6. Replace the seven statics with one `CoreServices` built by
   `ferris-server`, keeping `Default`-backed accessors for the existing call
   sites; add `reset` for tests (F3).
7. Split `tenant/tests.rs`, `plugins/tests.rs`, `host_features/tests.rs`,
   `permissions/tests/user_permission.rs` out of their code files (F9).

## 7. Risks and open questions

- **F1 is a correctness risk, not just layout.** I did not execute a guest list
  request. Before changing `Everyone` matching, check whether a website/portal
  path legitimately relies on a `Guest` DocPerm (that is a *role* principal and
  must keep working) versus `All` (which must not). The two must not be
  collapsed.
- **Tenant deletion is cross-repo.** `ferris-cli tenant` commands and
  `serve/run --tenant` are the only consumers; `TenantConfig` is also a public
  `ferris_core` type. Removing it touches the CLI, its docs page and
  `FerrisDocs` in the same change (FerrisFramework AGENTS.md §5).
- **`read_scope` is on the hot path** (`ferris-document/src/engine/read.rs:507`).
  Any refactor must preserve `PerRow` as the conservative fallback; an
  over-eager `All` is a data leak, and this audit did not benchmark anything.
- **The global-engine install order matters** and is currently documented only
  in a doc comment (`permission.rs:366-374`). A `CoreServices` refactor must
  keep "install before the first request" explicit, or a check on the default
  engine silently denies/over-grants.
- **Not verified:** no build, no test run, no Docker command was executed for
  this front (audit rules). All claims are static reads plus the quoted
  `rg`/`grep` results.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/host_features.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/identity.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/plugins.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/tenant.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/email.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/files.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/config/models/runtime.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/hooks/registry.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/engine.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/policy.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/site/config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ui_extensions/access.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ui_extensions/host_widgets.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ui_extensions/registry.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/ui_extensions/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/workspaces/validation.rs
