# FerrisCore/ferris-document — engine support and engine tests (front core-doc-engine2-1) — architecture audit

## 1. Scope

This slice covers the engine's `support/` primitives that the front assigns to it
(`fields`, `perm`, `typed`, `virtual_read`, plus the folder's `mod.rs`) and eight
of the engine test groups (`crud`, `links`, `list`, `permissions`, `search`,
`single`, `trash`, `typed`). Total: **13 files, 6 036 lines**.

The remaining support files (`hooks.rs`, `links.rs`, `shape.rs`, `sink.rs`,
`virtual_fields.rs`) belong to the sibling front `core-doc-engine2-2`; they were
read for context and are cited when the verdict on the folder depends on them,
but they are not part of this checklist.

Wiring:

- `engine/mod.rs:506` declares `pub(crate) mod support;` and re-exports the
  public surface: `SYSTEM_FIELDS` (`engine/mod.rs:512`), `is_engine_field`
  (`513`), the virtual-field registry (`514-518`) and
  `user_permission_allows_document` (`528-530`).
- `lib.rs:39-43` re-exports the same items from the crate root, so
  `ferris-api`, `ferris-website` and `ferris-wasm` consume them.
- `engine/tests/mod.rs` is the shared prelude (engines, users, fixtures,
  `user_permission_source`) and declares 18 group modules (`34-50`).

**Verdict in one sentence.** The individual primitives are mostly coherent and
well documented (`WriteSink`, `DocShape`, the column mapping, the virtual-field
registry), but `support` itself is a dumping ground: it aggregates persistence,
authorization, reference validation, lifecycle dispatch and extension registries
under one name and then flattens all of them back into a single namespace with
glob re-exports, so the folder split creates no boundary.

No build or test command was run (audit phase); all claims below are read from
source.

## 2. Published API surface

| Item | Visibility / path | Consumers found |
|---|---|---|
| `SYSTEM_FIELDS` | `pub` (`support/perm.rs:477`, re-exported `engine/mod.rs:512`, `lib.rs:39`) | `engine/write/amend.rs:53`; `ferris-api/src/router/versions.rs:51`; `ferris-website/src/website/form.rs:232` |
| `is_engine_field` | `pub(crate)` (`support/fields.rs:241`) | `engine/defaults.rs`, `engine/write/{update,fetch}.rs`, `activity.rs`; **not** exported, so `ferris-api`/`ferris-website` copy the body |
| Virtual field/doctype registry: `VirtualFieldProvider`, `VirtualFieldContextProvider`, `VirtualFieldBatchProvider`, `VirtualDoctypeProvider`, `register_virtual_field*`, `register_virtual_doctype` | `pub` (`support/virtual_fields.rs:50-286`, re-exported `engine/mod.rs:514-518`, `lib.rs:40-42`) | `ferris-wasm/src/store/doctypes.rs:100,114`; `ferris-wasm/src/store/virtual_provider.rs:53,112,182`; engine tests |
| `user_permission_allows_document` | `pub` (`engine/mod.rs:528`, `lib.rs:43`) | none in FerrisCore, FerrisFramework or FerrisDocs (see F13) |
| `redact_read` | `pub(in crate::engine)` (`support/perm.rs:185`; explicit re-export `support/mod.rs:29`, glob `:44`) | `engine/secret.rs`, `engine/write/docstatus.rs`, `virtual_read.rs`, `virtual_fields.rs`, tests |
| `WriteSink`, `PreparedInsert` | `pub(crate)` (`support/sink.rs:110,194`) | `engine/write/{insert,update,delete,apply,rename,naming}.rs`, `engine/read.rs` |
| `DocShape`, `TableShape`, `SYSTEM_COLUMNS` | `pub(in crate::engine)` (`support/shape.rs:26,38,48`) | `engine/read.rs`, `engine/write/*`, `engine/search.rs`, `support/typed.rs`, `support/links.rs` |
| Typed column/child helpers (`column_value`, `column_list`, `column_values`, `column_placeholders`, `update_set`, `nullable_column`, `write_children`, `delete_children_via`, `read_children`, `read_children_batch`) | `pub(in crate::engine)` (`support/typed.rs`) | `engine/write/*`, `engine/read.rs`, `support/{fields,shape,sink}.rs` |
| `virtual_read`, `virtual_read_many` | `pub(in crate::engine)` (`support/virtual_read.rs:20,49`) | `engine/read.rs:311,321,366,490,848`; `engine/write/{insert,apply,rename}.rs`; `virtual_fields.rs:398` |

Two surface facts matter for the target architecture:

1. The **list** of engine fields is public but the **predicate** over it is not,
   so every out-of-crate consumer rewrites the predicate (F4).
2. `user_permission_allows_document` is published with a doc comment naming a
   consumer (`platform.can`) that does not call it (F13).

## 3. Internal structure map

```
engine/support/                 (in this front: 57 + 243 + 809 + 437 + 287 = 1 833 lines)
├── mod.rs            57   declares 9 children; all re-exports, no logic
├── fields.rs        243   docstatus stamping, field_str, rfc3339, persist_written,
│                          project, can_read, validate, is_single,
│                          guard_update_after_submit, is_engine_field
├── perm.rs          809   field-level read/write gating, Password/Secret hashing and
│                          masking, SYSTEM_FIELDS/STRUCTURAL_FIELDS, mass-assignment
│                          rejection, User Permission row predicate, check_permission,
│                          and 207 lines of inline tests (602-809)
├── typed.rs         437   column value conversion, SQL fragment builders, nullable
│                          column, child-row write/delete/read/batch-read
├── virtual_read.rs  287   redaction + provider dispatch, batching, per-request memo
├── hooks.rs         119   (sibling front) lifecycle dispatch
├── links.rs         275   (sibling front) Link existence checks
├── shape.rs         436   (sibling front) DocShape/TableShape, row reconstruction
├── sink.rs          342   (sibling front) Db/Tx seam, insert_row, canonical_blob
└── virtual_fields.rs 399  (sibling front) registries and provider traits

engine/tests/                   (in this front: 259 + 843 + 368 + 817 + 678 + 267
│                                + 209 + 271 + 750 = 4 203 lines)
├── mod.rs           259   prelude, fixtures, user_permission_source module
├── crud.rs          843   CRUD, lifecycle order, apply batches, authz-before-hooks
├── links.rs         368   Link/Dynamic Link/Table MultiSelect/child/virtual/apply
├── list.rs          817   keyset paging, SQL pushdown, index plan, read scope
├── permissions.rs   678   owner matrix, user permissions, docstatus lock, allow_on_submit
├── search.rs        267   FTS index lifecycle, credential exclusion
├── single.rs        209   Single DocType semantics, authz_owner
├── trash.rs         271   tombstone, restore, purge, retention
└── typed.rs         750   column mapping, decimals, child tables, structured fields
```

**Layout rule (README §2).** Both folders obey it: `support/mod.rs` + children and
`tests/mod.rs` + children, with no `support.rs` or `tests.rs` beside them. The
folder names, however, are the only thing that separates the concerns; `mod.rs`
line 41 re-flattens every fragment's items (F2).

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P1 | fragmentation/size | `FerrisCore/ferris-document/src/engine/support/perm.rs:602` | 809-line file owns five concerns and its own 207-line test module; exceeds the 600-line rule it cites | split `perm/` into document authz, field masking, user permissions, engine-field rejection + `perm/tests.rs` |
| F2 | P1 | fragmentation/layering | `FerrisCore/ferris-document/src/engine/support/mod.rs:41` | glob re-exports flatten 9 fragments into one namespace; no fragment boundary | explicit `support::persist::…`, `support::authz::…`; delete globs |
| F3 | P1 | test-gap/correctness | `FerrisCore/ferris-document/src/engine/support/virtual_read.rs:105` | memo hit returns before computing non-cacheable virtual fields | take the shortcut only when every provider-backed projected field is memoized |
| F4 | P1 | API leak/duplication | `FerrisCore/ferris-document/src/engine/support/fields.rs:241` | `SYSTEM_FIELDS` is public, `is_engine_field` is not; api and website rewrite the predicate | export one `is_engine_field`; delete `versions.rs:50-52` and `form.rs:231-233` |
| F5 | P1 | duplication/layering | `FerrisCore/ferris-document/src/engine/support/perm.rs:59` | the `mask` right re-implements core's role/`ALL_USER_ROLE`/permlevel match | add `has_permlevel_custom_access` in `ferris_core::permissions` and call it |
| F6 | P2 | duplication | `perm.rs:300-305` vs `ferris-core/src/permissions/permission.rs:458` | the "name is the allowed value" User Permission rule is implemented twice | engine delegates that case to the core helper |
| F7 | P2 | docs-drift/correctness | `virtual_read.rs:185` vs `:212` | memo key documented as a hash of the redacted document but is `name\0modified` for stored rows | hash the redacted document, or document the shortcut and add the reveal flags |
| F8 | P2 | duplication | `support/shape.rs:26` vs `ferris-schema/src/doctype_columns.rs:37` | the eight system columns are declared twice (plus `migration::document_columns`) | publish `SYSTEM_COLUMN_NAMES` from `ferris-schema` and consume it |
| F9 | P2 | fragmentation/naming | `support/fields.rs:55` | `fields.rs` mixes timestamps, row persistence, projection, authz, validation and the post-submit lock | move each helper to its owning module |
| F10 | P2 | duplication | `support/typed.rs:214`, `:390`, `support/links.rs:244` | three copies of the 800-bind ceiling and its 999 rationale | one constant in `ferris-db`/`support` |
| F11 | P2 | test-gap | `support/links.rs:226` | the "target has no table → accept" branch is untested | add an unmigrated-target Link test |
| F12 | P2 | dead-code | `engine/mod.rs:528`, `perm.rs:320` | `user_permission_allows_document` has no consumer in the three repositories | use it from `platform.can` or delete it |
| F13 | P2 | duplication | `tests/mod.rs:124` vs `:155`; `perm.rs:613` vs `tests/mod.rs:221-258` | identical `field`/`field_meta` helpers; a second User Permission source fixture | keep one of each; `perm` tests import the shared fixture |
| F14 | P3 | fragmentation | `support/mod.rs:29` | `redact_read` is re-exported explicitly although `:44`'s glob already exports it | delete line 29 |
| F15 | P3 | docs-drift | `tests/mod.rs:10-16` | the group list omits 7 of the 18 modules it declares | list every group or point at the `mod` block |
| F16 | P3 | docs-drift | `support/virtual_read.rs:191` | the clippy allow says `serde_json::Value`, but the matched value is `ferris_core::Value` | correct the comment (or remove the allow) |
| F17 | P3 | docs-drift | `tests/typed.rs:703` vs `:732,746` | the doc says a `Signature` is an object; the fixture writes and asserts a string | fix the doc or the fixture |
| F18 | P3 | docs-drift | `support/fields.rs:40` | `persist_written` starts with a copy of the `read_row` doc paragraph | rewrite the comment |
| F19 | P3 | naming | `support/typed.rs` | "typed" covers column conversion *and* child-table CRUD | rename to `persist/columns.rs` + `persist/children.rs` |

### P1 findings, with evidence

- **F1 [P1] `perm.rs` is a 809-line god file with inline tests** —
  `FerrisCore/ferris-document/src/engine/support/perm.rs:602`
  Quote: `#[cfg(test)]`
  Why: the file spans field-level read/write rules, Password hashing, Secret
  encryption, `SYSTEM_FIELDS`/`STRUCTURAL_FIELDS`, mass-assignment rejection,
  the User Permission row predicate and document authorization, then keeps 207
  lines of tests (602-809). `FerrisCore/AGENTS.md:150` says any hand-written file
  above 600 lines must be split, and `:154` says a file holds code *or* tests.
  The folder split that `support/mod.rs:3-4` celebrates did not satisfy the rule
  it cites: one fragment alone is larger than the 655-line file it replaced.
  Fix: `support/perm/mod.rs` + `mask.rs` (field projection/credentials),
  `user_permissions.rs` (row predicate + write-link rejection),
  `document.rs` (`check_permission`, engine fields) and `perm/tests.rs`.

- **F2 [P1] The folder is re-flattened into one namespace, so `support` is a
  bucket** — `FerrisCore/ferris-document/src/engine/support/mod.rs:41`
  Quote: `pub(in crate::engine) use fields::*;`
  Why: lines 41-57 glob-export every helper from all nine fragments, so callers
  still write `support::can_read`, `support::validate_links`,
  `support::column_values` and `support::redact_read` with no hint of which
  concern or ownership boundary they cross. The files are a size-driven split,
  not an architectural one; `hooks`, `links`, `perm`, `sink`, `shape`, `typed`
  and `virtual_*` have no reason to share a module (persistence, authorization,
  reference validation, lifecycle dispatch and extension registries). It also
  makes any helper a de-facto engine-wide API, so changing one signature touches
  the whole engine. Fix: delete the globs, import the precise fragment in each
  caller, and promote the coherent groups to `engine::persist`, `engine::authz`
  and `engine::virtual`.

- **F3 [P1] A memo hit silently drops non-cacheable virtual fields** —
  `FerrisCore/ferris-document/src/engine/support/virtual_read.rs:105`
  Quote: `return Ok(hit);`
  Why: `memo_fields` (lines 91-99) contains only read-allowed, non-SQL fields
  whose provider reports `cacheable()`. When all of those hit, `memoized_page`
  returns the rebuilt page and the function exits before the `batch.enrich` call
  and the `single_fields` loop (133-168). A DocType with two virtual fields, one
  cacheable and one not (the default for a `VirtualFieldContextProvider`), returns
  a page from the memo without the non-cacheable field: no error, a missing
  value. The test suite only exercises a single cacheable field
  (`tests/fields.rs:929,1067`), so the branch is untested. Fix: only take the
  shortcut when every projected virtual field that needs a provider is in
  `memo_fields`; otherwise compute the remainder after restoring the cached ones.

- **F4 [P1] The engine-field rule is half-published, so two crates copy the
  predicate** — `FerrisCore/ferris-document/src/engine/support/fields.rs:241`
  Quote: `pub(crate) fn is_engine_field(key: &str) -> bool {`
  Why: the list is `pub` (`perm.rs:477`) but the function that composes it with
  `name`/`docstatus` is crate-private. `ferris-api` therefore defines its own
  `is_engine_field` (`FerrisCore/ferris-api/src/router/versions.rs:51`:
  `field == "name" || field == "docstatus" || ferris_document::SYSTEM_FIELDS.contains(&field)`)
  and `ferris-website` a third (`FerrisFramework/ferris-website/src/website/form.rs:232`).
  Three owners decide which fields a restore, a diff or a public form may write;
  adding a new engine field updates the list but not the two predicates' contract,
  and a divergence would be silent. Fix: export
  `pub fn is_engine_field(&str) -> bool` (or `is_framework_field`) from
  `ferris-document` and delete both copies.

- **F5 [P1] The `mask` right is decided in the engine by copying core's
  permlevel matcher** — `FerrisCore/ferris-document/src/engine/support/perm.rs:59`
  Quote: `&& rule.grants_custom("mask")`
  Why: `field_mask_allowed` (47-62) re-implements the same
  `permlevel == field.permlevel && role match && (role == ALL_USER_ROLE ||
  user.has_role)` loop that `ferris_core::permissions::has_permlevel_access`
  already owns (`ferris-core/src/permissions/permission.rs:344-348`). The role
  semantics are a core rule ("the helper is the single place that answers the
  question", `permission.rs:265-269`); the engine now has a second answer that
  only differs by `grants_custom("mask")`. A change to role matching (hierarchy,
  team roles, principal expansion) updates core and leaves this copy behind.
  Fix: core exposes
  `has_permlevel_custom_access(rules, user, permlevel, "mask")`; the engine passes
  its effective metadata and keeps only the projection decision.

### P2/P3 details

- **F6 [P2] The User Permission name rule exists twice.** The engine's
  `user_permission_group_allows` compares the document's `name` when
  `allow == ctx.doctype` (`perm.rs:300-305`); core's `check_permission` already
  denies the same case through `value_denied_by_user_permissions`
  (`ferris-core/src/permissions/permission.rs:458`, helper at
  `user_permission.rs:226`). The engine version is a superset (it also walks
  Link fields), so the duplication is currently consistent, but the "document is
  the allowed value" rule has two implementations. Cite: `perm.rs:300`,
  `permission.rs:458`.
- **F7 [P2] The memo key does not match its documentation.** Line 185 says
  "A stable hash of the redacted document"; for a stored row the key is only
  `name` + `modified` (`virtual_read.rs:206-213`). `auth.rs:45-47` promises that
  "two callers with different redactions ... get separate entries", but
  `reveal_password_hash`, `reveal_secrets` and the effective permlevel are not in
  the key. The request scope keeps the window narrow, and the doc at 194-197
  explains the shortcut, but the two module-level claims are false as written.
  Fix: hash the redacted document in all cases, or add the reveal flags to
  `VirtualFieldMemoKey` and correct the docs.
- **F8 [P2] The system-column list is declared three times.** `shape.rs:26`
  (`pub(in crate::engine) const SYSTEM_COLUMNS: [&str; 8] = [`), the private
  `SYSTEM_COLUMNS` in `ferris-schema/src/doctype_columns.rs:37`, and the `Column`
  list built by `ferris-schema/src/migration/schema.rs:32`. `shape.rs:7` even
  says the eight system columns come "of `ferris_schema::migration::document_columns`",
  but the file hardcodes them. A new system column must be added in three places
  with no compiler link. Fix: publish the names next to `document_columns()`.
- **F9 [P2] `fields.rs` is a grab bag.** One 243-line file holds
  `set_docstatus_value` (9), `field_str` (16), `rfc3339` (31), the row UPDATE
  `persist_written` (55), `project` (108), the read predicate `can_read` (130),
  `validate` (157), `is_single` (179), `guard_update_after_submit` (192) and
  `is_engine_field` (241). Persistence belongs with `sink`/`typed`, the authz
  predicate with `perm`, validation with `crate::validation`; the name `fields`
  describes none of it.
- **F10 [P2] The bind ceiling is copied three times.** `typed.rs:214`
  (`const MAX_PARAMS: usize = 800;`), `typed.rs:390` (same declaration again, read
  path) and `links.rs:244` (`for chunk in unique.chunks(800)`), plus `read.rs:641`
  for `only_names`. The 999-variable rationale is repeated in comments at each
  site. One constant (ideally from `ferris-db`) removes the drift risk.
- **F11 [P2] The lenient Link branch is untested.** `links.rs:226`
  (`if !sink.table_exists(&table).await? {`) accepts every reference to a target
  whose table does not exist. `tests/links.rs` covers missing, present, dynamic,
  multi-select, child-path, virtual-target, submit and `apply` cases, but every
  non-virtual target is seeded, so no test reaches this branch. A regression that
  made an unmigrated target fail writes (or that deleted the guard) would pass
  the suite. Add a test that registers a target and links to it before
  `ensure_table`.
- **F12 [P2] `user_permission_allows_document` is dead public surface.**
  `grep -rn "user_permission_allows_document" FerrisCore FerrisFramework` returns
  only its definition (`engine/mod.rs:528`) and its re-export (`lib.rs:43`). The
  doc comment says it exists "so `platform.can` can answer a row-level question"
  (`engine/mod.rs:520-527`), but no such call exists. Either wire `platform.can`
  or delete the export; the internal predicate in `perm.rs:320` is used.
- **F13 [P2] Test fixtures are duplicated.** `tests/mod.rs:124` and `:155`
  declare byte-identical `field_meta`/`field` constructors; `perm.rs:613-642`
  re-implements the `Static`/`Installed`/`install` User Permission source that
  `tests/mod.rs:221-258` already exposes (and `tests/permissions.rs:581` already
  imports). `tests/typed.rs:3` adds a third `field` with different arity that
  shadows the prelude one. Keeping one of each makes a future fixture change
  one edit, not four.
- **F14 [P3] Redundant re-export.** `support/mod.rs:29`
  (`pub(in crate::engine) use perm::redact_read;`) duplicates what the glob at
  `:44` already exports.
- **F15 [P3] Stale test-group doc.** `tests/mod.rs:10-16` names crud, batch,
  transitions, list, permissions, fields, refs, single, naming and runtime, but
  the module block at 34-50 also declares `defaults`, `links`, `search`, `trash`,
  `typed`, `versioning` and `virtual_doctype`.
- **F16 [P3] Misleading clippy allow.** `virtual_read.rs:191` says
  "serde_json::Value is a container", but the function matches
  `ferris_core::Value`; the comment sends a reader to the wrong type (and the
  allow may no longer be needed).
- **F17 [P3] Test contradicts its own doc.** `tests/typed.rs:703` says "a
  `Signature` is an object"; the fixture writes a data-URL string (`:732`) and
  asserts a string (`:746`). Either `Signature` is structured or the comment is
  wrong.
- **F18 [P3] Copy-pasted doc comment.** `fields.rs:40` starts
  "`DocumentEngine::read_row` through an explicit `WriteSink`" on
  `persist_written`, a write function; the read-row paragraph belongs to
  `read_row_via`.
- **F19 [P3] Names that hide ownership.** `typed.rs` owns both value conversion
  and child-table persistence; `fields.rs` owns persistence and authorization.
  A reader cannot tell from a `use` line which of the three files owns a
  behaviour.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B / C | Verdict |
|---|---|---|---|
| engine-owned field list | `support/perm.rs:477` (`SYSTEM_FIELDS`, 10) | `ferris-api/src/app_metadata/types.rs:50` (`SYSTEM_FIELDS`, 5, app-fixture fields); `ferris-server/src/app_hooks.rs:75` (`PATCH_SYSTEM_FIELDS`, 7); `ferris-integrations/src/runtime/auto_repeat.rs:25` (clone fields) | same name, different sets; the API list is a distinct app-manifest concept, but the shared name invites the wrong import |
| engine-field predicate | `support/fields.rs:241` | `ferris-api/src/router/versions.rs:50-52`; `ferris-website/src/website/form.rs:231-233` | same predicate three times (F4) |
| system columns | `support/shape.rs:26` | `ferris-schema/src/doctype_columns.rs:37`; `ferris-schema/src/migration/schema.rs:32` | three spellings of one physical contract (F8) |
| field-level role match | `ferris-core/src/permissions/permission.rs:335-348` | `support/perm.rs:47-62` | second matcher for `mask` (F5) |
| User Permission "own name" rule | `ferris-core/src/permissions/permission.rs:458` | `support/perm.rs:300-305` | second predicate (F6) |
| SQLite bind ceiling (800/999) | `support/typed.rs:214` | `typed.rs:390`; `links.rs:244`; `read.rs:641` | four sites, one fact (F10) |
| `field`/`field_meta` test fixture | `tests/mod.rs:124` | `tests/mod.rs:155`; `tests/typed.rs:3` | duplicate helper (F13) |
| User Permission source fixture | `tests/mod.rs:221-258` | `support/perm.rs:613-642` | duplicate fixture (F13) |

The question "is `SYSTEM_FIELDS` owned twice in `ferris-api`?" has a precise
answer: **no for the engine list** — `ferris-api` consumes
`ferris_document::SYSTEM_FIELDS` in `router/versions.rs:51`. The apparent second
owner, `app_metadata/types.rs:50`, is a different five-entry list for fixture
files. The real duplication is one level up: the *predicate* over the list is
re-implemented in `ferris-api` and `ferris-website` because the engine does not
export it (F4).

## 6. Proposed target structure

```
engine/
├── persist/                    # one reason to exist: rows and columns
│   ├── mod.rs                  # declares, re-exports; no logic
│   ├── sink.rs                 # Db/Tx seam (moved from support)
│   ├── shape.rs                # DocShape, row_to_document, system-column names
│   ├── columns.rs              # column_value, placeholders, update_set, nullable_column
│   ├── children.rs             # write/delete/read children + batch
│   ├── document.rs             # persist_written, insert_row, snapshots
│   └── tests.rs                # the current tests/typed.rs coverage
├── authz/                      # one reason to exist: applying core decisions
│   ├── mod.rs
│   ├── document.rs             # check_permission wrapper, can_read, authz_owner
│   ├── fields.rs               # apply_field_permissions_write, redact_read,
│   │                           #   field_level_allowed (delegating to core)
│   ├── user_permissions.rs     # per-row predicate + write-link rejection,
│   │                           #   delegating the "own name" case to core
│   └── tests.rs
├── virtual/
│   ├── mod.rs
│   ├── registry.rs             # the moved virtual_fields.rs
│   └── read.rs                 # virtual_read(_many) with the memo fix
├── validate/
│   ├── documents.rs            # validate, guard_update_after_submit
│   └── links.rs
└── hooks.rs
```

Visibility and ownership changes:

- `support/mod.rs` disappears; `engine/mod.rs` re-exports only what other crates
  use (`SYSTEM_FIELDS`, `is_engine_field`, virtual registry,
  `user_permission_allows_document` if it gets a consumer).
- `is_engine_field` becomes `pub`; `ferris-api` and `ferris-website` delete their
  copies.
- `has_permlevel_custom_access` and a document-level User Permission predicate
  move to `ferris_core::permissions`; the engine keeps only the application of
  those decisions and the field projection.
- `SYSTEM_COLUMNS` moves to `ferris-schema` next to `document_columns()`; the
  engine imports the names.
- The 800-bind ceiling becomes one `ferris_db` constant.
- `support/perm.rs` is split along the `authz/` tree above; its tests move to
  `authz/tests.rs`, satisfying the Core rule that a file holds code or tests.

## 7. Risks and open questions

- **F3 reachability.** The memo bug needs two virtual fields on one DocType with
  different `cacheable()` answers. The WASM host registers a batch provider whose
  `cacheable()` may be uniform; a mixed doctype is legal today, but how common it
  is cannot be decided from this slice. The correctness defect is independent of
  frequency.
- **Moving the `mask` rule to core.** `PermissionRule` carries
  `custom_permissions` as untyped strings (`ferris-core/src/permissions/permission.rs:226`
  `grants_custom`), so a typed `mask` right would be a core contract change and
  a versioned release, not a local refactor.
- **`SYSTEM_FIELDS` ownership.** The list is consumed by three repositories; it
  may belong in `ferris-schema` with the physical contract rather than in the
  engine's `perm.rs`. That move changes a public path and needs a deprecation
  window even at 0.x per the release policy.
- **Anonymous field levels.** `field_level_allowed` returns `true` for anonymous
  callers at level 0 (`perm.rs:27-28`) on the assumption that
  `check_permission` already admitted the document. If a future caller invokes
  `redact_read` without that check, the assumption is invisible; only a test
  would catch it.
- **Not verified:** no build, no test run, no cross-repository type check.
  Consumers outside the three checkouts are unknown; the "no consumer" claim for
  `user_permission_allows_document` covers only these checkouts.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/fields.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/perm.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/typed.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/virtual_read.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/crud.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/links.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/list.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/search.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/single.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/trash.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/typed.rs
