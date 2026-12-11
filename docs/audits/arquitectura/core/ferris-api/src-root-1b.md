# FerrisCore/ferris-api/src-root-1b — architecture audit

Status: fresh audit (2026-12-10). Supersedes the previous report in this path,
which is not used below.

## 1. Scope

Thirteen root modules of `ferris-api`, 2 844 lines. This is the second half of
the crate root: the `Module` contract, the notification port, auth transport,
the Role Permission Manager, boot seeding, the process signal, the theme/UI
feeds and the Desk workspace declarations.

| Root | Lines | What it is |
|---|---:|---|
| `module.rs` | 265 | Native `Module` trait + `ModuleRegistry` (the composition seam). |
| `notify.rs` | 115 | Document-notification port and its process-wide sink. |
| `password_policy.rs` | 65 | Read-only projection of the auth password policy. |
| `permission_admin.rs` | 444 | Role × permission-type matrix; reads/writes `Custom DocPerm`. |
| `recovery.rs` | 317 | Password-reset / email-verification HTTP over `ferris-auth`. |
| `seed.rs` | 239 | Boot-time seeding of Singles and `Module Def`/`Language`. |
| `shutdown.rs` | 202 | Process-wide `watch` signal for long-lived streams. |
| `site.rs` | 102 | `GET /api/site-settings` projection of three Singles. |
| `test_support.rs` | 135 | Test-only fixtures and the process test lock. |
| `themes.rs` | 160 | `GET /api/themes`: built-ins + app-registered themes. |
| `types.rs` | 96 | Shared list/error types (plus `ferris-schema` re-exports). |
| `ui.rs` | 555 | `GET /api/ui-extensions`: registry + Widget/Dashboard rows. |
| `workspaces.rs` | 149 | Data/Desk/File `WorkspaceSpec` declarations. |

**Brief vs. manifest.** The brief named `openapi` and `preferences`; the front
manifest (`/tmp/opencode/audit/fronts/core-api-root-1b.txt`) assigns
`src/openapi.rs` and `src/preferences.rs` to `core-api-root-2`, and assigns
`module.rs`/`password_policy.rs` here. This report follows the manifest; the two
named files are outside the slice and were not audited (only their `lib.rs`
re-exports were read). No claim below depends on their internals.

Wiring: `lib.rs` declares all thirteen (`lib.rs:31,33,37,38,40,44,47,48,52,53,54,57`
plus `pub(crate) mod test_support` at `115`). External consumers are
`ferris-server` (module registry, boot, seed, routes, notifier and shutdown) and
`ferris-realtime`/`ferris-jobs` only indirectly through the optional
`module` feature (`ferris-realtime/Cargo.toml:21`).

### Does each file belong in `ferris-api` at all?

| File | Verdict | Reason |
|---|---|---|
| `module.rs` | **Yes** | Core `AGENTS.md` names the native `Module` contract as this crate's responsibility. |
| `notify.rs` | **Yes as a port; no as a singleton** | The trait is the right seam; the process-global sink (F1) is not. |
| `password_policy.rs` | **Yes** | Pure projection of `ferris-auth` config; no second store. |
| `permission_admin.rs` | **HTTP half yes; storage half no** | The matrix is an API surface; its raw writes (F2/F3) are a second document engine. |
| `recovery.rs` | **Yes** | Thin transport over `ferris-auth::recovery`; domain logic stays in auth. |
| `seed.rs` | **Borderline** | Boot policy whose only caller is `ferris-server`; acceptable while it uses `DocStore`'s system path, but it is not REST. |
| `shutdown.rs` | **No** | Process lifecycle belongs to the host/runtime (`ferris-core::ports` or `ferris-server`), not the REST façade. |
| `site.rs` | **Yes** | Install-presentation feed; overlaps the website's richer reader in name only. |
| `test_support.rs` | **Yes** | `cfg(test)`, `pub(crate)`, no production surface. |
| `themes.rs` | **Yes** | The only crate above both `ferris-core` and `ferris-schema`, so the composition seam is correctly here. |
| `types.rs` | **Yes** | Shared wire types; only the "Legacy" naming is stale. |
| `ui.rs` | **Yes** | The feed handler belongs here; the migration it triggers on GET (F9) does not. |
| `workspaces.rs` | **Mostly** | The crate's own Data/Desk metadata belongs here; the `File` workspace belongs to `ferris-files` (F7). |

**Layout.** All thirteen are leaves with no same-named directory, so the
`Name/mod.rs` rule is satisfied for this slice. The crate's five mixed
`Name.rs` + `Name/` shapes (`action`, `dashboards`, `doctype_admin`,
`report_filters`, `session`) are outside this front and already reported by
`src-root-1a.md`.

## 2. Published API surface

| Item | Declared at | Consumers (grep + read) |
|---|---|---|
| `Module`, `ModuleState`, `ServiceContext`, `ServiceRoles`, `ModuleOrder`, `OpenApiFragment`, `ModuleRegistry` | `module.rs:43,86,101,118,130,140,209` | `ferris-server/src/router/modules.rs:17,22,99`; `catalog.rs:24,68`; `server/boot.rs:27`; `server/run.rs:553`; `router/build.rs:260` |
| `Notifier`, `NoopNotifier`, `install`, `notify_doc_*` | `notify.rs:22,43,56,77-111` | `store/crud.rs:289,337,428`; `store/lifecycle.rs:56,59`; `data/mod.rs:267`; `ferris-server/src/router/notifier.rs:13,80` |
| `password_policy::password_policy` | `password_policy.rs:30` | Route only: `router/routes.rs:391-393` |
| `permission_admin::matrix`, `set_grant` | `permission_admin.rs:39,90` | `router/doctype.rs:153,178` only (not re-exported at the crate root) |
| `request_password_reset`, `confirm_password_reset`, `request_email_verification`, `confirm_email_verification` | `recovery.rs:158,193,211,240` | Re-exported `lib.rs:91-94`; mounted by `ferris-server/src/router/build.rs:498,502,506,561` |
| `seed_singletons`, `seed_reference_data`, their reports | `seed.rs:40,73` | `ferris-server/src/server/run.rs:264,283` only |
| `Shutdown`, `trigger`, `subscribe`, `stop_on_shutdown` | `shutdown.rs:31,81,87,104` | `ferris-api/src/notifications.rs:97`; `ferris-server/src/background.rs:217`, `background/email/mod.rs:744`, `sse.rs:197`, `router/realtime.rs:17`, `router/plugin_stream.rs:107`, `router/plugin_routes/stream.rs:133`, `shutdown.rs:79` |
| `site_settings` | `site.rs:28` | Route `router/routes.rs:220`; `ferris-server/src/router/pages.rs:65,367` |
| `process_lock`, `engine_scope`, `register_probe`, `install_test_keyring` | `test_support.rs:42,71,87,126` | Crate tests only (`pub(crate)`) |
| `ThemeSpec`, `builtin_themes`, `dark_theme`, `light_theme`, registry re-exports, `themes` handler | `themes.rs:20,25,39` | Handler route `router/routes.rs:221`; **none** of the re-exports is used through `ferris_api::` (grep, §4 F10) |
| `ListParams`, `Order`, `ListResponse`, `ApiError` | `types.rs:20,57,68,84` | `store/crud.rs:6,101`; `ferris-wasm/src/host_impl/docstore.rs:107`; `ferris-report/src/http.rs:916`; `ferris-server/src/router/pages.rs:60`; `session/support.rs:318`; `router/error.rs:8,95` |
| `ui_extensions` | `ui.rs:46` | Route `router/routes.rs:222`; Desk via HTTP |
| `OWNER`, `data_workspace`, `desk_workspace`, `file_workspace`, `register_workspaces` | `workspaces.rs:22,27,50,66,79` | `ferris-server/src/catalog.rs:81` |

The published surface is wider than the consumed surface: `policy_scores`,
`localize_themes`, `localize_feed`, `all_themes` and the three workspace
builders have no caller outside the crate (grep in §4 F10).

## 3. Internal structure map

```
src/
  module.rs            265  ModuleState/FromRef, ServiceRoles, ServiceContext,
                            ModuleOrder, OpenApiFragment, Module, ModuleRegistry
  notify.rs            115  Notifier + NoopNotifier + static NOTIFIER + free fns
  password_policy.rs    65  policy_scores (pure) + handler + inline tests
  permission_admin.rs  444  require_admin, matrix, set_grant, set_target,
                            roles, find_custom_row, persist_row, serializers
  recovery.rs          317  four handlers, redacting request structs, mail text
  seed.rs              239  seed_singletons, seed_reference_data, language_label
  shutdown.rs          202  Shutdown (watch), global OnceLock, stop_on_shutdown
  site.rs              102  site_settings, project, field
  test_support.rs      135  PROCESS mutex, ScopeGuard, EngineScope, fixtures
  themes.rs            160  re-exports, themes handler, all_themes, into_contract
  types.rs              96  ListParams/Order/ListResponse/ApiError, contract re-export
  ui.rs                555  ui_extensions, localize_feed, compose, registered_ui,
                            into_contract, three style projections, inline tests
  workspaces.rs        149  data/desk/file WorkspaceSpec + registration
```

Facts worth stating before the findings:

- No file exceeds 600 lines; `ui.rs` (555) is 266 lines of inline tests and
  ~289 lines of code, so the size rule is not triggered.
- Four modules read or mutate process-wide registries: `notify.rs:49`
  (`NOTIFIER`), `shutdown.rs:76` (`GLOBAL`), `themes.rs:62`
  (`registered_themes`) and `ui.rs:142` (`registered_ui`); `test_support.rs:20,65-66`
  documents the engine and `User Permission` globals the tests must serialise.
  This is the thread that answers "is the crate a world?" — it is not: its
  runtime state is not owned by an instance.
- The slice is three responsibilities in one crate: REST transport
  (`recovery`, `password_policy`, `site`, `themes`, `ui`), host boot/runtime
  (`seed`, `shutdown`, `module`, `notify` install), and Desk metadata
  (`workspaces`).

## 4. Findings

### P0

- **F1 [P0] The notifier is a process-global, first-wins, irreversible sink** — `FerrisCore/ferris-api/src/notify.rs:49`
  Quote: `static NOTIFIER: RwLock<Option<Arc<dyn Notifier>>> = RwLock::new(None);`
  Why: `install` refuses a second sink (`notify.rs:59-60`: `if slot.is_some() { return false; }`), every read goes through the one static (`notify.rs:73`), and there is no uninstall or reset: `grep -rn 'NOTIFIER' ferris-api/src` returns only lines 49, 57 and 73. The document write path (`store/crud.rs:289,337,428`, `store/lifecycle.rs:56,59`, `data/mod.rs:267`) therefore has no per-`ApiState` notifier to call. A second `ApiState` in the same process (second site, hot reload, test that boots twice) shares, or is silently denied, the first sink. This is exactly the "crate is a world" break: the crate's notification runtime is not owned by the crate's instance.
  Fix: carry `Arc<dyn Notifier>` in `ApiState` (or `ServiceHandles`, next to queue/mailer) and pass it into the store write path; keep a single global install only in the binary's `main`, or delete the global entirely.

- **F2 [P0] `permission_admin` writes `Custom DocPerm` with raw SQL, bypassing the document engine** — `FerrisCore/ferris-api/src/permission_admin.rs:272`
  Quote: `        format!("UPDATE {quoted} SET custom_permissions = ?, modified = ? WHERE name = ?"),`
  Why: the create path uses `DocStore::create` (`permission_admin.rs:155`), but every later grant/revoke rewrites the row directly (`persist_row`, `permission_admin.rs:264-284`). That skips `DocumentEngine::update` — field validation, permissions, hooks/onchange, version rows, `modified_by`, optimistic concurrency and the notifier call the normal path performs (`store/crud.rs:306-338`). The handler then compensates by invalidating the metadata cache by hand (`permission_admin.rs:283`), which is the tell that two owners now write the same table. The same function is reachable from `PUT /api/doctype/permissions/{doctype}/manage` (`router/doctype.rs:178`), so a granted permission type produces no `tab_version` row and no realtime event.
  Fix: express the change as a `DocStore`/`DocumentEngine` partial update of `custom_permissions`; if the engine cannot address the row's `parent`, fix the metadata declaration (the next finding), not the writer. Delete `persist_row`'s SQL.

### P1

- **F3 [P1] A request handler runs `ensure_column` and mutates schema while granting a permission** — `FerrisCore/ferris-api/src/permission_admin.rs:179`
  Quote: `    pool.ensure_column(`
  Why: `set_grant` creates a `Custom DocPerm` row and then calls `set_target`, which creates the `parent` column if missing (`permission_admin.rs:177-190`). DDL belongs to migrations; running it on the first permission grant hides the fact that the engine treats `parent` as structural and never stores it (the module documents this at `permission_admin.rs:169-176`). Two concurrent grants both attempt the DDL, and a database owned by migrations silently acquires a column outside the migration history.
  Fix: declare `parent` so `DocStore::create` persists it (a stored field or a child-table link), then remove `ensure_column` and `set_target`'s raw `UPDATE`; if an existing deployment needs the column, add it in a migration.

- **F4 [P1] The process shutdown signal is an irreversible global owned by the REST crate** — `FerrisCore/ferris-api/src/shutdown.rs:76`
  Quote: `    static GLOBAL: OnceLock<Shutdown> = OnceLock::new();`
  Why: the public `trigger()` flips a `send_replace(true)` (`shutdown.rs:52`) on a `OnceLock` that can never be reset, and the tests avoid it by calling the private `stop_on_shutdown_with` (`shutdown.rs:112,169-172`) because triggering the public API would poison every later test in the binary. Seven framework files reach into `ferris_api::shutdown` for a lifecycle primitive (`FerrisFramework/ferris-server/src/{background.rs:217,background/email/mod.rs:744,sse.rs:197,router/realtime.rs:17,router/plugin_stream.rs:107,router/plugin_routes/stream.rs:133,shutdown.rs:79}`), so a host concern is published from the HTTP façade instead of the composition root or `ferris-core::ports`. This is the same singleton pattern as F1, and it is the second reason the crate is not a world.
  Fix: move the signal (or its trait) to `ferris-core::ports` or `ferris-server`, inject a `watch::Receiver<bool>` into `ApiState`/the stream state, and keep `stop_on_shutdown` here as a generic combinator over the receiver.

### P2

- **F5 [P2] A module boot failure loses the module's identity, contrary to the documented contract** — `FerrisCore/ferris-api/src/module.rs:262`
  Quote: `fn error_with_module(module: &str, error: ferris_core::Error) -> ferris_core::Error {`
  Why: the doc says "the caller reports which one failed" (`module.rs:237-238`) and `error_with_module` claims to "keep the failing module in the message" (`module.rs:260`), but the function only logs and returns the original error (`module.rs:263-264`). The server then wraps it as `anyhow!("native module boot failed: {error}")` (`ferris-server/src/server/run.rs:555`), so the operator sees neither the module name nor a typed context.
  Fix: return a typed error carrying the module name (or a `BootError { module, source }`), and let the host print it; keep the log as well.

- **F6 [P2] Recovery endpoints are documented in this crate but mounted only by the framework server** — `FerrisCore/ferris-api/src/recovery.rs:6`
  Why: the module doc lists four `POST /api/auth/...` routes, yet the crate's router does not mount them — `grep -rn 'password-reset' FerrisCore/ferris-api/src/router/` returns no match; the only mounts are `FerrisFramework/ferris-server/src/router/build.rs:498,502,506,561`. A Core-only deployment that uses `api_router_with_modules` answers `404` for password reset. This is the same fragmentation `src-root-1a.md` found for API keys (its F2): handlers live in the façade, routes in the composition root, because they need a second state type (`SessionHandlers`).
  Fix: publish `recovery_router() -> Router<SessionHandlers>` or mount recovery in the API router with an injected handler set, and document the split only if it is deliberate.

- **F7 [P2] Core declares a workspace for a DocType that Core does not own** — `FerrisCore/ferris-api/src/workspaces.rs:32`
  Quote: `        .item(Item::doctype("File"))`
  Why: `File` is implemented by the Framework vertical `ferris-files` (`FerrisFramework/ferris-files/src/doctypes.rs`), but this Core file links it in Data and claims its module in `file_workspace` (`workspaces.rs:68`: `        .module("File")`). The dependency is stringly and unchecked: renaming the vertical's DocType leaves a broken link, and the test hard-codes the expected names (`workspaces.rs:109`) instead of validating against the owner. This contradicts "the owner declares its metadata" and quietly gives Core knowledge of a vertical.
  Fix: let `ferris-files` declare its own `File` workspace (it already has a `Module` impl), and let the host catalog merge it; or put the shared DocType name in the wire contract both crates read, and make the catalog reject a link with no registered owner.

- **F8 [P2] `ThemeSpec` and the whole UI registry are duplicated as "structurally identical" twins and hand-converted** — `FerrisCore/ferris-api/src/themes.rs:76`
  Quote: `fn into_contract(theme: ferris_core::themes::ThemeSpec) -> ThemeSpec {`
  Why: `ferris-core::themes::ThemeSpec` and `ferris_schema::contract::theme::ThemeSpec` are two definitions of one wire concept; `themes.rs:76-83` copies four fields by hand. The same pattern is larger in `ui.rs`: `registry::AppUi`/`StyleSpec`/`DashboardStyle`/`GridSize` vs the contract types are copied field-by-field at `ui.rs:162,175,188-287`, including 20+ widget fields. A field added on either side silently drops out of the wire unless both are edited; the round-trip tests (`themes.rs:142`, `ui.rs:404`) catch it only at runtime and only for fields the fixture sets. The wasm boundary justifies a mirror, but not an unguarded hand copy.
  Fix: generate the contract from the registry spec (or assert field parity in a compile-time/macro test), and keep exactly one named conversion per concept.

- **F9 [P2] A GET handler performs a data migration on every request** — `FerrisCore/ferris-api/src/ui.rs:52`
  Quote: `    let widgets = if crate::widgets::sync(&state.pool).await {`
  Why: `GET /api/ui-extensions` calls `widgets::sync`, which reads the hash table and creates/updates `Widget` rows through `DocumentEngine` (`ferris-api/src/widgets/mod.rs:117-170`). A read endpoint therefore writes on its hot path, can race with a concurrent GET on the same new widget, and ties a schema/data migration to a browser refresh. The module doc treats it as a feature ("the widget migration runs first"), which is the defect: migrations belong to boot or an explicit admin command.
  Fix: run `widgets::sync` from the server boot sequence (next to `seed_singletons`) and have the handler only read; on a boot failure, publish the registry seed and log.

### P3

- **F10 [P3] Dead public helpers and re-exports** — `password_policy.rs:24`, `themes.rs:20,48,60`, `ui.rs:76`, `workspaces.rs:27,50,66`
  Why: `grep -rn` across `FerrisCore` and `FerrisFramework` for `policy_scores`, `localize_themes`, `localize_feed`, `all_themes`, `data_workspace`, `desk_workspace`, `file_workspace` and `ferris_api::ThemeSpec/register_theme` returns no caller outside this crate. `all_themes` is only reached by its own `themes` handler; the other helpers are reached only by tests or by a sibling in the same file. The handlers are mounted; the re-export block is not. A `pub` helper with no consumer is a reach-in invitation and hides the deliberate surface.
  Fix: make the helpers `pub(crate)` and drop the theme re-exports the API does not consume (or document them as the intended public seam).

- **F11 [P3] A serialization failure yields an empty feed revision instead of an error** — `FerrisCore/ferris-api/src/ui.rs:66`
  Quote: `    feed.revision = contract::revision_of(&serde_json::to_vec(&feed.apps).unwrap_or_default());`
  Why: `compose` does the same at `ui.rs:133`. If serialization ever fails, the revision becomes the hash of empty bytes, which can equal a previous empty revision; the Desk then skips refetching a payload that changed. It is not a panic, but it is silent degradation on the only freshness signal.
  Fix: log the error and use a sentinel revision that always forces refetch, or return a typed 500; do not map a failure to a valid-looking value.

- **F12 [P3] Boot seeding hard-codes three language display names** — `FerrisCore/ferris-api/src/seed.rs:132`
  Quote: `        "en" => "English".to_string(),`
  Why: `seed_reference_data` writes `Language.language_name` from a private match (`seed.rs:130-136`); a fourth advertised locale is stored as its own tag (`fr` → `fr`), and the display name is a second, untranslated source for a value the i18n layer should own. The seeder is also the only caller of `create_system` for `Language`.
  Fix: seed only the code and let the locale catalogue supply the label; if a label must be stored, read it from `ferris_core::i18n`.

- **F13 [P3] Two public types named `SiteSettings` with disjoint fields** — `FerrisCore/ferris-api/src/site.rs:19`
  Quote: `use ferris_schema::contract::SiteSettings;`
  Why: the Core contract type carries Desk chrome (`title_prefix`, `home_page`, `announcement`, `help_link`, `logo`, `language`, `ferris-schema/src/contract/site.rs:17-36`); `ferris-website::website::settings::SiteSettings` carries public-site HTML (`head_html`, `footer_html`, `robots_txt`, …, `ferris-website/src/website/settings.rs:36-49`). Both are called `SiteSettings` and both read the `Website Settings` Single; a reader cannot tell which one a function returns without reading the import.
  Fix: rename one (`DeskSiteSettings`/`ChromeSettings` vs `WebsiteSettings`) or give the API projection its own name.

- **F14 [P3] Contract contradiction about inline tests; this slice follows the permissive half** — `FerrisCore/ferris-api/src/permission_admin.rs:319`
  Quote: `mod tests {`
  Why: nine of the thirteen files keep their suite inline (`password_policy.rs:40`, `permission_admin.rs:319`, `recovery.rs:253`, `seed.rs:140`, `shutdown.rs:160`, `site.rs:68`, `themes.rs:86`, `ui.rs:290`, `workspaces.rs:88`; `test_support.rs` is test support itself). `FerrisCore/AGENTS.md` §2 says "A `#[cfg(test)]` suite moves to `foo/tests.rs`; a file holds code or tests, not both", while §Tests says "Unit tests inline in `#[cfg(test)] mod tests` (or a `tests.rs` fragment)". This is a contract inconsistency, not a code defect; the slice follows §Tests.
  Fix: choose one rule in `AGENTS.md`; if it is `tests.rs`, the leaves become `Name/mod.rs` + `Name/tests.rs`, which is the only case where the layout rule and the test rule interact.

- **F15 [P3] "Legacy" naming and two access paths for the list types** — `FerrisCore/ferris-api/src/types.rs:14`
  Why: the doc calls `GET /api/resource/{doctype}` "Legacy", which reads as compatibility code in a greenfield `0.x` tree; it is simply the second public list path, with its own envelope `ListResponse` (`types.rs:68`) next to the contract's `ApiResponse` (`ferris-schema/src/contract/list.rs:62`). The two are not interchangeable (`limit`/`offset` vs `page`/`cursor`), so the shared name "list response" hides a real difference.
  Fix: rename to `ResourceListParams`/`ResourceListResponse` (or fold onto the contract envelope) and delete the word "legacy".

## 5. Duplication and overlapping ownership

- **`Custom DocPerm` has two writers**: `permission_admin.rs:271-279` (`UPDATE ... custom_permissions`) and `store/crud.rs:306-338` (`DocStore::update` → `DocumentEngine`). Only the second produces versions, notifications and hooks.
- **The notifier has two possible owners**: the static in `notify.rs:49` and the instance state `ApiState` (`router/state.rs:13-41`, which has no notifier field). Today the process owns it; the crate cannot.
- **Theme spec has two definitions**: `ferris_core::themes::ThemeSpec` and `ferris_schema::contract::theme::ThemeSpec`, bridged at `themes.rs:76`.
- **The UI feed has two definitions of every shape**: `ferris_core::ui_extensions` specs vs `ferris_schema::contract` (`ui.rs:162,175,188`), including `StyleSpec` twice.
- **`File` metadata has two owners**: `workspaces.rs:32,68` (Core) and `ferris-files/src/doctypes.rs` (Framework), with no shared constant.
- **`SiteSettings` is two types**: `site.rs:19` (contract, Desk chrome) vs `ferris-website/src/website/settings.rs:36` (CMS HTML).
- **The list envelope is two types**: `types.rs:68` (`ListResponse`) vs `ferris-schema/src/contract/list.rs:62` (`ApiResponse`).
- **Language labels are two sources**: `seed.rs:130-136` vs the i18n catalogues in `ferris-core::i18n`.
- **Shutdown is one global for the API stream and seven framework files**: `shutdown.rs:76` is read by `ferris-api/src/notifications.rs:97` and the six framework router/background files listed in F4 plus `ferris-server/src/shutdown.rs:79`, so one owner cannot vary per process/instance.

## 6. Proposed target structure

Keep the thirteen leaves (no mixed layout here); the changes are ownership and
wiring, not fragmentation. No `Name/mod.rs` move is needed unless F14 chooses
the `tests.rs` rule.

```
src/
  module.rs             unchanged: the one composition seam
  notify.rs             trait + Noop only; delete static NOTIFIER and free fns
                        (callers receive &dyn Notifier from ApiState)
  password_policy.rs    handler only; policy_scores -> pub(crate)
  permission_admin.rs   admin gate + matrix; all writes via DocStore partial
                        update; no ensure_column, no raw UPDATE
  recovery.rs           handlers + a published recovery_router(SessionHandlers)
  seed.rs               keep only if the host stays the sole caller; otherwise
                        move to ferris-server/src/bootstrap/
  shutdown.rs           delete the global; keep stop_on_shutdown(stream, rx)
                        and move the signal into ferris-core::ports (or server)
  site.rs               keep; rename the contract projection to avoid the
                        SiteSettings collision
  test_support.rs       unchanged (cfg(test), pub(crate))
  themes.rs             keep the seam; one generated/asserted conversion
  types.rs              rename the resource-list envelope; re-export uniformly
  ui.rs                 rename to ui_extensions.rs; sync moves to boot
  workspaces.rs         drop file_workspace; ferris-files declares File
```

Visibility changes: `policy_scores`, `localize_themes`, `localize_feed`,
`all_themes` and the theme re-exports become `pub(crate)` or disappear until a
consumer exists. `ApiState` gains a `notifier` field (or `ServiceHandles` gains
it) and loses nothing else.

## 7. Risks and open questions

- `openapi.rs` and `preferences.rs` are in `core-api-root-2` per the manifest,
  not here; the brief's naming of them was not followed. They were not read in
  full, so no finding about their internals is made.
- Whether one process can host more than one site/`ApiState` is a product
  decision not stated in the contracts. If it cannot, F1 is still a test and
  hot-reload blocker, but its "second tenant" impact is smaller. F4 is
  independent of that decision.
- F3's fix depends on whether the document engine can store a non-child
  `parent` column. Only the comment in `permission_admin.rs:169-176` was read;
  `ferris-document` was not audited here. The safe conclusion is that raw DDL
  does not belong in the handler either way.
- F2's claim that no `tab_version` row is written follows from the bypass of
  `DocumentEngine::update`; the engine's exact versioning behaviour was not
  re-read in this front.
- The "no caller" claims in F10 are greps over `FerrisCore` and
  `FerrisFramework` only; an out-of-tree consumer would invalidate them.
- No build, test or clippy was run (read-only audit). No compile-level claim is
  made.

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/notify.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/password_policy.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/permission_admin.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/recovery.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/seed.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/shutdown.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/site.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/test_support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/themes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/types.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/ui.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/workspaces.rs
