# FerrisCore/ferris-api/src-root-1a — architecture audit

## 1. Scope

Ten root modules of `ferris-api`, the REST façade of FerrisCore: 3 799 lines in
the front, plus the children those roots declare (`action/` 928 lines,
`doctype_admin/delete.rs` 416), for 5 143 lines of the module tree under review.

| Root | Lines | Children (not in this front's coverage) |
|---|---:|---|
| `lib.rs` | 121 | — |
| `action.rs` | 530 | `context` 104, `facts` 153, `outcome` 118, `params` 145, `tests` 408 |
| `api_keys.rs` | 269 | — |
| `auth_sessions.rs` | 319 | — |
| `collab.rs` | 472 | — |
| `dashboard_settings.rs` | 183 | — |
| `desired_state.rs` | 557 | — |
| `doctype_admin.rs` | 446 | `delete` 416 |
| `form_tours.rs` | 371 | — |
| `method.rs` | 531 | — |

Crate contract (`FerrisCore/AGENTS.md` §2): `ferris-api` is "REST façade, `authz/`,
the native `Module` contract, notification port (`notify::Notifier`)". It is the
only Core crate that depends on **all five** lower crates at once (`ferris-core`,
`ferris-db`, `ferris-schema`, `ferris-document`, `ferris-auth`) plus the HTTP
session stack (`axum`, `axum-login`, `tower-sessions`) — `ferris-api/Cargo.toml:14-31`.
That position is the reason this front is the one that answers whether the crate
is a world or an aggregation layer.

Wiring: `lib.rs` declares 54 public modules and re-exports 33 groups of items;
the composition root mounts `api_router_with_modules` (`FerrisFramework/ferris-server/src/router/build.rs:589`)
and 69 Framework files reference `ferris_api::` (218 occurrences).

## 2. Published API surface

What this slice publishes, and who actually consumes it (grep + read, not
inferred):

| Item | Declared at | Consumers |
|---|---|---|
| `MethodRegistry`, `MethodHandler`, `MethodPolicy`, `call`, `call_next` | `method.rs:33,80,113` | `router/methods.rs:22,91`; `rpc.rs:128`; `action.rs:375`; `FerrisFramework/ferris-server/src/app_hooks.rs:500`; `app_schedules.rs:431`; `router/method_bridge.rs:37`; `ferris-wasm/src/host/imports/data.rs:387`; `ferris-files/src/http.rs:145` |
| `execute_document`, `execute_global`, `ActionOutcome`, `ActionRequest`, `localize_actions`, `MAX_SELECTION`, `RESERVED_DOCTYPE` | `action.rs:54,60,70,101,220,286`; `action/outcome.rs:15` | `router/action.rs:35,55,79`; `router/doctype.rs:113`; `router/tests/action.rs:351` |
| `list_assignments` … `remove_share` (9 handlers) | `collab.rs:78-358` | `router/routes.rs:319-340` only (crate-internal) |
| `list_api_keys`, `create_api_key`, `delete_api_key` | `api_keys.rs:72,91,130` | `FerrisFramework/ferris-server/src/router/build.rs:536-542` |
| `list_sessions`, `delete_session`, `change_password`, `SessionInfo` | `auth_sessions.rs:49,110,151,194` | `FerrisFramework/ferris-server/src/router/build.rs:546-555` |
| `get_dashboard_settings`, `put_dashboard_settings` | `dashboard_settings.rs:108,131` | `router/routes.rs:298-299` only |
| `DesiredState`, `DesiredStateStore`, `PublishOutcome` | `desired_state.rs:59,108,124` | **none outside the module**; re-exported at `lib.rs:73`, handlers are `pub(crate)` (`desired_state.rs:245,268,302,313`) and mounted at `router/routes.rs:231-237` |
| `doctype_admin::{create, update, delete, DeletionReport}` | `doctype_admin.rs:18,157,181`; `doctype_admin/delete.rs:30,316` | `router/doctype_admin.rs:35,50,69` only |
| `form_tours::{list, tours, validate_tour}` | `form_tours.rs:55,71,124` | `list` at `router/routes.rs:199`; `validate_tour` at `FerrisFramework/ferris-server/src/form_tour_hooks.rs:48` |
| `ferris_schema::contract` (re-export) | `lib.rs:121` | every Framework crate that needs the wire contract without depending on `ferris-schema` |

Three of the ten roots publish nothing an outside crate calls: `collab`,
`dashboard_settings`, `doctype_admin` are reached only by `router/`. Two roots
(`api_keys`, `auth_sessions`) publish handlers whose **routes** are not in this
crate's own router (finding F2). One root (`desired_state`) publishes a store
that no workspace crate uses.

## 3. Internal structure map

```
src/
  lib.rs                       121  54 pub mod + 33 pub use; no private interior but `service`
  action.rs                    530  HTTP-free execution policy for stored DocType Actions
    action/context.rs          104    request kind × row scope matrix
    action/facts.rs            153    rule facts (roles, can_*, doc fields) + custom perms
    action/params.rs           145    WidgetParam argument validation
    action/outcome.rs          118    wire envelope normalization
    action/tests.rs            408    rule/param/outcome tests
  api_keys.rs                  269  API-key HTTP lifecycle (create/list/revoke)
  auth_sessions.rs             319  session list/revoke + password change
  collab.rs                    472  assignments / attachments / shares HTTP
  dashboard_settings.rs        183  global dashboard style singleton
  desired_state.rs             557  edge-agent desired-state store + conditional-GET pull
  doctype_admin.rs             446  runtime DocType create/update (validation + DDL)
    doctype_admin/delete.rs    416    runtime DocType delete + 20-table cascade
  form_tours.rs                371  Form Tour read + validation
  method.rs                    531  ordered method-override chain + policy
```

Facts worth stating before the findings:

- **Layout.** `action` and `doctype_admin` are `Name.rs` + `Name/` with **no
  `mod.rs`** (`action.rs:23` `mod context;`, `doctype_admin.rs:16` `mod delete;`).
  Five of the crate's 19 folders use that shape (`action`, `dashboards`,
  `doctype_admin`, `report_filters`, `session`); the other 14 use `mod.rs`.
- **Tests live in the files.** Seven of the eight roots with tests carry an
  inline `#[cfg(test)] mod tests` (see F11); only `action.rs:530` delegates to
  `action/tests.rs`.
- **No file in this front exceeds 600 lines**; the two "large" units are folders.
  `desired_state.rs` (557) and `method.rs` (531) are the closest.
- **The auth surface is split across six roots** of this crate: `session.rs`
  (856, out of front), `auth_sessions.rs`, `api_keys.rs`, `mfa.rs`,
  `recovery.rs`, `oauth/`. `collab.rs` shares the `/api/engagement` prefix with
  `engagement.rs`, and three modules own dashboard state (`dashboard_layout/`,
  `dashboard_layout_doc.rs`, `dashboard_settings.rs`).

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P0 | layering / duplication | `FerrisCore/ferris-api/src/doctype_admin/delete.rs:56` | One constant enumerates the storage of ~20 tables owned by other subsystems (versions, workspaces, permissions, tours, scripts, reports, kanban, calendar, …) and deletes them with raw SQL. | Give each owner a `purge_for_doctype()` seam; `delete` composes them. |
| F2 | P1 | fragmentation / docs-drift | `FerrisCore/ferris-api/src/api_keys.rs:11` | The crate's published router does not mount its own auth handlers; the server adds them. | Mount the auth surface in `api_routes`, or publish a dedicated `auth_router()`. |
| F3 | P1 | layering | `FerrisCore/ferris-api/src/auth_sessions.rs:278` | Password-change policy (restamp current, revoke every other session) lives in the axum handler; `ferris-auth` owns sessions and passwords. | Move the operation into `ferris-auth` as a service; the handler maps it. |
| F4 | P1 | duplication | `FerrisCore/ferris-api/src/api_keys.rs:58` | A second `ApiKeyManager` can be built over the API pool when `AuthState` has none, while the middleware verifies with `AuthState::api_keys`. | One manager, created in `ferris-auth`/boot; refuse to serve keys without it. |
| F5 | P1 | layering | `FerrisCore/ferris-api/src/form_tours.rs:124` | A validation rule for the schema-owned `Form Tour` DocType lives in the REST crate and is installed by a server hook. | Move `validate_tour` to `ferris-schema`; keep the GET here. |
| F6 | P1 | fragmentation | `FerrisCore/ferris-api/src/desired_state.rs:1` | A pull-based edge-agent control plane sits in Core's REST façade, with its own DocType and a public store nobody uses. | Make it a Framework vertical/`Module`. |
| F7 | P1 | duplication | `FerrisCore/ferris-api/src/action/context.rs:90` | The "what a stored action accepts" matrix and the fact vocabulary are re-implemented here and mirrored in the Desk. | Move the matrix and fact names into the contract both sides read. |
| F8 | P1 | layering | `FerrisCore/ferris-api/src/lib.rs:49` | 54 of 56 modules are `pub`; the crate has no interior. | Private modules + explicit re-exports. |
| F9 | P2 | contract-drift | `lib.rs:121` | The crate re-exports `ferris_schema::contract` as its own wire contract. | Consumers depend on `ferris-schema`. |
| F10 | P2 | fragmentation | `action.rs:23`, `doctype_admin.rs:16` | `Name.rs` + `Name/` with no `mod.rs` (5/19 folders). | `Name/mod.rs` that only declares children and re-exports. |
| F11 | P2 | contract-drift | `api_keys.rs:177`, `auth_sessions.rs:294`, `collab.rs:390`, `desired_state.rs:363`, `doctype_admin.rs:237`, `form_tours.rs:243`, `method.rs:321` | Inline test suites; Core AGENTS §2 requires `Name/tests.rs`. | Move each suite to a child file. |
| F12 | P2 | duplication | `dashboard_settings.rs:84` vs `dashboard_layout/stored.rs:30` | Two copies of "read a system-owned dashboard row via panel context, default on error"; two `editable_for` gates. | One `dashboards/` module owning both rows. |
| F13 | P2 | duplication | `form_tours.rs:38` | Hardcoded 12-field system-column list; the engine has two canonical lists. | Expose the engine's system columns and use them. |
| F14 | P2 | layering | `api_keys.rs:141` | "Only the caller's own key" is enforced by listing and scanning in the handler; `ferris-auth` has no owner-scoped revoke. | `revoke_owned(user, id)` in `ferris-auth`. |
| F15 | P2 | test-gap | `dashboard_settings.rs:141` | The 403 branch and the reset path have no test anywhere. | Add handler tests for the gate and the empty-style reset. |
| F16 | P2 | duplication | `api_keys.rs:64` / `auth_sessions.rs:84` | Identical `no_store` helpers, duplicated in two roots. | One helper in the router layer. |
| F17 | P3 | naming | `collab.rs:1` | Named "collab" but serves the `/api/engagement` prefix next to `engagement.rs`. | Rename to `side_tables.rs` or fold into `engagement/`. |
| F18 | P3 | error-handling | `action.rs:210` | `unreachable!` on a library path. | Return a typed validation error. |
| F19 | P3 | error-handling | `dashboard_settings.rs:157` | A serialization failure is silently stored as `{}`. | Propagate the error. |
| F20 | P3 | error-handling | `auth_sessions.rs:269` | A failed session restamp only warns; the caller gets `204` and is signed out. | Answer an error or retry once. |

### P0 / P1 evidence

- **F1 [P0] The DocType-delete cascade is a cross-subsystem table registry** —
  `FerrisCore/ferris-api/src/doctype_admin/delete.rs:56`
  Quote: `const CLEANUP: &[Cleanup] = &[`
  The array (lines 56–198) names `tab_version`, `tab_version_anchor`,
  `tabCustomField`, `tab_property_setter`, `tabPermissionType`, `tabFormTour`,
  `tabFormTourStep`, `tabClientScript`, `tabServerScript`, `tabDocPerm`,
  `tabCustomDocPerm`, `tabWorkspace`, `tabWorkspaceLink`, `tabWorkspaceShortcut`,
  `tabReport`, `tabDashboardChart`, `tabNumberCard`, `tabKanbanBoard`,
  `tabCalendarView` — storage owned by `ferris-document` (versions),
  `ferris-schema` (customizations), `ferris-api` (workspaces, panels) and the
  policy tables. The delete also reinstalls the whole policy set from a
  bootstrap path (`doctype_admin/delete.rs:389`, param at `:321`:
  `policy_path: Option<&Path>,`).
  Why: a new table anywhere that names a DocType is silently leaked unless
  someone edits this constant, and the raw `DELETE FROM` bypasses each owner's
  invariants (version retention, workspace seed, permission cache). The comment
  at `:52-54` states the trade-off — visibility over cascade — but the price is
  that the REST crate holds the union of every subsystem's schema.
  Fix: `ferris-document::versions::purge(doctype)`,
  `ferris-schema::customization::purge(doctype)`, `workspace_store::purge(doctype)`,
  `authz::purge(doctype)`; `doctype_admin::delete` becomes the coordinator that
  runs them in a documented order and reports what each removed. Policies are
  rebuilt by the composition root, not by a metadata delete.

- **F2 [P1] The crate's published router does not serve its own auth handlers** —
  `FerrisCore/ferris-api/src/api_keys.rs:11`
  Quote: `//! The routes live in the nested CSRF router next to logout: they mutate the`
  Quote: `            .route("/api/auth/login", axum::routing::post(ferris_api::login))`
  (`FerrisFramework/ferris-server/src/router/build.rs:486`)
  `router/routes.rs` mounts exactly four `/api/auth` paths (`password-policy`,
  `mfa/enable`, `mfa/activate`, `mfa/disable`; lines 391–398). Login, session,
  logout, logout-all, sessions, API keys, password, recovery, invitations and
  preferences are added by the server in a separate `system` router merged at
  `build.rs:589`. The comment above `api_router_with_app_state`
  (`router/routes.rs:44`) claims the surviving table covers "the whole
  auth/panel/… surface"; it does not.
  Why: an embedder that builds `ferris_api::api_router_with_modules` gets an API
  it cannot log into, and the route strings live in the composition root, so the
  façade's published contract is not the surface it claims. Both crates already
  depend on `axum-login`/`tower-sessions` (`ferris-api/Cargo.toml:28-30`,
  `ferris-auth/Cargo.toml:29-31`), so the split is not justified by a dependency
  that Core refuses.
  Fix: move the 17 server-side auth routes into `api_routes` (it already has
  `AuthState` and the CSRF layer) or publish one `auth_router()` from
  `ferris-api` that the server only layers. Update the two doc comments in the
  same change.

- **F3 [P1] Password-change session policy is owned by an HTTP handler** —
  `FerrisCore/ferris-api/src/auth_sessions.rs:278`
  Quote: `        .delete_other_user_sessions(&user.0.id, current.as_deref())`
  The handler performs the whole security sequence: prove the old password
  through the login backend (`:214`), refuse a reused password (`:234`), write
  the new one (`:252`), restamp the current session (`:269`) and revoke the rest
  (`:277`). None of that is reachable from `ferris-auth`, which owns
  `SessionStore`, `UserStore::set_password` and the fingerprint contract.
  Why: "a password change invalidates every other session" is exactly the kind
  of rule the target says must live once, in the owner crate; a recovery flow,
  an admin reset or a CLI cannot reuse it, and a second implementation is the
  predictable next step.
  Fix: `ferris_auth::account::change_password(&store, user, current, new)` that
  returns the new `SessionUser`; the handler passes it to
  `AuthSession::login`. The revocation callback (`notify_session_revoked`) stays
  a port the service emits.

- **F4 [P1] Two initialisation paths for the API-key store** —
  `FerrisCore/ferris-api/src/api_keys.rs:58`
  Quote: `    let manager = ApiKeyManager::with_db(api.pool.clone());`
  `manager()` (`:54-61`) returns `auth.api_keys` when present and otherwise
  builds a fresh manager and runs `init()` per request. Boot always installs one
  (`ferris-server/src/server/run.rs:204` `.with_api_keys(...)`), so the fallback
  is exercised only by tests and "a minimal boot" (module doc `:16-19`), but it
  is production code: it registers the DocType and ensures the table outside the
  boot sequence, and it issues keys through a manager the auth middleware never
  sees.
  Why: one concept, two owners of its lifecycle; the guarantee the doc promises
  ("the same instance the authentication middleware verifies with") is not a
  guarantee, it is a convention.
  Fix: `manager()` returns `Result<_, Error>` and the absent case is a typed
  `500`/`503`; tests use `AuthState::with_api_keys`. `init()` stays in boot.

- **F5 [P1] A metadata rule for a schema DocType is owned by the REST crate** —
  `FerrisCore/ferris-api/src/form_tours.rs:124`
  Quote: `pub async fn validate_tour(`
  Quote: `            ferris_api::form_tours::validate_tour(&pool, &reference, &steps).await`
  (`FerrisFramework/ferris-server/src/form_tour_hooks.rs:48`)
  `Form Tour`/`Form Tour Step` are declared in `ferris-schema`
  (`ferris-schema/src/doctypes/form_meta.rs:253,308`) and reserved there
  (`registry/reserved.rs:73-74`); their validation lives here and the server
  wires the `Validate` hook.
  Why: three crates for one rule. Any other consumer of `Form Tour` (an import,
  a fixture loader, the CLI) gets no validation unless it depends on
  `ferris-api`, and the rule needs only `effective_meta`, which is exactly what
  a schema-side validator should use.
  Fix: move `validate_tour` (and `step_text`/`step_flag`/`has_field`) to
  `ferris-schema`, next to `form_tour_meta`; `ferris-api` keeps the read handler
  and `ferris-server` keeps the hook.

- **F6 [P1] An edge-agent control plane is embedded in Core's REST façade** —
  `FerrisCore/ferris-api/src/desired_state.rs:1`
  Quote: `//! Persistent per-entity desired state for pull-based edge agents (R-FW-1b).`
  The module owns a store, a compare-and-set publish protocol with a documented
  non-atomic window (`:149-156`), the `Desired State` DocType
  (`doctypes/system.rs:172`) and four routes (`router/routes.rs:231-237`). Its
  handlers are `pub(crate)`; the only export is the store, and no Framework
  crate references it (`rg 'DesiredStateStore|desired-state' FerrisFramework`
  returns nothing).
  Why: this is a deployment/fleet feature, not "REST façade, authz, Module
  contract, notify". It drags a product concept into the minimal base and makes
  Core's release cadence depend on an agent protocol.
  Fix: implement it as a Framework `Module` (or a small `ferris-fleet` crate)
  over `DocStore`, the same way any vertical is composed; Core keeps the store
  primitives, not the protocol.

- **F7 [P1] The stored-action acceptance matrix is duplicated from the Desk** —
  `FerrisCore/ferris-api/src/action/context.rs:90`
  Quote: `pub fn accepts(action: &DynDocAction, requested: RequestContext) -> bool {`
  The matrix (context × target, `:90-103`) and the fact vocabulary
  (`action/facts.rs:23-38`, whose doc at `:18` says
  "Mirrors the Desk's `ActionFacts`") are a property of the `DocType Action`
  contract, which is declared in `ferris-schema` and re-exported as
  `DynDocAction`. The Desk evaluates the same decisions client-side; the server
  re-derives them.
  Why: two owners of "may this row be invoked in this context" and of the list
  of facts a `requires`/`visible_if` expression may name. A contract change
  (new context, new fact) must land in the Desk, in `ferris-schema` and here,
  and the three can drift silently because neither side compiles against the
  other's list.
  Fix: move `RequestContext`, `accepts`, `effective_context`,
  `effective_target` and the fact-name table into the contract crate (or a
  shared `ferris-action` crate consumed by both); `ferris-api` keeps the DB
  reads, the method dispatch and the HTTP mapping.

- **F8 [P1] The façade has no private interior** —
  `FerrisCore/ferris-api/src/lib.rs:49`
  Quote: `pub mod store;`
  `lib.rs` declares 54 `pub mod` against 2 `pub(crate)`; everything — `store`,
  `doctypes`, `router`, `service`'s siblings, `action`'s internals — is reachable
  from outside. The Framework exploits it: 69 files, 218 `ferris_api::`
  references, including `ferris_api::router` (38), `ferris_api::store` (22),
  `ferris_api::app_metadata` (13).
  Why: the target's first rule is "its `lib.rs` publishes a small, deliberate
  API; everything else is private". Here there is no boundary to protect, so
  every internal refactor is a cross-crate change and the "published API" cannot
  be reviewed.
  Fix: private modules; re-export the contract (`Module`, `MethodRegistry`,
  `ApiState`, `DocStore`, `effective_meta`, `types`) by name; move embedder-only
  needs behind `#[doc(hidden)] pub` only where a real consumer exists.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Consequence |
|---|---|---|---|
| Dashboard style row read | `ferris-api/src/dashboard_settings.rs:84` (`stored_style`) | `ferris-api/src/dashboard_layout/stored.rs:30` (`stored_row`) | same panel-context read, two error policies, two defaults |
| Dashboard write gate | `dashboard_settings.rs:70` (`editable_for`, `Create` on `Dashboard Settings`) | `dashboard_layout/access.rs:19` (`editable_for`, `Create` on `Dashboard Layout`) | a third dashboard column would add a third copy |
| System columns | `ferris-schema/src/doctype_columns.rs:37` (8) | `ferris-document/src/engine/support/shape.rs:26` (8) and `ferris-api/src/form_tours.rs:38` (12) | three lists; the tour validator accepts fields the engine may not have |
| Action facts | `ferris-api/src/action/facts.rs:23` | `ferris-desk-core` `ActionFacts` (out of audit scope) | contract drift between server and Desk |
| `no_store` helper | `ferris-api/src/api_keys.rs:64` | `ferris-api/src/auth_sessions.rs:84` | verbatim duplicate |
| `Form Tour` | schema declares it (`form_meta.rs:253`), server hooks it (`form_tour_hooks.rs:48`), api validates and serves it (`form_tours.rs`) | — | three owners for one DocType |
| Session/password | `ferris-auth` stores (`login/session_store.rs`, `user_store/login_support.rs:139`) | `ferris-api/src/auth_sessions.rs` decides revocation | rule and data in different crates |
| API key | `ferris-auth/src/api_key.rs:237` (`ApiKeyManager`) | `ferris-api/src/api_keys.rs` owns issue/list/revoke HTTP + ownership | the "own key only" rule is HTTP-only |

## 6. Proposed target structure

```
ferris-api/src/
  lib.rs                 // private modules; re-exports Module, MethodRegistry,
                         // ApiState, DocStore, effective_meta, types only
  auth/
    mod.rs               // declares the three fragments, publishes handlers
    sessions.rs          // HTTP skin over ferris_auth::account
    api_keys.rs          // HTTP skin; requires AuthState::api_keys
    router.rs            // the auth route table this crate actually serves
  action/
    mod.rs               // `mod` + re-exports only
    accept.rs            // thin wrapper over the contract matrix (moved to schema)
    execute.rs           // DB + MethodRegistry orchestration
    facts.rs             // builds the vocabulary the contract defines
    outcome.rs
    params.rs
    tests.rs
  collab.rs              // or engagement/side_tables.rs
  dashboards/
    mod.rs
    settings.rs          // one stored-row reader + one editable gate
    layout.rs
    document.rs
    stored.rs
    access.rs
  form_tours.rs          // GET only; validation lives in ferris-schema
  method.rs              // unchanged: the crate's real contract
```

Moves, in order, each one a separate change:

1. `doctype_admin/{create,update,delete}` → `ferris-schema::admin`, with a
   `purge` seam per owner crate; `ferris-api` keeps `router/doctype_admin.rs`.
2. `form_tours::validate_tour` → `ferris-schema`; the server hook keeps its tag.
3. `desired_state` → Framework vertical/`Module` (or `ferris-fleet`).
4. `auth_sessions::change_password` policy → `ferris_auth::account`.
5. `action/context.rs` matrix + fact names → contract crate.
6. Layout: each `Name.rs` + `Name/` becomes `Name/mod.rs` (declarations only);
   each inline test module moves to `Name/tests.rs`.
7. `lib.rs` private modules + named re-exports; then repair the 69 Framework
   call sites that reach into `store`/`doctypes` directly.

Visibility changes: `pub mod` → `mod` for `store`, `doctypes`, `action`,
`app_metadata`, `data`, `desk`, `panel`, `widgets`, `customization`,
`dashboard_layout*`, `workspace*`; keep `pub` for `module`, `method`, `router`,
`types`, `authz`, `notify`, `service` (boot-only).

## 7. Risks and open questions

- **Auth router placement (F2).** Moving 17 routes into `api_routes` changes
  layer order: the server currently wraps them in `require_csrf` *and* its own
  session layers (`build.rs:514-574`). Verify the `require_auth` ordering before
  the move; the crate's CSRF layer is already inside `api_router_with_modules`.
- **`doctype_admin` target (F1).** Whether runtime DDL belongs to
  `ferris-schema` or stays a Core service is a contract decision: `ferris-schema`
  owns the registry and migrations today, but `refresh_table` is
  `ferris-document`'s. A `DocTypeAdmin` trait in `ferris-schema` with an impl in
  `ferris-document` is the least-bad seam, and it must be decided before the
  cascade is split.
- **`desired_state` (F6).** Nothing in the workspace consumes it; the docs do
  (`FerrisDocs/src/content/docs/api/openapi.md`). It may be a planned fleet
  feature — if so, decide its owner now, before it grows another consumer.
- **Action rule duplication (F7).** The Desk side is out of this audit's scope
  (`ferris-desk-core` is the Desk world). Confirming the duplication and the
  shared contract requires the Desk front.
- **`ferris_api::contract` (F9).** Removing the re-export breaks
  `ferris-desk-web`/`ferris-server` imports; it needs its own change and a
  `ferris-schema` dependency in the consumers.
- **DocType ownership.** `ferris-api` declares 11 DocTypes
  (`doctypes/registry.rs:23-49`) while `ferris-schema` declares the rest
  (`ferris-schema/src/doctypes/all.rs`). Whether the API's own tables stay here
  or move to a single catalogue is a separate front's call; this report only
  notes the split.
- **Not verified.** No build, test or lint was run (audit phase). The
  per-file line counts and every quote were read from the working tree on
  2026-12-10; the Framework consumer lines were read in
  `/home/stvll/environments/rust/ferris/FerrisFramework`.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/action.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/api_keys.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/auth_sessions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/collab.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/dashboard_settings.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/desired_state.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctype_admin.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/form_tours.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/method.rs
