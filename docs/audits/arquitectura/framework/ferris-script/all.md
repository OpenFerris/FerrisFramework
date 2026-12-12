# ferris-script/all — architecture audit

Paths are repo-relative from `/home/stvll/environments/rust/ferris/`. Every
primary finding cites the full `FerrisFramework/...` or `FerrisCore/...` path;
shorthand such as `ferris-report/src/script.rs` in the tables and secondary
clauses means `FerrisFramework/ferris-report/src/script.rs`.

## 1. Scope

`ferris-script` is the sandboxed Rhai runtime behind two product features:
**Server Script** (document-event mutation and `/api/method/script.<name>` value
scripts) and **Script Report** (a report script whose `query(sql)` reaches the
database through a host-supplied trait). It owns no HTTP route, DocType or
catalogue: it owns the engine, its budgets, its error vocabulary and the two
data shapes it returns.

Seven files, 1 173 lines (the manifest matches `wc -l`). Workspace member at
`FerrisFramework/Cargo.toml:22`, deliberately outside `default-members`
(`FerrisFramework/Cargo.toml:20-21`); version from the workspace (0.4.5).
Dependencies: `ferris-core` (`Value`, `Error`), optional `ferris-api` only
under `module`, `rhai 1.27` with `sync` + `serde` (`FerrisFramework/Cargo.toml:125`),
`serde`, `serde_json`, `thiserror`. `#![forbid(unsafe_code)]`
(`FerrisFramework/ferris-script/src/lib.rs:36`), no async runtime, no I/O.

Wiring: `ferris-report` depends on it optionally to implement Script Reports
(`FerrisFramework/ferris-report/Cargo.toml:23,44`;
`FerrisFramework/ferris-report/src/script.rs:13,47-48,83-109`).
`ferris-server` depends on it unconditionally with `module`
(`FerrisFramework/ferris-server/Cargo.toml:102`) and owns the catalogue, hooks,
methods and the client-script route
(`FerrisFramework/ferris-server/src/router/scripts/{catalog,hook,method,mod}.rs`,
catalogue installed at `router/build.rs:415`, route merged at `:593`, registry
marker at `router/modules.rs:83`).

No second Rhai engine exists in either workspace. Running
`grep -rln --include='*.rs' --include='*.toml' rhai FerrisFramework FerrisCore`
returns only `FerrisFramework/ferris-script/src/engine.rs`,
`FerrisFramework/ferris-script/src/lib.rs`,
`FerrisFramework/ferris-script/Cargo.toml` and `FerrisFramework/Cargo.toml`.

## 2. Published API surface

`lib.rs` re-exports ten public types, one of them feature-gated.

| Item | Declared | Consumers (grep) |
|---|---|---|
| `ScriptEngine` (`new`, `with_limits`, `limits`, `validate`, `run_event`, `run_value`, `run_report`) | `FerrisFramework/ferris-script/src/engine.rs:124-382` | `ferris-server/src/router/scripts/catalog.rs:77` (`new`), `:112` (`validate`), `hook.rs:84` (`run_event`), `method.rs:60` (`run_value`); `ferris-report/src/script.rs:47-48` (`new`/`run_report`) |
| `ScriptLimits`, `with_limits`, `limits` | `engine.rs:45-75,131,136` | No consumer outside the crate; only `tests.rs:100,115` uses `with_limits` and `limits` has no call site (grep below) |
| `EventOutcome` | `engine.rs:84-90` | `ferris-server/src/router/scripts/hook.rs:84-90` |
| `ValueOutcome` | `engine.rs:93-97` | `ferris-server/src/router/scripts/method.rs:60-70` |
| `ScriptReport`, `ScriptColumn` | `report.rs:5-35` | `ferris-report/src/script.rs:56-68` reads `columns`/`rows`; `logs` is never read |
| `ScriptSql`, `SqlRows` | `sql.rs:19-61` | `ferris-report/src/script.rs:83-109` implements the trait and builds `SqlRows` with `SqlRows::new` at `:102` |
| `ScriptError` + `From<ScriptError> for Error` | `error.rs:12-55` | `ferris-report/src/script.rs:55`; `ferris-server/src/router/scripts/hook.rs:57,94`, `method.rs:66` (via `?`) |
| `ScriptModule` (feature `module`) | `module.rs:11-19` | `ferris-server/src/router/modules.rs:83` |

Negative grep for the limits surface:

```
$ grep -rnF --include='*.rs' 'ScriptLimits' ferris-report ferris-server ferris-cli
(no output)
$ grep -rnF --include='*.rs' 'engine.limits()' ferris-script ferris-report ferris-server ferris-cli
(no output)
$ grep -rnF --include='*.rs' 'row_map' ferris-script ferris-report ferris-server ferris-cli
ferris-script/src/engine.rs:483:                .row_map(row)
ferris-script/src/sql.rs:33:    pub fn row_map(&self, row: &[Value]) -> HashMap<String, Value> {
```

Error taxonomy: `Aborted` and `Invalid` become `Validation(Invalid(message))`
(a client error), `Sql` becomes `Database(DatabaseError::Query)`
(`error.rs:42-45`), and `Syntax`/`Runtime`/`Limit`/`Timeout` also become
`Validation(ValidationError::Invalid)` (`error.rs:46-52`). The wire status is
therefore chosen by this crate, then interpreted again by the API layer.

## 3. Internal structure map

```
ferris-script/src/                 1 173
├── lib.rs                    57   crate docs, `forbid(unsafe_code)`, module list, re-exports
├── engine.rs                640   ScriptLimits, ScriptEngine, RunState, base_engine,
│                                  run_event/value/report, register_document_functions,
│                                  register_query, map_eval_error, rows_to_array,
│                                  value/dynamic conversions, parse_report/columns/rows
├── error.rs                  77   ScriptError (7 variants), From<ScriptError> for Error, 1 test
├── module.rs                 19   ScriptModule (Module::name = "script"), feature-gated
├── report.rs                 46   ScriptColumn/ScriptReport DTOs, into_parts
├── sql.rs                    62   SqlRows, ScriptSql
└── tests.rs                 272   #[cfg(test)] 14 sandbox tests
```

Layout check: every file is a leaf `Name.rs`; there is no `Name/mod.rs`
mismatch, no `Name.rs` + `Name/` pair and no `mod.rs` with logic. The only
layout action required is `engine.rs` (F1).

## 4. Findings

No P0. The crate is a real world: one engine, one error vocabulary, no route or
schema ownership, and no second Rhai implementation. The debt is internal
fragmentation plus the report boundary.

- **F1 [P1] fragmentation — `engine.rs` mixes the sandbox, three run modes and the report-shape parser** — `FerrisFramework/ferris-script/src/engine.rs:532`
  Quote: `fn parse_report(value: &Dynamic) -> Result<(Vec<ScriptColumn>, Vec<Vec<Value>>), ScriptError> {`
  Problem: one 640-line leaf. Limits (43-75), run state (99-122), entry points (124-275), sandbox construction (279-362), helper registration (384-430), error decode (432-476), conversions (478-530) and the report parser (532-640) all share one file.
  Why: the README's layout rule (§1.4/§2) makes a 600+ line file with several concerns a folder; the report-shape parser is not engine configuration, and the event diff is not result parsing. Any change forces a whole-file read and review.
  Fix: see §6.

- **F2 [P2] error-handling — `ScriptSql` cannot carry the host's error class** — `FerrisFramework/ferris-script/src/sql.rs:61`
  Problem: the trait returns `Result<SqlRows, ScriptError>` and the contract recognises only `Invalid` and `Sql` (`sql.rs:57-60`). The only implementation maps `Error::Validation` to `Invalid` and **every other** host error to `Sql` (`FerrisFramework/ferris-report/src/script.rs:99-100`); `From<ScriptError>` then turns `Sql` into `Error::Database(DatabaseError::Query)` (`FerrisFramework/ferris-script/src/error.rs:45`), which the API renders as 500 (`FerrisCore/ferris-api/src/router/error.rs:73`).
  Why: `error.rs:8-11` promises that the caller can choose the wire status, but the seam collapses `Authz` (403), any non-database host error and any future class into one database failure. Today `EngineSql` re-checks the same `Report` permission the caller just passed (`ferris-report/src/http.rs:542-551,619-621`), so the Authz loss is latent rather than observed; any other `ScriptSql` host inherits it.
  Fix: add a typed host class (e.g. `ScriptError::Host { kind, message }`) or have `query` return `ferris_core::Error`, then map each class in `From<ScriptError> for Error`; cover Authz and timeout with tests.

- **F3 [P2] duplication — the report column/result DTO is defined twice** — `FerrisFramework/ferris-script/src/report.rs:5` and `FerrisFramework/ferris-report/src/query/types.rs:8`
  Problem: `ScriptColumn { fieldname, label, fieldtype }` mirrors `ReportColumn { fieldname, label, fieldtype, width }`; the conversion is manual (`FerrisFramework/ferris-report/src/script.rs:56-68`) and always sets `width: None`; the default fieldtype `"Data"` is spelled in both crates (`ferris-script/src/engine.rs:562,584`; `ferris-report/src/query/engine.rs:158`). The doc comment even claims the script type is "One report column, as the Desk renders it" (`report.rs:5`), while the Desk-rendered type lives in `ferris-report`.
  Why: one concept with two shapes that already differ; a new column attribute means editing both definitions and the conversion, and the two can drift silently.
  Fix: keep one neutral DTO (move it to Core or have `ferris-report` accept `ScriptColumn` through a single `From`); derive the `"Data"` default in one place.

- **F4 [P2] dead-code/docs-drift — dead and over-broad public surface** — `FerrisFramework/ferris-script/src/report.rs:38-44`
  Problem: `ScriptReport::into_parts` has no caller. `grep -rn --include='*.rs' 'into_parts' ferris-report ferris-server ferris-cli` returns only `http::request::Parts` conversions (`ferris-server/src/router/auth_layers.rs:22`, `plugin_http.rs:43`, `tests/security.rs:93`). Its doc says it converts to "the `ferris-report` column/row types" but it returns this crate's `ScriptColumn` and `Value` rows. `ScriptEngine::limits` (`engine.rs:136`) has no call site, `with_limits` is used only by `tests.rs:100,115`, and `SqlRows::row_map` (`sql.rs:33`) is public but only `engine.rs:483` calls it.
  Why: the target is a small deliberate API; an unused item is a commitment, a misleading doc is worse than none, and the real conversion lives in `ferris-report/src/script.rs:56-68`.
  Fix: delete `into_parts` (or make it the one conversion `ferris-report` calls); make `row_map` `pub(crate)`; either document/test budget tuning as a host API or drop `limits`/`with_limits` from the public surface.

- **F5 [P2] dead-code — `ScriptReport.logs` is produced and never consumed** — `FerrisFramework/ferris-script/src/report.rs:34`
  Problem: `run_report` fills `logs` (`engine.rs:270-274`), but `run_script_report` builds `ReportResult` from `columns`/`rows` only (`FerrisFramework/ferris-report/src/script.rs:56-68`) and emits no tracing. The event and value paths do log (`ferris-server/src/router/scripts/hook.rs:106-113`, `method.rs:67-69`).
  Why: a published field promises a log sink that no owner delivers; a Script Report's `log(...)` is silently discarded.
  Fix: trace `output.logs` in `run_script_report` with the same `tracing::debug!` shape as the other paths, or remove the field.

- **F6 [P2] contract-drift/error-handling — the authoring gate is weaker than the execution gate** — `FerrisFramework/ferris-script/src/engine.rs:151` and `:370`
  Problem: `validate` only compiles (`engine.rs:151-158`), while the 256 KiB source cap is applied in `evaluate` (`engine.rs:370-374`). A `Server Script` or `Report` row above the cap passes the save hook (`ferris-server/src/router/scripts/hook.rs:54`) and the catalogue reload check (`catalog.rs:112`), then every run fails with `ScriptError::Invalid`. The doc presents `validate` as catching the error "on the write" (`engine.rs:140-150`). The compile also runs synchronously inside the hook (`hook.rs:19-61`), without a size or time guard.
  Why: the two gates apply different rule sets; the authoring contract does not match execution.
  Fix: apply `MAX_SCRIPT_BYTES` in `validate` through a shared source-check helper and test it; consider `block_in_place` for the authoring compile.

- **F7 [P2] test-gap — fragile branches are untested** — `FerrisFramework/ferris-script/src/tests.rs:1`
  Problem: the 14 tests cover mutation, abort, operation/time budgets, `eval`/`import`, `sleep`, the query happy path, report shapes, params and validation. No test covers the 256 KiB cap (`engine.rs:370`), the SQL marker decode (`engine.rs:457-473`; the only query test returns `Ok` at `tests.rs:163`), the 1 000-log cap (`engine.rs:118`), or the documented `get_value`/`doc` divergence (`engine.rs:165-166`).
  Why: the marker format (`SQL_MARKER` + `\u{1f}`) is stringly, and a regression silently turns `Invalid` into `Runtime`; the cap and log cap are the DoS guards.
  Fix: add focused tests for each of the four branches.

- **F8 [P3] contract-drift — two mutation models with different read semantics** — `FerrisFramework/ferris-script/src/engine.rs:165-166`
  Problem: `doc.status = "x"` changes the returned diff but not `get_value("status")`, while `set_value` updates both stores; it is documented but untested.
  Why: observable script state depends on which mutation API was used.
  Fix: make `get_value` read the final `doc` map, or keep one map and derive the diff at the end; test the mixed case.

- **F9 [P3] test-gap — the error-mapping test cannot fail** — `FerrisFramework/ferris-script/src/error.rs:74`
  Problem: `assert!(matches!(mapped, Error::Validation(_) | Error::Database(_)))` accepts both classes for every variant, so a wrong mapping passes.
  Why: the only test of the wire-class decision is vacuous.
  Fix: assert the exact class per case (`Aborted`/`Invalid` → `Validation`, `Sql` → `Database(Query)`).

- **F10 [P3] dead-code — an unused `serde` dependency** — `FerrisFramework/ferris-script/src/lib.rs:40`
  Problem: no item from `serde` is named; the bridge is `rhai::serde` (`engine.rs:515,523`) and `serde_json::Value`. `serde` appears only in `use serde as _;` (`lib.rs:40`) and `Cargo.toml:26`. The `rhai/serde` feature is enabled in the root manifest (`FerrisFramework/Cargo.toml:125`), not by this dependency, so the comment at `lib.rs:38-39` is inaccurate.
  Why: a pure crate advertises a dependency it does not use; the `as _` import exists only to silence the unused-dependency lint.
  Fix: remove `serde` from `ferris-script/Cargo.toml` and the placeholder import.

## 5. Duplication and overlapping ownership

- **Report column:** `ferris-script/src/report.rs:7-11` owns `ScriptColumn`;
  `ferris-report/src/query/types.rs:8-13` owns `ReportColumn`. Same three
  fields, the second adds `width`; the conversion is
  `ferris-report/src/script.rs:56-68` (F3).
- **Report result:** `ferris-script/src/report.rs:30-35` (`ScriptReport`) vs
  `ferris-report/src/query/types.rs:131` (`ReportResult`); the script shape
  exists only to avoid the dependency edge, and `into_parts` — the nominal
  bridge — is dead (F4).
- **Conversion:** `report.rs:43` (`into_parts`) and
  `ferris-report/src/script.rs:56-68` both convert the same data; the live one
  is the second, in another crate (F4).
- **Error vocabulary:** `ScriptError::Sql` → `Database(Query)`
  (`error.rs:45`) and the host's `Authz`/timeout classes
  (`ferris-report/src/script.rs:96-101`): the sandbox owns a classification
  that only the host can make (F2).
- **Logs:** produced at `report.rs:34`/`engine.rs:270-274`, dropped at
  `ferris-report/src/script.rs:56-68`; the event/value paths have an owner
  (`hook.rs:106-113`, `method.rs:67-69`), the report path does not (F5).
- **Defaults:** the `"Data"` column default is spelled at
  `engine.rs:562,584` and at `ferris-report/src/query/engine.rs:158`.
- **Ownership split, deliberate and documented:** the engine is here
  (`module.rs:3-7`), the catalogue/hooks/methods/client route in `ferris-server`
  (`router/scripts/mod.rs:1-24`), and Script Report execution in `ferris-report`
  (`lib.rs:3-7`). This is layering, not duplication: no route, permission rule,
  DocType declaration or SQL validator is reimplemented in this crate.

## 6. Proposed target structure

```
ferris-script/src/
├── lib.rs                 (docs, forbid unsafe, module list, re-exports; ~55)
├── engine/
│   ├── mod.rs             (ScriptEngine, new/with_limits/limits, validate, evaluate; ~80)
│   ├── sandbox.rs         (ScriptLimits, base_engine, deny-list, sleep override,
│   │                       log/abort, on_progress, map_eval_error, markers; ~140)
│   ├── event.rs           (RunState, run_event, register_document_functions, diff; ~120)
│   ├── value.rs           (run_value; ~40)
│   ├── report.rs          (run_report, register_query, SQL markers; ~60)
│   └── convert.rs         (value_to_dynamic/dynamic_to_value/dynamic_to_text/
│                           fields_to_map; ~60)
├── error.rs               (unchanged, plus a typed host class if F2 is accepted)
├── module.rs              (unchanged)
├── report/
│   ├── mod.rs             (ScriptColumn/ScriptReport DTOs; ~40)
│   └── shape.rs           (parse_report/parse_columns/parse_rows; ~110)
├── sql.rs                 (SqlRows, ScriptSql, rows_to_array; ~80)
└── tests.rs               (unchanged, plus the F7 cases)
```

Moves and visibility: `parse_report*` leaves `engine.rs` for `report/shape.rs`;
`rows_to_array` moves beside `SqlRows` in `sql.rs`; `RunState`,
`register_document_functions` and the diff move to `engine/event.rs`;
`register_query` and the marker decode move to `engine/report.rs`; conversion
helpers become one private `convert.rs`; the shared helpers become
`pub(crate)`/`pub(super)`, not public. `into_parts` is deleted or becomes the
single conversion. `row_map` becomes `pub(crate)`. `lib.rs` keeps the same
re-export list; the only public-surface changes are the removed `into_parts`
and, if accepted, the widened `ScriptSql` error type.

## 7. Risks and open questions

- Moving the neutral column DTO to Core is a contract change across three
  repositories; whether Core wants a `ReportColumn`-shaped type is a decision
  for the Core owner. Until then, the duplication (F3) stays a P2, not a P0.
- Widening `ScriptSql` changes the only implementation and its tests. The
  current Authz path is shadowed by the outer `Report` permission check, so a
  fix must be verified with a direct-host test, not only through HTTP.
- Whether a marker-only `ScriptModule` is worth the optional `ferris-api` edge
  is left open. The same pattern exists for `realtime`, `jobs` and `scheduler`,
  and removing it would change the module registry convention (server-side).
- Applying `MAX_SCRIPT_BYTES` in `validate` will reject scripts that currently
  save; that is a product decision, not an audit one.
- The `engine.rs` split is mechanical, but `RunState` and the marker constants
  are shared by every entry point; they must become `pub(crate)` inside the new
  folder, not a new public surface.
- Not verified: no build, test or runtime was executed (audit rules). All
  behavioural claims come from reading the code. The Desk's handling of an
  arbitrary `ScriptColumn.fieldtype` string was not traced and is out of this
  slice.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-script/src/engine.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-script/src/error.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-script/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-script/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-script/src/report.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-script/src/sql.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-script/src/tests.rs
