# ferris-document/engine — support helpers and engine test suite (second half) — architecture audit

## 1. Scope

This slice is one half of `FerrisCore/ferris-document/src/engine`'s support and
test surface: **15 files, 5,849 lines**.

- `src/engine/support/` (5 of its 10 files): `hooks.rs`, `links.rs`, `shape.rs`,
  `sink.rs`, `virtual_fields.rs`.
- `src/engine/tests/`: the `mod.rs` harness plus 9 of the 17 test modules —
  `batch`, `defaults`, `fields`, `naming`, `refs`, `runtime`, `transitions`,
  `versioning`, `virtual_doctype`. The remaining eight modules (`crud`, `links`,
  `list`, `permissions`, `search`, `single`, `trash`, `typed`) belong to the
  sibling front `core-doc-engine2-1`.

Wiring: `pub(crate) mod support;` (`FerrisCore/ferris-document/src/engine/mod.rs:506`)
and `#[cfg(test)] mod tests;` (`…/engine/mod.rs:532-533`). Nothing here is
visible outside `ferris-document` except the items `support/mod.rs` re-exports
up to the crate root; the tests can therefore reach `pub(super)` and
`pub(in crate::engine)` internals that no other crate can see.

Layout rule (README §2): both halves comply. `support/` and `tests/` are folders
with a `mod.rs`; `support/mod.rs` only declares and re-exports, and `tests/mod.rs`
adds the shared prelude (`engine()`, `register_common_doctypes`, users, metadata
fixtures) instead of test bodies. This is a positive: the suite's own header says
it was one 2,460-line file, and the split already follows the rule.

The slice tests the write/read lifecycle of `DocumentEngine` and the helpers it
runs: hook dispatch order, link existence, physical shape/column decoding,
the `Db`-vs-`Tx` sink, and the virtual field/doctype registries.

## 2. Published API surface

`support/` publishes nothing new outside the crate: the module is
`pub(crate)`. What it does publish is re-exported through `engine/mod.rs` and
`lib.rs`:

| Item | Declared at | Consumed by |
|---|---|---|
| `register_virtual_field`, `register_virtual_field_with_context` | `support/virtual_fields.rs:225,237` | `FerrisFramework/ferris-wasm/src/store/doctypes.rs:100`; tests `engine/tests/fields.rs:55,157` |
| `register_virtual_doctype`, `VirtualDoctypeProvider` | `support/virtual_fields.rs:174,252` | `FerrisFramework/ferris-wasm/src/store/doctypes.rs:88`, impl at `store/virtual_provider.rs:112` |
| `register_virtual_field_batch`, `VirtualFieldBatchProvider` | `support/virtual_fields.rs:123,265` | `FerrisFramework/ferris-wasm/src/store/doctypes.rs:114`, impl at `store/virtual_provider.rs:310` |
| `register_virtual_field_sql` | `support/virtual_fields.rs:281` | no production caller (`ferris-wasm` uses the provider path); tests `fields.rs:978,1042` |
| `SYSTEM_FIELDS` | `support/mod.rs:28` | `FerrisFramework/ferris-website/src/website/form.rs:232`, `FerrisCore/ferris-api/src/app_metadata/load.rs:324` |
| `Hooks` order contract (doc) | `support/hooks.rs:8-56` | implemented by `engine/write/*`; tested indirectly by `tests/crud.rs` (sibling front) |

The test-visible internals this front also exercises, none of them published:

- `DocumentEngine::read_row` — `pub(super)` (`engine/read.rs:235`), called eight
  times from `tests/fields.rs:238,281,342,376,426,501,516,531` to assert the
  stored (unredacted/unmasked) row.
- `redact_read` — `pub(in crate::engine)` (`support/perm.rs:185`), called
  directly by `tests/fields.rs:714`.
- `crate::engine::search::{ensure,names}` and `table_name`, used by the search
  tests (sibling front); `fields.rs:562` drives `ensure_table_with` directly.

## 3. Internal structure map

```
engine/support/                 (5/10 files in this front, 1,571 lines)
  hooks.rs         119  run_hooks / run_hooks_with_metadata; doc-comment is the
                        authoritative lifecycle order (insert/update/submit/
                        cancel/delete/batch/rename).
  links.rs         275  validate_links: batched per-target existence query,
                        Link / Dynamic Link / Table MultiSelect, 800-name chunks.
  shape.rs         436  DocShape/TableShape resolve, select lists, row→Value
                        decoding, stored_columns, effective_context.
  sink.rs          342  WriteSink (Db|Tx), read_row_via/read_row_for_read_via,
                        insert_row, run_after_insert_hooks, canonical_blob.
  virtual_fields.rs 399 process-wide registries (virtual fields, SQL virtuals,
                        virtual doctypes, batch provider), write rejection,
                        finish_virtual_write.

engine/tests/                   (mod + 9/17 modules, 4,278 lines)
  mod.rs           259  prelude: engine(), register_common_doctypes(), sysadmin/
                        plain_user, field/field_meta, vault_meta/secret_meta,
                        install_test_hasher/install_test_keyring,
                        user_permission_source (lock-holding fixture).
  batch.rs         410  apply/create_bulk after-hooks: committed vs reverted,
                        series rollback, OnSubmit re-read.
  defaults.rs      341  Today/Now/__user/:Token, fetch_from/fetch_if_empty,
                        cycles, malformed/missing sources.
  fields.rs       1119  Virtual DocField (fn + context providers, batching,
                        memo, SQL virtuals), permlevel/Password/Secret masking.
  naming.rs        379  six NamingTypes, Document Naming Rule precedence and
                        atomic counter, explicit name.
  refs.rs          435  ApplyOp::reference and {"$ref"}, rollback, duplicates,
                        forward refs, name+ref rejection.
  runtime.rs       417  workflow gate, version history, framework-log skip,
                        shares (get + list).
  transitions.rs   526  create+submit/cancel in one apply, rollback, after-hooks
                        once post-commit, suppress_events, typed conflicts.
  versioning.rs    177  track_changes=false, absent default, no-op update,
                        submittable always audited.
  virtual_doctype.rs 215 provider list/count/get and missing-provider error.
```

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F01 | P2 | duplication | `tests/transitions.rs:296`, plus `batch.rs:30`, `runtime.rs:95,141,292,369`, `versioning.rs:21,74,100,154`, `naming.rs:218,312` | The `engine()` harness (`tests/mod.rs:52`) builds DB + naming table + engine, but every test that needs the `Db` handle (for `VersionManager`, `ShareManager`, a nested hook engine) reimplements those three lines inline. | A fixture change (extra table, PRAGMA, seeded metadata) must be made in 12 places; `naming.rs` also creates `tabDocumentNamingRule` by hand on top of the shared three lines. | Add `async fn engine_with_db() -> (DocumentEngine, Db)` next to `engine()`; make `engine()` call it, and let the 12 sites use it. |
| F02 | P2 | coupling | `tests/fields.rs:663` (reader) + `tests/permissions.rs:600-611` (mutator) | User-context tests (`fields.rs:257,357,646,663`, `runtime.rs:300-351`) consult the process-wide `PermissionEngine`/`UserPermission` source without holding `crate::test_scope::lock()`, which `AGENTS.md` §4 requires. The mutator takes it, so writers serialise but readers do not. | The lock is the only thing preventing a reader from observing another test's swapped engine; Core's own doc says so (`ferris-core/src/permissions/permission.rs:368-372`). Today no assertion fails because the affected callers are superuser, anonymous, or go through the share path — that is luck, not isolation. | Take `test_scope::lock()` at the head of every test that passes a non-superuser `User`, or make the fixture return the guard. |
| F03 | P2 | coupling | `tests/fields.rs:714` | The masking test calls the internal projection function directly instead of reading through `get`/`list`; the password tests assert on `read_row` (`pub(super)`); naming tests hand-build `tabDocumentNamingRule` DDL and INSERTs (`naming.rs:228-269,322-361`). | The tests pin helper behaviour, not the published contract: deleting the `redact_read` call from `DocumentEngine::get` leaves this test green. | Keep one internal-helper test and add contract assertions through `engine.get`/`engine.list`; move the raw naming-rule fixture into a shared fixture module. |
| F04 | P1 | test-gap | `support/virtual_fields.rs:265` | The published `register_virtual_field_batch` / `VirtualFieldBatchProvider` contract has no test at all. | A cross-crate contract consumed by `ferris-wasm/src/store/doctypes.rs:114` (via `WasmVirtualFieldBatchProvider`, `store/virtual_provider.rs:310`) is unverified: `enrich`, `covers`, the per-page call count and the fallback to the per-field provider can regress silently in both repositories. | Add a test that registers a batch provider for a fixture DocType and asserts one `enrich` call per page, that `covers` gating falls back to `compute_many`, and that a non-cacheable batch is not memoized. |
| F05 | P2 | test-gap | `support/virtual_fields.rs:384` | The Virtual DocType **write** path is untested: `virtual_doctype.rs` covers `list`/`count`/`get` and the missing-provider error only (`tests/virtual_doctype.rs:135-215`), never `create`/`update`/`delete` or the "provider must return a name" rule. | `finish_virtual_write` is the only guard against an unnamed provider row and it is exercised by nothing; `reject_virtual_field_writes` is tested, the write delegate is not. | Add create/update/delete cases to a `PaginatingProvider`-style fixture, including an unnamed response (expect `ValidationError::Invalid`) and the redaction on return. |
| F06 | P2 | test-gap | `support/hooks.rs:37` | `BeforeRename`/`AfterRename` are part of the documented lifecycle order but no test registers either point; `grep -rn "BeforeRename" src/engine/tests` returns nothing. | The rename hooks and the `old_name`/`new_name` metadata (`hooks.rs:77-81`) can regress without a failure; `runtime.rs:167` only checks that history moves. | Register both points on a rename fixture and assert order plus the metadata keys. |
| F07 | P2 | test-gap | `support/links.rs:188` | Two branches of `multi_select_values` / `check_target` are unexercised: the legacy comma-separated string spelling (`links.rs:187-188`) and the 800-value chunking (`links.rs:244`); `tests/links.rs:204` only sends an array. | These are compatibility and SQL-ceiling branches in a published write path; the array-only test cannot detect a broken legacy shape or an off-by-one chunk. | Add one create with `"a, b"` and one with a JSON-string array, plus a document with >800 references to force a second query. |
| F08 | P2 | test-gap | `support/shape.rs:398-404` | The `Currency`/`Percent` "stored value is not a decimal" typed error has no test; `grep -rn "not a valid decimal"` matches only `shape.rs:401`. | The fail-closed branch that replaced a silently dropped field is unverified; a refactor could return `None` again and no test would notice. | Insert a non-numeric text into a `Currency` column around the engine and assert `ValidationError::InvalidValue { field }`. |
| F09 | P3 | duplication | `tests/mod.rs:124,155` | `field_meta` and `field` are byte-identical functions (same signature, same body) kept under two names. | Two names for one fixture helper; a change to the default (e.g. `permlevel`) must be made twice. | Keep `field` and delete `field_meta` (or vice versa), updating every call site. |
| F10 | P3 | docs-drift | `tests/mod.rs:4`, `support/mod.rs:4` | Both module docs cite `AGENTS.md` §4 for the 600-line source rule; the file-size and "tests move to `foo/tests.rs`" rule is §2 ("What this repository is → File size and modular layout"), while §4 is Definition of Done. | A reader following the citation lands on the gate table, not the rule. | Cite §2. |
| F11 | P3 | docs-drift | `tests/mod.rs:10-16` vs `:34-50` | The "Groups:" list names 10 modules and omits `defaults`, `links`, `search`, `trash`, `typed`, `versioning`, `virtual_doctype`, all of which are declared below. | The map of the suite is stale, which is exactly what the split was meant to make obvious. | Generate the list from the `mod` declarations or complete it. |
| F12 | P3 | docs-drift | `support/shape.rs:170-171` | Two consecutive doc lines say the same thing twice ("The `SELECT` list that reconstructs one document." / "… one stored document."). | Duplicated sentence; the second line is the leftover of an edit. | Delete one. |
| F13 | P3 | error-handling | `tests/mod.rs:181` | `install_test_hasher` discards the `bool` returned by `set_password_hasher`, whose contract is "first call wins; a different hasher is refused" (`ferris-core/src/password.rs:37-46`). | The fixture silently does nothing if something else installed a hasher first, and the failure then appears as `Some("argon2…") != Some("hashed:hunter2")` far from the cause. | `assert!(set_password_hasher(...))`, or install via a `#[ctor]`-free once-per-binary fixture that asserts it succeeded. |

**Every P0/P1 needs a verbatim quote; P0: none. P1: F04.**

- **F04 [P1] the public batch-provider contract has no test** — `FerrisCore/ferris-document/src/engine/support/virtual_fields.rs:265`
  Quote: `pub fn register_virtual_field_batch(doctype: &str, provider: Arc<dyn VirtualFieldBatchProvider>) {`
  Why: it is re-exported at `FerrisCore/ferris-document/src/lib.rs:42` and is the
  registration the wasm host uses for a whole page
  (`FerrisFramework/ferris-wasm/src/store/doctypes.rs:114`); the only references
  in the crate are the declaration, the re-exports and the trait docs. Commands:
  `grep -rn "register_virtual_field_batch" src/engine/tests` → no output;
  `grep -rn "register_virtual_field_batch\|VirtualFieldBatchProvider" FerrisFramework/ferris-wasm --include='*.rs'` → only `store/doctypes.rs:24,114,116` and `store/virtual_provider.rs:293-310`, no test file.

## 5. Duplication and overlapping ownership

- **Fixture bootstrap.** `tests/mod.rs:52-59` owns "memory DB + naming table +
  engine", but 12 tests in this front rebuild it by hand
  (`batch.rs:30-34`, `transitions.rs:296-300`, `runtime.rs:95-100,141-146,292-297,369-374`,
  `versioning.rs:21-25,74-78,100-104,154-158`, `naming.rs:218-227,312-321`).
  `register_common_doctypes()` is called from `engine()` and again manually at
  `runtime.rs:99,145,296,373`, so two ownership paths exist for the same
  process-wide fixture.
- **DocType fixtures.** `refs.rs:12-56` (`register_invoice`, `register_ledger`)
  is re-written inline in `transitions.rs:20-30,106-121,203-208,289-294,384-389,461-466`.
  `defaults.rs:26-32` (`doctype`), `fields.rs:794-818` (`batch_meta`,
  `stored_meta`) and `mod.rs:68-75` (`simple`) all build the same
  `DoctypeMeta { name, fields, ..Default::default() }` shape.
- **Field helpers.** `mod.rs:124` (`field_meta`) and `mod.rs:155` (`field`) are
  the same function; `defaults.rs:11-17` adds a third, two-argument `field`.
- **Table DDL.** `naming.rs:222-246` and `naming.rs:316-338` hand-list the
  `tabDocumentNamingRule` columns twice, duplicating
  `ferris_schema::migration::document_columns` plus a local column table; the
  two lists already differ (`digits` and `condition` exist only in the first).
- **Global fixtures.** `install_test_hasher` (`mod.rs:180`) and
  `install_test_keyring` (`mod.rs:192`) own process state that
  `tests/search.rs:175-176` also calls, but no test owns the ordering; see F02.

## 6. Proposed target structure

```
engine/tests/
  mod.rs                    # children + prelude + engine()/engine_with_db()
  fixtures.rs               # DoctypeMeta builders: doctype(), field(),
                            #   invoice/ledger pair, probe doctypes, probe users
  batch.rs … virtual_doctype.rs   # unchanged test bodies, use fixtures::*
```

- Add `engine_with_db()` in `mod.rs` and delete the 12 inline copies (F01).
- Move `register_common_doctypes` and the ad-hoc `DoctypeMeta` builders into
  `fixtures.rs`; keep `mod.rs` free of fixture bodies (it may stay the prelude
  owner, but the builders belong in a leaf module).
- Collapse `field_meta` into `field` (F09); `defaults.rs` and `fields.rs` import
  the shared builder instead of defining local ones.
- Add a `guarded_user_context()` helper that returns `(EngineContext, ScopeGuard)`
  so F02 cannot be forgotten; use it in every test that passes a plain user.
- Keep `support/` as is: it is a correct folder + `mod.rs` split, its `mod.rs`
  only declares/re-exports, and the 600-line rule holds (largest file is
  `perm.rs`, out of this front; the largest in this front is `shape.rs`, 436).

## 7. Risks and open questions

- **The lock rule may be systemic, not local.** `test_scope::lock()` only
  serialises tests that take it. `permissions.rs` (sibling front) holds it while
  a custom engine is installed, but the readers audited here do not, so the
  guarantee is one-sided. Fixing only this front moves the race to any other
  module that reads the engine; the rule needs a suite-wide convention (guard
  returned by the fixture), not twelve local `lock()` calls.
- **`#[cfg(test)]`-only internals.** The suite asserts `read_row` output and
  `redact_read` directly. That is legitimate for a storage-shape assertion, but
  it means the public read path is under-tested; decide whether contract tests
  belong in `ferris-document/tests/` (which today holds only
  `bench_db.rs`, `doctype_macro.rs`, `search_live.rs`, `typed_live.rs`).
- **FTS5 availability.** `tests/search.rs:189-192` returns early when FTS5 is
  unavailable, so the credential-index test passes vacuously on a build without
  FTS5. Not this front's file, but it weakens the "sensitive_fieldnames" claim
  (F08's neighbour).
- **No P0.** Nothing in this slice duplicates a source of truth across crates or
  breaks the crate boundary; the support module is `pub(crate)` and the tests
  stay inside it.
- **Not verified.** No test suite was run (audit rules). F02's failure mode is
  reasoned from `set_global_engine`'s documented contract, not observed.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/hooks.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/links.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/shape.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/sink.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/support/virtual_fields.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/batch.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/defaults.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/fields.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/naming.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/refs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/runtime.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/transitions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/versioning.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/engine/tests/virtual_doctype.rs
