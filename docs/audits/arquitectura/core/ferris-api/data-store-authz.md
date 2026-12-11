# ferris-api/data and store and authz — architecture audit

## 1. Scope

This slice is the generic document surface of `FerrisCore/ferris-api`:
`src/authz/**` (the process-wide permission-engine install), `src/data/**`
(the `/api/data/*` import/export/bulk runners and their job backend) and
`src/store/**` (the `DocStore` facade over `ferris_document::DocumentEngine`).
29 files, 6828 lines (authz 11/1702, data 3/2595, store 15/2531; incl. tests).

It is the seam where three crates meet:

- `ferris-core` owns the policy model and the decision primitive
  (`permissions/permission.rs`: `Permission`, `PermissionEngine`,
  `check_permission`, `read_scope`, `doc_type_policy`). `ferris-auth` only
  re-exports it (`ferris-auth/src/permissions.rs:10-15`), so the old report's
  "engine in `ferris-auth`" is stale.
- `ferris-document` owns the write/read machinery, the SQL planner
  (`list_sql/`) and the second, tri-state copy of the role decision
  (`engine/shares.rs::role_decision`).
- `ferris-api` owns the HTTP shapes (`ListParams`/`ListRequest`), two list
  entry points, the `/api/data/*` handlers, the job checkpoint and
  `authorize_data_action`.

Wiring: the server installs the engine at boot
(`FerrisFramework/ferris-server/src/server/boot.rs:30`), wraps the API in
`require_auth_or_device` + `bind_ambient_user`
(`FerrisFramework/ferris-server/src/router/build.rs:621-628`) and runs the data
jobs (`FerrisFramework/ferris-server/src/background/data.rs`). The operation
identity does not travel as a parameter: `store/meta.rs::context` reads the
task-local `ferris_document::current_user()` (`store/meta.rs:125`).

## 2. Published API surface

`authz` (`src/authz/mod.rs:41-46`):

| Item | Consumers |
|---|---|
| `install_policies_with_role_permissions` | `ferris-server/src/server/boot.rs:30`, `ferris-api/src/router/role_permissions.rs:92,128`, `ferris-api/src/router/doctype.rs:186`, `ferris-api/src/doctype_admin/delete.rs:389` |
| `install_policies`, `install_policies_from_path`, `PolicySource`, `PolicyInstall` | re-exported at `src/lib.rs:62`; callers are tests only (`src/authz/tests/*.rs`, `ferris-server/src/server/tests.rs:80`) |
| `has_custom_permission`, `has_custom_permission_on` | `src/doc_meta.rs:232`, `src/action/facts.rs:146`, `src/permission_admin.rs:401` |
| `explain`, `known_doctype` | `ferris-server/src/server/tests.rs:80-154` (diagnostic/tests only) |

`data` (`src/data/mod.rs:20-26`):

| Item | Consumers |
|---|---|
| `authorize_data_action` | `ferris-server/src/router/base_methods/data.rs:44,83`, `ferris-server/src/background/data.rs:81` |
| `run_import`, `collect_export_filtered`, `to_csv` | `ferris-server/src/router/base_methods/data.rs:52,84` |
| `DataJobState`, `EXPORT_JOB`, `IMPORT_JOB`, `job_status`, `set_job_state`, `run_export_job`, `run_import_job` | `ferris-server/src/background/data.rs:18,50,71,89-90` |
| HTTP handlers (`import`, `bulk_update`, `bulk_delete`, `export`, jobs) | mounted at `src/router/routes.rs:160-169` |

`store` (`src/store/mod.rs:16-20`):

| Item | Consumers |
|---|---|
| `DocStore` | `src/router/resource.rs`, `src/data/*`, `src/seed.rs`, `src/collab.rs`, `ferris-wasm/src/host_impl/docstore.rs:114` (`list_requested`), `ferris-email/src/http.rs:397,982,1242` |
| `effective_meta` | in-crate (`data`, `singles`, `lifecycle`) and verticals |
| `ensure_writable`, `ensure_shareable` | `src/collab.rs:52,69`, `ferris-server/src/router/base_methods/collab.rs:111,158` |
| `validate_doctype`, `validate_name` | every handler and runner above |
| `DocStore::get_single_system`, `read_single_system` | `src/site.rs:29-35`, `src/desk/search.rs:129`, `ferris-print/src/http/render.rs:158`, `ferris-server/src/server/run.rs:421`, `ferris-website/src/website/portal.rs:215` |

Errors are `ferris_core::Error` (`AuthzError::PermissionDenied`, `ValidationError`,
`DocumentError`); this slice defines no new error type.

## 3. Internal structure map

```
src/authz/                 (11 files, 1702 lines)
  mod.rs 46                re-exports only; the module rationale is here
  custom.rs 40             two-line delegate to ferris_schema::custom_docperm
  explain.rs 54            read-only engine view; not an authorization path
  install.rs 436           registry + DocPerm + Custom DocPerm -> statements -> engine
  source.rs 66             PolicySource / PolicyInstall (report of skipped rules)
  tests/ 1060              builder, engine, install, operator, support
src/data/                  (3 files, 2595 lines)
  mod.rs 1195              import, bulk update/delete, export, CSV, pager, handlers,
                           authorize_data_action, tests
  batch.rs 1000            checkpoint/staging DDL + state machine + export/import runners
  jobs.rs 400              job HTTP handlers + authorize_job
src/store/                 (15 files, 2531 lines)
  mod.rs 23                re-exports; document_exists/ensure_readable are pub(crate)
  crud.rs 431              list, list_requested, get, create, update, patch, delete, neighbors
  meta.rs 134              effective_meta, ensure_readable/writable/shareable, context()
  query.rs 72              normalize_order_by, neighbor
  lifecycle.rs 102         rename, set_docstatus, amend, restore
  singles.rs 164           Single read/save + four system helpers
  validate.rs 42           validate_doctype, validate_name
  customization_bridge.rs 282  mirror Custom Field/Property Setter rows
  tests/ 1281              access, crud, customization, guards, harness, singles
```

The layout rule is respected in this slice: every module with children is a
folder with `mod.rs` (`authz/`, `data/`, `store/`, `authz/tests/`,
`store/tests/`), every leaf is `Name.rs`, and no `foo.rs` + `foo/` pair exists.

### 3.1 The seam, as it actually is

| Concern | Owner today | Mechanism |
|---|---|---|
| List/query SQL | `ferris-document` (`engine/read.rs::list_page` + `list_sql::Plan`) | `DocStore` builds a `ListQuery`; the planner decides what reaches SQL and records what stays in Rust. `list_sql/mod.rs:35-41` states authorization is deliberately *not* pushed into SQL. |
| Row-level read filter | `ferris-document` (`read_scope` in `ferris-core`, `can_read` + shares in the engine) | `read_scope()`, then `can_read` per row or `tab_share` names |
| Single-document decision | `ferris-document` (`engine/shares.rs::authorize/authorize_via`) | `role_decision` + share union, then `support::check_permission` |
| Policy + owner shortcut | `ferris-core` (`check_permission`) *and* `ferris-document` (`role_decision`) | two implementations, see F1 |
| Bulk capability gate | `ferris-api` (`authorize_data_action`) *and* `ferris-core` (`doc_type_policy`) | translation-time suppression + request-time recheck, see F9 |
| Document write/lifecycle | `ferris-document` | `prepare_insert`, `update`, `delete`, `rename`, `set_docstatus`, `amend`; `restore` is the exception, see F2 |
| Identity | `ferris-document` task-local via `with_user` | `store/meta.rs:125`; no explicit caller parameter |

## 4. Findings

### 4.1 Permission map per operation

| Operation | Route | Handler-level gate | Engine check | Capability | Verdict |
|---|---|---|---|---|---|
| Create | `POST /api/resource/{dt}` | none | `Create` (`insert.rs:200`) | — | ok |
| Read | `GET /api/resource/{dt}/{name}` | none | `Read` (`read.rs:284`) | — | ok |
| List | `GET /api/resource/{dt}`, `POST …/list` | none | `read_scope` + `Read` per row | — | ok |
| Update | `PUT`/`PATCH /api/resource/{dt}/{name}` | none | `Write` (`update.rs:28`) | — | ok |
| Delete | `DELETE /api/resource/{dt}/{name}` | none | `Delete` (`delete_trash.rs:221`) | — | ok |
| Submit/Cancel | `…/submit`, `…/cancel` | none | `Submit`/`Cancel` (`docstatus.rs:127-128`) | `is_submittable` (translation) | ok |
| Amend | `…/amend` | none | `Amend` (`amend.rs:39`) | — | ok |
| Rename | `…/rename` | none | `Write` (`rename.rs:83`) | `allow_rename` (engine) | ok |
| **Restore from trash** | `…/restore/{token}` | none | **none** (`delete_trash.rs:338-470`) | — | **F2** |
| Restore a version | `…/versions/{v}/restore` | none | `Write` via `DocStore::update` (`versions.rs:399`) | — | ok |
| Import | `POST /api/data/import/{dt}` | `Import` + `allow_import` (`data/mod.rs:96,788`) | `Create` per row | `allow_import` | ok; gate/right conflation, F3 |
| Export | `GET /api/data/export/{dt}` | `Export` + `allow_export` (`data/mod.rs:97,839`) | `Read` per row | `allow_export` | ok |
| Export as job | `POST /api/data/export/{dt}` | `Export` (`jobs.rs:86`) | `Read` per row in the runner | `allow_export` | ok; download, see F6 |
| **Bulk update** | `POST /api/data/bulk-update/{dt}` | **`Import`** (`data/mod.rs:809`) | `Write` per row | `allow_import` | **wrong right, F3** |
| Bulk delete | `POST /api/data/bulk-delete/{dt}` | **none** (`data/mod.rs:820-829`) | `Delete` per row | — | **asymmetric, F7** |
| Job progress/cancel/retry/download | `GET|POST /api/data/jobs/{id}/…` | `Import`/`Export` by job kind (`jobs.rs:391-398`) | none | — | **no owner binding, F6** |
| Single read | `GET /api/single/{dt}` | none | `Read` (`read.rs:353`) | — | ok |
| Single save | `PUT /api/single/{dt}` | none | `Create`, then `Write` (`read.rs:406`) | — | ok |
| Internal single read | not routed | explicit bypass | none | — | by design; comment wrong, F13 |

### 4.2 Findings

- **F1 [P0] The role/owner decision has two implementations, in two crates** — `FerrisCore/ferris-document/src/engine/shares.rs:369-386`
  Quote: `let is_owner = matches!(`
  Why: `role_decision` re-derives the principal list, the superuser bypass, the
  `is_owner` context and the owner shortcut that
  `FerrisCore/ferris-core/src/permissions/permission.rs:436-437,488-497` already
  owns (`let is_owner = matches!(&resource.owner, …)`; `Permission::Read | Permission::Write | Permission::Amend`).
  Today they agree; nothing structural keeps them equal. Changing the shortcut
  (e.g. letting owners delete, or narrowing Amend) changes
  `check_permission` and not the share path, and the share path is the one that
  decides whether an explicit operator `Deny` can be overridden. That is a
  duplicated source of truth for the security decision the audit target
  (README §1.3) says can exist once.
  Fix: move the tri-state into `ferris-core` next to `check_permission`
  (`decide_action(user, resource, action) -> Decision`), make
  `check_permission` a `Decision::Allow` projection and `role_decision` a thin
  caller. One policy evaluation, one owner shortcut.

- **F2 [P1] `restore` writes a document with no authorization, no validation and no hooks** — `FerrisCore/ferris-document/src/engine/write/delete_trash.rs:404`
  Quote: `"INSERT INTO {} \`
  Why: `DocStore::restore` (`FerrisCore/ferris-api/src/store/lifecycle.rs:95-101`)
  delegates straight to `DocumentEngine::restore`, whose `restore_via` reads the
  tombstone and executes the `INSERT` above. There is no `check_permission`,
  `require_authenticated`, `authorize`, `prepare_insert`, field validation or
  `OnChange` anywhere in the path (`grep -n "authorize\|Permission" delete_trash.rs`
  matches only the delete path at 217-221). The row is re-inserted with the
  tombstone's `owner`, so an authenticated caller who holds a restore token can
  recreate another user's document under a DocType where it has neither `Create`
  nor `Write`. This is the highest-impact defect in the slice; the token is a v4
  UUID (`delete_trash.rs:132`) and no route lists tombstones, which limits
  exploitability but not the contract break.
  Fix: authorize `Create` (or `Write`) on `(doctype, docname)` as the ambient
  caller before reading the tombstone, and run the restored snapshot through the
  normal insert preparation (or document, in the engine, why a restore is the
  one exempt write).

- **F3 [P1] Bulk update is authorized with `Permission::Import`** — `FerrisCore/ferris-api/src/data/mod.rs:809`
  Quote: `authorize_data_action(&state.pool, &user, &doctype, Permission::Import).await`
  Why: a bulk update is N writes; the engine checks `Permission::Write` per row
  (`store/crud.rs:453` → `update.rs:28`). The handler therefore asks a different
  question from the operation: a role with `write` but not `import` (or a DocType
  with `allow_import = false`) cannot bulk-update at all, and a role with
  `import` but no `write` gets `200` with one `BulkRowError` per name. It also
  makes the `Import` capability a proxy for "bulk" — the same role that may load
  a CSV may not have the same rights to edit. The router test pins the
  conflation rather than the intent (`src/router/tests/data_flags.rs:243`
  `import_and_bulk_update_require_the_import_flag`).
  Fix: gate on `Permission::Write` at DocType level (or a dedicated
  `bulk_update` right), and let the per-row write keep deciding the document.

- **F4 [P1] The bulk runners do not own their authorization; each caller restates it** — `FerrisCore/ferris-api/src/data/mod.rs:186`
  Quote: `pub async fn run_import(pool: &Db, doctype: &str, req: &ImportRequest) -> Result<ImportReport> {`
  Why: the runners are `pub` and take no caller, so the gate lives in every
  caller: the HTTP handler (`data/mod.rs:787-791`), the RPC base method
  (`FerrisFramework/ferris-server/src/router/base_methods/data.rs:83`)
  and the job worker (`FerrisFramework/ferris-server/src/background/data.rs:81`).
  Each must remember it; `bulk_delete` already does not (F7), and a fourth
  caller of `data::run_import` compiled tomorrow inherits the same hole. The
  entitlement and the operation are in different functions.
  Fix: give the runner the authorized action (`run_import(pool, doctype, req,
  Permission::Import)` checking it itself), or make the ungated runners
  `pub(crate)` and publish only a gated entry point.

- **F5 [P1] `data/mod.rs` is a 1195-line module with six unrelated concerns** — `FerrisCore/ferris-api/src/data/mod.rs:1`
  Quote: `//! Bulk data entry points: import, export and mass update.`
  Why: one file holds the import runner, bulk update/delete, the keyset export
  pager, CSV/JSON rendering and its formula guard, four HTTP handlers, the
  capability gate, and the 325-line test module. The `mod.rs` also carries the
  module doc for children it does not own (`batch`, `jobs`). At 600+ lines with
  several concerns the target architecture requires a folder of fragments
  (README §2), not one file that must be re-read to change any of them.
  Fix: `data/mod.rs` (re-exports), `data/authz.rs`, `data/import.rs`,
  `data/bulk.rs`, `data/export.rs`, `data/csv.rs`, `data/http.rs`; see §6.

- **F6 [P1] A job is authorized only by the DocType right, never by who queued it** — `FerrisCore/ferris-api/src/data/jobs.rs:266`
  Quote: `if let Err(error) = authorize_job(&state, &user, &job.progress).await {`
  Why: `authorize_job` (`jobs.rs:391-399`) resolves `Import`/`Export` on
  `job.doctype`; the checkpoint has no owner column
  (`data/batch.rs:460-475`) and only the queue payload carries `user_id`
  (`jobs.rs:134-137`). So any caller holding the same Import/Export right may
  read the progress of, cancel, retry or **download** another user's job. The
  download is worse than the metadata: the staged rows were filtered by
  `Read` for the original caller, and `download_job` serves them unchanged
  (`jobs.rs:319-324`), so a second user with `Export` but no `Read` on those
  rows receives them. Needs the job id (v4 UUID) to reach, which bounds
  exploitability but not the missing decision.
  Fix: store the requesting user in the checkpoint and compare it in
  `authorize_job` (the same right *and* the same owner), or re-run the list
  permission at download.

- **F7 [P2] `bulk_delete` has no endpoint-level gate while its three siblings do** — `FerrisCore/ferris-api/src/data/mod.rs:820-829`
  Why: `import` (788), `bulk_update` (809) and `export` (839) call
  `authorize_data_action`; `bulk_delete` extracts no `AuthenticatedUser` and
  calls nothing, relying on `DocStore::delete`'s per-document `Delete`. That is
  safe today (engine default-deny) but it is the same shape F4 describes and it
  is why the slice has two answers to "who may bulk". Note: the previous report
  was overruled on this point with `data/mod.rs:839` as counter-evidence; that
  line is inside `export`, not `bulk_delete`.
  Fix: once F4 gives the runners their gate, delete calls it too, with
  `Permission::Delete`.

- **F8 [P2] `import_context` duplicates `store::meta::context`** — `FerrisCore/ferris-api/src/data/mod.rs:282-296` vs `FerrisCore/ferris-api/src/store/meta.rs:108-133`
  Why: the comment says "Mirrors `crate::store::meta::context` (that helper is
  `pub(super)` to the store module)". Both set `naming_type`, `naming_field`,
  `meta`, `ctx.user = current_user()` and the `#[cfg(test)]
  allow_explicit_name` switch. Naming and identity rules are now maintained
  twice; a change to either (say, dropping `allow_explicit_name` for
  production) must be made in both and nothing detects the drift.
  Fix: make `context` `pub(crate)` (or `pub(super)` at crate level) and call
  it; that is the whole fix.

- **F9 [P2] The `allow_import`/`allow_export` decision exists at translation time and again at request time** — `FerrisCore/ferris-api/src/data/mod.rs:95-99`
  Why: `doc_type_policy` already withholds `Import`/`Export` when the capability
  is off (`FerrisCore/ferris-core/src/permissions/policy.rs:271-279`), and
  `authorize_data_action` re-reads `effective_meta` and re-applies it. The doc
  comment justifies it ("the stored engine can be older than the current
  declaration"), but the two reads are different sources — the registry at
  install time, the effective metadata at request time — so they can disagree in
  *both* directions. A capability change made through a `Property Setter` is
  live for the handler but not for the installed policy.
  Fix: pick one source. Either capability is a translation-time fact and the
  handler trusts the engine, or it is a runtime fact and the policy translation
  stops encoding it.

- **F10 [P2] The job kind → right mapping is duplicated across crates** — `FerrisCore/ferris-api/src/data/jobs.rs:392-397` vs `FerrisFramework/ferris-server/src/background/data.rs:77-80`
  Why: `jobs.rs` matches `"export"`/`"import"` strings, the worker matches
  `DataJobKind::Export`/`Import`. Adding a third kind (or renaming one) means
  editing the checkpoint strings, the handler match, the worker enum and the
  worker's action match.
  Fix: one `DataJobKind` in `ferris-api::data` with `as_str`, `parse` and
  `permission()`, used by both.

- **F11 [P2] Export has two size contracts: the sync path clamps, the job path does not** — `FerrisCore/ferris-api/src/data/batch.rs:600`
  Why: `collect_export_filtered` clamps to `MAX_EXPORT_ROWS` (10 000,
  `data/mod.rs:590-593`), while `run_export_job_pages` takes
  `payload.query.limit` raw, so `limit: 4294967295` walks the whole table into
  the staging table. The comment on `MAX_EXPORT_ROWS` says "hard ceiling for one
  `GET`", so this is intentional, but "export" now means two different bounds
  and the job is the unbounded one.
  Fix: name the two limits (`MAX_SYNC_EXPORT_ROWS`, `MAX_JOB_ROWS` or none) and
  state the intent at the job handler where the request is accepted.

- **F12 [P2] Two list entry points duplicate the plumbing and disagree on `order_by`** — `FerrisCore/ferris-api/src/store/crud.rs:97-152` vs `166-229`
  Why: both validate the doctype, read `effective_meta`, clamp the page to
  1..=1000 and build a `ListQuery`/`EngineContext`. Only `list` normalizes
  `created_at`/`updated_at` and folds `order` into the direction
  (`store/query.rs:18-40`); `list_requested` passes the wire string through
  (`store/crud.rs:209`). So the same `order_by=created_at` is honoured on one
  route and ignored on the other. `types.rs:14-18` calls the short path
  "legacy", which is fine only if both routes agree.
  Fix: one query builder; keep `ListParams → ListRequest` as the only adapter.

- **F13 [P2] Two ways to build the system identity, and a comment that describes a third** — `FerrisCore/ferris-api/src/store/singles.rs:68-72,119-128`
  Why: `read_single_system` builds the System Manager user inline while
  `system_context` (used by `get_single_system`, `create_system`,
  `exists_system`) builds the same user and sets `allow_anonymous = false`.
  They happen to behave identically (the default is already `false`,
  `engine/mod.rs:314`), but the `get_single_system` doc says "the ambient user
  is dropped and anonymous reads are allowed" (`singles.rs:37-39`), which is not
  what either does: both run as a System Manager. A security-sensitive comment
  that misstates the identity is worse than no comment.
  Fix: call `system_context` from `read_single_system`; correct the comment to
  "runs as the framework system principal".

- **F14 [P2] `DocStore::init` is a no-op kept "for API compatibility"** — `FerrisCore/ferris-api/src/store/crud.rs:82-95`
  Why: `pub const fn init(_pool: &Db) -> Result<()> { Ok(()) }`, documented as
  "Kept for API compatibility; tables are now created on demand." `AGENTS.md`
  §5 forbids compatibility shims in a 0.x greenfield tree, and it is misleading:
  callers believe they created the tables. There are call sites in
  `store/tests/access.rs:22`, `store/tests/crud.rs:16,59`,
  `store/tests/singles.rs:14` and `store/tests/customization.rs:31,91,159,193,255`.
  Fix: delete it and drop the calls.

- **F15 [P2] The two install entry points produce different states** — `FerrisCore/ferris-api/src/authz/install.rs:245`
  Why: `install_policies_with_role_permissions` ends by loading the
  `User Permission` rows; `install_policies` (and
  `install_policies_from_path`) never touch them. The two are documented as the
  same rebuild plus stored rows, but a caller that uses the simpler one (as
  every test does) gets an engine without the value-level narrowing. Server boot
  uses the complete one, so production is right today; the split is still a trap
  for the next host.
  Fix: make the DB-less variant private (it exists for tests) or take the pool
  and always install the rows.

- **F16 [P2] Test-gap: the two riskiest decisions have no test** — `FerrisCore/ferris-api/src/store/tests/` (7 files, 1281 lines)
  Why: the store suite covers IDOR on `get`/`list`/`amend`/`neighbors` and the
  share path (`access.rs`), but nothing asserts that `restore` refuses a caller
  without the right (F2), that `bulk_delete` applies any gate (F7), or that a
  second user cannot download another's staged export (F6). The data tests are
  inline in `data/mod.rs:871-1195` and exercise only runners called as a System
  Manager. `router/tests/data_flags.rs` is outside this front and does cover
  import/export/bulk-update capability, including pinning F3's conflation.

- **F17 [P2] The `data` public surface is half explicit, half wildcard** — `FerrisCore/ferris-api/src/data/mod.rs:20-26`
  Why: `pub use jobs::*;` publishes everything job-related, while `batch` is
  re-exported name by name. A new `pub` item in `jobs.rs` silently becomes part
  of `ferris_api::data`, which is a published seam the server and the WASM host
  compile against.
  Fix: enumerate the job exports like the batch exports.

- **F18 [P3] `store/meta.rs` is named for metadata but is the authorization façade** — `FerrisCore/ferris-api/src/store/meta.rs:36-98`
  Why: three of its six items are `ensure_readable`/`ensure_writable`/
  `ensure_shareable`. Rename to `gates.rs` (or `auth.rs`) when the module is
  next touched; no behavior change.

- **F19 [P3] `explain` builds a fourth copy of the owner context** — `FerrisCore/ferris-api/src/authz/explain.rs:21-27`
  Why: it constructs `Resource` + `OWNER_CONDITION` by hand instead of reusing
  the core helper, so a diagnostic can disagree with the engine it claims to
  explain. Only `ferris-server` tests call it; if it is not going to be a CLI
  command, delete it.

- **F20 [P3] `install_policies*` (non-DB) and `PolicySource` have no production caller** — `FerrisCore/ferris-api/src/lib.rs:62`
  Why: only tests and `read_policy_path` call them. Either promote them to a
  documented embedding API or stop publishing them.

- **F21 [P3] `batch.rs` at 1000 lines mixes the job store with the runners** — `FerrisCore/ferris-api/src/data/batch.rs`
  Why: the checkpoint DDL, the portable upsert, state transitions, staging and
  both runners share one leaf file. Cohesive enough to read, large enough that
  §6 splits it.

## 5. Duplication and overlapping ownership

| Concept | One owner | The other owner | Effect |
|---|---|---|---|
| Role + owner decision | `ferris-core/src/permissions/permission.rs:448-501` | `ferris-document/src/engine/shares.rs:349-390` | F1: the shortcut and principal assembly are copied; `Deny` vs `NoOpinion` exists only in the copy |
| Capability `allow_import`/`allow_export` | `ferris-core/src/permissions/policy.rs:271-279` (install) | `ferris-api/src/data/mod.rs:95-99` (request) | F9: two read sources, two moments |
| `EngineContext` construction | `ferris-api/src/store/meta.rs:108-133` | `ferris-api/src/data/mod.rs:282-296` | F8: naming + identity rules duplicated |
| Bulk authorization | — (no owner) | `data/mod.rs:788,809,839`, `base_methods/data.rs:44,83`, `background/data.rs:81` | F4/F7: six call sites, one omission |
| Job kind → right | `data/jobs.rs:392-397` | `ferris-server/src/background/data.rs:77-80` | F10 |
| Export bound | `data/mod.rs:590-593` | `data/batch.rs:600` | F11 |
| List/query plumbing | `store/crud.rs:97-152` | `store/crud.rs:166-229` | F12 |
| System identity | `store/singles.rs:119-128` | `store/singles.rs:68-72` | F13 |
| Job ownership | — (none) | `data/jobs.rs:391-399` | F6 |
| `effective_meta` | `ferris-schema` | `ferris-api/src/store/meta.rs:11-13` (3-line delegate) | Accepted seam, not a finding: it is a facade, not a second implementation |
| `has_custom_permission` | `ferris-schema/src/custom_docperm.rs:45-70` | `ferris-api/src/authz/custom.rs:17-40` (delegate) | Accepted: thin delegate with doc value; the old report's "same function" is true but harmless |

Not duplicated (verified): the SQL planner is single-sourced in
`ferris-document/src/list_sql` and explicitly refuses to encode permissions
(`list_sql/mod.rs:35-45`); `ferris-auth/src/permissions.rs` is only a
`pub use` of `ferris-core`, so there is no second engine.

## 6. Proposed target structure

```
FerrisCore/ferris-api/src/data/
  mod.rs            re-exports only (explicit, no `jobs::*`)
  authz.rs          authorize_data_action + capability helpers + the action
                    required by each runner (F4/F9)
  import.rs         run_import, import_row, ImportMode, ImportRequest
  bulk.rs           run_bulk_update, run_bulk_delete, Bulk*Request/Report
  export.rs         collect_export*, ExportQuery, ExportData, export_order,
                    export_page/ExportPage
  csv.rs            to_csv, csv_body, csv_escape, csv_quote
  http.rs           import/bulk_update/bulk_delete/export handlers
  jobs.rs           job handlers (unchanged) + one DataJobKind (F10)
  batch/mod.rs      DataJobStore, DDL, checkpoint_upsert, state transitions
  batch/runner.rs   run_export_job(_pages), run_import_job(_rows)
FerrisCore/ferris-api/src/store/
  mod.rs            re-exports
  gates.rs          ensure_readable/writable/shareable (renamed from meta.rs)
  context.rs        the one EngineContext builder, pub(crate), used by data too
  crud.rs           one list builder (ListParams → ListRequest adapter) (F12)
  lifecycle.rs      restore authorizes Create before delegating (F2)
  singles.rs        one system_context, one impl block
  ...
FerrisCore/ferris-document/src/engine/shares.rs
  role_decision        -> delegates to ferris_core::permissions::decide_action (F1)
```

Visibility changes: `run_import`/`run_bulk_update`/`run_bulk_delete` take the
required `Permission` and check it (or become `pub(crate)`); `DocStore::init`
deleted; `install_policies` (non-DB) private; `ImportMode` stays private and is
not re-exported; `jobs` exports enumerated.

## 7. Risks and open questions

- **Contested prior finding.** The previous report claimed `bulk_delete` skips
  `authorize_data_action` and was overruled with `data/mod.rs:839`. Re-reading
  the file: 839 is
  `authorize_data_action(&state.pool, &user, &doctype, Permission::Export).await`
  inside `export` (832-869), and `bulk_delete` (820-829) has no gate and no
  `AuthenticatedUser` extractor. F7 stands. If the maintainers intend
  `bulk_delete` to be per-row only, the asymmetry with the other three handlers
  should be written down where the route is declared.
- **Restore severity.** F2 is the most consequential defect but rated P1
  because the fix touches two crates, not three; if the project ranks a missing
  authorization above the rubric, promote F2 to P0.
- **Does `Export` imply `Read`?** The sync export authorizes `Export` and then
  filters rows by `Read`, so an `Export`-only role downloads an empty file. That
  may be intended (Frappe behaves similarly) but it is not documented; F6 is the
  same question asked at the job boundary, where the answer currently differs.
- **Can `authorize_data_action` be removed?** Only if the capability is a pure
  translation-time fact (F9) and tests stop relying on the runtime recheck
  (`router/tests/data_flags.rs:200-235`). Not decided here.
- **`effective_meta` as the public seam** (`store/meta.rs:11-13`) is used by
  in-crate code and by verticals; moving it to `ferris-schema` is a cross-crate
  change and is left open.
- **Not verified / not run:** no compile, test or clippy evidence was produced
  for this report (read-only audit, per README §7). Claims about runtime
  behaviour come from reading the call sites cited above.
- **Corrections to the previous report:** the engine is in `ferris-core`, not
  `ferris-auth` (DSA-09); `ferris-cli` is not a consumer of `authz::explain`
  (old §1-§2); `bulk_update`'s `Import` gate is P1, not P2, because it is a
  wrong permission for the operation (DSA-04); the layout rule is respected
  (DSA §3); `has_custom_permission` and `effective_meta` are accepted delegates,
  not ownership duplication (DSA-06, DSA-08).

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/custom.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/explain.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/install.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/source.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/tests/builder.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/tests/engine.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/tests/install.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/tests/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/tests/operator.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/authz/tests/support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/data/batch.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/data/jobs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/data/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/crud.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/customization_bridge.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/lifecycle.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/meta.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/query.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/singles.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/validate.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/tests/access.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/tests/crud.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/tests/customization.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/tests/guards.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/tests/harness.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/tests/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/store/tests/singles.rs
