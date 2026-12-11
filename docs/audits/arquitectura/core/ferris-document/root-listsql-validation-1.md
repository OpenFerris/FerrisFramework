# FerrisCore/ferris-document — root, list_sql, validation — architecture audit

Status: audit only. No production code was changed. Every `file:line` below was
read; every P0/P1 quote was re-read from the file before it was written here.

## 1. Scope

Front `core-doc-root-1`: the root-level modules of the document engine —
versioning, list planning, validation, naming, filters, sharing, workflow and
the ambient auth context — plus the two integration test binaries.

| Fact | Value |
|---|---|
| Files | 20 |
| Lines | 6 119 |
| Crate | `FerrisCore/ferris-document` (engine of the base workspace) |
| Consumers | `ferris-api` (Core), `ferris-server`, `ferris-cli`, `ferris-scheduler`, `ferris-macro`, `ferris-wasm` (Framework) |

What the slice does:

- `versioning` owns the `tab_version` / `tab_version_anchor` schema, the version
  row decoder, the hash chain, retention purge and the `DeletedDocument`
  tombstone type.
- `list_sql` turns a `ListQuery` into one `WHERE`/`ORDER BY`/`LIMIT` statement
  and reports every predicate it could not push as a `Residual`.
- `filters` evaluates the filters SQL refused, in Rust, and defines the OR-group
  rule both halves share.
- `validation` dispatches one rule per fieldtype and adds the conditional
  (`mandatory_depends_on`, `set_only_once`, `read_only_depends_on`) half.
- `naming` formats series/expression names, mints random names and computes the
  amendment suffix; `cursor` encodes the opaque keyset token.
- `sharing` owns `tab_share`, `workflow` the state machine and its global
  registry, `activity` the merged timeline, `auth` the task-scoped identity.

How it is wired: `src/lib.rs:3-21` declares every module `pub` except
`runtime`; `list_sql` is consumed only by `engine/read.rs:614`; `validation` by
`engine/support/fields.rs:166,171` and `engine/write/update.rs:361`; `cursor` by
`ferris-api/src/store/crud.rs:192`; `sharing` by `ferris-api/src/collab.rs:261`;
`workflow`'s global by `ferris-macro/src/workflow.rs:132` and
`ferris-cli/src/main.rs:204`.

## 2. Published API surface

| Item | Declared | Consumer (grep) |
|---|---|---|
| `ListCursor` | `src/cursor.rs:25` | `FerrisCore/ferris-api/src/store/crud.rs:192` |
| `Plan`, `Residual`, `ResidualReason`, `is_column_field`, `is_filterable_field` | `src/list_sql/mod.rs:56` | none outside the crate (see F10) |
| `Plan::build` / `select_page` / `count` … | `src/list_sql/plan.rs:25,543,616` | `src/engine/read.rs:614,708,715` |
| `ListFilter`, `FilterOp`, `parse_list_filters`, `or_groups` | `src/filters.rs:23,27,40,106` | `FerrisCore/ferris-api/src/store/query.rs:3`, `aggregate.rs:36` |
| `validate_field`, `validate_mandatory_conditions`, `validate_update_rules` | `src/validation/mod.rs:17,158,199` | `src/engine/support/fields.rs:166,171`, `src/engine/write/update.rs:361` |
| `is_valid_email/phone/url` | `src/validation/format.rs:1,33,47` | none outside the crate (grep) |
| `VersionManager`, `DocumentVersion`, `ChangeType`, `purge_expired_versions` | `src/versioning.rs:213,150,173,570` | `FerrisFramework/ferris-scheduler/src/scheduler/core/duties.rs:193` (purge only) |
| `ActivityStore`, `ActivityEntry` | `src/activity.rs:29,25` | `FerrisCore/ferris-api/src/activity.rs:19,48` |
| `ShareManager`, `DocShare`, `SharePermission`, `ShareAuthorizer` | `src/sharing.rs:166,66,20,14` | `FerrisCore/ferris-api/src/collab.rs:23,261`; authorizer: **no consumer** (F4) |
| `Workflow*`, `global_workflow_engine` | `src/workflow/mod.rs:110`, `engine.rs:166` | `ferris-macro/src/workflow.rs:132`, `ferris-cli/src/main.rs:204`, `src/engine/write/workflow.rs:65` |
| `NamingProvider`, `format_series`, `NamingSeriesStore` | `src/naming/mod.rs:22-23` | `format_series` only `src/naming/store.rs:65` |
| `with_user/with_app/with_job`, `current_user` | `src/auth.rs:78,97,111,126` | `ferris-server/src/router/auth_layers.rs:35`, `ferris-api/src/store/meta.rs:125`, `observability/audit.rs:110,119` |

Errors come only from the `ferris-core` taxonomy (`Error::Validation`,
`Error::Authz`, `Error::Workflow`, `Error::Document`); no local error enum leaks
except `VersionChainError` (`src/versioning.rs:508`), which converts into the
taxonomy at `:547`.

## 3. Internal structure map

```
src/
  activity.rs                 432  merged timeline (versions+comments+likes+mail)
  auth.rs                     140  tokio task-locals + virtual-field memo
  cursor.rs                   167  base64url keyset cursor
  filters.rs                  481  Rust evaluator, OR groups, timestamp compare
  lib.rs                      104  module list, re-exports, test_scope lock
  sharing.rs                  422  tab_share, DocShare, ShareManager
  versioning.rs               955  DDL + decoder + manager + hash chain + purge + tests
  list_sql/
    mod.rs                     85  doc, re-exports, cursor_value_is_bindable
    render.rs                 243  Predicate → SQL, LIKE escaping
    types.rs                  546  column sets, coercion, timestamp range, Plan struct
    plan.rs (other front)     882  Plan::build and the SELECT/COUNT renderers
    tests/columns.rs          541  pushdown end-to-end
  naming/  mod.rs 27 · amend.rs 63 · pattern.rs 286
  validation/ mod.rs 247 · format.rs 49 · tests.rs 556
  workflow/ mod.rs 252 · engine.rs 168
tests/  bench_db.rs 338 · search_live.rs 185
```

Layout rule (README §2): the four multi-file modules follow it — `list_sql/`,
`naming/`, `validation/`, `workflow/` each have a `mod.rs` plus fragments, and
no `Name.rs` sits beside a `Name/` directory anywhere in `src/`. Two placement
defects remain (F11): `mod` declarations live at the *bottom* of
`validation/mod.rs` and `workflow/mod.rs`, after the logic they should only
frame, and `validation/mod.rs` keeps ~230 lines of dispatch logic that the rule
puts in a fragment.

## 4. Findings

### P0

- **F1 [P0] `tab_version` is owned by this crate but read and decoded again in `ferris-api`** — `FerrisCore/ferris-document/src/versioning.rs:10`
  Quote: `pub(crate) const TAB_VERSION: &str = "tab_version";`
  — `FerrisCore/ferris-document/src/versioning.rs:121`
  Quote: `fn row_to_version(row: &Row) -> DocumentVersion {`
  Why: the table name is `pub(crate)`, so the API layer cannot import it and
  hardcodes the literal at `FerrisCore/ferris-api/src/router/versions.rs:136`
  (`const VERSION_TABLE: &str = "tab_version";`), then re-implements the decoder
  and the paging queries at `:152-240`; the re-implementation says so itself at
  `:244`: "Mirrors `ferris_document`'s private decoder so this module can page
  the table without a second `get_versions` that loads every row first. The two
  must agree on the tolerant defaults". That is a duplicated source of truth for
  a storage contract, not a helper: a change to `row_to_version`
  (`:121-146`, `u32::MAX` saturation, empty hash = pre-chain row, tolerant
  `change_type`) silently diverges the history endpoint from the activity feed.
  `VersionManager::get_versions_page` (`:335`) exists and is unused by the API,
  and the only reason is that it returns ascending order while the route needs
  `DESC` — the missing capability, not a missing method, forced the copy.
  Fix: publish one reader (`get_versions_page_desc` or a `VersionPage` with
  direction) and make `TAB_VERSION` public-or-encapsulated; delete
  `load_versions_page`/`row_to_version` from `ferris-api`. A change to the
  version row then touches one crate.

### P1

- **F2 [P1] the timestamp grammar has two (three) owners, and they disagree** — `FerrisCore/ferris-document/src/filters.rs:162`
  Quote: `const TIMESTAMP_FORMATS: &[(&str, Precision)] = &[`
  — `FerrisCore/ferris-document/src/list_sql/types.rs:262`
  Quote: `const NAIVE: &[(&str, Option<i64>)] = &[`
  Why: `filters.rs:162-169` is the Rust evaluator's table (with `Precision`);
  `list_sql/types.rs:262-270` is the SQL planner's table (with a bucket `span`);
  `validation/rules.rs:327-337` is a third list deciding what a `Datetime` may
  be stored as. The planner's decisions ("is this minute a bucket? is this text
  orderable?") are only correct if its table parses exactly what
  `filters::parse_timestamp` parses; the two are kept in sync by hand across
  modules, and `timestamp_guard` (`types.rs:513-532`) already has to special-case
  what the evaluator does. Concretely, `filters.rs:159-161` special-cases
  `%Y-%m-%dT%H:%M` because "`<input type="datetime-local">` submits" it, while
  the writer's list at `validation/rules.rs:327-337` has no minute-only arm
  (only RFC 3339 and `%Y-%m-%d %H:%M:%S`), so a minute-precision value is a
  read-side concept the write side never names — the Desk normalizes it away at
  `ferris-desk-core/src/form/payload.rs:156-173`, and a direct API client is on
  its own. A drift here does not fail loudly: the
  pushed predicate and the Rust predicate return different row sets, the exact
  failure `list_sql/types.rs:99-101` says the module exists to prevent.
  Fix: one `ferris_schema` (or `filters`) timestamp module that exposes
  `parse(text) -> (instant, Precision, span)`; the planner derives pushability
  from it instead of carrying a second table.

- **F3 [P1] `reqd` and `is_empty_value` are two definitions of "empty" in the same module; a required child table passes `reqd`** — `FerrisCore/ferris-document/src/validation/mod.rs:24`
  Quote: `if field_meta.reqd && (value.is_null() || value.as_str().is_some_and(str::is_empty)) {`
  — `FerrisCore/ferris-document/src/validation/mod.rs:113`
  Quote: `fn is_empty_value(value: &Value) -> bool {`
  Why: `is_empty_value` (`:113-120`) is the module's own answer — `Null`,
  trimmed empty string and an **empty `Array`** are empty (`:117`,
  `Value::Array(items) => items.is_empty()`). `validate_field` does not use it:
  its required check treats only `Null`/`""` as empty, and a `Table` field has
  no arm in the type dispatch (`:42-66`, `_ => {}`), so `reqd: true` on a child
  table accepts `[]` on a direct REST/plugin write. `is_empty_value` runs only
  inside `validate_mandatory_conditions` (`:175`), i.e. only when the metadata
  happens to declare `mandatory_depends_on`. The engine explicitly never
  validates child rows on their own (`:129-135`), so nothing else catches it.
  Two rules for one concept, and the one that misses the case is the
  unconditional one.
  Fix: make `validate_field`'s required branch call `is_empty_value`, and add a
  `Table` regression to `validation/tests.rs` (today every required test is
  `Data`, `:329-336`).

- **F4 [P1] share authorization has two owners: the engine's `authorize` and a `ShareAuthorizer` seam no one implements** — `FerrisCore/ferris-document/src/sharing.rs:214`
  Quote: `if let Some(authorizer) = &self.authorizer {`
  Why: `ShareManager::share` documents itself as "authorized by `granted_by`"
  (`:205`) but performs the check only when a hook was installed (`:214-221`);
  `with_authorizer` (`:189`) has **no caller** in either repository:
  `grep -rn --include='*.rs' "ShareAuthorizer\|with_authorizer" FerrisCore FerrisFramework`
  returns only `sharing.rs` (`:14,164,169,189`) and the `lib.rs:48` re-export.
  The live decision is `ferris-api`'s `ensure_shareable`
  (`FerrisCore/ferris-api/src/store/meta.rs:91-98` → engine
  `get_for(..., Permission::Share)`) in the REST path and the engine's
  `authorize` (`src/engine/shares.rs:119`) everywhere else. So the public
  `ShareManager::share` is an unaudited write path whose doc claims a guard it
  does not have by default, and a second, unused mechanism competes with the
  real one.
  Fix: delete the `ShareAuthorizer` trait and the `granted_by` parameter, or
  require the authorizer in `ShareManager` (no `Option`) and implement it once
  over `DocumentEngine::authorize`; never leave a public grant path that checks
  nothing.

- **F5 [P1] ambient identity is a second principal beside `EngineContext`, and the audit reads the other one** — `FerrisCore/ferris-document/src/auth.rs:20`
  Quote: `tokio::task_local! {`
  — `FerrisCore/ferris-document/src/crud.rs:38`
  Quote: `ctx.user = crate::auth::current_user();`
  Why: the engine's public API is explicit (`ctx.user`), but the crate keeps
  `CURRENT_USER`/`CURRENT_APP`/`CURRENT_JOB` and a per-request memo, and the
  typed CRUD overwrites the explicit context from it
  (`src/crud.rs:38`), as does the REST helper
  (`FerrisCore/ferris-api/src/store/meta.rs:125`). Authorization then uses
  `ctx.user` while the document audit uses the ambient cell
  (`FerrisFramework/ferris-server/src/observability/audit.rs:110`,
  `let actor = ferris_document::current_user()`), so the recorded actor and the
  principal that authorized the write can differ whenever a caller builds a
  context by hand inside a request scoped as somebody else — and nothing
  reconciles them. The engine crate also now depends on `tokio` solely for
  this (`Cargo.toml`), which is the request layer's concern. (It is also used
  for the DDL mutex at `engine/shares.rs:53`, so the dependency would stay —
  but the identity scope is what makes it a request-layer crate.) It is not a panic
  risk (`try_with` everywhere) but it is a request-lifecycle concept living in
  the engine.
  Fix: one principal. Move the task-local scope to `ferris-server`/`ferris-api`
  (or into a small `ferris-request` crate) and have the engine take identity
  only through `EngineContext`; the audit hook should receive the acting user
  from the hook context, not from a global.

- **F6 [P1] `parse_list_filters` silently drops malformed filters, which is the failure mode the same crate says it exists to prevent** — `FerrisCore/ferris-document/src/filters.rs:38`
  Quote: `/// Unparseable rows are skipped so a malformed filter never breaks a list`
  — `FerrisCore/ferris-document/src/list_sql/types.rs:100`
  Quote: `/// filter is a filter that quietly changes the result set, which is the failure`
  Why: the second quote is `list_sql/types.rs:100-101`, written about residual
  filters; the serializer obeys the opposite rule one module over. A typo in a
  filter row (`["status"]`, a bad operator token, a non-array row) is dropped
  and the request returns **more** rows than asked, with `total` counting them,
  while the test `skips_malformed_rows` (`filters.rs:352-355`) locks the
  behavior in. `FilterOp::from_str` already falls back to `Equals` on an unknown
  operator (`:56-60`), which turns `["x","equalsx","y"]` into an equality on
  "y" — the other silent reinterpretation. Two policies for one input grammar,
  and the permissive one is invisible to the caller.
  Fix: reject the request (`ValidationError::InvalidValue` naming the row) or
  return the skipped rows beside the parsed ones so the caller can decide; one
  policy, tested.

- **F7 [P1] `versioning.rs` is a 955-line god file holding five unrelated concerns** — `FerrisCore/ferris-document/src/versioning.rs:213`
  Quote: `pub struct VersionManager {`
  Why: the file is a leaf module (no `versioning/` directory) and carries: the
  DDL of two tables (`:16-61`), the row decoder (`:121-146`), the manager and
  its dual DB/in-memory backends (`:213-430`), the hash-chain verifier and its
  error enum (`:432-553`), retention purge (`:566-673`) and 275 lines of tests
  (`:681-955`). The README's fragmentation rule (§1.4, §3) names a 600+ line
  file with several unrelated concerns as P1; this is one, and the concern that
  does not belong at all is `DeletedDocument` (`:184-207`), the trash tombstone
  whose table and lifecycle live in `engine/write/delete_trash.rs`.
  Fix: `versioning/{mod.rs, schema.rs, store.rs, chain.rs, purge.rs, trash.rs}`
  with `mod.rs` re-exporting; move `DeletedDocument` next to its writer.

### P2

- **F8 [P2] `is_column_field` is public, documented as "backed by a real column", and only knows the eight system columns** — `src/list_sql/types.rs:50-53`. `Plan::build` has to write
  `is_column_field(field) || declared_column(columns, field).is_some()`
  (`plan.rs:170`) because the predicate alone is wrong for a declared field;
  the public name promises the union. Rename to `is_system_column` (or take
  `columns`) and re-export the honest name.
- **F9 [P2] `ListFilter` has an unenforced value invariant, and the two SQL
  paths normalize a non-string value differently** — `parse_list_filters`
  stringifies every value (`filters.rs:65`), but the struct is `pub` with `pub`
  fields and `ferris-api` builds one from a JSON object with the raw value
  (`aggregate.rs:832-840`). `render::sql_predicate` stringifies again
  (`render.rs:44`), while `declared_filter_predicate` uses
  `value.as_str().unwrap_or_default()` (`render.rs:63-64`, also `:116-121`), so
  a numeric value on a declared column silently becomes `""` and is reported as
  `EmptyStringNotPushed` instead of a typed value. Make the field private behind
  a constructor that stringifies, or accept `Value` consistently.
- **F10 [P2] `pub mod list_sql` publishes a planner nothing outside the crate
  consumes** — `src/lib.rs:14`. `grep -rn --include='*.rs' "list_sql\|is_column_field\|ResidualReason" FerrisCore FerrisFramework`
  finds consumers only under `ferris-document/src`. Publishing it freezes
  `Plan`/`Residual`/`ResidualReason` as a contract (the reason strings in
  `types.rs:144-166` are user-visible already) with no external caller. Make it
  `pub(crate)` until the API layer actually needs to explain a residual.
- **F11 [P2] module declarations at the bottom of two `mod.rs` files, and logic
  in `validation/mod.rs`** — `validation/mod.rs:239-242` (`use rules::*;` then
  `mod format; mod rules;` after 230 lines of functions) and
  `workflow/mod.rs:247-250` (`mod engine;` after the whole state machine). The
  README §2 rule says `mod.rs` declares its children and public surface, logic
  lives in fragments; a reader cannot see the module tree until the last lines.
  Move the declarations to the top and the glob to an explicit import list;
  move `validate_field`'s dispatch into `validation/rules.rs`.
- **F12 [P2] two backends per manager (DB and in-memory), each with its own
  code path** — `VersionManager` (`versioning.rs:213-216`,
  `versions: RwLock<HashMap<...>>` beside `db: Option<Db>`) and `ShareManager`
  (`sharing.rs:166-169`) fork every read/write (`versioning.rs:262-310`,
  `:314-328`, `:342-368`, `:415-429`; `sharing.rs:228-264`, `:271-306`,
  `:343-369`). The in-memory branch silently lacks retention anchors, chain
  verification (`load_anchor` is DB-only, `versioning.rs:73-83`) and share
  authorizers, so "same contract with and without a backend"
  (`sharing.rs:336-337`) is not true. Keep the map only behind `#[cfg(test)]`
  as a fake, not as a production fallback.
- **F13 [P2] `is_valid_url` only checks the scheme prefix** — `validation/format.rs:47-49`:
  `https://` alone, `http://` plus a space, and any garbage after the scheme
  pass, and this is the engine's only URL rule (`validation/rules.rs:137-149`).
  Either validate host shape or document the rule as "scheme only" so a field
  owner does not assume more.
- **F14 [P2] workflow "allowed actions" is declared twice** — a state carries
  `allowed_actions` (`workflow/mod.rs:38-41`) that is never read for
  enforcement ("informational"), while `Workflow::allowed_actions`
  (`:148-154`) computes a different list from the transitions and also ignores
  `condition`/`required_fields`, so the UI can advertise an action `apply`
  will refuse. Keep the computed one or filter it by the same predicate
  `apply_matching` uses.
- **F15 [P2] the only end-to-end list tests live inside the module tree, and
  the invariant tests stop at one value shape** — `list_sql/tests/columns.rs`
  covers pushdown/keyset well but never a non-string `ListFilter.value` (F9);
  `filters.rs` never tests an unknown operator token (it only asserts malformed
  rows are dropped, `:352`); `validation/tests.rs` has no `Table` required case
  (F3) and no `Percent` precision case. Test-gap, not a behavior claim.

### P3

- **F16 [P3] `SELECT_COLUMNS` duplicates `COLUMN_FIELDS`** — identical value;
  drop it or derive it (`list_sql/types.rs:31`).
- **F17 [P3] the cursor is called opaque but is unsigned base64url JSON** —
  `cursor.rs:9`; a client can decode, edit `k`/`n` and re-encode. `identify`
  (`:105-115`) rejects a foreign `doctype`/order but not a forged value, and a
  forged value only re-filters rows the caller may already read — worth saying
  in the doc instead of implying a guarantee.
- **F18 [P3] `activity.rs` documents "three queries"** — `:41-42`, `:49` — but
  merges four (versions, comments, likes, `tabCommunication`, `:136-184`).
- **F19 [P3] the engine's public surface re-exports another crate's DTO** —
  `activity.rs:25` re-exports `ActivityEntry`/`ActivityKind` from
  `ferris-schema` "so `ferris-api` can build the feed without importing from
  `ferris-schema`"; the API can import it directly.
- **F20 [P3] `changed_at` is compared as text** — `versioning.rs:576,599`
  compares RFC 3339 text with `<`; correct only while every writer stores
  `+00:00` (the engine does, `:260`). A row written with another offset is
  purged at the wrong time. Say so, or store epoch seconds like the list
  columns.
- **F21 [P3] naming claims one date-token grammar but has two** —
  `naming/mod.rs:4-5` says "the date tokens live here once instead of in each
  formatter", while `format_series` (`naming/pattern.rs:18-56`) re-implements
  `YYYY`/`YY`/`MM`/`DD` inline and supports fewer tokens than `date_token`
  (`:84-98`).
- **F22 [P3] `unwrap` on the naming write path** — `naming/pattern.rs:32`
  `chars.next().unwrap()`; safe because of the `peek()` above, but it is an
  `unwrap` on a request path.
- **F23 [P3] `unreachable!` in SQL rendering** — `list_sql/render.rs:174` is a
  latent panic if the operator set grows; return the residual instead.
- **F24 [P3] five copies of the `800` bind ceiling** — `engine/read.rs:641,661`,
  `engine/support/typed.rs:214,390`, `engine/support/links.rs:244`; one named
  constant in `ferris_db` (or `ferris_schema`) should own it.
- **F25 [P3] glob import of a child module** — `validation/mod.rs:239`
  `use rules::*;` pulls the private helpers into the parent and hides where
  each rule lives.
- **F26 [P3] the trash tombstone lives with versioning** — `versioning.rs:191`
  defines `DeletedDocument`, but `engine/write/delete_trash.rs` writes it; type
  and owner are apart.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| Version row decode + paging | `ferris-document/src/versioning.rs:121,313-369` | `ferris-api/src/router/versions.rs:152-240,244-260` | **P0** (F1) |
| Timestamp/date grammar | `filters.rs:162-210` | `list_sql/types.rs:259-288`; `validation/rules.rs:327-337` | **P1** (F2) |
| "Empty value" for required | `validation/mod.rs:24` | `validation/mod.rs:113-120` | **P1** (F3) |
| Share authorization | `engine/shares.rs:119` + `ferris-api/store/meta.rs:91` | `sharing.rs:14,189,214` (unused) | **P1** (F4) |
| Acting principal | `EngineContext.user` | `auth.rs:20-33` task-locals | **P1** (F5) |
| Malformed-filter policy | `filters.rs:38-60` (drop) | `list_sql/types.rs:99-101` (never drop) | **P1** (F6) |
| OR-group rule | `filters.rs:106-108` | (delegates to `ferris_schema::contract::list`, `render.rs:14-16`) | OK — single owner |
| `in` list split | `filters.rs:136` | `render.rs:62-69`, `render.rs:116-121` | P2 — three copies of `split(',')` |
| Query planning (list) | `list_sql` | — | OK — `ferris-report` does not plan, it executes author SQL (`ferris-report/src/query/engine.rs:135-139`); `ferris-api` only assembles `ListQuery` |
| Query planning (aggregate) | — | `ferris-api/src/aggregate.rs:44,401-417` scans ≤10 000 docs through `list` | gap, not duplication: no aggregate owner in the engine |
| Naming counters | `naming/store.rs` (`tab_series`) | — | OK |
| Field-value validation | `validation/` | — | OK cross-crate: `ferris-schema/src/registry/validate.rs:140` validates the *definition*, not values |

Answering the front's questions:

1. **Who owns query planning?** The list statement has one owner, `list_sql`
   (plan/render/types), and it is correctly confined: `ferris-report` runs
   author-written, read-only SQL and does no planning; `ferris-api` builds
   parameters and never emits a document `SELECT`. The hole is aggregation:
   `Plan` exposes `count` only (`plan.rs:616`), so grouped `count/sum/avg/min/max`
   is answered by scanning documents in `ferris-api`
   (`aggregate.rs:401-417`, cap `:44`) — a second, capped query strategy over
   the same tables, outside the planner.
2. **Is validation owned twice?** No at crate level: value rules live only in
   `ferris-document/validation`, and `ferris-schema`'s `validate` is
   metadata-definition validation. The duplication is *inside* the module
   (two emptiness rules, F3) and in the timestamp grammar shared by writer and
   both readers (F2). The conditional expression grammar is single-owned in
   `ferris_schema::rules` and consumed by both the engine (`validation/mod.rs:139`)
   and the Desk — that one is correct.
3. **Are the task-local auth cells a request-layer leak?** Partly. The engine's
   `DocumentEngine` never reads them; only typed CRUD (`crud.rs:38`), the REST
   context helper (`store/meta.rs:125`) and the virtual-field memo
   (`engine/support/virtual_read.rs:220-267`) do. But the crate owns the
   lifecycle (`with_*`, per-request memo) and the server's audit reads the
   ambient actor while authorization reads `ctx.user`, which is two principals
   for one write (F5). Move the scope to the composition layer and keep
   `EngineContext` as the only principal.
4. **Layout rule.** Compliant for all four modules with children; the only
   violations are declaration placement and logic still in `mod.rs` (F11).

## 6. Proposed target structure

```
ferris-document/src/
  versioning/
    mod.rs        re-exports only
    schema.rs     version_table/anchor_table/ensure_version_schema
    store.rs      VersionManager (DB only) + get_versions_page(desc) + VersionPage
    chain.rs      verify_chain + VersionChainError
    purge.rs      purge_expired_versions + anchor handling
    trash.rs      DeletedDocument (moved beside delete_trash)
  list_sql/       (unchanged shape; mod.rs stays crate-visible)
    time.rs       one shared timestamp/date grammar used by plan + types
  filters.rs      Value-private ListFilter + one timestamp module
  validation/
    mod.rs        declarations + re-exports
    dispatch.rs   Validate_field loop
    rules.rs      per-fieldtype rules
    value.rs      is_empty_value used by both required paths
    format.rs
    tests.rs
  auth.rs         deleted from this crate; scope lives in ferris-server
  sharing.rs      ShareManager without the unused authorizer, or with it required
```

Visibility changes: `pub mod list_sql` → `pub(crate) mod list_sql`;
`TAB_VERSION` encapsulation behind the store; `ShareAuthorizer` removed;
`ListFilter.value` private behind `ListFilter::new`; `is_column_field` renamed
`is_system_column`.

## 7. Risks and open questions

- Moving the task-locals out of `ferris-document` touches `ferris-api`
  (`store/meta.rs`, `data/mod.rs:290`, `desk/search.rs:189`, `router/*.rs`,
  `method.rs:261`), `ferris-server` (`auth_layers.rs`, `observability/audit.rs`,
  `app_hooks.rs`) and `ferris-wasm` (`plugin/call.rs`, `plugin/pool.rs`,
  `host_impl/docstore.rs`). It is a cross-crate change and needs its own wave.
- `VersionManager`'s in-memory backend may be used by tests that assert the
  DB-less contract; deleting it requires checking `ferris-auth`'s user-store
  test (`FerrisCore/ferris-auth/src/user_store/tests.rs:421`).
- Whether `reqd` on a `Table` is *intended* to mean "at least one row" is a
  product decision; the Desk's form may enforce it client-side. The engine
  should still fail closed (F3 is about the engine's own inconsistency).
- Aggregate pushdown (count/sum/avg/group) belongs in `list_sql` or a sibling
  planner; that is a design decision for the list front, not this slice.
  Until then `ferris-api`'s 10 000-row scan is the only answer and it is
  documented as capped (`aggregate.rs:11-12`).
- `ferris-api/src/store/crud.rs:103-105` still says "the engine materialises and
  orders every row before applying `limit`", which `list_sql` made false. Stale
  comment in another front; flagged here because it describes this slice.
- Not verified: no build, test or clippy run was performed (read-only audit);
  no behavior of the Wall-clock/offset purge path (F, P3) was exercised.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/activity.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/auth.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/cursor.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/filters.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/sharing.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/versioning.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/list_sql/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/list_sql/render.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/list_sql/types.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/list_sql/tests/columns.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/naming/amend.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/naming/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/naming/pattern.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/validation/format.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/validation/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/validation/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/src/workflow/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/tests/bench_db.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-document/tests/search_live.rs
