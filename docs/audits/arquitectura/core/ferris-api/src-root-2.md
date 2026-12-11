# ferris-api/src (root-2 slice) — architecture audit

## 1. Scope

This slice is 20 files / 8,092 LOC of `FerrisCore/ferris-api/src/`, the
"surfaces and side tables" half of the API crate: document activity
(`activity.rs`), the aggregate endpoint (`aggregate.rs`), core-DocType re-export
(`core_doctypes.rs`), the `Custom DocPerm` re-export (`custom_docperm.rs`),
document-dashboard layout (`dashboard_layout_doc.rs`), the `Dashboard` document
feed (`dashboards.rs`), metadata projection/connections/permissions
(`doc_meta.rs`), likes and comments (`engagement.rs`), invitations
(`invitation.rs`), the client log sink (`log.rs`), MFA self-service (`mfa.rs`),
the notification bus/SSE (`notifications.rs`), the OpenAPI document
(`openapi.rs`), Desk preferences (`preferences.rs`), the `Report.filters`
validator (`report_filters.rs`), JSON-RPC dispatch (`rpc.rs`), the service
principal (`service.rs`), the whole session/auth entry surface including its
support module (`session.rs`, `session/support.rs`), and the workspace page
endpoints plus their store (`workspace_pages.rs`, `workspace_store.rs`).

Wiring: `ferris-api/src/lib.rs` declares 54 public modules
(`lib.rs:3-57`, plus `pub(crate) mod service` at `lib.rs:45`) and 33 `pub use`
blocks re-exporting roughly 125 names (`lib.rs:59-113,121`). The generic handlers are mounted by this crate's
own router (`router/routes.rs:175,241,268-277,291-292,302-315,368,396-398`);
the auth entry points are mounted by the composition root
(`FerrisFramework/ferris-server/src/router/build.rs:487-531,568-572`) because
they must sit outside `require_auth`; the seeds are called from
`ferris-server/src/server/run.rs:264,283,594`.

**Is this crate its own world with a small published surface? No.** It is a
multi-vertical aggregation: one crate owns the generic REST store *and* login,
MFA, invitations, password recovery, preferences, the notification SSE bus,
JSON-RPC/batch, GraphQL, the OpenAPI document, dashboard layout and workspace
persistence. The published surface is not small (54 modules, ~125 re-exported
names), and part of it is narrower than the modules it re-exports. No finding meets the
P0 bar as written (nothing here forces a change across three crates, and the
one duplicated core concept — the auth session surface — is duplicated inside
this crate and its composition root, not across crates); the crate-level
problem is rated P1.

## 2. Published API surface

| Item | Declared at | Consumed by |
|---|---|---|
| `activity::{activity, feed}` | `activity.rs:92`, `activity.rs:76`; re-export `lib.rs:59` | route `router/routes.rs:315`; `ferris-server/src/router/base_methods/data.rs:16,157` (`activity::feed`) |
| `activity_feed` alias | `lib.rs:59` | **no caller** (`grep -rn "activity_feed" FerrisCore FerrisFramework` matches only `lib.rs:59` and the test function name at `activity.rs:131`) |
| `aggregate::{aggregate, AggregateRequest, AggregateResponse, AggregateColumn, MAX_AGGREGATE_SCAN}` | `aggregate.rs:325,113,154,143,44` (not re-exported) | `router/routes.rs:175` |
| `core_doctypes::{register_core_doctypes, …}` | `core_doctypes.rs:12-18`; re-export `lib.rs:67` | internal `panel/{layout,events,settings,notifications}.rs`, `authz/tests/*`; external `ferris-server/src/router/base_methods/tests.rs:56` |
| `custom_docperm::{all, effective_permissions, for_doctype, rule_from_row}` | `custom_docperm.rs:7-9`, `pub(crate)` | `authz/install.rs:235`, `permission_admin.rs:23` |
| `dashboard_layout_doc::{get_document_layout, put_document_layout}` | `dashboard_layout_doc.rs:131,186` | `router/routes.rs:291-292` |
| `dashboards::{DASHBOARD, DASHBOARD_WIDGET, OWNER, db_app, list, dashboard_widgets}` | `dashboards.rs:55,57,68,85,103,178` | `ui.rs:57` (`db_app`), `dashboard_layout/seed.rs:65,79` (`OWNER`, `dashboard_widgets`), `FerrisFramework/ferris-website/src/website/portal.rs:109` (`DASHBOARD`) |
| `doc_meta::{effective_dyn_meta, effective_dyn_meta_localized, localize_dyn_meta, connections, permission_inventory, user_permissions, CustomPermissionStatus, UserPermissionEntry}` + `pub use` of `doc_actions/doc_links/permission_types` | `doc_meta.rs:36,56,76,122,223,270,217,243,45` | `router/doctype.rs:88,108,125,139`, `action/facts.rs:145`, `permission_admin.rs:50,106` |
| `engagement::{engagement, toggle_like, add_comment, list_comments, read_page}` | `engagement.rs:132,167,202,240,290` | routes `router/routes.rs:302-311` |
| `invitation::{create_invitation, list_invitations, delete_invitation, accept_invitation}` | `invitation.rs:151,184,199,218` | `ferris-server/src/router/build.rs:510,568-572` |
| `log::{client_report, ClientLogRequest, CLIENT_LOG_TARGET}` | `log.rs:93,47,34` | `router/routes.rs:368` |
| `mfa::{enable, activate, disable}` | `mfa.rs:127,188,236` | `router/routes.rs:396-398` |
| `module::{Module, ModuleRegistry, ModuleState, ModuleOrder, OpenApiFragment, ServiceContext, ServiceRoles}` | `module.rs:140,209,43,118,130,101,86`; re-export `lib.rs:81-83` | verticals: `ferris-integrations/src/module.rs:13`, `ferris-report/src/http.rs:1001`, `ferris-script/src/module.rs:9`, `ferris-realtime/src/module.rs:9`, `ferris-scheduler/src/module.rs:8`; `ferris-server` builds the registry |
| `notifications::{publish, install, notifications_stream, NotificationEvent}` | `notifications.rs:49,63,79,36` | `panel/notifications.rs:80` (`publish`), `ferris-server/src/router/build.rs:312` (`install`), `router/routes.rs:241` (stream) |
| `openapi::{openapi_spec, merge_fragments}` | `openapi.rs:16,36`; only `openapi_spec` re-exported, `lib.rs:85` | `router/methods.rs:130,135` (crate-internal; no consumer outside the crate names either symbol) |
| `preferences::{get_desk_preferences, put_desk_preferences}` | `preferences.rs:40,55` | `ferris-server/src/router/build.rs:531` |
| `report_filters::{install, REPORT, HOOK_TAG}` | `report_filters.rs:31,22,25` | `ferris-server/src/server/run.rs:514`, `ferris-cli/src/commands/plugin_world.rs:214` |
| `rpc::{JsonRpcRequest, JsonRpcError, JsonRpcResponse, dispatch, dispatch_batch, MAX_BATCH_SIZE, safe_error_message, batch_too_large}` | `rpc.rs:23,32,67,90,97,128,152,164`; re-export `lib.rs:96` | `router/methods.rs:12,114-126` (crate-internal; no consumer outside the crate names `ferris_api::JsonRpc*` or `ferris_api::dispatch`) |
| `seed::{seed_singletons, seed_reference_data, SeedReport, ReferenceSeedReport}` | `seed.rs:40,73,22,60` | `ferris-server/src/server/run.rs:264,283` |
| `service::{service_user, service_context}` | `service.rs:34,45`, `pub(crate)` (`lib.rs:45`) | `panel/context.rs:25`, `widgets/mod.rs:140,298,324,356,383`, `dashboards.rs:180,200` |
| `session::{SessionHandlers, login, verify_mfa, logout, logout_all, set_language, session}` | `session.rs:117,351,541,692,718,758,787`; re-export `lib.rs:98-100` | `ferris-server/src/router/build.rs:487,490,523`; `ferris-server/src/server/run.rs:206,210,310,495,534`; also `auth_sessions.rs:41`, `recovery.rs:50`, `oauth/routes.rs:87` |
| `workspace_pages::{list, get, put, delete, reset}` | `workspace_pages.rs:38,68,96,143,175` | `router/routes.rs:268-277` |
| `workspace_store::{StoredWorkspace, WorkspaceFlags, WorkspaceSeedReport, load_page, load_pages_for, load_workspaces, load_workspaces_for, reset_workspace, seed_workspaces, visible_to}` | `workspace_store.rs:488,532,548,642,661,1134,152`; re-export `lib.rs:110-113` | `ferris-server/src/router/base_methods/workspace.rs:6,21,44`, `.../base_methods/tests.rs:196`; crate-internal `store/crud.rs:262-403`, `desk/layout.rs:70-75` |

Errors: the slice adds no error taxonomy of its own. It answers through
`ferris_core::Error`/`crate::router::error_response`; the only local error types
are `JsonRpcError` (`rpc.rs:90`) and `StartSessionError`
(`session/support.rs:26`), both private to their flow. This is correct and must
not be disturbed.

## 3. Internal structure map

```
ferris-api/src/
  activity.rs              193  leaf; read gate + feed_page/feed + handler + tests
  aggregate.rs            1049  leaf; legacy + grouped aggregation, validation, render, tests
  core_doctypes.rs          18  compat alias -> crate::doctypes
  custom_docperm.rs          9  pub(crate) re-export -> ferris_schema::custom_docperm
  dashboard_layout_doc.rs  468  leaf; document-bound dashboard GET/PUT + gate + tests
  dashboards.rs            228  MIXED: + dashboards/{convert.rs,tests.rs}
  doc_meta.rs              492  leaf; DynMeta localization, connections, permissions + tests
  engagement.rs            526  leaf; likes/comments with per-document read gate + tests
  invitation.rs            273  leaf; issue/list/revoke/accept + mailer + tests
  log.rs                   233  leaf; bounded client log sink + tests
  mfa.rs                   553  leaf; enable/activate/disable, re-auth, tests
  notifications.rs          99  leaf; OnceLock bus + SSE stream, no tests
  openapi.rs               485  leaf; hand-written paths/schemas + one test
  preferences.rs            88  leaf; GET/PUT Desk preferences
  report_filters.rs         51  MIXED: + report_filters/tests.rs
  rpc.rs                   269  leaf; envelope, sanitiser, dispatch, batch, tests
  service.rs                57  leaf, pub(crate); the System Manager principal
  session.rs               856  MIXED: + session/support.rs; login/MFA/logout/language/probe + tests
  workspace_pages.rs       339  leaf; HTTP handlers + body normalisation + visibility helper
  workspace_store.rs      1806  leaf; seed/stamps/upsert, projection, write hook, delete/reset + tests
```

Mixed `Name.rs` + `Name/` (forbidden by README §2): `dashboards`,
`report_filters`, `session`. `dashboards/tests.rs` and
`report_filters/tests.rs` are test-only children; `session/support.rs` is a real
fragment (413 lines) re-imported into the parent (`session.rs:102-113`).

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | fragmentation / contract-drift | `lib.rs:1`, `lib.rs:3-57` | One crate owns the generic REST store plus auth session, MFA, invitations, recovery, preferences, notification SSE, JSON-RPC/batch, GraphQL, OpenAPI, dashboard layout and workspace persistence; 54 public modules. | README §1.1/§1.3: a crate publishes a small deliberate API and has one reason to exist. | Split the auth-facing surface into its own HTTP crate (see §6); keep the document/REST/metadata world here. |
| F2 | P1 | fragmentation | `workspace_store.rs:1030` (1,806 lines) | Seed stamps + upsert fingerprinting, page projection, write hook, delete guard, reset and 641 lines of tests in one file. | README §1.4: 600+ lines with several unrelated concerns must be split. | `workspace_store/{mod,seed,load,projection,prepare_write,write,tests}.rs`. |
| F3 | P1 | duplication / overlapping ownership | `service.rs:20-23` vs `store/singles.rs:69-71` and `app_metadata/apply.rs:109-121` | `service.rs` claims to be the only place the `System Manager` principal is minted; two other modules mint their own (`system@ferris.local`, `app-metadata@<app>`). | README §1.3: two owners for one concept; the single-principal invariant is documented but false. | Route both through `service::{service_user, service_context}` with their own purpose id. |
| F4 | P1 | duplication / coupling | `desk/layout.rs:70-77` vs `workspace_store.rs:642-649` | The workspace visibility predicate (`visible_to` + `!hidden`) is written twice; `load_pages_for` already exists for exactly this. | Two owners for the feed's filtering rule; a change to visibility must be made twice or the desk and `/api/workspaces` disagree. | Have the desk call `load_pages_for` and expose the "table is empty vs filtered empty" distinction from the store instead of reloading and re-filtering. |
| F5 | P2 | fragmentation | `session.rs:351` (856) + `session/support.rs:62` (413) | Session construction, login, MFA verify, logout, logout-all, language and the session probe live in one module pair. | 600+ line file; cohesive today but the next auth flow lands here. | `session/{mod,login,mfa_verify,logout,language,support}.rs` under a proper `mod.rs`. |
| F6 | P2 | fragmentation | `aggregate.rs:343` (1,049) | Legacy single aggregate, grouped aggregate, validation helpers, render helpers and tests in one file. | 600+ line file. | `aggregate/{mod,request,run,grouped,validate,tests}.rs`. |
| F7 | P2 | fragmentation | `dashboards.rs:50`, `report_filters.rs:51`, `session.rs:102` | Three modules use the forbidden `Name.rs` + `Name/` layout. | README §2 forbids both in one parent. | Move each to `Name/mod.rs` (keep the fragment) or inline the fragment. |
| F8 | P2 | dead-code / contract-drift | `core_doctypes.rs:1-18` | Compatibility alias over `crate::doctypes`, explicitly kept for old callers. | AGENTS.md §5 forbids compat aliases in a greenfield 0.x tree. | Delete it; update `panel/*`, `authz/tests/*` and `ferris-server/.../base_methods/tests.rs:56`. |
| F9 | P2 | dead-code | `custom_docperm.rs:1-9` | `pub mod` whose only items are a `pub(crate) use`; the module is publicly reachable but publishes nothing. | Dead public surface + a second name for `ferris_schema::custom_docperm`. | Delete the module and import `ferris_schema::custom_docperm` in `authz/install.rs` and `permission_admin.rs`. |
| F10 | P2 | duplication / docs-drift | `openapi.rs:62-267` vs `router/routes.rs` (87 `.route(` calls) | The spec is a hand-written list of a dozen path shapes; it omits `/api/modules`, `/api/notifications*`, `/api/desk-layout`, `/api/doctype/*`, `/api/data/*`, `/api/actions`, `/api/single`, `/api/themes`, `/api/ui-extensions` and every auth route. | Two sources of truth for the route table; `/api/openapi.json` claims to describe the API and does not. | Generate the paths from a route table owned by the composition root, or state explicitly that the document is the "core" subset and test the mounted set against it. |
| F11 | P2 | docs-drift | `workspace_store.rs:21` vs `workspace_store.rs:684` | The module doc says "`content` is the source" while `spec_of` says "The columns are authoritative". | The one file that owns the workspace shape gives two contradictory ownership rules. | Keep the column-authoritative rule (it matches `prepare_write`) and fix the module header. |
| F12 | P2 | duplication | `workspace_store.rs:689-709` vs `workspace_store.rs:1065-1081` | `spec_of` and `prepare_write` repeat the same "build spec from columns, then copy folder / open_in_new_tab / reorder from stored `content`" block. | Same projection implemented twice in the owner file; the two can drift. | Extract one `spec_with_stored(columns_doc)` used by both. |
| F13 | P2 | layering | `workspace_store.rs:45,378-401` | A framework side table (`tabWorkspaceSeed`) is created and queried with raw SQL (`ensure_table`, then `SELECT name, hash FROM {quoted}` at `:390`) from the HTTP API crate. | Bookkeeping bypasses the engine/DocType contract the rest of the crate enforces. | Keep the table but move it behind a store abstraction (or a declared framework DocType) so SQL stays in the storage layer. |
| F14 | P2 | coupling / test-gap | `notifications.rs:43-46`, `notifications.rs:12-16` | The bus is a process-wide `OnceLock`, documented as single-process-only, and the per-user SSE filter (`notifications.rs:87-94`) has no test in the file. | Crate is not an injected world; the only security property of the stream is untested and cannot be reset between tests. | Put the sender in `ApiState` (or a `NotificationBus` handle); add a test that a second user's event is filtered out. |
| F15 | P2 | coupling | `invitation.rs:152-153`, `preferences.rs:41` | One crate has two request states: `Arc<ApiState>` and `SessionHandlers`, and `create_invitation` needs both. | The auth surface cannot reach `i18n`, `methods` or the pool through one state; every new handler must know which state to ask for. | Once the auth crate exists (§6), give it one `AuthApiState` that owns its stores. |
| F16 | P2 | coupling | `workspace_pages.rs:229-276` | The read-shape → write-shape translation (`blocks`, `kind`, `hidden`, `roles`) lives in the HTTP handler while the inverse lives in `workspace_store` (`blocks_of`, `prepare_write`). | The page wire shape has two owners; a round-trip change touches both. | Move `normalize_page_body` into `workspace_store` next to `prepare_write`. |
| F17 | P3 | dead-code | `lib.rs:59`, `lib.rs:85`, `lib.rs:96` | `activity_feed`, `openapi_spec`, `dispatch`, `dispatch_batch` and the `JsonRpc*` types are published but nothing outside `ferris-api` names `ferris_api::activity_feed`, `ferris_api::openapi_spec`, `ferris_api::dispatch*` or `ferris_api::JsonRpc*`; the one activity consumer calls `ferris_api::activity::feed`. | Re-export list advertises a surface that is not used, which hides the real one. | Drop the unused aliases, or make the re-export list the actual contract and shrink the `pub mod`s. |
| F18 | P3 | naming | `dashboard_layout_doc.rs:1` vs `dashboard_layout/mod.rs:1`, `dashboards.rs:1` | Three names for three different things: per-`(owner,id)` layout, document-bound layout, `Dashboard` document feed. | Easy to import the wrong one; the file name does not say "document-bound". | Rename to `dashboard_layout/document.rs` or `document_dashboard.rs`. |
| F19 | P3 | naming | `notify.rs:1` vs `notifications.rs:1` | `notify.rs` is the outbound document-event port; `notifications.rs` is the inbound user-notification SSE bus. | Two "notify" modules with unrelated meanings. | Rename to `document_events.rs` (or `notifications/user.rs` + `notifications/document.rs`). |
| F20 | P3 | docs-drift | `openapi.rs:13-15` | The doc sentence ends on a line of its own: "…the readability limit" / "." | Stale formatting from a refactor. | Join the sentence. |
| F21 | P3 | docs-drift / contract-drift | `session/support.rs:384` | Comment justifies a branch with "(kept for compatibility with the old session store)". | AGENTS.md §5: no compatibility shims or "keep the old behaviour" rationales. | Restate the rule in terms of the current contract, or delete the branch. |

### P0

None. Explained in §1: the failures here are aggregation and duplication inside
one crate plus its composition root, not a layering break that forces a
three-crate change.

### P1 detail (verbatim)

- **F1 [P1] one crate, a dozen surfaces, 54 public modules** — `lib.rs:1`
  Quote: `//! Ferris API - generic REST layer over the JSON document store.`
  Also `lib.rs:46`
  Quote: `pub mod session;`
  Why: the crate describes itself as the REST layer but publishes `session`,
  `mfa`, `invitation`, `oauth`, `recovery`, `preferences`, `notifications`,
  `rpc`, `openapi`, `graphql`, `dashboard_layout*` and `workspace_store` at the
  same level (`lib.rs:3-57`). A consumer cannot tell the seam from the
  implementation, and `ferris-api` cannot be understood without reading all of
  it. Fix: §6.

- **F2 [P1] `workspace_store.rs` is a 1,806-line god file** — `workspace_store.rs:1030`
  Quote: `pub async fn prepare_write(pool: &Db, name: &str, data: &mut Value) -> Result<()> {`
  Why: the same file already owns the seed-stamp table (`:45`), the upsert
  fingerprint (`:211-247`), the projection (`:674-1011`), the write hook
  (`:1030`), the delete guard (`:1101`) and the reset (`:1134`), plus tests from
  `:1165`. README §1.4: split. Fix: see §6.

- **F3 [P1] the service principal has three minters, not one** — `service.rs:20`
  Quote: `//! This is the one place that principal is minted. Each subsystem passes its own`
  (the claim closes at `service.rs:23`: "lives here and nowhere else"). Contradicted
  by `store/singles.rs:71`
  Quote: `system.roles = vec!["System Manager".to_string()];`
  and `app_metadata/apply.rs:120`
  Quote: `user.roles = vec![SYSTEM_MANAGER_ROLE.to_string()];`
  Why: three ids (`system@ferris.local` in `singles.rs`, `app-metadata@<app>` in
  `app_metadata`, and each subsystem's own purpose id in `service.rs`) decide the
  same policy independently. A change to the principal's role set must be made in
  three places. Fix: `service_user(id, label)` for all three; `seed.rs`/`singles.rs`
  pass `system@ferris.local`, `app_metadata` passes its purpose id.

- **F4 [P1] two implementations of workspace visibility** — `desk/layout.rs:75`
  Quote: `crate::workspace_store::visible_to(&page.flags, viewer) && !page.flags.hidden`
  while `workspace_store.rs:648` already provides it
  Quote: `pages.retain(|page| visible_to(&page.flags, viewer) && (include_hidden || !page.flags.hidden));`
  Why: the desk re-loads `load_pages` and re-applies the filter because
  `load_pages_for` cannot distinguish "no rows" from "no visible rows", which is
  the fallback condition it needs (`desk/layout.rs:66-72`). The store should own
  that distinction (`load_pages_for_with_state`), not the caller. Fix: one
  predicate, one entry point.

## 5. Duplication and overlapping ownership

- **Workspace spec projection**: `workspace_store.rs:689-709` (`spec_of`) and
  `workspace_store.rs:1065-1081` (`prepare_write`) both build a spec from the
  columns and then graft `folder`, `open_in_new_tab` and item order from the
  stored `content`.
- **Workspace visibility**: `workspace_store.rs:642-649` (`load_pages_for`) and
  `desk/layout.rs:70-77` (`load_layout_for`).
- **System Manager principal**: `service.rs:34-37`, `store/singles.rs:69-71`
  and `:121-124`, `app_metadata/apply.rs:109-121`.
- **Core DocType registration**: `core_doctypes.rs:12-13` aliases
  `crate::doctypes::{register_doctypes, register_core_doctypes}`; `doctypes/`
  is the real owner.
- **Custom DocPerm**: `custom_docperm.rs:7-9` re-exports
  `ferris_schema::custom_docperm`; the schema crate is the owner.
- **Route table**: `router/routes.rs` mounts 87 routes;
  `openapi.rs:62-267` re-lists a hand-picked dozen. `Module::openapi()`
  (`module.rs:188`) contributes only vertical fragments that the core list
  cannot know about.
- **Page wire shape**: `workspace_pages.rs:229-276` translates read shape to
  write shape; `workspace_store.rs:836-884` (`blocks_of`) and `:1030-1088`
  (`prepare_write`) own the other direction.

## 6. Proposed target structure

Crate-level: split the auth-facing surface out so each crate has one reason to
exist.

```
ferris-api/                     (document + metadata + REST world)
  activity.rs
  aggregate/{mod,request,run,grouped,validate,tests}.rs
  core_doctypes            DELETE (call doctypes)
  custom_docperm           DELETE (call ferris_schema::custom_docperm)
  dashboard_layout/
    mod.rs access.rs handlers.rs layout.rs seed.rs stored.rs tests.rs
    document.rs            (moved from dashboard_layout_doc.rs)
  dashboards/{mod,convert,tests}.rs
  doc_meta.rs
  engagement.rs
  log.rs
  notifications.rs         (bus injected through ApiState; no OnceLock)
  openapi/{mod,paths,schemas,merge}.rs
  report_filters/{mod,tests}.rs
  rpc.rs
  seed.rs
  service.rs               (the only principal minter)
  workspace_pages.rs       (normalisation moved into workspace_store)
  workspace_store/
    mod.rs seed.rs load.rs projection.rs prepare_write.rs write.rs tests.rs
```

New crate (proposal, name `ferris-auth-http` or a `ferris-auth` `http` feature):
`session/` (login, MFA verify, logout, logout-all, language, probe, support),
`mfa.rs`, `invitation.rs`, `recovery.rs`, `auth_sessions.rs`, `preferences.rs`,
`api_keys.rs`, and the auth routes currently mounted by
`ferris-server/src/router/build.rs:484-576`. It depends on `ferris-auth` and on
the `ferris-api` seams it needs (`ApiState` or its own state) and is initialized
by the composition root like any vertical.

Other moves: `openapi` generation belongs to the composition root (it owns the
full route table) or becomes an explicit, tested subset; `notification bus`
moves into `ApiState`.

Visibility: keep `service` `pub(crate)`; shrink the `pub mod` list to the
modules other crates actually name (the table in §2 is the evidence); drop the
unused aliases.

## 7. Risks and open questions

- Moving auth out of `ferris-api` is the largest change in this slice. The auth
  routes are already mounted outside this crate's router
  (`ferris-server/src/router/build.rs:484-576`), so the move mostly relocates
  modules and one state object; but `SessionHandlers` is referenced from
  `recovery.rs`, `auth_sessions.rs`, `invitation.rs` and `preferences.rs`, so
  the four must move together.
- `workspace_store::prepare_write` is called from the generic write path
  (`store/crud.rs:262-271,313-314`) and `ensure_deletable` from
  `store/crud.rs:399-403`; the split must keep those call sites and the
  `content`-from-columns contract intact.
- Splitting `dashboards` under `dashboards/mod.rs` must keep `convert.rs`
  private: only `db_app`, `list`, `dashboard_widgets`, `OWNER`, `DASHBOARD` and
  `DASHBOARD_WIDGET` are consumed (§2).
- The notification bus: `ferris_core::notifications::set_publisher`
  (`notifications.rs:64`) is the bridge used by `ferris-wasm`; injecting the
  bus must keep that hook or move it.
- Not verified: whether the Desk (`ferris-desk-web`) consumes any of the
  session/MFA payload shapes directly (out of scope for this front); whether
  moving OpenAPI generation to `ferris-server` would break external tooling
  that expects `/api/openapi.json` from the API router (it is mounted at
  `router/routes.rs:217`).
- Not verified by compilation or tests (read-only audit; none run).

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/activity.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/aggregate.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/core_doctypes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/custom_docperm.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout_doc.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboards.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doc_meta.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/engagement.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/invitation.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/log.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/mfa.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/notifications.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/openapi.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/preferences.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/report_filters.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/rpc.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/service.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/session.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/workspace_pages.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/workspace_store.rs
