# ferris-api/router-1 — architecture audit

## 1. Scope

The HTTP adapter half of `ferris-api`: every handler under
`FerrisCore/ferris-api/src/router/` that translates an axum request into a
domain call plus a status, the shared `ApiState`, the `ferris_core::Error` →
HTTP mapping, the `User Permission` admin surface, the widget asset endpoints
and the integration-test harness with its focused suites.

22 files, 4420 LOC (8 handlers/state files, 14 test files). The slice is wired
in as `pub mod router` (`ferris-api/src/lib.rs:42`) and re-exported at
`ferris-api/src/lib.rs:95`; the composition root calls
`ferris_api::api_router_with_modules` (`ferris-server/src/router/build.rs:589`)
and then layers `bind_ambient_user`, `require_auth_or_device`,
`bind_client_identity` and `bind_request_context` **outside** it
(`ferris-server/src/router/build.rs:611-628`).

Not in this front, read only as wiring context: the route table itself
(`router/routes.rs`, `router/doctype.rs`, `router/methods.rs`, `router/versions.rs`,
`router/locale.rs`, `router/role_permissions.rs` and 8 test modules belong to the
sibling router-2 front). Claims about them below are local to the cited lines.

**Verdict.** The seam is clean in three of the four questions the front asks.
*Route table*: one table, one owner (`routes.rs:125-406`; the second, smaller
table was deliberately deleted, `routes.rs:40-47`). *Error mapping*: one owner,
`error_response` (`router/error.rs:10`), reused by four framework crates
(`ferris-print`, `ferris-email`, `ferris-report`, `ferris-server`).
*Middleware*: the crate owns exactly one layer (CSRF, `routes.rs:111-115`) and
delegates authentication to the host, as `AGENTS.md` §2 requires. *Identity* is
not clean: the caller reaches handlers over two channels — the
`AuthenticatedUser` extractor and a `tokio` task-local owned by
`ferris-document` — and the only thing that makes them agree is a layer in a
third crate.

## 2. Published API surface

| Item | Defined at | Consumers (grep) |
|---|---|---|
| `error_response(Error) -> Response` | `router/error.rs:10` | `ferris-print/src/http/mod.rs:59`, `ferris-email/src/http.rs:431`, `ferris-report/src/http.rs:183`, `ferris-server/src/router/console.rs:314`, `ferris-server/src/router/scripts/mod.rs:178`, in-crate `preferences.rs:49` |
| `RequestLocale` (extractor) | `router/locale.rs:24` | `panel/layout.rs:18`, `desk/layout.rs:16`, `router/action.rs:22` |
| `api_router_with_app_state` | `routes.rs:58` | no production caller; test-only path |
| `api_router_with_modules` | `routes.rs:75` | `ferris-server/src/router/build.rs:589`, `ferris-server/src/router/tests/modules.rs:71`, `router/tests/harness.rs:112` |
| `ApiState` | `router/state.rs:13` | `api_keys.rs:74`, `dashboard_settings.rs:55`, `router/tests/harness.rs:84`, the host's `app_state` |
| `versions::{FieldDiff, RestoreResult, VersionEntry, VersionHistory, history, restore_at}` | `router/mod.rs:21` | only `restore_at` (`ferris-server/src/router/base_methods/data.rs:129`); the other five have no consumer outside `versions.rs` |

`UserPermissionRuleView` (`router/user_permissions.rs:51`) is declared `pub`
inside the private `mod user_permissions;` (`router/mod.rs:13`), so it is not
nameable by any consumer; it exists only as a serialization shape.

The handlers are `pub(super)` by design: the only public nouns of this slice are
`ApiState`, the two constructors, `RequestLocale`, `error_response` and the
`versions` re-exports.

## 3. Internal structure map

```
src/router/
  mod.rs                 24   children + 5 public re-exports; no logic          (rule-compliant)
  action.rs              90   GET /api/actions; POST /api/action/{doctype}/{action}; /api/action/global/{action}
  doctype_admin.rs      142   POST/PUT/DELETE /api/doctype[/{name}]; /api/doctype/fieldtypes; /modules
  error.rs              145   Error -> status + ApiError body + 2 unit tests
  resource.rs           283   15 generic handlers (list/get/create/update/patch/delete/submit/cancel/
                              amend/restore/single/rename) — all delegation, no inline policy
  state.rs              105   ApiState (8 pub fields) + 6 per-concern builders
  user_permissions.rs   422   3 handlers, 3 DTOs, 5 helpers, 2 tests — largest file of the slice
  widget_assets.rs       53   GET /api/widgets/{app}/{name}/script.js|style.css
  tests/                      harness (318) + 13 suites (2838)
```

Layout rule: satisfied. `router/` is a folder with `mod.rs` and leaf files, no
`router.rs` beside it (verified by listing `src/`), and `mod.rs` declares only
children plus the public surface. `tests/` repeats the pattern correctly. The
422-line `user_permissions.rs` is a leaf with one cohesive surface, so the
600-line/several-concerns rule does not require a split.

The slice's route ownership is not fully internal: `/api/auth/login`,
`/logout`, `/logout-all`, `/preferences`, `/sessions`, `/sessions/{id}` and
`/password` are handlers owned by this crate but routed only in
`ferris-server/src/router/build.rs:486-552`, and the harness re-declares them
(`router/tests/harness.rs:115-158`). `api_routes` mounts only
`/api/auth/password-policy` and the three MFA routes (`routes.rs:390-398`).

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | layering | `router/doctype_admin.rs:32`, `router/action.rs:45`, `src/action.rs:153`, `store/meta.rs:125` | The caller identity travels on two channels; the engine uses the ambient one |
| F2 | P2 | contract-drift | `routes.rs:49-57`, `tests/harness.rs:112` | The router is published unauthenticated; the mandatory auth layer exists only in comments |
| F3 | P2 | fragmentation | `routes.rs:390-398`, `build.rs:486-552`, `tests/harness.rs:115-158` | Handlers owned here, routes owned by the host and duplicated by the harness |
| F4 | P2 | error-handling | `router/error.rs:73,75-79` | Non-exhaustive mapping: a new `Error` variant becomes a silent 500; the code field is status-derived |
| F5 | P2 | error-handling | `router/doctype_admin.rs:33`, `router/widget_assets.rs:24` | Two error encodings: JSON `ApiError` and plain text |
| F6 | P2 | duplication | `router/doctype_admin.rs:93`, `router/role_permissions.rs:27` | Two definitions of "administrator": {System Manager} vs {System Manager, Administrator} |
| F7 | P2 | coupling | `router/state.rs:13-41,44-55` | `ApiState` is an 8-field public bag whose `new()` is a half-built production state |
| F8 | P2 | contract-drift | `router/resource.rs:21-25,125-134` | Optimistic concurrency is per-route: 5 of 10 write handlers accept `expected_version`, `PATCH` does not |
| F9 | P2 | dead-code | `router/mod.rs:21` | Five of six re-exported `versions` items have no consumer |
| F10 | P2 | test-gap | `tests/conditional_rules.rs:75`, `tests/harness.rs:112` | No HTTP test for the four `doctype_admin` handlers; the suite fakes a second identity |
| F11 | P3 | dead-code | `router/user_permissions.rs:134` | `required(value, _field)` — the field name parameter is never used |
| F12 | P3 | layering | `router/widget_assets.rs:17-40`, `widgets/mod.rs:245-252` | The only authorization on widget code is the row's `enabled` flag |
| F13 | P3 | dead-code | `router/mod.rs:13`, `router/user_permissions.rs:51` | `pub` item in a private module is unreachable |

- **F1 [P1] The caller identity travels on two channels** — `FerrisCore/ferris-api/src/router/action.rs:45`, `FerrisCore/ferris-api/src/action.rs:153`, `FerrisCore/ferris-api/src/router/doctype_admin.rs:32`, `FerrisCore/ferris-api/src/store/meta.rs:125`
  Quote: `    AuthenticatedUser(user): AuthenticatedUser,`
  Quote: `            let document = DocStore::get(pool, doctype, name).await?;`
  Quote: `    let Some(user) = ferris_document::current_user() else {`
  Quote: `    ctx.user = ferris_document::current_user();`
  Why: `run_document` (`router/action.rs:43-64`) authorises the *action policy* as the extractor user (`:45`) and then `crate::action::execute_document` loads the document as the ambient user (`src/action.rs:153` → `store/meta.rs:125`); the four `doctype_admin` handlers read only the ambient user (`:32`, `:47`, `:66`, `:90`). The two identities agree only because `ferris-server/src/router/auth_layers.rs:35` wraps the whole request in `with_user` — a dependency on a task-local in `ferris-document` and on a middleware in `ferris-server` that is invisible in every handler signature. The divergence is not theoretical: `router/tests/versions.rs:148-152` sends a `System Manager` session and expects `403` because the ambient user is `mallory@local` with no roles — the extractor identity is irrelevant there. `Aggregate`, in the same `/api/resource/{doctype}` family, does the opposite and passes the user explicitly (`aggregate.rs:327,393`), so the crate already has two working patterns for one concept.
  Fix: pick the explicit one. Handlers take `AuthenticatedUser`; `DocStore` methods take `&User` (they already take pool/doctype/name) and stop reading `CURRENT_USER` on request paths; keep the task-local for jobs, plugins and realtime, where there is no extractor. One `identity` adapter, at the router edge, scopes the engine call when a caller genuinely needs the ambient contract.

- **F2 [P2] Authentication is a comment, not a construct** — `FerrisCore/ferris-api/src/router/routes.rs:49-57`, `FerrisCore/ferris-api/src/router/tests/harness.rs:112`
  Quote: `/// This allows embedding the API router in a larger application state.`
  Why: `api_router_with_app_state` and `api_router_with_modules` are `pub`; the router they return has CSRF but no authentication, and its doc comment offers "embedding the API router in a larger application state" without stating that a caller must add `require_auth` *and* `bind_ambient_user` (`build.rs:618-622`). A consumer that follows the doc gets an open API whose writes are denied by the engine — two opposite failure modes with no compiler help. `AGENTS.md` §2 makes the host the owner of auth, so mounting the layer here would be wrong; the defect is that the obligation is unrepresentable.
  Fix: return a distinct type (`AuthenticatedApi`) that only the composition root can finish building, or rename the unauthenticated constructor and add a doctest that mounts it without a gate and asserts `401`.

- **F3 [P2] Route ownership is split between crate, host and harness** — `FerrisCore/ferris-api/src/router/routes.rs:396`, `FerrisFramework/ferris-server/src/router/build.rs:530`, `FerrisCore/ferris-api/src/router/tests/harness.rs:140`
  Why: the `session`, `preferences` and `auth_sessions` handlers live in this crate, but their paths are assigned in `ferris-server` (`build.rs:486-552`) and re-declared, by hand, in the test harness (`harness.rs:115-158`). Three files must agree on a path and nothing checks it; the harness already omits the email-verification and invitation routes that the server mounts (`build.rs:559-574`).
  Fix: the crate publishes its own auth route set (a `pub fn auth_routes()` next to `api_routes`), the host decides only whether to mount it, and the harness calls the same function.

- **F4 [P2] The error mapping is exhaustive in intent, not in code** — `FerrisCore/ferris-api/src/router/error.rs:73`, `:75-79`
  Quote: `        _ => StatusCode::INTERNAL_SERVER_ERROR,`
  Quote: `        .canonical_reason()`
  Why: `ferris_core::Error` is **not** `#[non_exhaustive]`, so an exhaustive match would make every new variant a compile error in the one crate that promises to map it; the `_` arm removes that pressure and turns a new 4xx-class variant into a 500. The `error` field is derived from the HTTP reason (`"not_found"`, `"bad_request"`), so `DocumentError::NotFound`, `SchemaError::DocTypeNotFound` and `AuthError::NotFound` are indistinguishable to a client even though the taxonomy distinguishes them.
  Fix: an explicit arm per variant (or `Error::code()` in Core) and a stable `code`, keeping the status as the outer contract, plus a table-driven test per arm.

- **F5 [P2] Two error encodings on the same router** — `FerrisCore/ferris-api/src/router/doctype_admin.rs:33`, `FerrisCore/ferris-api/src/router/widget_assets.rs:24`
  Quote: `        return (StatusCode::UNAUTHORIZED, "authentication required").into_response();`
  Quote: `            || (StatusCode::NOT_FOUND, "widget script not found").into_response(),`
  Why: every other handler answers `{"error","message"}` (`error.rs:95`); these six sites answer a bare string. The hand-written 401 also duplicates the auth gate's answer in a different shape, and is reachable only when the gate is missing — i.e. in exactly the embedding F2 warns about.
  Fix: `Error::Auth` / `DocumentError::NotFound` through `error_response`.

- **F6 [P2] Two definitions of "administrator" in one router** — `FerrisCore/ferris-api/src/router/doctype_admin.rs:93`, `FerrisCore/ferris-api/src/router/role_permissions.rs:27`
  Quote: `    if !user.has_role(SYSTEM_MANAGER_ROLE) {`
  Quote: `    user.0.has_role("System Manager") || user.0.has_role("Administrator")`
  Why: the builder catalogue (`doctype_admin.rs:89-102`) and `crate::doctype_admin::require_admin` (`src/doctype_admin.rs:41-49`) admit only `System Manager`; role and user permissions admit `Administrator` too. So an `Administrator` can rewrite DocPerms but cannot open the DocType builder or list `/api/doctype/fieldtypes`. The catalogue doc's claim that it mirrors create/update (`:85-86`) holds — both are narrower than the sibling permission surface, through no stated reason.
  Fix: one `is_metadata_admin` predicate beside `is_permissions_admin`, used by all four gates, with the role set decided once.

- **F7 [P2] `ApiState` is a public bag with a half-built default** — `FerrisCore/ferris-api/src/router/state.rs:13-41`, `:44-55`
  Quote: `pub struct ApiState {`
  Why: eight public fields (pool, methods, i18n, policy_path, mfa, features, openapi_fragments, handles) mix storage, the method registry, translations, operator policy, MFA config, runtime feature flags, OpenAPI aggregation and job handles; every module of the crate reaches into whichever field it needs (`api_keys.rs:74`, `dashboard_settings.rs:55`). `new(pool)` returns an empty `MethodRegistry`, default `FeatureFlags` (all-true, `features.rs:57-71`) and no policy path, so a host that forgets a builder silently mounts every feature route and leaves `/api/method/*` with no registered method to resolve.
  Fix: keep one struct for the composition root but construct it from a single `from_config`, and give the route table an explicit `features` argument instead of reading it back out of state.

- **F8 [P2] Optimistic concurrency is opt-in per route** — `FerrisCore/ferris-api/src/router/resource.rs:21-25`, `:125-134`
  Quote: `    expected_version: Option<String>,`
  Quote: `pub(super) async fn patch(`
  Why: `update`, `remove`, `submit`, `cancel` and `save_single` accept `?expected_version=` and forward it to the engine; `patch` (a write with the same validation and permission path), `amend`, `rename` and `restore` do not. The precondition type is private to this file, so no other route (data import, workspace pages) can reuse it. A client cannot assume "every write takes a version".
  Fix: a shared `WritePrecondition` extractor used by every mutating handler that writes an existing document (rename and restore included), or a documented exclusion per route with a test.

- **F9 [P2] Published but unconsumed `versions` types** — `FerrisCore/ferris-api/src/router/mod.rs:21`
  Quote: `pub use versions::{FieldDiff, RestoreResult, VersionEntry, VersionHistory, history, restore_at};`
  Why: `grep -rn "VersionHistory\|VersionEntry\|FieldDiff\|RestoreResult"` across `FerrisCore` and `FerrisFramework` returns only `mod.rs:21` and the definitions in `versions.rs`; `history(` is used only inside `versions.rs`. Re-exporting them advertises a document-history API this crate does not actually serve to any consumer.
  Fix: export `restore_at` only (the one used by `ferris-server/src/router/base_methods/data.rs:129`); keep the rest private to the route.

- **F10 [P2] The route-level auth boundary is not tested** — `FerrisCore/ferris-api/src/router/tests/harness.rs:112`, `FerrisCore/ferris-api/src/router/tests/conditional_rules.rs:75`
  Quote: `    let guarded_api = super::super::api_router_with_modules(state.clone(), modules).layer(`
  Quote: `    let mut user = ferris_auth::User::system_user("user-1".to_string(), "User 1".to_string());`
  Why: `grep -rn "fieldtypes\|api/doctype\"" router/tests/` returns nothing, so the four ambient handlers and the only hand-written 401 have no HTTP test. The harness mounts `require_auth` but not `bind_ambient_user`, so the ambient suites wrap requests in `with_user(Some(fake))` with an identity unrelated to the logged-in session (`conditional_rules.rs:74-79` logs in as `system_manager@harness.local` and scopes `user-1`); the suite therefore cannot detect a divergence between the two channels, which is F1's failure mode.
  Fix: mount the production binding in the harness (one helper mirroring `build.rs:618`) and add builder tests for create/update/delete/fieldtypes, including the unauthenticated 401.

- **F11 [P3] Dead parameter in the user-permission validator** — `FerrisCore/ferris-api/src/router/user_permissions.rs:134`
  Quote: `fn required(value: &str, _field: &str) -> Option<String> {`
  Every caller passes `"user"`/`"allow"`/`"for_value"` and the value is ignored; the error text is written at each call site instead. Drop the argument.

- **F12 [P3] Widget code is gated by `enabled`, not by permissions** — `FerrisCore/ferris-api/src/router/widget_assets.rs:17-40`, `FerrisCore/ferris-api/src/widgets/mod.rs:248`
  `script_by_name` / `stylesheet_by_name` check only that the row exists and is enabled; no `DocPerm` or `Read` check runs, unlike every other data route in this slice. The content is browser code, so this is likely a deliberate public read; it is still an authorization decision taken in a storage helper rather than declared by the route, and it is not documented as public in `routes.rs:223-227`.

- **F13 [P3] `pub` type in a private module** — `FerrisCore/ferris-api/src/router/mod.rs:13`, `FerrisCore/ferris-api/src/router/user_permissions.rs:51`
  `mod user_permissions;` is private and the type is never re-exported, so `pub struct UserPermissionRuleView` cannot be named by any consumer. Make it `pub(super)` or `pub(crate)` so the visibility states the truth.

## 5. Duplication and overlapping ownership

- **Identity — two owners.** `ferris_auth::middleware::AuthenticatedUser` owns
  the request identity; `ferris_document::CURRENT_USER` owns the engine identity
  (`ferris-document/src/auth.rs:20-22,126-128`); `ferris-server`'s
  `bind_ambient_user` (`auth_layers.rs:35`) is the only join. Details in F1.
- **Error mapping — one owner, three producers.** `router/error.rs` owns
  `Error` → status and is reused by four crates (F4); but `ApiError` bodies are
  also hand-built outside it — `session/support.rs:318` (JSON, custom label),
  `oauth/routes.rs:445` (`oauth_refused`), `preferences.rs:87` (plain text).
  The body shape is shared, the label vocabulary is not.
- **Administrator predicate — two role sets, three predicates.** `is_permissions_admin`
  (`role_permissions.rs:26-28`, {SM, Administrator}) and `require_admin`
  (`src/doctype_admin.rs:41-49`) plus `may_read_catalogue`
  (`router/doctype_admin.rs:89-102`, {SM}) — F6.
- **Versioning — no owner at the HTTP edge.** There is no `/api/v1` segment and
  no version header (`grep -rn "api-version\|/api/v[0-9]" ferris-api/src
  ferris-server/src` → no match). Three unrelated things are called "version":
  the workspace/WIT version (`AGENTS.md` §2), the document write log
  (`router/versions.rs`, sibling front) and the per-document optimistic
  precondition (`router/resource.rs:21-25`, F8). The HTTP contract itself is
  unversioned; that is consistent with the 0.x policy but means a breaking
  route change has no side-by-side path.
- **Route table — one owner for the generic surface** (`routes.rs`, with the
  duplicate table recorded as removed at `routes.rs:40-47`), plus a second
  owner for `/api/auth/**` in the host (F3) and per-module `mount()` prefixes
  composed by the root.
- Correct and not to be disturbed: `reject_doctype_metadata_write`
  (`resource.rs:140-147`) is the single guard against writing a `DocType` row
  through the generic route, used by both `remove` and `rename`; and
  `user_permissions` imports `is_permissions_admin` from its sibling
  (`user_permissions.rs:42`) instead of re-implementing it.

## 6. Proposed target structure

```
src/router/
  mod.rs                 children + public surface only
  state.rs               ApiState built by one from_config; features passed to the table,
                         not read back from state; fields pub(crate) + accessors
  identity.rs            one adapter from AuthenticatedUser to the engine call
                         (scopes with_user only where the ambient contract is required)
  auth_routes.rs         the /api/auth/** route set this crate's handlers own (F3)
  error.rs               exhaustive Error -> (status, code); no wildcard arm
  action.rs              takes AuthenticatedUser; DocStore calls take &User
  doctype_admin.rs       takes AuthenticatedUser; one is_metadata_admin gate
  resource.rs            takes AuthenticatedUser; WritePrecondition on every existing-doc write
  user_permissions.rs    unchanged leaf; pub(crate) view type
  widget_assets.rs       explicit public-read decision documented at the route
  tests/                 harness mounts the production layer stack (bind_ambient_user)
                         and calls the crate's auth_routes()
```

No visibility widening is needed; the two constructors stay public, but the
unauthenticated one is renamed or wrapped so its precondition is a type (F2).

## 7. Risks and open questions

- **The fix for F1 crosses crates.** Passing `&User` through `DocStore` touches
  `ferris-api` only, but removing `CURRENT_USER` from request paths also touches
  `ferris-server` (the layer) and the test harness; the task-local must stay for
  jobs, plugins and realtime. Coordinate with the `ferris-document` front.
- **`AGENTS.md` is silent, not wrong, on F2/F3.** The contract says a module
  never mounts auth and that the server is the composition root; it does not say
  how the API router declares its required wrapper, nor who owns `/api/auth/**`.
  Reported as contract gaps, not as code contradicting the contract.
- **`policy_path` (not a finding).** `state.policy_path` is threaded into
  `router/role_permissions.rs:94,130`, `router/doctype.rs:188` and
  `router/doctype_admin.rs:74` but not into DocType create/update, which do not
  take it at all (`src/doctype_admin.rs:157,181`). Whether a newly created
  DocType's policies take effect before the next boot is a domain question for
  the `doctype_admin` front; not decided here.
- **Mixed layout outside this slice.** `src/doctype_admin.rs` sits beside
  `src/doctype_admin/` (delete.rs, delete/tests.rs) — the layout pattern the
  README forbids. Out of this front; flagged for the root front.
- **Not verified.** No build, clippy or test run (audit phase forbids it), so
  every claim is static. Cross-front files (`routes.rs`, `aggregate.rs`,
  `store/meta.rs`, `src/doctype_admin.rs`, `role_permissions.rs`,
  `ferris-server`'s `build.rs`/`auth_layers.rs`) were read only at the cited
  lines, not in full.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/action.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/doctype_admin.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/error.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/resource.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/state.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/user_permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/widget_assets.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/action.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/aggregate.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/conditional_rules.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/csrf.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/desired_state.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/errors.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/features.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/harness.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/link_filters.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/password_policy.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/preferences.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/search.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/user_permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/versions.rs
