# ferris-api/desk-ui-2 — architecture audit

## 1. Scope

Slice `core-api-desk-2` of `FerrisCore/ferris-api`: 24 files, 4,704 LOC. It
covers the Desk-facing server surface that sits beside `desk-ui-1`:

- `action/facts.rs` (153) and `action/params.rs` (145): the server-side
  `requires`/`visible_if` facts and the `Widget Param` argument validator.
- `dashboard_layout/{access,handlers,layout,stored}.rs` (33/241/140/117): the
  `GET|PUT|DELETE /api/dashboard-layout/{owner}/{dashboard}` surface.
- `dashboards/{convert,tests}.rs` (198/399): `Dashboard` document → feed
  conversion and its tests.
- `desk/{mod,modules,tests}.rs` (20/214/535): `/api/modules` rendering.
- `graphql/{wire,tests}.rs` (48/128): the `POST /api/graphql` envelope.
- `oauth/{mod,tests}.rs` (60/666): the OAuth2 login HTTP surface.
- `panel/{mod,notifications}.rs` (32/310): the per-user notification feed and
  mark-read endpoints.
- `report_filters/tests.rs` (147): the save-time `Report.filters` hook tests.
- `tags/{mod,service}.rs` (154/260): `Tag`/`Tag Link` and the tag-sync hook.
- `widgets/{mod,tests}.rs` (397/140): the `Widget` DocType migration, feed and
  asset serving.
- `tests/architecture.rs` (30) and `tests/widgets.rs` (137): the vertical-
  dependency guard and the widget-sync integration test.

Wiring: `src/lib.rs:3,14,17,20,26,34,36,41,50,54` declares `action`,
`dashboard_layout`, `dashboards`, `desk`, `graphql`, `oauth`, `panel`,
`report_filters`, `tags` and `widgets`. Crate-root re-exports exist for
`desk` (`:74`), `graphql` (`:76`), `oauth` (`:84`), `panel` (`:86`),
`session` (`:98`) and the three widget asset lookups (`:109`). Routes are
mounted in `src/router/routes.rs:218,219,238-263,280-297,404`; the OAuth router
is the exception and is merged by the server at
`FerrisFramework/ferris-server/src/router/build.rs:901`.

Read-only audit. No builds, tests or git commands were run.

## 2. Published API surface

| Item | Published at | Consumer(s) found by grep |
|---|---|---|
| `action::ActionFacts`, `facts_for` | `src/action/facts.rs:23,112`; re-export `src/action.rs:41` | `src/action.rs:332`; `src/action/tests.rs:176,229`. No consumer outside `ferris-api`. |
| `action::validate_args` | `src/action/params.rs:30`; re-export `src/action.rs:43` | `src/action.rs:357`; `src/action/tests.rs:73-164`. |
| `dashboard_layout::{get,put,delete}_dashboard_layout` | `src/dashboard_layout/handlers.rs:51,93,192`; re-export `src/dashboard_layout/mod.rs:57` | `src/router/routes.rs:281-283`. |
| `dashboard_layout::{normalize_widgets,sanitize_widgets}` (`pub(crate)`) | `src/dashboard_layout/layout.rs:71,111`; `mod.rs:58` | `src/dashboard_layout_doc.rs:47,155,213`. |
| `dashboards::db_app`, `dashboard_widgets`, `DASHBOARD`, `OWNER` | `src/dashboards.rs:57,68,85,178` | `src/ui.rs:57`; `src/dashboard_layout/seed.rs:65-66,78-79`; `src/dashboard_layout_doc.rs:48`; `FerrisFramework/ferris-website/src/website/portal.rs:109`. |
| `desk::modules` (HTTP handler), `desk::search` | `src/desk/layout.rs:39`; `src/desk/search.rs`; re-export `src/desk/mod.rs:15-20` | `src/router/routes.rs:219,404`. |
| `desk::build_layout`, `load_layout*`, `localize_layout` | `src/desk/mod.rs:15-18` | `FerrisFramework/ferris-server/src/catalog.rs:174,192`; `src/panel/tests.rs:159,210,244`. |
| `desk::workspace_module_page`, `workspace_warnings` | `src/desk/modules.rs:87,149`; re-export `src/desk/mod.rs:19` | `src/workspace_pages.rs:54,83,311`; `FerrisFramework/ferris-server/src/router/base_methods/workspace.rs:6`; `FerrisFramework/ferris-server/src/catalog.rs:108`. |
| `desk::run_search` | `src/desk/search.rs`; re-export `src/desk/mod.rs:20` | `FerrisFramework/ferris-server/src/router/base_methods/search.rs:6`. |
| `graphql::{GraphQlRequest,GraphQlError,GraphQlResponse,execute_query}` | `src/graphql/wire.rs:13,23,31`; `src/graphql/mod.rs:28,30` | `src/router/routes.rs:218`; `src/graphql/handler.rs:24,33`; `src/lib.rs:76`. |
| `oauth::{OAuthState,oauth_router,oauth_router_with_manager,oauth_router_with_state,DEFAULT_NEXT}` | `src/oauth/mod.rs:58-60`; `src/oauth/routes.rs:90,127,138,161` | `src/lib.rs:84`; `FerrisFramework/ferris-server/src/router/build.rs:901`; `FerrisFramework/ferris-server/src/router/state.rs:13,41,89-90`. |
| `panel::{notifications,mark_notifications_read,mark_notification_read,dismiss_notification,events,*notification_settings}` | `src/panel/mod.rs:26-32`; handlers in `src/panel/notifications.rs:85,163,217,238` | `src/router/routes.rs:238-263`; `src/lib.rs:86`. |
| `panel::notify_on_login`, `push_notification` | `src/panel/notifications.rs:27,56`; `src/panel/mod.rs:28-31` | `src/session/support.rs:117`; `src/notifications.rs:3` (docs); tests. |
| `panel::{get_desk_layout,put_desk_layout,stored_layout}` | `src/panel/layout.rs:26,58,144`; `src/panel/mod.rs:27` | `src/router/routes.rs:262-263` (handlers only). `stored_layout` has no consumer outside `panel`. |
| `report_filters::{REPORT,HOOK_TAG,install}` | `src/report_filters.rs:22,25,31`; `src/lib.rs:41` | `FerrisFramework/ferris-server/src/server/run.rs:514`; `FerrisFramework/ferris-cli/src/commands/plugin_world.rs:214`. |
| `tags::{TAG_LINK,tag_link_meta,register,install,TagLink,documents_with_tag,parse_tags,sync_document,remove_document}` | `src/tags/mod.rs:40,43,62,95,109` | `install` → `FerrisFramework/ferris-server/src/server/run.rs:510`; `register` → `src/doctypes/registry.rs:71`. The service items have no consumer outside `tags`. |
| `widgets::{WIDGET,WIDGET_PARAM,sync,list_apps,refresh,script_by_name,script_by_path,stylesheet_by_name}` | `src/widgets/mod.rs:57,59,117,178,236,245,255,269`; `src/lib.rs:109` | `src/ui.rs:52-53`; `src/dashboard_layout/handlers.rs:109,207`; `src/router/widget_assets.rs:21,34`; `FerrisFramework/ferris-server/src/router/plugin_http.rs:98`; `tests/widgets.rs`. |

## 3. Internal structure map

```
src/action/                      (parent is src/action.rs, 530 — mixed, see F5)
  facts.rs      153   ActionFacts + facts_for (this slice)
  params.rs     145   Widget Param argument validation (this slice)
  context.rs    104   request context (not in slice)
  outcome.rs    118   ActionOutcome (not in slice)
  tests.rs      408   action tests (not in slice)
src/dashboard_layout/            (mod.rs + fragments — clean layout)
  mod.rs         58   docs + re-exports
  access.rs      33   editable_for / deletable_for (this slice)
  handlers.rs   241   GET/PUT/DELETE (this slice)
  layout.rs     140   key, shims, normalize/sanitize (this slice)
  seed.rs        87   registry/document seed (not in slice)
  stored.rs     117   StoredRow + stored_row + one test (this slice)
  tests.rs      292   handler tests (not in slice)
src/dashboards/                  (parent is src/dashboards.rs, 228 — mixed, see F5)
  convert.rs    198   Value -> contract::Dashboard (this slice)
  tests.rs      399   conversion + merge tests (this slice)
src/desk/                        (mod.rs + fragments — clean layout)
  mod.rs         20   re-exports (this slice)
  modules.rs    214   workspace rendering (this slice)
  layout.rs     534   grid builder (not in slice)
  search.rs     251   global search (not in slice)
  tests.rs      535   layout + search tests (this slice)
src/graphql/                     (mod.rs + fragments — clean layout)
  mod.rs         30   re-exports (not in slice)
  wire.rs        48   request/response envelope (this slice)
  tests.rs      128   execute_query tests (this slice)
  parser.rs     315   parser (not in slice)
  execution.rs  148   executor (not in slice)
  handler.rs     34   axum handler (not in slice)
src/oauth/                       (mod.rs + fragments — clean layout)
  mod.rs         60   docs + re-exports (this slice)
  routes.rs     491   handlers + helpers (not in slice)
  tests.rs      666   HTTP flow tests (this slice)
src/panel/                       (mod.rs + fragments — clean layout)
  mod.rs         32   re-exports (this slice)
  notifications.rs 310 feed + mark-read + producer (this slice)
  context.rs    121   engine contexts + mappers (not in slice)
  events.rs      65   events feed (not in slice)
  layout.rs     183   desk grid (not in slice)
  settings.rs    81   notification settings (not in slice)
  tests.rs      252   panel tests (not in slice)
src/report_filters/              (parent is src/report_filters.rs, 51 — mixed, see F5)
  tests.rs      147   hook tests (this slice)
src/tags/                        (mod.rs + fragments — clean layout)
  mod.rs        154   Tag Link DocType + install (this slice)
  service.rs    260   parse/reconcile/query (this slice)
  tests.rs      411   tests (not in slice)
src/widgets/                     (mod.rs + fragments — clean layout)
  mod.rs        397   Widget DocType + sync/list/serve (this slice)
  model.rs      384   row <-> spec conversion (not in slice)
  tests.rs      140   pure conversion tests (this slice)
tests/
  architecture.rs 30   manifest guard (this slice)
  widgets.rs     137   sync integration (this slice)
```

Related files outside the front, read to verify ownership claims:
`src/dashboard_layout_doc.rs` (468), `src/dashboard_settings.rs` (183),
`src/dashboards.rs` (228), `src/report_filters.rs` (51), `src/session.rs`
(856), `src/doctypes/dashboards.rs` (1-76), `src/panel/context.rs` (121),
`src/service.rs` (57), `src/router/routes.rs` (407) and
`FerrisFramework/ferris-integrations/src/runtime/oauth.rs` (1-20).

## 4. Findings

Summary:

| ID | Sev | Type | Evidence |
|---|---|---|---|
| F1 | P1 | duplication / ownership | `FerrisCore/ferris-api/src/dashboard_layout/handlers.rs:61` |
| F2 | P1 | layering / error path | `FerrisCore/ferris-api/src/panel/notifications.rs:144` |
| F3 | P2 | contract-drift / duplication | `FerrisCore/ferris-api/src/dashboards/convert.rs:99` |
| F4 | P2 | duplication / coupling | `FerrisCore/ferris-api/src/dashboard_layout/access.rs:19` |
| F5 | P2 | fragmentation (layout rule) | `FerrisCore/ferris-api/src/action.rs:23` |
| F6 | P2 | duplication / dead-code | `FerrisCore/ferris-api/src/oauth/mod.rs:10` |
| F7 | P2 | layering / fragmentation | `FerrisFramework/ferris-server/src/router/build.rs:901` |
| F8 | P2 | duplication | `FerrisCore/ferris-api/src/action/params.rs:3` |
| F9 | P2 | docs-drift | `FerrisCore/ferris-api/src/dashboards/convert.rs:4` |
| F10 | P2 | dead-code | `FerrisCore/ferris-api/src/tags/mod.rs:40` |
| F11 | P3 | fragmentation (tests) | `FerrisCore/ferris-api/src/oauth/tests.rs:1` |
| F12 | P3 | naming | `FerrisCore/ferris-api/src/desk/mod.rs:10` |
| F13 | P3 | test-gap | `FerrisCore/ferris-api/src/graphql/wire.rs:31` |
| F14 | P3 | error-handling | `FerrisCore/ferris-api/src/dashboard_layout/handlers.rs:142` |
| F15 | P3 | docs-drift | `FerrisCore/ferris-api/src/tags/mod.rs:8` |

### P1

- **F1 [P1] Dashboard layout ownership has two contradictory definitions and an admin-only write gate** — `/home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout/handlers.rs:61`
  Quote: `let name = layout_name(&owner, &dashboard, &user.0.id);`
  Problem: the handler stores one row per `(owner, dashboard, user)`
  (`layout.rs:30-32` appends the trimmed user id), while
  `dashboard_layout/mod.rs:8` states “**One row per dashboard, shared by every
  user**”, `access.rs:4` repeats “the row is system-owned and shared”, and
  `doctypes/dashboards.rs:36-38` describes “The shared arrangement … One row
  per dashboard”. The same doctype grants `Create` only to `System Manager`
  (`doctypes/dashboards.rs:60`: `permissions: vec![system_manager().into()],`),
  so a non-manager can never save their own “per-user” row, and two managers
  never share one row. The documented shared row does not exist in the code.
  Why: the row identity is the core concept of this surface and it has two
  owners — the prose/doctype (shared, `owner:dashboard`) and the handler (per
  user, `owner:dashboard:user`). Changing it requires the handler, the
  doctype, the docs, the access checks and the Desk’s `customized`/restore
  logic to move together; the current state already produces the wrong
  product behaviour. This is exactly the “two owners for one responsibility”
  case, not a cosmetic doc typo.
  Fix: choose one model in one place. If per-user is intended (API-10 in
  `handlers.rs:10`), rewrite `mod.rs`/`access.rs`/the doctype description,
  allow the editor role to `Create` (or key the row on a `user` field and
  grant `Write`), and add the missing test that a non-manager saves their own
  row while another user still sees the seed. If shared is intended, drop the
  user from `layout_name` and key the row `"{owner}:{dashboard}"`.

- **F2 [P1] Bulk mark-read writes the `Notification` table with raw SQL, bypassing the document engine** — `/home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/panel/notifications.rs:144`
  Quote: `pool.execute(&ferris_db::Stmt::new(`
  Problem: the statement it builds (`notifications.rs:146-147`) is
  `UPDATE {table} SET is_read = ?, modified = ?, modified_by = ? WHERE owner = ? AND is_read = ?`.
  Every other notification mutation goes through `DocumentEngine`
  (`push_notification` at `:73-75` uses `create_owned_by`, single read at
  `:210` uses `update`, dismiss at `:257` uses `delete`), but `mark_all_read`
  hand-writes the column set and the `owner`/`is_read` predicate. It
  reproduces the two audit stamps by hand and skips the engine’s validation,
  version/audit rows, hooks and event publication. The column names are now a
  second source of truth for the `Notification` DocType.
  Why: the engine is the single owner of document persistence in this
  codebase; a raw `UPDATE` makes it a second owner for one table. A rename or
  type change of `is_read`/`owner` fails at runtime instead of at compile
  time, and a future document hook on `Notification` silently does not run for
  this path. The test at `:271-309` only asserts the resulting `is_read`
  values, so it cannot notice the missing engine behaviour.
  Fix: add a bulk operation to `DocumentEngine` (an `update_where`/`mark_all`
  that runs the same stamps, hooks and versioning), or keep the per-row
  `engine.update` loop until that exists. At minimum derive the columns from
  the effective metadata and add a regression test that the bulk path writes
  the same version/hook trail as a single update.

### P2

- **F3 [P2] Document dashboards and registry seeds interpret widget geometry in different units** — `FerrisCore/ferris-api/src/dashboards/convert.rs:99`
  Quote: `span: dimension(row.get("span"), 1, 12),`
  `seed.rs:44` scales a declared plugin span by `GRID_SCALE`
  (`span: w.span.map(|n| n.saturating_mul(GRID_SCALE)),`), while
  `dashboard_widgets` feeds the document instance straight into the same
  `normalize_widgets(…, layout::COLUMN)` (`seed.rs:78-85`). `placement_of`
  treats an instance `span` as rendered 48-grid cells
  (`ferris-schema/src/contract/layout.rs:156-163`), so a document widget
  declared with span 12 renders as 12/48 (a quarter width), whereas a plugin
  widget declared 12 renders full width. `layout.rs:1-7` claims both backings
  share one placement rule; they share the function but not the input unit.
  Fix: scale document-dashboard `span`/`col`/`row`/`rows` by `GRID_SCALE`
  before `normalize_widgets`, or store rendered cells and document that; add a
  test that normalizes the same declared widget through both seeds and gets
  the same placement.

- **F4 [P2] `editable_for` is duplicated and both layout modules borrow the panel’s service identity** — `FerrisCore/ferris-api/src/dashboard_layout/access.rs:19`
  Quote: `pub(super) fn editable_for(user: &ferris_auth::User, name: &str) -> bool {`
  `dashboard_settings.rs:70` defines the same `Create` check again
  (`fn editable_for(user: &ferris_auth::User) -> bool {`) for a different
  doctype. Both write paths call `crate::panel::panel_context`
  (`handlers.rs:154`, `stored.rs:40`, `dashboard_settings.rs:164`), which
  hardcodes the notification panel’s principal
  (`panel/context.rs:14`: `pub(super) const SERVICE_ID: &str = "system@ferris.local";`).
  `service.rs:20-22` says the opposite: “Each subsystem passes its own
  purpose id, so a row's `owner`/`modified_by` still says which of them
  produced it”. Dashboard writes are therefore attributed to `System`, not to
  a dashboard subsystem, and the generic helper is published from the panel
  module.
  Fix: move the service-context helper (and a generic permission helper) to
  `crate::service`/a shared access module, pass a dashboard purpose id, and
  have `dashboard_settings` reuse the same `editable_for` shape with the
  doctype as a parameter.

- **F5 [P2] Three `Name.rs` + `Name/` mixed-layout violations touch this front, and a fourth sits in `session.rs`** — `FerrisCore/ferris-api/src/action.rs:23`
  Quote: `mod context;`
  `action.rs` declares `mod context; mod facts; mod outcome; mod params;`
  (`:23-26`) while `src/action/` exists; `dashboards.rs:50` declares
  `mod convert;` while `src/dashboards/` exists; `report_filters.rs:51`
  declares `mod tests;` while `src/report_filters/` exists; `session.rs:102`
  declares `mod support;` while `src/session/` exists. README §2 forbids
  keeping both `Name.rs` and `Name/` because it hides where the module lives.
  Fix: move each parent body to `Name/mod.rs` and delete the old file;
  coordinate the parent files with the sibling fronts that own them.

- **F6 [P2] The OAuth flow is implemented twice, and one copy has no live consumer** — `FerrisCore/ferris-api/src/oauth/mod.rs:10`
  Quote: ``//! Wraps [`ferris_auth::OAuthManager`] behind axum routes:``
  The live login path uses `ferris_auth::OAuthManager` (state store, PKCE,
  token exchange) through these routes. `FerrisFramework/ferris-integrations/
  src/runtime/oauth.rs:11` independently “builds the provider's authorization
  URL (state + PKCE S256 challenge)” and exposes `AuthorizeState::complete`/
  `exchange_code`, with its own `constant_time_eq` (`:79-87`). The only
  consumer of that module in the workspace is
  `FerrisFramework/ferris-server/src/router/build.rs:158-160`, which calls
  `load_social_login_keys`/`load_connected_apps` to build an
  `OAuthConfig`; `start`/`exchange_code` have no caller outside
  `runtime/oauth.rs`’s own tests (`grep -rn --include='*.rs'
  "runtime::oauth::" FerrisFramework FerrisCore --exclude-dir=target` returns
  only `build.rs:158,160`).
  Why: two state machines for one protocol; a PKCE/state fix must be applied
  twice, and the dead public surface invites a plugin to use the weaker
  second copy.
  Fix: delete `start`/`AuthorizeState`/`exchange_code` and keep only the
  config loaders, or make them thin wrappers over `ferris_auth::oauth` with a
  test that both paths reject the same state/PKCE cases.

- **F7 [P2] The auth HTTP surface has no single owner and OAuth is mounted outside the router** — `FerrisFramework/ferris-server/src/router/build.rs:901`
  Quote: `router = router.merge(ferris_api::oauth_router_with_state::<AppState>());`
  `ferris-auth` owns the domain (backend, session store, OAuth manager), but
  the HTTP surface lives in seven `ferris-api` modules: `session.rs` (856),
  `auth_sessions.rs` (319), `mfa.rs`, `recovery.rs`, `invitation.rs`,
  `api_keys.rs` and `oauth/`. The routes are mounted in three places: most
  auth paths in `FerrisFramework/ferris-server/src/router/build.rs:486-573`,
  the MFA enable/activate/disable and password-policy routes in
  `FerrisCore/ferris-api/src/router/routes.rs:391-398`, and OAuth in the
  separate merge at `build.rs:901` (because it resolves `OAuthState` out of
  `AppState`). `oauth/routes.rs:134-138` already warns that a caller embedding
  the OAuth router must not mount the auth layer twice, which is the symptom
  of the split.
  Why: one concept (authentication) has two route-ownership conventions and
  no obvious home for a new auth endpoint; the domain crate cannot publish
  its own surface.
  Fix: give auth a single router-construction function (in `ferris-api` or a
  dedicated auth HTTP module) that mounts password, MFA, recovery, sessions,
  API keys and OAuth together, and have `ferris-server` call it once. If OAuth
  must remain separate, document it as the one exception and add a test that
  the merged router has exactly one auth layer.

- **F8 [P2] `Report.filters` duplicates the `Widget Param` scalar-control contract and validator** — `FerrisCore/ferris-api/src/action/params.rs:3`
  Quote: ``//! The same child `DocType` backs dashboard widgets and actions, so the meaning``
  `params.rs` enforces `required`/`options`/`value_type`/`depends_on` for
  `WidgetParam`; `ferris-schema/src/report_filters.rs` defines a second
  declarative contract (`DeclarativeFilter`, `FILTER_FIELDTYPES` at `:36`)
  with its own parser (`:80`), default validator (`:226`) and value coercer
  (`:307`). They already disagree: a `bool` action parameter accepts the
  strings `"true"`/`"false"`/`"1"`/`"0"` (`params.rs:97-103`), while a
  `Check` report filter accepts only `Value::Bool` (`report_filters.rs:234`).
  Why: “what a declared control accepts” is one responsibility split over two
  schemas; a change to accepted spellings, required semantics or option
  handling must be made twice and drifts silently.
  Fix: extract one scalar-control model/validator in `ferris-schema` and make
  both `Widget Param` and `Report.filters` adapt to it; alternatively back
  `Report.filters` with the existing `Widget Param` child table.

- **F9 [P2] Dashboard conversion docs claim a JSON `data` blob that no longer exists** — `FerrisCore/ferris-api/src/dashboards/convert.rs:4`
  Quote: ``//! document: the parent's `data` blob holds scalars, and the `widgets` child``
  `convert.rs:5-7` says the child table “lives in `data.widgets`”, and
  `dashboards/tests.rs:34` repeats “already flattened into the parent's
  `data` blob”. ADR 0001 says the opposite:
  `FerrisCore/ferris-document/src/engine/mod.rs:14` —
  ``//! There is no `data` JSON blob (ADR 0001): columns are the only source of``.
  The code is correct (it reads a `Value` reconstructed from columns); the
  docs and the test comment teach the removed storage model.
  Fix: rewrite both comments to “one column per field plus the real child
  table”; no code change is needed for this finding.

- **F10 [P2] The tag and panel modules publish service-principal APIs with no consumer** — `FerrisCore/ferris-api/src/tags/mod.rs:40`
  Quote: `pub use service::{TagLink, documents_with_tag, parse_tags, remove_document, sync_document};`
  and `src/panel/mod.rs:27` re-exports `stored_layout`. A grep across both
  repositories
  (`grep -rn --include='*.rs' "documents_with_tag\|parse_tags\|sync_document\|remove_document" FerrisCore FerrisFramework`)
  finds only `src/tags/{mod,service,tests}.rs` and one doc link in
  `src/doctypes/desk.rs:63`; `stored_layout` has no hit outside
  `src/panel/`. `documents_with_tag` runs as the service principal and
  returns associations across owners with no permission check.
  Why: dead public surface widens the crate contract and, for the tag query,
  exposes an unguarded cross-owner read that a future caller could use by
  accident.
  Fix: make these `pub(crate)` until a route or app consumes them; when
  `documents_with_tag` is exposed, gate it with the caller’s document
  permissions.

### P3

- **F11 [P3] `oauth/tests.rs` is a 666-line single test file** —
  `FerrisCore/ferris-api/src/oauth/tests.rs:1`
  Quote: `//! The OAuth flow's contract, over real HTTP.`
  `wc -l` reports 666; it covers login, callback, policy, error and state
  cases. Split it into `oauth/tests/{login,callback,policy,error}.rs` behind
  `oauth/tests/mod.rs`. It is test-only and harmless today, hence P3.

- **F12 [P3] `desk::modules` names both a module and an HTTP handler** —
  `FerrisCore/ferris-api/src/desk/mod.rs:10`
  Quote: `mod modules;`
  `:17` also re-exports `modules` from `layout` (the handler at
  `layout.rs:39`). Rust keeps them in different namespaces, so it compiles,
  but `desk::modules` means two things and the router call
  (`routes.rs:219`) reads as if it invokes the module. Rename the handler to
  `modules_handler` (or move it into `modules.rs`). Also
  `src/desk/modules.rs:86` has a stray `///.` line ending the doc comment.

- **F13 [P3] The GraphQL wire envelope has no serialization test** —
  `FerrisCore/ferris-api/src/graphql/wire.rs:31`
  Quote: `pub struct GraphQlResponse {`
  `graphql/tests.rs` exercises `execute_query` and inspects the in-memory
  fields, but never asserts that `data`/`errors` are omitted per the
  `skip_serializing_if` attributes (`wire.rs:32-35`) or that
  `GraphQlRequest.variables` deserializes. Add a serde round-trip test; a
  shape change could ship unnoticed.

- **F14 [P3] The dashboard-layout PUT silently replaces serialization failures with empty payloads** —
  `FerrisCore/ferris-api/src/dashboard_layout/handlers.rs:142`
  Quote: `let layout_json = serde_json::to_string(&effective).unwrap_or_else(|_| "[]".to_string());`
  The config line below does the same with `"{}"`. `serde_json` on these
  structs should not fail, but if it does the row is stored as an empty board
  with no log or error. Keep the fallback but log at `warn` in the error
  branch.

- **F15 [P3] Tag docs point at a `ferris-web` crate that does not exist** —
  `FerrisCore/ferris-api/src/tags/mod.rs:8`
  Quote: ``//! have (see `ferris-web/src/components/views/form/layout.rs`, "edición de``
  Neither `FerrisCore/ferris-web` nor `FerrisFramework/ferris-web` exists in
  the workspace (`ls FerrisCore`, `ls FerrisFramework`). Replace the pointer
  with the current Solid Desk path or drop it; the claim that the Desk cannot
  render a child table is also stale.

## 5. Duplication and overlapping ownership

- **Dashboard layout identity:** `src/dashboard_layout/mod.rs:8` and
  `src/doctypes/dashboards.rs:36-38` declare one shared row per dashboard;
  `src/dashboard_layout/layout.rs:30-32` and `handlers.rs:61` key the row by
  user. `src/dashboard_layout_doc.rs:1-9` implements a second read/write of
  the same `DashboardLayout` contract over document fields (shared by
  everyone), and `src/dashboard_settings.rs:14-15` applies the “furniture”
  argument to a third row. Four modules touch the concept; no single one owns
  the key, the permission model or the documentation (F1, F3, F4).
- **Notification persistence:** `src/panel/notifications.rs:144-157`
  (`mark_all_read`) writes `tabNotification` directly, while `:73-75`,
  `:210` and `:257` use `DocumentEngine` for create/update/delete. The engine
  and the raw statement are two owners of the same write path (F2).
- **OAuth protocol:** `ferris-auth/src/oauth/*` (manager, state store,
  PKCE, token exchange) is the live implementation used by
  `ferris-api/src/oauth/routes.rs`; `ferris-integrations/src/runtime/oauth.rs`
  re-implements `start`/`AuthorizeState::complete`/`exchange_code` with its own
  state comparison. `ferris-server/src/router/build.rs:158-160` uses only the
  config loaders from the second copy (F6).
- **Auth HTTP surface:** policy lives in `ferris-auth`, routes live in
  `ferris-api/src/{session,auth_sessions,mfa,recovery,invitation,api_keys,oauth}`,
  and the mounting is split between
  `ferris-server/src/router/build.rs:486-573`, `ferris-api/src/router/routes.rs:391-398`
  and the OAuth merge at `build.rs:901` (F7).
- **Scalar-control validation:** `action/params.rs:85-127` and
  `ferris-schema/src/report_filters.rs:226-347` validate the same
  required/type/options semantics for two different declaration shapes (F8).
- **Layout rule:** `src/action.rs`, `src/dashboards.rs`,
  `src/report_filters.rs` and `src/session.rs` each keep a `Name/` directory
  beside the `Name.rs` file (F5).
- **Public surface:** `tags/mod.rs:40` and `panel/mod.rs:27` re-export
  service functions with no consumers (F10).

## 6. Proposed target structure

```
ferris-api/src/
  action/
    mod.rs            (moved from src/action.rs)
    context.rs
    facts.rs
    outcome.rs
    params.rs
    tests.rs
  dashboards/
    mod.rs            (moved from src/dashboards.rs)
    convert.rs
    tests.rs
  report_filters/
    mod.rs            (moved from src/report_filters.rs)
    tests.rs
  session/
    mod.rs            (moved from src/session.rs)
    support.rs
  dashboard_layout/
    mod.rs            (documents the chosen ownership model only)
    access.rs         (one generic create/delete gate)
    handlers.rs
    layout.rs         (one geometry unit, applies to both seeds)
    document.rs       (from src/dashboard_layout_doc.rs)
    settings.rs       (from src/dashboard_settings.rs, optional)
    seed.rs
    stored.rs
  service.rs          (service_context with a per-subsystem purpose id)
  tags/
    mod.rs            (pub(crate) exports until a consumer exists)
  oauth/
    mod.rs            (one flow; mounted by the unified auth router)
```

Visibility and wiring changes:

- `dashboard_layout` chooses per-user or shared in `mod.rs`, `access.rs` and
  `doctypes/dashboards.rs`; the handler, doctype description and tests all
  state the same key.
- `dashboard_layout::normalize_widgets`/`sanitize_widgets` stay `pub(crate)`;
  both seed paths convert their input to the rendered 48-grid before calling
  them.
- `DocumentEngine` gains the bulk notification update (or the panel keeps
  single-row engine updates) so no module writes `tab<DocType>` directly.
- `panel_context` becomes `service::service_context` with a dashboard purpose
  id; the panel keeps only its own principal constant.
- `documents_with_tag`, `parse_tags`, `TagLink`, `remove_document`,
  `sync_document` and `stored_layout` become `pub(crate)` until a route uses
  them.
- Auth routes are constructed by one function; `ferris-server` merges that
  router once instead of adding `/api/oauth/*` at `build.rs:901`.
- The OAuth duplicate flow is deleted or reduced to wrappers over
  `ferris_auth::oauth`.
- `Report.filters` and `Widget Param` share one scalar-control validator in
  `ferris-schema`.

## 7. Risks and open questions

- **Per-user vs shared dashboard rows is a product decision, not something
  this slice can settle.** `handlers.rs:10` cites API-10 (per user) and
  `dashboard_layout/mod.rs:8` cites phase C4 (shared). The code currently
  implements per-user storage but keeps a shared-row permission policy; the
  owner must choose before F1 is fixed.
- **The mixed-layout moves (F5) touch parent files owned by other fronts**
  (`action.rs`, `dashboards.rs`, `report_filters.rs`, `session.rs`). The move
  itself is mechanical, but it should be scheduled with those fronts so the
  same file is not edited twice.
- **The raw notification update may be a deliberate performance decision**
  (`notifications.rs:133-139` explains the N+1 it replaced). A bulk engine API
  is the right fix, but it belongs in `ferris-document`, not in this crate; if
  the engine cannot grow one, document the exception and add the schema-drift
  test.
- **The integrations OAuth flow may be intended for outbound connectors**
  rather than SSO login. The module docs describe “three DocTypes that all
  describe an OAuth client” and a runtime for plugins, so deleting
  `start`/`exchange_code` needs the integrations owner’s confirmation; making
  them wrappers over `ferris_auth::oauth` is the safe first step.
- **No compile or test evidence was produced.** The audit is read-only per
  README §7; all claims above are from reading and grep. The `wc -l` counts
  come from the front manifest and the files themselves.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/action/facts.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/action/params.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout/access.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout/handlers.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout/layout.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout/stored.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboards/convert.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboards/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/desk/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/desk/modules.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/desk/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/graphql/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/graphql/wire.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/oauth/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/oauth/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/panel/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/panel/notifications.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/report_filters/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/tags/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/tags/service.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/widgets/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/widgets/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/tests/architecture.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/tests/widgets.rs
