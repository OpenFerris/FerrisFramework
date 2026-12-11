# ferris-api/desk-ui-1 — architecture audit

## 1. Scope

Slice `core-api-desk-1` of `FerrisCore/ferris-api`: **21 files, 4,780 lines**.
It covers the Desk-facing surface that sits beside the generic document store:

- `action/context.rs`, `action/outcome.rs`, `action/tests.rs` — the pure half of
  stored `DocType Action` execution.
- `dashboard_layout/{mod,seed,tests}.rs` — the app-dashboard layout endpoint's
  surface, seed and tests.
- `desk/layout.rs`, `desk/search.rs` — `/api/modules` grid composition and
  `/api/search`.
- `graphql/{mod,execution,handler,parser}.rs` — the hand-written GraphQL subset.
- `oauth/routes.rs` — OAuth2 + userinfo login endpoints.
- `panel/{context,events,layout,settings,tests}.rs` — notifications, events,
  per-user notification settings and the per-user desk grid.
- `session/support.rs` — the shared login tail and response helpers.
- `tags/tests.rs` — the tag service tests (service and declaration live in
  `tags/mod.rs` + `tags/service.rs`, outside this front).
- `widgets/model.rs` — stored `Widget` row ⇄ registry spec ⇄ wire contract.

Wiring: `src/lib.rs:3,14,17,20,26,34,36,46,50,54` declares `pub mod action`,
`dashboard_layout`, `dashboards`, `desk`, `graphql`, `oauth`, `panel`, `session`,
`tags`, `widgets`. Routes are mounted in `src/router/routes.rs` (`/api/action/*`
at 194-196, `/api/graphql` at 218, `/api/modules` at 219, `/api/notifications*`
at 238-253, `/api/events` at 255, `/api/notification-settings` at 257,
`/api/desk-layout` at 262, `/api/dashboard-layout/*` at 281-299, `/api/search`
at 404). The OAuth router is mounted by Framework at
`ferris-server/src/router/build.rs:901`.

Two neighbours are referenced but are **not** in this front: `src/action.rs`
(530 lines) and `src/session.rs` (856 lines) are the parents of the fragments
audited here; `src/report_filters.rs` (51 lines, a `Validate` hook over
`ferris_schema::report_filters`, installed at `ferris-server/src/server/run.rs:514`)
is a sibling concern that the ownership question below covers.

## 2. Published API surface

| Module | Published item | Consumer (grep-verified) |
|---|---|---|
| `action` | `ActionOutcome`, `ActionRequest` | `src/router/action.rs:20,82` |
| `action` | `RequestContext`, `request_context`, `accepts`, `effective_context`, `effective_target`, `is_reserved_doctype`, `normalize_outcome`, `normalize_refresh` (re-exported at `src/action.rs:38-42`) | none outside `action`/`action.rs`; all call sites are internal (`src/action.rs:109,136,181,235,376,452,465-466`). Public surface with no external consumer. |
| `dashboard_layout` | `get_/put_/delete_dashboard_layout` | `src/router/routes.rs:281-283` |
| `dashboard_layout` | `normalize_widgets`, `sanitize_widgets` (`pub(crate)`, `mod.rs:58`) | `src/dashboard_layout_doc.rs:47` |
| `dashboard_layout::seed` | `registry_seed`, `dashboard_exists`, `seed_widgets` (`pub(super)`) | `src/dashboard_layout/handlers.rs:33` |
| `desk` | `modules` | `src/router/routes.rs:219` |
| `desk` | `search`, `SearchQuery`, `run_search` | `src/router/routes.rs:404`; `ferris-server/src/router/base_methods/search.rs:6,29` |
| `desk::layout` | `build_layout` | `ferris-server/src/catalog.rs:174,192` |
| `desk::layout` | `localize_layout` | `src/workspace_pages.rs:57,329` |
| `desk::layout` | `load_layout_for`, `load_layout_localized_for` | `src/panel/layout.rs:109,39`; `src/workspace_store.rs:1790` |
| `desk::layout` | `load_layout`, `load_layout_localized`, `layout_from` | **none**; `layout_from_pages` has only internal calls (`layout.rs:87,192,214`) |
| `graphql` | `graphql_handler` (`pub(crate)`) | `src/router/routes.rs:218` |
| `graphql` | `execute_query`, `GraphQlRequest/Response/Error` (re-exported at `lib.rs:76`) | internal only (`graphql/handler.rs:33`, `graphql/wire.rs`); no consumer in either repository |
| `oauth` | `OAuthState`, `oauth_router_with_state` | `ferris-server/src/router/build.rs:901`, `router/state.rs:41,89-90` |
| `oauth` | `DEFAULT_NEXT` | none outside `oauth/routes.rs` (used at `routes.rs:426,436`) |
| `oauth` | `oauth_router`, `oauth_router_with_manager` (re-exported at `lib.rs:84`) | **none**; `oauth_router_with_manager` is only called by `oauth_router` (`routes.rs:129`) |
| `panel` | `events`, notification handlers, desk-layout handlers, `notify_on_login`, `push_notification`, `stored_layout` | `src/router/routes.rs:238-263`; `src/session/support.rs:117`; `panel tests` |
| `session::support` | `start_session`, `login_response`, `set_cookie`, `set_csrf_token`, `client_ip`, `cookie_value`, `internal_failure`, `INTERNAL_ERROR` (`pub(crate)`) | re-exported at `src/session.rs:104-107`; OAuth uses them at `src/oauth/routes.rs:86-88` |
| `tags` | (tests only here; `install`, `sync_document`, `documents_with_tag`, `TagLink`, `TAG_LINK`, `register` live in the parent) | `ferris-server/src/server/run.rs:510` |
| `widgets::model` | `to_value`, `stored_from_value`, `to_contract` (`pub(super)`) | `src/widgets/mod.rs:54` |

## 3. Internal structure map

```
src/action/               (mixed with src/action.rs — F10)
  context.rs   104   request kind, stored context/target, accepts()
  outcome.rs   118   ActionOutcome, refresh vocabulary, normalization
  tests.rs     408   pure validation/facts/context/outcome tests
  (facts.rs, params.rs, parent action.rs are outside this front)
src/dashboard_layout/     (clean: mod.rs declares only children/surface)
  mod.rs        58   contract, module docs, re-exports
  seed.rs       87   registry/document seed + existence
  tests.rs     292   placement rule, key, config clamp, seed styles
  (access.rs, handlers.rs, layout.rs, stored.rs outside this front)
src/desk/                 (clean)
  layout.rs    534   /api/modules handler + DB load + pure builder + arrange
                     + localization + folder grouping; inline tests at 452-534
  search.rs    251   /api/search runner, category routing, caps
  (mod.rs, modules.rs, tests.rs outside this front)
src/graphql/              (clean)
  mod.rs        30   module docs + re-exports
  execution.rs 148   root resolution, pagination, projection, introspection
  handler.rs    34   axum envelope
  parser.rs    315   lexer, recursive-descent parser, MAX_DEPTH
  (tests.rs, wire.rs outside this front)
src/oauth/routes.rs     491   router builders + handlers + helpers in one file
src/panel/                (clean)
  context.rs   121   engine contexts + feed mappers
  events.rs     65   /api/events feed
  layout.rs    183   /api/desk-layout read/write/fold
  settings.rs   81   /api/notification-settings
  tests.rs     252   notification scoping, settings, grid round-trip
  (mod.rs, notifications.rs outside this front)
src/session/support.rs  413   login tail, lockout, response helpers (parent
                              session.rs:856, mixed — F10)
src/tags/tests.rs       411   tag service + hook adapter tests
src/widgets/model.rs    384   row <-> spec <-> contract conversion
```

The slice itself commits **no** `Name.rs` + `Name/` pair: every fragment lives
under a directory whose `mod.rs` (or parent `Name.rs`) is outside the front.
The violations come from those parents (F10).

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | layering | `src/desk/mod.rs:1`, `src/panel/mod.rs:1`, `src/lib.rs:14-17,20,36,54-57` | `ferris-api` is both the generic REST/authz façade and the entire Desk-shell backend (`desk`, `panel`, `dashboard_layout`, `dashboard_layout_doc`, `dashboard_settings`, `dashboards`, `widgets`, `ui`, `workspace_store`, `workspace_pages`, `preferences`, `form_tours`). | Core AGENTS §2 defines `ferris-api` as "REST façade, `authz/`, the native `Module` contract, notification port"; the Desk shell is a second reason to exist. A Desk behaviour change touches API + schema contract + server + SPA. | Extract a `ferris-desk-api` crate that implements `ferris_api::Module` and owns the Desk routes, leaving document REST/authz/notify in `ferris-api`; `ferris-server` composes it. |
| F2 | P1 | contract-drift / duplication | `src/dashboard_layout/mod.rs:8`, `src/dashboard_layout/layout.rs:25`, `src/dashboard_layout/tests.rs:184`, `src/dashboard_layout/access.rs:3` | Four in-module sources disagree on whether a saved dashboard layout is install-shared or per-user: `mod.rs` and `access.rs` say shared; `layout.rs`, `stored.rs:3`, `handlers.rs:10` and the public docs say per-user (API-10). | One core concept (the layout row key) has two contradictory contracts; a maintainer following `mod.rs` will reintroduce the collision the per-user key removed. | Pick one (the code is per-user and tested that way), rewrite `mod.rs`/`access.rs` and the public docs to match, and add a test for `layout_name` next to the `doc_name` test. |
| F3 | P1 | layering | `src/desk/search.rs:44`, `ferris-website/src/doctypes.rs:52`, `tests/architecture.rs:14-23` | Core's global search hardcodes `"Web Page"`, a DocType declared by the Framework vertical `ferris-website`, into `CATEGORY_DOCTYPES`; the architecture guard does not cover `ferris-website` at all. | Core must not know Framework verticals; renaming/moving `Web Page` silently changes Core search behaviour with no compile or test failure. | Declare the search category as metadata on the DocType (`in_global_search` plus a `search_kind`/category flag); Core reads the flag and stops naming vertical DocTypes. |
| F4 | P2 | duplication | `src/ui.rs:159-162,238`, `src/dashboard_layout/layout.rs:52`, `src/widgets/model.rs:285-287,220` | Three `StyleSpec` projections and two independent `contract::WidgetDef` builders. `ui.rs:159` claims the projection is "named here once". | A field added to either side must be edited in 4-5 places or silently drops out of one endpoint. | One conversion module (e.g. `ferris-api::ui::contract_convert` or `ferris_schema::contract`), used by the registry feed, dashboards and widgets. |
| F5 | P2 | contract-drift / test-gap | `src/graphql/parser.rs:14`, `src/graphql/execution.rs:86-88` | The lexer emits only `Number(f64)`; a literal `limit: 5` becomes a float-backed JSON number, `as_u64()` returns `None`, and the documented pagination (`graphql/mod.rs:9`) is silently ignored. No test covers `limit`/`offset`. | A documented public API example does not work, and the failure is invisible. | Lex integer literals as integers (separate token or parse to `u64` when integral) and add a test that asserts page size/offset. |
| F6 | P2 | contract-drift | `src/graphql/parser.rs:142-143,158` | `Parser::depth` is never decremented: `enter_nesting` increments for every selection set and every array/object literal. `MAX_DEPTH` is a total-descent budget, not a nesting bound, so a legitimate wide query with >64 selection sets is refused. | The documented invariant ("current nesting depth") is false; the guard has false positives and its comment misleads the next fix. | Track depth as a push/pop around the recursive call (or decrement on return) and test both a deep and a wide query. |
| F7 | P2 | contract-drift | `src/graphql/execution.rs:112,65` | Introspection publishes DocType names with spaces stripped (`SalesOrder`), but `resolve_root` uses the field name verbatim as the DocType, so the published name cannot be queried. | Introspection advertises a schema the resolver does not implement. | Keep a map of introspection name → DocType, or expose a name-safe alias and resolve through it. |
| F8 | P2 | error-handling | `src/oauth/routes.rs:460-482`, `src/router/error.rs:10-93` | Two `error_response` mappers. OAuth maps `Authz(PermissionDenied)` to 500 (router: 403), `Validation::LinkNotFound` to 400 (router: 422), `Document::AlreadyExists` to 500 (router: 409), and returns `{"error": …}` instead of `ApiError`'s labelled body. | The same `ferris_core::Error` answers with different status and shape depending on the surface. | Call `crate::router::error_response`; if OAuth must suppress 5xx text, add that policy to the one mapper. |
| F9 | P2 | dead-code | `src/desk/layout.rs:50,91,204,227`; `src/oauth/routes.rs:127,138`; `src/lib.rs:76,84`; `src/action.rs:38-42` | Public surface with no consumer: `load_layout`, `load_layout_localized`, `layout_from` (and `layout_from_pages` externally), `oauth_router`, `oauth_router_with_manager`, the GraphQL re-exports and the whole action context/outcome re-export. | Widens the crate contract without a caller and hides which entry points are live. | Delete or make `pub(crate)`; keep only `build_layout`, `load_layout_for`, `load_layout_localized_for`, `localize_layout`, `modules`, `oauth_router_with_state` and `GraphQl*` if the handler needs them. |
| F10 | P2 | fragmentation | `src/action.rs:23`, `src/session.rs:102`, `src/dashboards.rs:50`, `src/report_filters.rs:51`, `src/doctype_admin.rs:16` | Five `Name.rs` + `Name/` pairs in the same crate. | Forbidden by the audit layout rule (README §2): a module with children must be `Name/mod.rs`. | Move each parent into `Name/mod.rs` and keep the fragments; no code change. |
| F11 | P2 | fragmentation | `src/widgets/mod.rs:117`, `src/tags/mod.rs:109`, `src/desk/layout.rs:452` | Parent `mod.rs` files hold the implementation (`widgets/mod.rs` 397 lines, `tags/mod.rs` 154) instead of only declaring children/surface; `desk/layout.rs` holds its test suite inline. | README §2 says `mod.rs` declares only children and the public surface; Core AGENTS §2 says a file holds code or tests, not both. | Move widget/tag logic into `store.rs`/`feed.rs`/`hook.rs`; move the `desk/layout.rs` tests to `desk/layout/tests.rs` if the file is split. |
| F12 | P2 | error-handling / test-gap | `src/panel/events.rs:43,50-62` | The events query takes the first 50 rows by `starts_on`, then filters the owner in Rust; a user's own later events can be crowded out. All engine errors collapse to an empty feed via `unwrap_or_default()`. | A storage failure looks like "no events"; the visible window is not the caller's set. | Push the shared/user condition into the query (or fetch with headroom), and log + propagate the error. |
| F13 | P2 | coupling | `src/dashboard_layout/handlers.rs:46-48`, `src/dashboard_layout/layout.rs:73` | `GET /api/dashboard-layout` resolves widget geometry through the process-global `ui_extensions` registry, which this handler deliberately never refreshes; only the write endpoints/feed do. | A read can answer with catalog state from boot, and correctness depends on an invisible call ordering. | Resolve the saved references against the `Widget` table on read, or document and test the stale-catalog behaviour explicitly. |
| F14 | P2 | error-handling | `src/session/support.rs:78` | `count_user_sessions(...).unwrap_or(0)` treats a storage error as "zero active sessions", so `max_sessions_per_user` is silently bypassed. | A security-adjacent cap must fail closed; Core AGENTS forbids silent success. | Propagate the error (the login already has a typed failure path) or log and refuse. |
| F15 | P2 | duplication | `src/session/support.rs:161-171,189-201` | The same seven-field public-user JSON is built twice (with and without `welcome`). | A field added to `User` must be added twice or one login path omits it. | Build the object once and insert `welcome` on top. |
| F16 | P2 | error-handling | `src/panel/layout.rs:69,141,153`, `src/panel/settings.rs:35` | Saved placements and notification settings parse/read errors collapse to `default`/`None`/`ok()?` with no log. | A corrupt row or DB hiccup is indistinguishable from "never saved" and leaves no trace. | Keep the fallback, add `tracing::warn!`; propagate on the PUT paths where the user expects a write result. |
| F17 | P2 | layering | `src/oauth/routes.rs:290,304-311,348-370` | OAuth account resolution (email → local user, disabled/MFA refusal, `sub` binding, email-verified policy) lives in the HTTP handler, not in `ferris-auth`, which AGENTS §2 assigns OAuth2/PKCE and sessions. | A non-HTTP login entry point cannot reuse the policy, and the auth crate's manager stops at token mechanics. | Move the account-resolution tail into `ferris_auth::OAuthManager`/a login service; the route keeps only HTTP concerns. |
| F18 | P3 | naming | `src/desk/search.rs:62` | `search_route` hardcodes the SPA route template `/desk/{module}/{doctype}/{name}`. | Desk client routing leaks into the API, coupling a server payload to one SPA. | Return the module/doctype/name and let the client build the route, or put the template in the wire contract. |
| F19 | P3 | docs-drift | `src/desk/layout.rs:37`, `src/tags/mod.rs:8` | Both refer to `ferris-web` (the retired Leptos Desk) as the reader/path. | The current Desk is the Solid SPA in `ferris-desk-web`; the comments send readers to a crate that no longer exists. | Update to `/api/desk-layout` consumers and the Solid form component. |
| F20 | P3 | dead-code | `src/panel/context.rs:111` | `settings_view(doc, _user_id)` takes an unused parameter. | Noise in a public-ish helper; suggests a per-user branch that does not exist. | Drop the parameter. |
| F21 | P3 | docs-drift / test-gap | `src/dashboard_layout/tests.rs:184,198` | The test comment still says the row is "shared by every user (plan C4)"; line 198 is a `let _ = contract::DashboardLayout::default();` used only to keep an import alive. | Reinforces F2's false contract; the dead statement hides an unused import. | Rewrite the comment for the per-user key and use `layout_name`; remove the statement and the import. |
| F22 | P3 | fragmentation | `src/desk/layout.rs:1-534`, `src/oauth/routes.rs:1-491` | Both files mix unrelated concerns (handler + DB load + pure builder + localization + arrangement; router builders + handlers + helpers), though both are under 600 lines. | Hard to navigate; the pure half cannot be read without the HTTP half. | Split `desk/layout/` into `grid.rs`, `arrange.rs`, `localize.rs`; split OAuth into `router.rs`, `handlers.rs`, `helpers.rs`. |

### P0/P1 evidence quotes

- **F1 [P1] The generic REST crate owns the whole Desk-shell backend** — `FerrisCore/ferris-api/src/panel/mod.rs:1`
  Quote: `//! The desk shell's per-user server surface.`
  Why: `ferris-api`'s own contract (`FerrisCore/AGENTS.md:118`) is "REST façade, `authz/`, the native `Module` contract, notification port"; the Desk shell is a separate subsystem with its own routes, documents, registry and editor rules.
  Fix: extract `ferris-desk-api` implementing `Module`; keep document REST/authz/notify here. This is a Core-first, cross-repo change (`ferris-server` composes it).

- **F2 [P1] The dashboard-layout contract contradicts itself: shared vs per-user** — `FerrisCore/ferris-api/src/dashboard_layout/mod.rs:8`
  Quote: `//! **One row per dashboard, shared by every user** — this is the deliberate`
  Counter-evidence: `FerrisCore/ferris-api/src/dashboard_layout/layout.rs:25`
  Quote: `/// The layout is per user — a dashboard arrangement is the person's own desk,`
  Counter-evidence: `FerrisCore/ferris-api/src/dashboard_layout/tests.rs:184`
  Quote: `// The row is shared by every user on purpose (plan C4): the name keys`
  Why: the code uses `layout_name` (`owner:dashboard:user`) at `handlers.rs:61,104,202` and `stored.rs:38`; the docs, access gate comments and tests still assert the abolished shared key. The public docs site repeats the shared claim, so this is an outward-facing contract error.
  Fix: state per-user everywhere, delete the shared wording, and test `layout_name` explicitly.

- **F3 [P1] Core hardcodes a Framework vertical's DocType in global search** — `FerrisCore/ferris-api/src/desk/search.rs:44`
  Quote: `const CATEGORY_DOCTYPES: &[&str] = &["Page", "Web Page", "Report"];`
  Counter-evidence: `FerrisFramework/ferris-website/src/doctypes.rs:52`
  Quote: `DoctypeMeta::new("Web Page", MODULE)`
  Counter-evidence (the guard that does not see it): `FerrisCore/ferris-api/tests/architecture.rs:14`
  Quote: `for forbidden in [`
  Why: `Page` and `Report` are Core DocTypes, but `Web Page` is declared by `ferris-website` in the sibling repository. Core is keying behaviour to a vertical it cannot depend on, and the manifest guard cannot catch a string.
  Fix: let the declaring crate set a metadata flag (`in_global_search` + a search category) and have search read the flag; delete the name list.

**Desk UI in the API?** Yes, in the sense of behaviour, not dependency: the API builds Desk navigation view models (`DeskLayout`/`DeskModule`/`DeskIcon`), the SPA route template (`desk/search.rs:62`), per-user Desk shell state (`panel`), dashboard editor affordances (`editable`/`customized`) and action-dialog semantics (`refresh`/`close` in `action/outcome.rs:18-23`). None of these modules import a UI crate (no `leptos`/`web-sys`/`js-sys` in `ferris-api/Cargo.toml` or `src/`); the wire *types* correctly live in `ferris-schema::contract`. So the leak is responsibility, not dependency: the Desk shell belongs in its own crate (F1), not in the generic REST layer.

## 5. Duplication and overlapping ownership

### Ownership verdict for the eight concerns

| Concern | Current owner | Verdict |
|---|---|---|
| Desk layout (`desk/layout.rs`) | `ferris-api` | Server-side composition of `/api/modules` is legitimate API work, but it is Desk-shell work and should travel with the extracted crate (F1). Keep; remove the dead entry points (F9). |
| Widgets (`widgets/*`) | `ferris-api` (row store) + `ferris-core::ui_extensions` (registry) + `ferris-schema::contract` (wire) | Correct three-layer split; the duplication is in the conversions (F4), not the ownership. |
| Actions (`action/*`) | `ferris-api` | Correct: it is the HTTP/method-registry seam over `MethodRegistry` and `DocStore`. |
| Tags (`tags/*`) | `ferris-api` | Acceptable: `Tag`/`Tag Link` are Core DocTypes and the service is a document-lifecycle hook. It has no HTTP surface, so it could live beside the document engine; not worth a move today. |
| GraphQL (`graphql/*`) | `ferris-api` | Correct as an API surface (documented, no Desk consumer). Fix the parser/pagination and shrink the public re-exports; do not move. |
| Session (`session/*`) | `ferris-api` routes over `ferris-auth` | Correct split; `start_session` is the single login tail. |
| OAuth (`oauth/*`) | routes in `ferris-api`, flow in `ferris-auth` | Correct split, but account policy belongs in `ferris-auth` (F17) and the error mapper must be shared (F8). |
| Report filters (`report_filters.rs`, outside front) | `ferris-api` hook over `ferris-schema::report_filters` | Correct: `Report` is declared in `ferris-schema/src/doctypes/views.rs:12`, and the hook is installed by the server. 51-line shim, no finding. |

### Concrete duplicated pairs

- `src/ui.rs:162` owns `style_spec`; `src/dashboard_layout/layout.rs:52` owns an identical `style_spec`; `src/widgets/model.rs:287` owns `contract_style`. Three owners for one projection, while `ui.rs:159` says it is "named here once".
- `src/ui.rs:238` builds `contract::WidgetDef` from the registry; `src/widgets/model.rs:220` builds the same type from a stored row. The param and style field lists are copied line for line.
- `src/oauth/routes.rs:460` owns `error_response`; `src/router/error.rs:10` owns `error_response`. Two status tables, two body shapes.
- `src/session/support.rs:161` and `:189` build the same public-user object twice.
- `src/dashboard_layout/mod.rs:8` (shared) vs `src/dashboard_layout/layout.rs:25` (per-user): two contracts for one key.
- `src/desk/layout.rs:50,91,204` duplicate the live `load_layout_for` / `load_layout_localized_for` / `layout_from_pages` paths for callers that do not exist.
- `src/action.rs:38-42` re-publishes the context/outcome helpers that only `action.rs` itself calls.

### What is *not* duplicated (the prior report's F-09 is wrong)

`desk::layout` (workspace icons) and `dashboard_layout*` (widget boards) are different concepts: workspace navigation versus widget placement. `panel::layout` calls `desk::load_layout_for` rather than rebuilding it (`panel/layout.rs:109`). The app-dashboard and document-dashboard backings deliberately share one placement rule — `dashboard_layout/mod.rs:58` exports `normalize_widgets`/`sanitize_widgets`, and `dashboard_layout_doc.rs:47` consumes them — so the same widget list cannot be laid out differently. `dashboard_settings` is a global style singleton, not a layout (`dashboard_settings.rs:20-29`). The real problem is the module sprawl and the contradictory contract (F2), not four concurrent implementations of one rule. `workspace_store.rs` (1,806 lines) is the actual Desk-layout persistence monolith, but it is outside this front and its split must be coordinated with `core-api-root`.

## 6. Proposed target structure

```
ferris-desk-api/                  (new Core crate; implements ferris_api::Module)
  desk/
    mod.rs                        (/api/modules, /api/search surface)
    layout/
      mod.rs                      re-exports only
      grid.rs                     seed + folder grouping
      arrange.rs                  saved placements over seed
      localize.rs                 label translation
    modules.rs
    search.rs
    tests.rs
  panel/
    mod.rs                        surface only
    context.rs
    events.rs
    layout.rs
    notifications.rs
    settings.rs
  dashboard/
    mod.rs                        one owner for the dashboard family
    app.rs                        app (owner, id) backing  (from dashboard_layout/)
    document.rs                   document-format backing   (from dashboard_layout_doc.rs)
    settings.rs                   global style             (from dashboard_settings.rs)
    catalog.rs                    Dashboard DocType feed    (from dashboards/)
    placement.rs                  normalize/sanitize, one rule
  widgets/
    mod.rs                        surface only
    store.rs                      sync/read/script endpoints
    convert.rs                    one WidgetDef/StyleSpec projection
  ui/                             /api/ui-extensions feed
  workspaces/                     workspace_store + workspace_pages, split by concern
```

Moves and visibility:

1. `ferris-api` keeps document REST, `authz/`, `Module`, `notify`, `action`,
   `tags`, `graphql`, `session`, `oauth`, `report_filters`.
2. Fold `action.rs` → `action/mod.rs`; `session.rs` → `session/mod.rs` +
   `handlers.rs`; `dashboards.rs`/`report_filters.rs`/`doctype_admin.rs` →
   `Name/mod.rs` (F10).
3. Delete the dead public surface (F9); make `desk` entry points `pub(crate)`
   except the four with real consumers.
4. One conversion module for `StyleSpec`/`WidgetDef` (F4).
5. `graphql`: integer tokens, push/pop depth, introspection alias map (F5-F7).
6. OAuth: shared `error_response`; account policy moved to `ferris-auth` (F8, F17).

## 7. Risks and open questions

- **F1 is cross-repo and large.** `ferris-server` mounts these routes today
  (`router/build.rs:901`, `router/routes.rs`); extracting the crate is a
  Core-first change, and `Module` composition was designed for exactly this but
  the Desk shell is not a vertical. Confirm the owner wants a new crate rather
  than an explicit "API is the Desk backend" contract.
- **F2 needs a product decision.** The code, tests and API-10 note say per-user;
  `mod.rs`, `access.rs`, the test comment and the published docs say shared.
  This audit assumes the code is authoritative; if the product decision is
  actually shared, the fix is the reverse (revert `layout_name` and the
  per-user tests). Do not "fix the docs" before the owner answers.
- **F3's flag does not exist yet.** `in_global_search` is a boolean on
  `DoctypeMeta`; a "category" needs a schema field (or the client can derive
  `kind` from `in_global_search`), and `ferris-website` must declare it.
- **F5/F6 change accepted input.** Fixing the depth counter admits previously
  rejected wide queries; fixing integer tokens admits working pagination. Both
  need regression tests that fail before and pass after.
- **`desk/layout.rs` and `oauth/routes.rs` are close to the 600-line rule**
  (534 and 491) but under it; splitting them is optional and was not treated as
  a gate.
- **Not verified:** no compile, clippy or test run (read-only audit). The
  `graphql` float/`as_u64` conclusion is from reading `serde_json` semantics
  and the lexer, not from executing a query; a one-line test would confirm it.
- **Parents outside the front:** `action.rs`, `session.rs`, `widgets/mod.rs`,
  `tags/mod.rs`, `dashboards.rs`, `report_filters.rs` and `doctype_admin.rs`
  belong to other fronts; F10/F11 must be applied there, not duplicated.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/action/context.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/action/outcome.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/action/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout/seed.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_layout/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/desk/layout.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/desk/search.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/graphql/execution.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/graphql/handler.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/graphql/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/graphql/parser.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/oauth/routes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/panel/context.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/panel/events.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/panel/layout.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/panel/settings.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/panel/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/session/support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/tags/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/widgets/model.rs
