# ferris-document/engine-write — architecture audit

## 1. Scope

The write facade of the metadata-driven document engine: the `DocumentEngine`
type, the `EngineContext` that every operation runs under, and the write folder
(`engine/write/`) that owns naming, insert, update, delete, rename, amend,
docstatus transitions, defaults, `fetch_from`, workflow gating, `apply` and the
idempotency ledger. 19 files, 8583 lines, all under
`FerrisCore/ferris-document/src/engine/`.

Wiring: `ferris-document` depends on `ferris-core` (`User`, `Value`, `Error`,
`hooks::DocStatus`, `permissions`, `secret`), `ferris-db` (`Db`, `Tx`,
`Stmt`, `WriteSink`), and `ferris-schema` (`DoctypeMeta`, `migration`,
`doctype_columns`, `search`). It is consumed through the same facade by
`ferris-api` (`src/store/crud.rs:278`, `src/store/lifecycle.rs:20/52/86/99`,
`src/store/singles.rs:108`, `src/data/mod.rs:261`), `ferris-wasm`
(`src/host_impl/docstore.rs:40/51/439/519/546/569`) and `ferris-auth` (schema
only, `src/user_store/mod.rs:251`). The sibling fronts own the support layer
(`sink.rs`, `fields.rs`, `perm.rs`), `runtime.rs`, `crud.rs` and the test
modules; this report reads those files only where a write path calls them.

One owner verified: a grep across both repositories for production SQL against
a document table (`grep -rn -E '(INSERT INTO|UPDATE|DELETE FROM) tab[A-Z]'` over
`FerrisCore` + `FerrisFramework`, excluding `ferris-document/` and `/tests`)
returns only hits inside `#[cfg(test)] mod tests`
(`ferris-schema/src/registry/stored.rs:562` onward, and
`ferris-api/src/authz/install.rs:250` onward). Every stored write of a document
row goes through this crate.

## 2. Published API surface

`DocumentEngine` (`engine/mod.rs:470`) is the only writer type. Its public
surface, with the consuming call site found by grep:

| Member | Defined | Consumers |
|---|---|---|
| `create` | `write/insert.rs:28` | `ferris-api/src/store/crud.rs:279`, `panel/*`, `widgets/mod.rs:156`, `workspace_store.rs` |
| `create_owned_by` | `write/insert.rs:56` | `ferris-api` notification panel (doc comment `insert.rs:43`) |
| `create_bulk` | `write/insert.rs:295` | `ferris-api/src/data/mod.rs:261` (imports), `ferris-wasm/.../docstore.rs:439` |
| `update` | `write/update.rs:19` | `store/crud.rs:329`, `dashboard_settings.rs:169`, `panel/*`, `ferris-wasm/.../docstore.rs:51` |
| `delete` / `delete_with` | `write/delete.rs:29/34` | `store/crud.rs:415`, `dashboard_layout/handlers.rs:224`, `docstore.rs:403` |
| `rename` | `write/rename.rs:27` | `store/lifecycle.rs:20`, `docstore.rs:546` |
| `amend` | `write/amend.rs:38` | `store/lifecycle.rs:86`, `docstore.rs:569` |
| `set_docstatus` | `write/docstatus.rs:20` | `store/lifecycle.rs:52`, `crud.rs:89` |
| `apply` / `apply_idempotent` | `write/apply.rs:63/76` | `ferris-wasm/.../docstore.rs:519` (only `apply_idempotent`) |
| `purge` / `restore` / `deleted_documents` / `purge_expired` | `write/delete_trash.rs:164/307/455/480` | `restore` only: `store/lifecycle.rs:95`; the other three have no production caller (§4 F7) |
| `get` / `get_for` / `list` / `list_page` | `read.rs:283/295/445/459` | `store/crud.rs:139/216`, `aggregate.rs:408`, `panel/*` |
| `get_single` / `save_single` | `read.rs:343/396` | `store/singles.rs:108`, `docstore.rs` (`save_single`) |
| `read_secret` / `read_secrets` / `read_single_secrets` | `secret.rs:41/63/92` | integrations/email connectors (doc comment `secret.rs:12`) |
| `ensure_table[_with]` / `refresh_table` / `forget_table` / `reindex_search` / `db` | `read.rs:65/71/182/204/219/51` | `ferris-auth` (`refresh_table`), `ferris-cli`, `doctype_admin/delete.rs:358` |

`lib.rs:37-44` re-exports the facade (`ApplyKind`, `ApplyOp`, `AppCommandScope`,
`DefaultContext`, `ListQuery`, `table_name`, `user_permission_allows_document`,
the virtual-DocType registry). The write internals are **not** published:
`insert_row`, `persist_written`, `record_version`, `prepare_insert*`,
`update_via_with_shape`, `delete_via`, `set_docstatus_in_tx` are
`pub(in crate::engine)` / `pub(super)`; a grep for those names across both
repositories outside `engine/write/` and `engine/read.rs` returns only
declaration and doc-comment hits, no cross-crate call.

The surface is therefore a facade, not an internals leak — except `db()`
(§4 F13).

## 3. Internal structure map

| Concern | Owner | Entry chain |
|---|---|---|
| Naming | `write/naming.rs` (`mint_name:23`, rule minting `413`) | `prepare_insert_checked_with` → `mint_name` (`insert.rs:574`); counters in `naming/store.rs` |
| Defaults | `defaults.rs` (`apply_insert_defaults:162`, `apply_update_defaults:205`) | `insert.rs:631`, `update.rs:302`; literal coercion `mod.rs:210` |
| Insert | `write/insert.rs` | `create:28` → `insert:128` → `insert_inner:159` → `insert_inner_with:177` → `prepare_insert_checked_with:461` → `insert_row` (`support/sink.rs:216`) + `record_version:79`; after-hooks after `COMMIT` (`insert.rs:241`) |
| Bulk insert | `write/insert.rs:295` | one transaction: `prepare_insert` (`408`) + `insert_row` per body (`359`) |
| Update | `write/update.rs` | `update:19` → `update_via_with:175` → `persist_written` (`support/fields.rs:55`) + `record_version`; after-hooks `run_update_after_hooks:465` |
| Delete | `write/delete.rs` | `delete_with:34` → `delete_via_with:122` (read/authz/version/hooks/tombstone/children/search/side tables); trash in `delete_trash.rs` |
| Rename | `write/rename.rs` | `rename:27` → `rename_in_tx:66` → row `UPDATE`, children, side tables, `rename_links_in_tx:248` |
| Docstatus | `write/docstatus.rs` | `set_docstatus:20` → `set_docstatus_in_tx:63` → `enforce_workflow` (`workflow.rs:59`) + `persist_written`; after-points `after_docstatus_points:229` |
| Batch | `write/apply.rs` | `apply_inner:84` → `apply_all:198` → `insert_row` / `apply_upsert:369` / `update_via_with_shape` / `delete_via` / `set_docstatus_in_tx`; deferred hooks `585` |
| Read | `read.rs` | `get:283` / `get_for:295` / `get_single:343` / `list_page:459`; stored-row channel `read_row:235`, `read_row_for_read:256` |
| Search | `search.rs` | `ensure:82`, `index:115`, `remove:136`, `rebuild:157`, `names:184`; called from `ensure_table` (`read.rs:151`), every write, `list` (`read.rs:570`) |
| Shares | `shares.rs` | `authorize:119`, `authorize_via:165`, `readable_share_names:231`, `share_permission_for:305`, `role_decision:349`; DDL `78`; store in `sharing.rs` |
| Secrets | `secret.rs` | `read_secret*:41/63/92` over `authorized_secret_row:111` |
| Idempotency | `write/idempotency.rs` | `load:87`, `insert:136`, `replay:165`, `purge_expired_app_commands:191` |
| Workflow gate | `write/workflow.rs` | `enforce_workflow:59`, `resolve_workflow_update:113`, `enforce_state_edit:176` |

Per-Db caches (the key question — one fact, five registries):

| Cache | File:line | Key | Lock | Failure policy |
|---|---|---|---|---|
| Doctype tables ensured | `engine/mod.rs:481` | `Db::id` → `Arc<OnceLock<RwLock<HashSet<String>>>>` | tokio mutex `read.rs:18` for DDL | records only success (`read.rs:165-168`) |
| Runtime side tables (`tab_version`, `tab_share`, `app_command`) | `shares.rs:43` | `(Db::id, &'static str)` | tokio mutex `shares.rs:53` | records success per table |
| Full-text index ready | `search.rs:39` | `Db::id` → `bool` | std `Mutex` | **records failure forever** (`search.rs:100`) |
| Tombstone table | `delete_trash.rs:24` | `Db::id` | std `Mutex` | retries on failure (`27-32`) |
| Naming series table | `naming/store.rs:17` | `Db::id` | std `RwLock` | records success |

## 4. Findings

No P0 was found: the crate is a world, the facade is the only published
surface, and production document writes are all here. The three P1s below are
the exceptions inside that otherwise clean boundary.

| ID | Sev | Type | Evidence | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | duplication + missing authz | `write/delete_trash.rs:307/404`, `support/sink.rs:216/265` | `restore` writes the row with its own INSERT, no authorization, no insert pipeline | second owner of the insert layout and an unauthorized write | route restore through an authorized `insert_row` variant |
| F2 | P1 | fragmentation | `engine/mod.rs:481`, `shares.rs:43`, `search.rs:39`, `delete_trash.rs:24`, `naming/store.rs:17` | five per-Db readiness caches, three lock styles, four failure behaviours | one fact owned five times; invalidation touches one | one `DbSchema` cache per `Db` |
| F3 | P1 | duplication / layering | `shares.rs:349/388`, `ferris-core/.../permission.rs:490` | the engine re-decides what core's permission engine already decides | two crates own "who may write" | core exposes a tri-state document decision |
| F4 | P2 | coupling | `engine/mod.rs:259/266/286/295` | `EngineContext` security flags are public fields | default-deny is convention, not a bound | private fields + consuming builders |
| F5 | P2 | naming / API trap | `engine/mod.rs:306/382` | `with_meta` does not resolve the naming type | a Series/Field doctype built with `with_meta` silently mints UUIDs | `with_meta` re-resolves naming unless explicitly set |
| F6 | P2 | inconsistent API | `insert.rs:171` vs `insert.rs:423/452` | `create` honours `ctx.allow_explicit_name`; `create_bulk`/`apply` hardcode `false` | same context, different naming semantics | pass one `InsertMode` from the context |
| F7 | P2 | missing check + dead API | `delete_trash.rs:217` vs `delete.rs:170`; `delete_trash.rs:455/480` | purge skips `enforce_user_permission`; purge/deleted_documents/purge_expired have no caller | two delete paths, one policy | apply the same narrowing; delete or wire the trash API |
| F8 | P2 | duplication | `delete_trash.rs:71`, `ferris-core/.../runtime.rs:91` | legal hold read from env inside the engine while `RetentionConfig` exists | two config owners; the typed value is never consulted | inject `RetentionConfig` |
| F9 | P2 | fragmentation (layout) | `delete.rs:10`, `engine/mod.rs:137/210/481` | `#[path]` child module; logic in `mod.rs` | hides module location; `mod.rs` is not declarations-only | `trash.rs` at engine root; move logic out |
| F10 | P2 | fragmentation | `read.rs:65/343/459` (1233 lines) | schema ensure, single, list planning and cursor in one file | 2× the 600-line judgment call | `read/{schema,single,list}.rs` |
| F11 | P2 | duplication | `update.rs:91`, `delete.rs:74`, `docstatus.rs:32`, `rename.rs:48`, `apply.rs:126` | the begin/commit/rollback/after-hook skeleton is copied five times | one write invariant maintained five times | one `run_in_tx` helper |
| F12 | P3 | duplication | `engine/mod.rs:120`, `docstatus.rs:215`, `support/fields.rs:9` | three DocStatus↔string conversions | drift risk on the wire spelling | one conversion pair |
| F13 | P2 | dead surface | `read.rs:51` | `db()` publishes the pool | any consumer can bypass the engine and its authz | `pub(crate)` or remove |
| F14 | P2 | missing authz + dead code | `delete_trash.rs:455` | `deleted_documents` returns full snapshots, no permission, no caller | unguarded read surface | authorize + route, or delete |
| F15 | P3 | naming | `engine/mod.rs:472/484` | `Arc<OnceLock<RwLock<…>>>` inner lock is redundant | needless indirection | `Arc<RwLock<…>>` |
| F16 | P3 | dead-code | `search.rs:39`, `naming/store.rs:17`, `ferris-db/src/exec.rs:145` | caches keyed by a monotonic `Db::id`, never evicted | slow leak in long-lived multi-tenant hosts | key by pool identity or add an eviction |
| F17 | P3 | docs-drift | `read.rs:314/357` | a read path runs DDL (`ensure_runtime_tables`) | reads can fail on a schema error | document the one-time contract |

- **F1 [P1] `restore` is a second, unauthorized insert path** — `FerrisCore/ferris-document/src/engine/write/delete_trash.rs:307`
  Quote: `    pub async fn restore(&self, ctx: &EngineContext<'_>, restore_token: &str) -> Result<Value> {`
  Also `FerrisCore/ferris-document/src/engine/write/delete_trash.rs:404`
  Quote: `                "INSERT INTO {} \`
  And the row writer it duplicates, `FerrisCore/ferris-document/src/engine/support/sink.rs:265`
  Quote: `            "INSERT INTO {quoted} \`
  Why: `restore` re-inserts the snapshot with its own eight-system-column clause
  (`delete_trash.rs:402-411`), its own child write (`423`) and its own index call
  (`426`) instead of `insert_row` (`sink.rs:216`). It therefore skips validation,
  `apply_field_permissions_write`, `validate_links`, defaults and every
  `BeforeInsert`/`AfterInsert` hook. It also performs no authorization at all:
  `grep -n authorize delete_trash.rs` returns exactly one hit, line 217, inside
  `purge` (`Quote: \`            self.authorize(\``); `restore` (307) and
  `restore_via` (338) never call it. `DocStore::restore`
  (`ferris-api/src/store/lifecycle.rs:95-100`) validates the doctype and resolves
  metadata but performs no permission check, so
  `POST /api/resource/{doctype}/restore/{token}`
  (`ferris-api/src/router/routes.rs:154`) lets any authenticated caller
  re-create a document of a DocType it may not write. Every other write in this
  folder authorizes (`delete.rs:160`, `update.rs:74`, `docstatus.rs:131`,
  `rename.rs:78`, `insert.rs:485`).

- **F2 [P1] the per-Db schema readiness is owned five times** — `FerrisCore/ferris-document/src/engine/mod.rs:481`
  Quote: `static ENSURED_BY_DB: OnceLock<RwLock<HashMap<u64, Arc<OnceLock<RwLock<HashSet<String>>>>>>> =`
  Also `FerrisCore/ferris-document/src/engine/shares.rs:43`
  Quote: `static RUNTIME_TABLES: LazyLock<Mutex<HashSet<(u64, &'static str)>>> =`
  Also `FerrisCore/ferris-document/src/engine/search.rs:39`
  Quote: `static READY: LazyLock<Mutex<HashMap<u64, bool>>> = LazyLock::new(|| Mutex::new(HashMap::new()));`
  Also `FerrisCore/ferris-document/src/engine/write/delete_trash.rs:24`
  Quote: `static TOMBSTONE_TABLES: LazyLock<Mutex<HashSet<u64>>> =`
  Also `FerrisCore/ferris-document/src/naming/store.rs:17`
  Quote: `static READY: LazyLock<RwLock<HashSet<u64>>> = LazyLock::new(|| RwLock::new(HashSet::new()));`
  Also the DDL lock, `FerrisCore/ferris-document/src/engine/read.rs:18`
  Quote: `static ENSURE_TABLE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());`
  Why: "this database's schema is ready" is one fact stored five times with
  three lock styles and two failure policies: `search` caches a failure forever
  (`search.rs:100`, `Quote: \`            remember(db, false);\``), the tombstone
  cache retries, and the doctype cache only records success. Invalidation is
  partial: `forget_table` (`read.rs:204`, `Quote: \`    pub fn forget_table(&self, doctype: &str) -> Result<()> {\``)
  clears only the doctype set, so a new runtime table must be added to
  `ensure_runtime_tables` (`shares.rs:78`) *and* the right registry, while a
  DocType drop leaves the other four entries in place. A caller cannot ask one
  object "is this Db ready for this table?".

- **F3 [P1] the engine keeps its own copy of the permission decision** — `FerrisCore/ferris-document/src/engine/shares.rs:349`
  Quote: `fn role_decision(`
  Also the duplicated owner rule, `FerrisCore/ferris-document/src/engine/shares.rs:388`
  Quote: `                Permission::Read | Permission::Write | Permission::Amend`
  And its original in core, `FerrisCore/ferris-core/src/permissions/permission.rs:490`
  Quote: `        Permission::Read | Permission::Write | Permission::Amend`
  Why: `role_decision` re-implements the superuser check (`shares.rs:364`) and
  the owner shortcut (`386-394`) that `ferris_core::permissions::check_permission`
  already owns (`permission.rs:448-499`), and its `RoleDecision::Allow` returns
  before core is consulted. A change to core's owner rule therefore does not
  reach a document `authorize`; the two copies only agree because they were
  written from the same paragraph. `share_allows_via`
  (`shares.rs:262`, `Quote: \`async fn share_allows_via(\``) is the second
  duplicate: it re-states the predicate of `ShareManager::check_permission`
  (`sharing.rs:312`) and `DocShare::has_permission` (`sharing.rs:110`), and its
  own comment admits "the two implementations cannot silently disagree"
  (`shares.rs:260-261`) instead of preventing them. Consequence for the task's
  question: a write's authorization is decided by `authorize_via` for the
  transaction path, by `authorize` for the pool path, by `can_read` in the list
  fallback (`read.rs:792`), by `require_authenticated` for Singles
  (`read.rs:1006`), and by `enforce_user_permission*` afterwards — five
  predicates, no single seam, and `restore` calls none of them.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Notes |
|---|---|---|---|
| Document row INSERT | `support/sink.rs:265` (`insert_row`) | `write/delete_trash.rs:404` (`restore_via`) | same fixed column clause; B also skips the pipeline |
| Per-row read permission | `shares.rs:349` (`role_decision`) | `ferris-core/.../permission.rs:448` (`check_permission`) + owner rule `490` | engine `Allow` bypasses core |
| Share grant predicate | `shares.rs:262` (`share_allows_via`) | `sharing.rs:312` + `sharing.rs:110` | one SQL, one in-memory loop |
| DocStatus wire spelling | `engine/mod.rs:120` (`docstatus_str`) | `write/docstatus.rs:215` (`status_name`), plus `support/fields.rs:9` | byte-identical pair |
| Write transaction skeleton | `update.rs:91`, `delete.rs:74`, `docstatus.rs:32`, `rename.rs:48`, `apply.rs:126` | — | begin / run / commit / rollback / post-hooks |
| Stored-row read | `read.rs:235` (`read_row`) | `read.rs:256` (`read_row_for_read`), `rename.rs:77` (`read_row_via`) | three entry points, one helper family; intentional (virtual fields) but undocumented in one place |
| Retention policy | `delete_trash.rs:71` (env var) | `ferris-core/.../runtime.rs:79-101` (`RetentionConfig`) | the typed config is never read by the engine |
| Share storage | `sharing.rs:166` (`ShareManager`, `db: Option<Db>`) | `shares.rs` (engine reads `tab_share` directly) | the in-memory backend and `ShareAuthorizer` have no caller outside `sharing.rs` |

## 6. Proposed target structure

```
engine/
  mod.rs            // DocumentEngine, ApplyOp/ApplyKind, ListQuery/ListPage; no logic
  context.rs        // EngineContext + DefaultContext; private fields, builders;
                    //   with_meta() resolves the naming type from the declaration
  schema/mod.rs     // one DbSchema per Db: doctype tables, runtime tables,
                    //   tombstone, search readiness, naming readiness; one lock
  schema/search.rs
  read/
    mod.rs          // get / get_for / get_single / save_single
    list.rs         // list / list_page / cursor / has_row_after
    row.rs          // read_row / read_row_for_read (private)
  secret.rs
  shares.rs         // authorize() only; share predicate delegated to sharing.rs
  defaults.rs
  trash.rs          // delete_trash.rs, moved to the engine root (no #[path]);
                    //   restore is authorized and reuses the insert pipeline
  write/
    mod.rs          // check_expected_version + re-exports
    insert.rs  update.rs  delete.rs  transition.rs  rename.rs
    apply.rs  naming.rs  fetch.rs  workflow.rs  idempotency.rs
```

Moves and visibility changes, in order of value:

1. `restore` gains an authorization decision (`Permission::Create` on the
   DocType, plus the stored tombstone's owner) and writes through `insert_row`
   or an explicit `insert_restored_row` that shares its clause with
   `insert_row`; `deleted_documents` gains the same `Read` gate as `get`.
2. One `DbSchema` object keyed by `Db::id` replaces the five registries; each
   table registers its DDL and failure policy there, and `forget_table` drops
   one entry from it.
3. `EngineContext` fields become private; `with_meta` resolves naming; `db()`
   is removed from the public surface.
4. `role_decision` becomes a call to a core-provided tri-state document
   decision; `share_allows_via` is folded into `ShareManager` (a sink-aware
   `check_permission`).
5. `read.rs` splits; `delete_trash.rs` moves to `engine/trash.rs`.
6. The five transaction skeletons collapse into one helper that takes a closure
   plus the list of after-points to deliver post-commit.

No code changes are made in this audit phase.

## 7. Risks and open questions

- **Restore semantics.** Should a restored snapshot be validated against the
  *current* metadata (it may have gained required fields) or replayed verbatim?
  That is a product decision; today it replays and silently drops fields the
  current shape no longer declares (`column_values` over `shape.columns`).
- **Trash API intent.** `purge`, `purge_expired` and `deleted_documents` have no
  production caller in either repository; `[retention] deleted_documents_days`
  is therefore never enforced. Whether they are unfinished or intentionally
  internal cannot be decided inside this slice.
- **Share read inside a transaction.** `share_allows_via` exists because a
  `WriteSink::Tx` cannot name its `Db` and a pool read on a one-connection
  SQLite pool would deadlock; unifying it with `ShareManager` requires a
  sink-aware manager, which is a `sharing.rs` change (sibling front).
- **Core tri-state.** Removing `role_decision` requires `ferris-core` to expose
  the tri-state (`Decision`) for a document resource without the boolean
  collapse; that is a Core contract change and ships first.
- **Not verified:** no build, test or lint was run (audit rules). Claims about
  the absence of callers rest on the quoted greps, not on a compilation.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/defaults.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/read.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/search.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/secret.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/shares.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/amend.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/apply.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/delete.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/delete_trash.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/docstatus.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/fetch.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/idempotency.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/insert.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/naming.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/rename.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/update.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/write/workflow.rs
