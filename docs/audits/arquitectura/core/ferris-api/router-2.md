# core/ferris-api/router-2 — architecture audit

## 1. Scope

Second slice of `FerrisCore/ferris-api/src/router/`: the DocType metadata and
permission handlers (`doctype.rs`), the locale extractor (`locale.rs`), the RPC
and OpenAPI handlers (`methods.rs`), the Role Permissions Builder surface
(`role_permissions.rs`), the single route table (`routes.rs`), the document
write-log surface (`versions.rs`) and 9 of the crate's router test modules
(`auth_sessions`, `data_flags`, `document_routes`, `links`, `mod`, `module`,
`role_permissions`, `session`, `workspaces`).

15 files, 4749 LOC. Everything here is `ferris-api` (Core): the crate is
published through `FerrisCore/ferris-api/src/lib.rs:42` (`pub mod router;`) and
`FerrisCore/ferris-api/src/lib.rs:95`, and mounted by the composition root in
`FerrisFramework/ferris-server/src/router/build.rs:589`. The slice is
intra-crate except for two outward contracts: `ferris_auth::middleware`
(extractors) and `ferris_document` (engine, ambient user, write log).

**Direct answers to the three questions of the brief.**

- **Who owns the `tab_version` read path?** The table, the schema, the writer
  and the decoder are `ferris-document`'s
  (`FerrisCore/ferris-document/src/versioning.rs:10`,
  `:121`, `:335`), and the crate publishes `VersionManager` for it
  (`FerrisCore/ferris-document/src/lib.rs:51`). But `router/versions.rs` does
  **not** use that reader: it re-declares the table name, re-implements paging,
  single-row fetch, `MAX(version)` and its own row decoder
  (`versions.rs:136`, `:152-268`). The ownership is therefore **split**: the
  engine owns the bytes, the HTTP module owns a second, private read
  implementation. (`activity.rs:48` shows the intended pattern: `ActivityStore`
  is delegated to, not re-implemented.)
- **Is versioning logic duplicated?** Yes, in five places: the row decoder, the
  page query (+ the opposite sort order), the single-version lookup, the
  restore operation, and the "engine field" predicate. The permission predicate
  (`can_read_field`) is a sixth, softer duplication. Details in §4/§5.
- **Extractor or ambient user?** Both, inconsistently. `versions.rs` binds
  `_user: AuthenticatedUser` and ignores it, deciding field visibility from
  `ferris_document::current_user()` (`versions.rs:277`, `:303`, `:370`);
  `role_permissions.rs` really uses the extractor (`:51`); `doctype.rs` uses
  only the ambient user and hand-writes a 401 (`:70-71`); `methods.rs` has no
  identity parameter at all (`:17-21`). The ambient user is bound by a layer
  that lives in **another crate**
  (`FerrisFramework/ferris-server/src/router/auth_layers.rs:35`), not by the
  router this slice publishes.

## 2. Published API surface

From `router/mod.rs` (`FerrisCore/ferris-api/src/router/mod.rs:17-21`):

| Item | Defined | Consumers |
|---|---|---|
| `api_router_with_app_state` | `routes.rs:58` | re-exported `lib.rs:95`; **no production caller** (`grep -rn api_router_with_app_state` → only `lib.rs:95`, `router/mod.rs:19`, `routes.rs:47/58`, and a comment in `FerrisFramework/ferris-server/src/router/tests/device_auth.rs:33`) |
| `api_router_with_modules` | `routes.rs:75` | `FerrisFramework/ferris-server/src/router/build.rs:589`; `FerrisFramework/ferris-server/src/router/tests/modules.rs:71` |
| `RequestLocale` | `locale.rs:23-24` | 8 in-crate modules (`doctype.rs:67,105`, `action.rs:31`, `panel/layout.rs:29`, `desk/layout.rs:42`, `themes.rs:41`, `workspace_pages.rs:41`, `ui.rs:48`) |
| `history`, `restore_at` | `versions.rs:334`, `:399` | `FerrisFramework/ferris-server/src/router/base_methods/data.rs:17` (called at `:106`, `:129`) |
| `FieldDiff`, `VersionEntry`, `VersionHistory`, `RestoreResult` | `versions.rs:56`, `:66`, `:83`, `:100` | **no consumer outside the module** (`grep -rn 'VersionHistory\|VersionEntry\|RestoreResult\|FieldDiff'` → only `router/mod.rs:21` and the definitions) |
| `is_permissions_admin` | `role_permissions.rs:26` | `tests/role_permissions.rs:4` |
| 11 handlers (`meta`, `doc_actions`, `connections`, `permission_types`, `permission_matrix`, `set_custom_permission`, `list/upsert/delete_role_permission`, `versions`, `restore`) | `doctype.rs`, `role_permissions.rs`, `versions.rs` | `routes.rs` only; handlers are `pub(super)` |
| `api_routes` (10 `/api/doctype*` routes, 2 version routes, 3 `/api/authz/*` routes) | `routes.rs:125-407` | private to the module |

No new error type is published: every handler funnels through
`super::error_response` (router-1) except the four 401s noted in F8.

## 3. Internal structure map

```
router/                       (mod.rs 24 lines: 13 `mod`, 5 `pub use`)
  doctype.rs         278  meta, doc_actions, connections, permission_types,
                          permission_matrix, set_custom_permission;
                          may_read_metadata, apply_lifecycle_affordances; tests
  locale.rs           49  RequestLocale (FromRequestParts, Infallible)
  methods.rs         137  call_method, run_doc_method, jsonrpc, batch, openapi
  role_permissions.rs 137 is_permissions_admin, list/upsert/delete + query DTOs
  routes.rs          407  api_router_with_app_state, api_router_with_modules,
                          api_routes (the one route table)
  versions.rs        777  versions/restore handlers, 4 private SQL queries, row
                          decoder, redaction/projection, diff, restore_payload,
                          #[cfg(test)] module
  tests/              22  mod.rs, one `mod` per file (22 modules)
    auth_sessions.rs  552     data_flags.rs   326
    document_routes.rs 434    links.rs         86
    module.rs         111     role_permissions.rs 258
    session.rs        670     workspaces.rs   505
```

Layout rule: `router/` is a folder with `mod.rs` and leaf files only; there is
no `router.rs` sibling, and `tests/` is a folder with `mod.rs`. **No mixed
`Name.rs` + `Name/` violation inside this front.** `mod.rs` contains only
declarations and re-exports (24 lines), as the contract requires.

Size: `versions.rs` (777) is the only file over the 600-line threshold; its
four concerns (storage read, projection, restore, HTTP) are what F1/F4 are
about, so splitting it alone would only relocate the duplication.

## 4. Findings

- **F1 [P1] duplication — the write log has two readers, one of them private to
  the HTTP module** — `FerrisCore/ferris-api/src/router/versions.rs:136`
  Quote: `const VERSION_TABLE: &str = "tab_version";`
  The same module says at `versions.rs:244` that its decoder "Mirrors
  `ferris_document`'s private decoder", and imports `DocumentVersion` but never
  `VersionManager`, although its own header claims the opposite (`versions.rs:6`:
  "//! [`VersionManager`] is the reader."). `ferris-document` already exposes
  `get_versions`/`get_versions_page`/`get_version`/`version_count`
  (`FerrisCore/ferris-document/src/versioning.rs:313`, `:335`, `:372`, `:414`)
  and the sibling activity surface in the same crate delegates to Core
  (`FerrisCore/ferris-api/src/activity.rs:48-50`). Why it breaks the target:
  one concept (a document's history) has two decoders and two paging
  directions, so the tolerant defaults (`u32::MAX` saturation, empty hash) must
  be kept in sync by hand. Fix: extend `ferris-document` with the
  newest-first page plus its baseline row and delete `VERSION_TABLE`,
  `load_versions_page`, `load_version`, `version_before`, `latest_version` and
  `row_to_version` here.

- **F2 [P1] layering — the published router is not self-sufficient: its
  identity is a task-local bound by another crate** —
  `FerrisCore/ferris-api/src/router/routes.rs:50`
  Quote: `/// This allows embedding the API router in a larger application state.`
  `api_router_with_app_state` adds CSRF only (`routes.rs:111-116`) and
  documents that the auth gate is layered on top (`routes.rs:55-57`), but the
  ambient user — which is what `ensure_readable`/`DocStore`/`store::context`
  actually authorize with (`FerrisCore/ferris-api/src/store/meta.rs:125`) — is
  bound by `bind_ambient_user`
  (`FerrisFramework/ferris-server/src/router/auth_layers.rs:17`, `:35`), i.e.
  outside the crate and outside the function. An embedder that follows the doc
  gets a router whose every engine call denies, and `doctype.rs` answers a
  hand-written 401 (`:70-71`) because it has no other identity source. Why it
  breaks the target: a crate is a world only if its published builder carries
  its own contract; here correctness depends on a middleware in
  `ferris-server`, and nothing in the signature says so. Fix: either take a
  `User`/identity policy as a parameter and scope it inside
  `api_router_with_modules`, or state the requirement in the doc and stop
  publishing `api_router_with_app_state` (F14: it has no caller).

- **F3 [P1] layering (authorization) — `connections` returns a document's link
  inventory without `Read` on that document** —
  `FerrisCore/ferris-api/src/router/doctype.rs:125`
  Quote: `    match crate::doc_meta::connections(&state.pool, &doctype, &name).await {`
  The handler takes no user and no extractor; `doc_meta::connections`
  (`FerrisCore/ferris-api/src/doc_meta.rs:122-126`) validates the identifiers
  and immediately scans links. Only the *linked* DocType goes through
  `DocStore::list` (`doc_meta.rs:146`, `:184`), so the source document is never
  authorized: any authenticated caller can ask who links to a document they
  cannot read and learn its inbound links (and, when the answer is non-empty,
  that the name exists). This is exactly the IDOR shape `store::ensure_readable`
  was written for, per its own doc (`store/meta.rs:38-48`:
  "without this they answered for **any** document id an authenticated caller
  could name"). Fix: call `ensure_readable` (or `DocStore::get`) first, as
  `activity::feed_page` does (`activity.rs:46`).

- **F4 [P2] duplication — two restore implementations with different
  semantics** — `FerrisCore/ferris-document/src/versioning.rs:383`
  Quote: `    pub async fn restore_version(`
  `versions::restore_at` is an engine write (`versions.rs:423`:
  `DocStore::update`), while `VersionManager::restore_version` calls the
  crate-internal `create_version` directly (`versioning.rs:394`) and labels the
  row `ChangeType::Update` (`:399`) without validation, hooks or permissions.
  It is public, re-exported (`ferris-document/src/lib.rs:51`) and has **no
  caller outside `ferris-document`'s own tests** (`grep -rn restore_version` →
  `versioning.rs:383`, `:248` doc, `:738`, `:795` tests). One is the documented
  rule ("a restore is a **document write**, not a version-row write",
  `versions.rs:13`), the other contradicts it while remaining callable.

- **F5 [P2] duplication — the engine-field predicate is restated** —
  `FerrisCore/ferris-api/src/router/versions.rs:50-52`;
  `ferris-document` keeps the original `pub(crate)`
  (`FerrisCore/ferris-document/src/engine/support/mod.rs:27`,
  `engine/support/fields.rs:241-242`). Only `SYSTEM_FIELDS` is public
  (`engine/support/perm.rs:477`), so the API re-adds `name`/`docstatus` by
  hand. Fix in Core: export `is_engine_field`.

- **F6 [P2] duplication — the field-level read rule is restated** —
  `FerrisCore/ferris-api/src/router/versions.rs:572-579` vs
  `FerrisCore/ferris-document/src/engine/support/perm.rs:82-84`
  (`pub(in crate::engine)`, so unreachable). Both currently reduce to
  `permlevel == 0 || has_permlevel_access(.., Read, permlevel)`, so the copies
  agree today; the risk is that a future change to the engine's rule (owner
  bypass, `ALL_USER_ROLE`) silently diverges in the history diff. Fix in Core:
  expose `field_read_allowed` and call it.

- **F7 [P2] duplication — three "who may manage permissions" gates** —
  `role_permissions.rs:27` (`"System Manager" || "Administrator"`),
  `permission_admin.rs:29` (`SYSTEM_MANAGER_ROLE` only) and
  `doctype.rs:27` (`SYSTEM_MANAGER_ROLE` + `check_permission`). Consequence: an
  `Administrator` may rewrite `DocPerm` rows through `POST
  /api/authz/role-permissions` (`routes.rs:369-372`) but gets `403` from `PUT
  /api/doctype/permissions/{doctype}/manage` (`routes.rs:206-209`), and both
  calls reinstall the same policy (`role_permissions.rs:92`,
  `doctype.rs:186`).

- **F8 [P2] error-handling — four hand-written plain-text 401s bypass the
  taxonomy** — `doctype.rs:71`, `:137`, `:151`, `:166`, e.g.
  `return (StatusCode::UNAUTHORIZED, "authentication required").into_response();`.
  Every other path in the slice returns `error_response` (JSON), so a Desk (or
  any client) that parses the error envelope cannot parse these, and they are
  the only reachable answer when the ambient user is missing (F2).

- **F9 [P2] test-gap — six HTTP handlers in `doctype.rs` have no route-level
  test** — `doctype.rs:65`, `:103`, `:121`, `:132`, `:146`, `:160`. Negative
  evidence: `grep -rn '"/api/doctype' FerrisCore/ferris-api/src` returns only
  `router/routes.rs` (9 hits); no test in `router/tests/` requests
  `/api/doctype/meta/*`, `/api/doctype/actions/*`, `/api/doctype/connections/*`
  or `/api/doctype/permissions/*`. The unit tests (`doctype.rs:197-277`) cover
  `may_read_metadata` and the lifecycle affordances only, so the 401 branch
  (F8) and the `connections` authorization (F3) are unproven.

- **F10 [P3] docs-drift — `meta` says "loaded once" and loads twice** —
  `doctype.rs:63` claims it, `:73` loads `effective_meta`, `:88` calls
  `effective_dyn_meta_localized`, which loads it again
  (`doc_meta.rs:37`). One extra metadata round-trip per Desk form open.

- **F11 [P3] naming — two endpoints called "restore"** —
  `/api/resource/{doctype}/{name}/restore/{token}` (trash restore,
  `routes.rs:154`, handler `resource::restore`) and
  `/api/resource/{doctype}/{name}/versions/{version}/restore` (snapshot
  restore, `routes.rs:146-149`, handler `versions::restore`).

- **F12 [P3] dead public surface — four DTOs with no consumer** —
  `router/mod.rs:21` re-exports `FieldDiff`, `VersionEntry`, `VersionHistory`,
  `RestoreResult`; grep finds no use outside `versions.rs`. They are forced
  `pub` by `pub async fn history(..) -> Result<VersionHistory>`
  (`versions.rs:334`); returning `Value` (as `data.rs:107` serializes it
  anyway) would let them stay private.

- **F13 [P3] naming/inconsistency — four identity styles in six files** —
  extractor + ambient (`versions.rs:277`, `:370`), extractor only
  (`role_permissions.rs:51`), ambient only (`doctype.rs:70`), none at all
  (`methods.rs:17-21`, `:97-127`). The extractor-only style is the documented
  one for "session gate then ambient engine"
  (`dashboard_layout_doc.rs:128-133`); the ambient-only style has no gate of its
  own and depends entirely on the outer layer.

- **F14 [P3] stale comment / dead entry point** — `routes.rs:47` says
  `api_routes` is "reached only through [`api_router_with_app_state`]", but
  production reaches it through `api_router_with_modules` (`routes.rs:89`,
  `build.rs:589`) and `api_router_with_app_state` has no caller at all.

- **F15 [P3] front/test ownership — the write-log HTTP contract is tested
  outside this front** — `tests/mod.rs:21` declares `mod versions;`, but
  `tests/versions.rs` is not in this front's file list. The handler wrappers
  `versions`/`restore` (`versions.rs:275`, `:301`) and the 401-without-ambient
  path are only exercised there (e.g.
  `tests/versions.rs:100` `get(&state, "/api/resource/Probe/V-1/versions")`),
  so this front can only audit the projection/restore functions
  (`versions.rs:655-776`), not the wire.

**Not findings (verified correct and not to be disturbed):** the route table is
single and the duplicate `api_router` was genuinely removed (`routes.rs:40-47`);
CSRF is layered inside the module mounts and modules inherit it
(`routes.rs:107-116`); a disabled feature removes its route rather than
answering a stub (`routes.rs:400-405`); restore goes through `DocStore::update`
and creates a new version instead of rewriting history (`versions.rs:423-430`,
test at `:745-764`); paged history fetches exactly one baseline row outside the
page (`versions.rs:365-368`, test at `:704-743`); the `restore_at` write gate
runs before the version lookup so a denied caller learns nothing
(`versions.rs:408-410`).

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| `tab_version` schema + row decode | `ferris-document/src/versioning.rs:121`, `:44` | `ferris-api/src/router/versions.rs:248-268` ("Mirrors … private decoder") | duplicate (F1) |
| History paging | `versioning.rs:335` (`ORDER BY … ASC`) | `versions.rs:152` (`ORDER BY … DESC`) | duplicate, opposite order (F1) |
| One version row | `versioning.rs:372` (loads all, then finds) | `versions.rs:178` (single row) | duplicate (F1) |
| Latest version number | — | `versions.rs:227` (`MAX(version)`) | API-only need; belongs in Core with the rest |
| Restore | `versions.rs:399` (engine write) | `versioning.rs:383` (row write, dead) | two owners (F4) |
| "Engine field" | `engine/support/fields.rs:241` | `versions.rs:50` | duplicate forced by `pub(crate)` (F5) |
| Field read permission | `engine/support/perm.rs:82` | `versions.rs:572` | duplicate forced by `pub(in)` (F6) |
| Write-log *feed* read | `ferris-document/src/activity.rs` via `ActivityStore` | — | correctly delegated (`ferris-api/src/activity.rs:48`) — the counter-example for F1 |
| "May manage permissions" | `permission_admin.rs:28` | `role_permissions.rs:26` | three variants (F7) |
| Route table | `routes.rs:125` | — | single owner (good) |
| Error → status mapping | `router/error.rs` (`error_response`) | `doctype.rs:71,137,151,166` | 4 leaks (F8) |

## 6. Proposed target structure

```
router/
  mod.rs                  children + re-exports only
  doctype/
    mod.rs                re-exports the 6 handlers
    meta.rs               meta + may_read_metadata + lifecycle affordances
    actions.rs            doc_actions
    connections.rs        connections (add the Read gate — F3)
    permissions.rs        permission_types, permission_matrix, set_custom_permission
  locale.rs               unchanged
  methods.rs              unchanged (unless a single identity style is adopted — F13)
  role_permissions/       mod.rs + handlers.rs (or keep the 137-line leaf)
  routes/
    mod.rs                builders
    table.rs              grouped registrars (core, data, doctype, collab, auth)
  versions/
    mod.rs                pub surface: history, restore_at, DTOs
    service.rs            history_page/restore_at: gates + ordering only
    projection.rs         field_views/snapshot_view/redact_row
    diff.rs               diff + FieldDiff
    handlers.rs           versions, restore, VersionQuery
  tests/ (unchanged)
```

Moves/visibility, in dependency order:

1. **Core first** (`ferris-document`): add the read API this module needs —
   newest-first page + the baseline row + `latest_version` — and export
   `is_engine_field` and `field_read_allowed`. Delete
   `VersionManager::restore_version` (dead, wrong semantics, F4).
2. **`ferris-api`**: make `versions/service.rs` a consumer of that API; keep
   only the HTTP projection, the permission-filtered diff and the engine-mediated
   restore. `versions.rs` shrinks below the 600-line threshold as a side effect.
3. **Identity**: choose one contract. Either
   `api_router_with_modules<S>(state, modules, identity: IdentityPolicy)` scopes
   the ambient user inside this crate, or the doc states "the caller must scope
   `ferris_document::with_user`" and `api_router_with_app_state` is removed
   (F2/F14). Stop mixing extractor and ambient in one handler (F13).
4. **Permission management**: one gate shared by `role_permissions`,
   `permission_admin` and `doctype::permissions` (F7), and every metadata
   handler passes through it or through `may_read_metadata` (F3/F8).
5. **Errors**: all 401s through `error_response` (F8).
6. **DTOs**: return `Value` from `history`/`restore_at`, or keep the DTOs but
   stop re-exporting them from `router/mod.rs` (F12).

## 7. Risks and open questions

- F1/F5/F6 cannot be fixed inside `ferris-api`: they need a Core change first
  (`ferris-document`). That is the "Core first, then the Framework bump" rule
  in `AGENTS.md` §6; until then the duplication must stay.
- F3 hinges on intent: if `connections` was deliberately left open (a
  "connections panel" visible to any authenticated user), the contract should
  say so; nothing in `doctype.rs` or `doc_meta.rs` documents that choice. I did
  not find a test that asserts either behaviour.
- F2's exposure today is bounded: the only production mount
  (`build.rs:611-622`) does apply `bind_ambient_user`, so the published-router
  gap is a latent contract bug for embedders, not a live bypass.
- Whether `ApiState` should carry a user-scoping policy is a composition-root
  decision (`ferris-server`), out of this slice.
- No compile, test or clippy evidence was produced (audit rules); all
  behavioural claims are read from code and the existing tests' assertions,
  and the tests themselves were not run.
- `tests/versions.rs`, `router/resource.rs`, `router/error.rs` and
  `router/state.rs` were read only as context; they belong to other fronts and
  were not audited here.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/doctype.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/locale.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/methods.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/role_permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/routes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/versions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/auth_sessions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/data_flags.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/document_routes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/links.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/role_permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/session.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/router/tests/workspaces.rs
