# ferris-report/all — architecture audit

Paths are repo-relative from `/home/stvll/environments/rust/ferris/`. Primary
evidence cites the full `FerrisFramework/...` (or `FerrisCore/...`) path;
shorthand such as `ferris-report/src/http.rs` in tables and secondary clauses
means `FerrisFramework/ferris-report/src/http.rs`.

## 1. Scope

`ferris-report` is the reporting vertical: **Query Reports** (an
administrator-authored parameterised SQL query plus column/filter metadata),
**Script Reports** (a sandboxed Rhai script whose `query(sql)` is routed back
through the same engine), the **Prepared Report** async form (queued job, paged
storage), chart aggregation and file export (CSV/TSV/Markdown/HTML/JSON). It
owns the runner, its read-only validation, its row/time bounds, the prepared
tables and the native `Report` HTTP surface. It owns no DocType, no permission
policy and no Rhai runtime.

Twelve files, 5 020 lines (matches `wc -l`). Workspace member at
`FerrisFramework/Cargo.toml:19`, deliberately outside `default-members`
(`FerrisFramework/Cargo.toml:32-39`); version from the workspace (0.4.5). The
engine (`query/*`, `export`) has no host dependency; the `http` feature
(`FerrisFramework/ferris-report/Cargo.toml:18-27`) adds `ferris-api`,
`ferris-auth`, `ferris-document`, `ferris-jobs`, `ferris-script`, `axum`,
`tokio` and `async-trait`.

Wiring: `ferris-server` registers the module under its `report` feature
(`FerrisFramework/ferris-server/src/router/modules.rs:45-48`) and the prepared
job in the background dispatcher
(`FerrisFramework/ferris-server/src/background.rs:138`); the `report.list` /
`report.run` base methods call the same HTTP entry points
(`FerrisFramework/ferris-server/src/router/base_methods/report.rs:34,75`); the
read-only System Console reuses `ReportEngine::run` instead of opening a second
SQL channel (`FerrisFramework/ferris-server/src/router/console.rs:6-12,61,307`);
`ferris-cli` exposes the feature flag
(`FerrisFramework/ferris-cli/src/config/load.rs:177`).

Answers to the front's questions, established by reading and grep:

- **Self-contained world publishing a small API?** Mostly. One module, one job
  handler and one engine; the only vertical-to-vertical edges are
  `ferris-script` (Script Reports) and `ferris-jobs` (the `JobHandler` trait).
  The published surface is wider than what consumers use (§2, F5).
- **Does `http.rs` hold the whole vertical?** The whole *native* vertical: all
  its routes, the `Module`/OpenAPI impl, authorization, prepared-run
  orchestration, response helpers and the in-file tests live in that one
  2 388-line leaf (F1).
- **Second SQL runner beside `ReportEngine::run`?** No. The console
  (`console.rs:307`) and the base methods (`base_methods/report.rs:75`) call the
  same runner; the Script Report bridge builds a synthetic `QueryReport` and
  calls `ReportEngine::run`
  (`FerrisFramework/ferris-report/src/script.rs:85-95`). `PreparedStore` issues
  administrative SQL against its own two tables only
  (`FerrisFramework/ferris-report/src/query/prepare.rs:21-24`), it is not a
  query reporter.
- **Second Rhai runner beside `ferris-script`?** No. `run_script_report`
  constructs `ferris_script::ScriptEngine` and calls `run_report`
  (`FerrisFramework/ferris-report/src/script.rs:47-48`); no `rhai` import or
  `eval` exists under `ferris-report/src` (grep returns only the prose matches in
  `export.rs:168,189,253`, `http.rs:610`, `types.rs:189`, `tests.rs:75`).
- **Who owns query planning?** `ferris-document` owns DocType list planning
  (`FerrisCore/ferris-document/src/engine/read.rs:614`,
  `FerrisCore/ferris-document/src/list_sql`), while `ferris-report` owns no plan:
  it binds the administrator-authored SQL text and wraps it in a
  `LIMIT` (`ferris-report/src/query/engine.rs:474-486`). The two SQL builders do
  not overlap in input, but a report over a DocType must spell out its columns
  and child tables by hand and never passes through `list_sql` (F7).

## 2. Published API surface

`lib.rs` re-exports the HTTP pair and the job pair under `http`, the export pair
and the query module's public set. Consumers were found by grep
(`grep -rn 'ferris_report' --include='*.rs'` over `ferris-server` and
`ferris-cli`; seven matches, all in `ferris-server`, all listed below).

| Item | Declared | Consumers |
|---|---|---|
| `ReportModule` (`Module`: `boot`, `routes`, `openapi`) | `ferris-report/src/http.rs:980-1211`, re-exported `lib.rs:40` | `ferris-server/src/router/modules.rs:47` |
| `PreparedRuntime` | `ferris-report/src/http.rs:137-159`, re-exported `lib.rs:40` | No consumer outside the crate; only `http.rs` and its tests |
| `PreparedReportJob`, `PREPARED_REPORT_JOB` (`"report.prepare"`) | `ferris-report/src/job.rs:27-126`, re-exported `lib.rs:42` | `ferris-server/src/background.rs:138` |
| `QueryReport`, `ReportEngine`, `ReportResult` (+ `ReportColumn`, `ReportFilter`, `Chart*`) | `ferris-report/src/query/{types,engine}.rs`, re-exported `lib.rs:43-47` | `ferris-server/src/router/console.rs:61,307` |
| `run_report`, `run_prepared_report`, `available_reports` | `ferris-report/src/http.rs:319,346,445` (public in `pub mod http`; `report_definition`/`export_report` are `pub(crate)`) | `ferris-server/src/router/base_methods/report.rs:34,75`; `job.rs:78` |
| `ExportFormat`, `export_rows` | `ferris-report/src/export.rs:15-45`, re-exported `lib.rs:38` | No consumer outside the crate (grep below) |
| `PreparedStore`, `PreparedReport*`, `PREPARED_PAGE_SIZE`, `DEFAULT_ROW_LIMIT`, `MAX_ROW_LIMIT`, `declared_filters` | `ferris-report/src/query/*`, re-exported `lib.rs:44-46` | No consumer outside the crate |
| Routes | `ferris-report/src/http.rs:1013-1034`: `GET /api/report`, `GET /api/report/{name}`, `POST /api/report/{name}/run`, `GET /api/report/{name}/export`, `POST /api/report/{name}/prepare`, `GET /api/report/prepared`, `GET|DELETE /api/report/prepared/{id}`, `GET /api/report/prepared/{id}/rows`, `GET /api/report/prepared/{id}/export` | `ferris-server` mounts them through `Module::routes` |
| Errors | `ferris_core::Error` taxonomy only; no private error type | Mapped by `ferris_api::router::error_response`, except the local 422 override (F6) |

Negative grep for the unused half of the surface:

```
$ grep -rn "ferris_report::ExportFormat\|ferris_report::PreparedStore\|ferris_report::export_rows\|ferris_report::query::" --include='*.rs' . | grep -v '^./ferris-report/'
(no output; exit 1)
```

`PreparedRuntime` is a second, public door to the same cell: no host names it,
and `ReportModule::with_handles` (public, but only used by the tests) is the
whole reason it is reachable (F5).

## 3. Internal structure map

```
ferris-report/src/                  5 020
├── lib.rs                    47   crate docs, module list, re-exports
├── http.rs                2 388   RunRequest/ExportQuery/… DTOs, PreparedRuntime,
│                                  ten handlers, run/export/definition/authorization,
│                                  prepared orchestration (queue/list/load/page/cancel/export),
│                                  Module impl + OpenAPI, file/name/JSON helpers,
│                                  in-file tests (1222-2388, 1 167 lines)
├── job.rs                   126   PreparedReportJob: claim, run as requester, complete/fail
├── script.rs                111   Script Report on a blocking thread; EngineSql bridge
├── export.rs                282   ExportFormat, CSV/TSV/Markdown/HTML/JSON writers,
│                                  formula neutralisation, tests
└── query/
    ├── mod.rs                19   child list + public re-exports
    ├── engine.rs            679   ReportEngine, ACL gate, read-only lexer (mask_sql),
    │                             placeholder binder call, LIMIT wrapper, deadline timer,
    │                             chart aggregation, tests
    ├── filters.rs           246   merge_filters, `:name` scanner, declared_filters,
    │                             read_value (currency/percent → Decimal)
    ├── prepare.rs           418   tab_prepared_report + _page schema, PreparedStore
    ├── types.rs             241   QueryReport/ReportColumn/ReportFilter/Chart*/Prepared*
    ├── chart.rs              55   value_label, row_number, aggregate_values
    └── tests.rs             408   #[cfg(test)] engine/store/chart/filter tests
```

Layout check: the rule holds. `query` is a folder with `mod.rs` that only
declares children and re-exports (`ferris-report/src/query/mod.rs:3-19`); every
other module is a leaf. There is no `Name.rs` + `Name/` pair anywhere in the
crate. The one layout action is turning `http.rs` into `http/` (F1), because it
is both a leaf and 2 388 lines with several unrelated concerns; `engine.rs`
(679, ~560 production lines) is a smaller, cohesive case (F3, §6).

## 4. Findings

No P0. The crate is a real world: it owns its data (the two prepared tables), its
rules (read-only validation, row cap, deadline, prepared state machine) and its
runtime (module routes, job handler). The debt is one god file, a duplicated
authorization seam and internal fragmentation.

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | fragmentation | `FerrisFramework/ferris-report/src/http.rs:1001` | 2 388-line leaf holds routes, Module, OpenAPI, authz and prepared orchestration |
| F2 | P1 | duplication/layering | `FerrisFramework/ferris-report/src/http.rs:406` | Report-row read authorization is owned twice (system-user read + hand-rolled roles + engine guard) |
| F3 | P2 | duplication | `FerrisFramework/ferris-report/src/query/filters.rs:72` | Two SQL masking scanners with different states |
| F4 | P2 | coupling | `FerrisFramework/ferris-report/src/job.rs:23` | Background job imports its runner from the HTTP adapter |
| F5 | P2 | dead-code/contract | `FerrisFramework/ferris-report/src/lib.rs:34` | `pub mod` internals and a public store/page surface with no external consumer |
| F6 | P2 | error-handling | `FerrisFramework/ferris-report/src/http.rs:909` | Private 422 policy diverges from the host's shared mapper |
| F7 | P2 | layering | `FerrisFramework/ferris-report/src/query/engine.rs:485` | Report SQL bypasses `list_sql`/DocType metadata; no planning owner |
| F8 | P2 | error-handling | `FerrisFramework/ferris-report/src/script.rs:99` | Non-validation host errors collapse to `Database(Query)` (500) |
| F9 | P2 | coupling | `FerrisFramework/ferris-report/Cargo.toml:41` | Vertical → `ferris-jobs` edge for the handler trait |
| F10 | P3 | docs-drift | `FerrisFramework/ferris-report/src/export.rs:191` | Doc points at the retired Leptos exporter |
| F11 | P3 | naming | `FerrisFramework/ferris-report/src/http.rs:862` | A 404 names `Prepared Report`, which is not a DocType |
| F12 | P3 | duplication | `FerrisFramework/ferris-report/src/script.rs:19` | `unsupported()` is copied from `http.rs:930` |
| F13 | P3 | dead-code/perf | `FerrisFramework/ferris-report/src/http.rs:710` | DDL initialisation on every read request |

### P0/P1 detail

- **F1 [P1] fragmentation — `http.rs` is a 2 388-line god file holding the whole native vertical** — `FerrisFramework/ferris-report/src/http.rs:1001`
  Quote: `impl ferris_api::Module for ReportModule {`
  Problem: one leaf carries request DTOs (96-129), the runtime cell (131-159), ten handlers (161-303), the shared runner and its ACL/definition helpers (305-663), prepared orchestration (665-823), response shaping (825-971), the `Module` and OpenAPI impl (973-1220) and 1 167 lines of in-file tests (1222-2388). Production code alone is ~1 221 lines.
  Why: README §1.4/§2 require a 600+ line file with unrelated concerns to become `Name/mod.rs` + fragments; a change to, say, the OpenAPI fragment or the export filename drags the whole module into review, and the test module hides the size. `Module`, authorization, prepared storage orchestration and HTTP encoding are four reasons to change.
  Fix: see §6 — `http/mod.rs` with `routes.rs`, `prepared.rs`, `authz.rs`, `openapi.rs`, `module.rs` and `tests/`; handlers stay thin over `report_runner.rs`.

- **F2 [P1] duplication/layering — read authorization for `Report` is owned twice and does not follow the SQL** — `FerrisFramework/ferris-report/src/http.rs:406`
  Quote: `        ferris_core::User::system_user("report-service@local".to_string(), "Report".to_string());`
  Problem: `report_service_user` reads the `Report` row as a synthetic `System Manager` (404-409), bypassing the document engine's own `Report` permissions, then `report_roles_allow` re-implements the gate over `allowed_roles` (416-431). The engine then re-checks `Permission::Report` on the declared `ref_doctype` (`http.rs:542-551,612-623`). The result is three authorization decisions for one read, and the SQL can still name any table, so the two DocType-scoped checks do not cover the data actually read (`http.rs:11-17`).
  Why: "One crate, one reason" and "two crates must not both own the same concept" (README §1.3). The document engine already owns "may this caller read this DocType"; the vertical owns a second, narrower copy that drifts whenever `Report` permissions change. The raw-SQL boundary is documented as deliberate, but the *decision* is duplicated, not composed.
  Fix: publish one scoped read seam (a Core/document-engine projection that returns only the definition fields as the caller, or a `Report`-policy in Core) and have both the native routes and `report.list` use it; keep only the engine's source-DocType guard in this crate, and state the arbitrary-table trust model in `AGENTS.md`.

### P2/P3 detail

- **F3 [P2] duplication — two SQL masking scanners with different states** — `FerrisFramework/ferris-report/src/query/filters.rs:72`
  Quote: `    enum State {`
  Problem: `validate_read_only` masks via `mask_sql` (`ferris-report/src/query/engine.rs:381-455`), which understands `'…'`, `"…"`, backtick identifiers, `''` escapes, line and block comments; `scan_sql` (`filters.rs:71-190`) has only `Normal/Single/Double/LineComment/BlockComment` — no backtick state — so `build_sql` can rewrite a `:name` inside a backtick identifier that the validator treats as quoted data.
  Why: one concept (what is data in SQL) with two implementations; a later fix to one scanner silently changes the security check without the binder.
  Fix: one `pub(crate)` lexer module (`query/lexer.rs`) that tokenises once and yields either the masked text or the placeholders; both `validate_read_only` and `build_sql` consume it.

- **F4 [P2] coupling — the background job depends on the HTTP adapter for its runner** — `FerrisFramework/ferris-report/src/job.rs:23`
  Problem: `use crate::http::run_prepared_report;` while `http.rs` imports `job::PREPARED_REPORT_JOB` (`http.rs:61`); the two modules are mutually dependent, and `job` (the worker side) cannot be compiled or tested without the axum module.
  Why: the dependency points upward (worker → adapter); the prepared state machine should not know that an HTTP route exists.
  Fix: move `run_report`/`run_prepared_report`/`run_saved`/`prepared_report` into a private `runner.rs`; `http` and `job` both call it, and the job payload constant moves beside the store.

- **F5 [P2] dead-code/contract — the published surface is broader than any consumer** — `FerrisFramework/ferris-report/src/lib.rs:34`
  Problem: `pub mod export; pub mod http; pub mod job; pub mod query;` (`lib.rs:29-34`) expose fragments that are re-exported at the root anyway; `PreparedRuntime`, `PreparedStore`, `PreparedReport*`, `PREPARED_PAGE_SIZE`, `DEFAULT_ROW_LIMIT`, `MAX_ROW_LIMIT`, `declared_filters`, `Chart*` and `export_rows` are public but have no consumer outside the crate (negative grep in §2). `PreparedRuntime` is re-exported at `lib.rs:40` although no consumer names it.
  Why: the target is a small, deliberate `lib.rs`; `pub mod` is a second door around the re-export list, and an unused type is a commitment that must be kept compiling.
  Fix: make `export`, `job` and `query` private; keep `pub mod http` only while the server calls `ferris_report::http::{available_reports,run_report}` (or re-export those functions at the root and close it too); make the store, page and chart-building internals `pub(crate)`; keep `PreparedRuntime` private if `with_handles` becomes `pub(crate)`/test-only.

- **F6 [P2] error-handling — a private 422 policy next to the shared one** — `FerrisFramework/ferris-report/src/http.rs:909`
  Problem: `report_error_response` maps `ValidationError::InvalidValue` to `422`; the shared mapper maps every `Validation` except `LinkNotFound` to `400` (`FerrisCore/ferris-api/src/router/error.rs:23-28`). Within the crate, `run`/`export`/`prepare` use the local mapper (`http.rs:172,253,281`) while the prepared read/delete routes use the shared one (`http.rs:183,195,208,221,235,239,266,289,301`), so `InvalidValue` is 422 here and 400 everywhere else in `/api`.
  Why: the wire contract belongs to the API crate; a vertical that invents a status the rest of `/api` does not use makes clients special-case reports.
  Fix: adopt the shared mapping, or argue `InvalidValue → 422` in `ferris-api` for every caller (one change in Core) and delete `report_error_response`.

- **F7 [P2] layering — reports build raw table SQL, not a `list_sql` plan** — `FerrisFramework/ferris-report/src/query/engine.rs:485`
  Problem: the engine wraps the stored SQL verbatim (`limit_query`, 474-486) and binds `:name` placeholders; it never consults the DocType metadata that `ferris-document` uses to plan a list (`FerrisCore/ferris-document/src/engine/read.rs:614`). A report over a DocType therefore hard-codes `tab_*` names, child-table joins and column names, duplicating schema knowledge that `list_sql` already centralises, and reuses none of its link/filter planning.
  Why: query planning has one owner (Core); the report path is a parallel, metadata-blind SQL builder. This is defensible for administrator-authored analytics, but the boundary is implicit — nothing states that a report may not be used as a second read path over the columnar model.
  Fix: keep raw SQL for Cross-DocType analytics but document the boundary; offer a `DocType`-scoped report mode that compiles through `list_sql`, so the common "report over one DocType" case reuses Core's planner and its filters.

- **F8 [P2] error-handling — the `ScriptSql` bridge loses the host's error class** — `FerrisFramework/ferris-report/src/script.rs:99`
  Problem: `EngineSql::query` maps every non-`Validation` error to `ScriptError::Sql` (`script.rs:96-101`); `From<ScriptError>` turns that into `Error::Database(DatabaseError::Query)` (`ferris-script/src/error.rs:45`), which the API renders as 500. A permission denial and a driver fault become indistinguishable, so a caller who lost a role sees a server error instead of a 403.
  Why: the seam (`ferris-script/src/sql.rs:53-61`) declares only two classes; the report side cannot preserve the Core taxonomy it already holds. The adjacent `ferris-script` audit files the same defect from the trait side.
  Fix: let `ScriptSql::query` carry the host class (e.g. `ferris_core::Error` or a typed `ScriptError::Host`), and map it in `From<ScriptError>`; add an Authz test through a Script Report.

- **F9 [P2] coupling — a vertical-to-vertical edge for `JobHandler`** — `FerrisFramework/ferris-report/Cargo.toml:41`
  Problem: the crate depends on `ferris-jobs` only to implement `JobHandler` and to name `JobContext` (`job.rs:20,97-125`), while the queue itself is consumed through `ferris_core::ports::QueuePort` (`http.rs:75,698`). The server already composes the handler (`background.rs:138`). The `ferris-script` edge (`Cargo.toml:44`) is intrinsic to Script Reports; the jobs edge is not.
  Why: README §1.2: verticals do not depend sideways when the server can compose them. `JobHandler` is a contract, not a job-queue implementation, and living in a sibling vertical makes `ferris-report` unbuildable without it.
  Fix: move the handler trait (and `JobContext`) to `ferris_core::ports`, or let `ferris-server` implement a thin adapter over the public `PreparedReportJob::execute`; drop the `ferris-jobs` dependency from this crate.

- **F10 [P3] docs-drift — the export doc cites code that no longer exists** — `FerrisFramework/ferris-report/src/export.rs:191`
  Problem: the comment says the neutralisation "mirrors the client-side export in the retired Leptos exporter (`push_csv_field`)" (191-193). The Leptos Desk is gone (AGENTS §3) and `push_csv_field` has no definition in either repository.
  Why: a reader is sent to a symbol that cannot be found; the actual contract is the CWE-1236 test at `export.rs:232-257`.
  Fix: replace the historical reference with the test name.

- **F11 [P3] naming — a 404 advertises a DocType that does not exist** — `FerrisFramework/ferris-report/src/http.rs:862`
  Problem: `not_found` returns `DocumentError::NotFound { doctype: "Prepared Report", name: id }` for a row stored in `tab_prepared_report`, not in a `tab_prepared_report` DocType; there is no `Prepared Report` meta (`prepare.rs:21-24` creates the tables directly). Clients receive a document-shaped error for an entity that has no generic route.
  Why: the wire name implies DocType semantics (list/get/delete through `/api/resource`) that the prepared runs do not have.
  Fix: return a `DocumentError` variant that does not name a DocType, or register the DocType for real.

- **F12 [P3] duplication — `unsupported()` is copied verbatim** — `FerrisFramework/ferris-report/src/script.rs:19`
  Problem: `script.rs:19-23` and `http.rs:930-934` both build `ValidationError::Invalid("unsupported report: …")`; the `script.rs` comment says it matches the HTTP module's wording, which is exactly why a shared helper belongs in one place.
  Why: two copies of a user-visible message that are meant to stay identical.
  Fix: move it to `query` (or `runner.rs`) and call it from both.

- **F13 [P3] dead-code/perf — table DDL on every prepared request** — `FerrisFramework/ferris-report/src/http.rs:710`
  Problem: `list_prepared`, `load_prepared`, `page_prepared`, `cancel_prepared` and `export_prepared` each call `store.init()` (710, 725, and again from `page_prepared`/`cancel_prepared`/`export_prepared` via `load_prepared`), which issues two `ensure_table` calls per request even though `queue_prepared` also initialises and the tables never change shape.
  Why: DDL checks on a hot read path are wasted work and couple every route to schema creation.
  Fix: initialise once at `Module::boot` (or on the first `create`) and let reads assume the tables exist.

## 5. Duplication and overlapping ownership

- **Report-row read rule:** `report_service_user` + `report_roles_allow`
  (`ferris-report/src/http.rs:404-431`) own "who may open a `Report` row", while
  `ferris-document` owns DocType read authorization for the same row; the
  vertical bypasses it with a `System Manager` context and re-implements the
  rule (F2).
- **Source-DocType read rule:** `ReportEngine::authorize` (`query/engine.rs:198-216`)
  and the HTTP `check_permission` (`http.rs:542-551`) both ask for
  `Permission::Report` on `ref_doctype`; the same decision is evaluated twice
  before every run.
- **SQL data-vs-code:** `mask_sql`/`sql_words` (`query/engine.rs:381-472`) and
  `scan_sql` (`query/filters.rs:71-190`) each decide what is a literal, an
  identifier or a comment (F3).
- **Query planning:** `FerrisCore/ferris-document/src/list_sql` +
  `engine/read.rs:614` plan a DocType list from metadata and permissions;
  `ferris-report` plans nothing and passes administrator SQL through
  `limit_query` (`query/engine.rs:474-486`) (F7). There is no second copy of
  `list_sql`; the overlap is that both are the way to read a DocType.
- **SQL runner:** one runner, used by every surface — `ReportEngine::run`
  (`query/engine.rs:128-180`) is called by the interactive routes
  (`http.rs:643-644`), by the prepared job path (`http.rs:325-374,390`), by the
  Script bridge (`script.rs:93-95`), by the console
  (`ferris-server/src/router/console.rs:307`) and by the base methods
  (`base_methods/report.rs:75`). No duplication.
- **Rhai runner:** one runtime, `ferris-script`
  (`ferris-report/src/script.rs:47-48` delegates `run_report`); no second
  evaluator in this crate.
- **Placeholder declarations:** `declared_filters` (SQL `:name` scan,
  `query/filters.rs:205-214`) and `ferris_schema::report_filters`
  (`http.rs:517-520`) declare filters for the two report types. Deliberate and
  disjoint: a Query Report cannot declare JSON filters, a Script Report has no
  placeholders (`http.rs:492-513`). Not a finding.
- **Prepared storage:** `PreparedStore` owns `tab_prepared_report` +
  `tab_prepared_report_page` (`query/prepare.rs:21-78`) with its own schema and
  pagination; the DocType engine owns every other table. Deliberate (paging), but
  it is a hand-built entity that only looks like a DocType on the wire (F11).
- **Error vocabulary:** the crate defines no error type; it reuses
  `ferris_core::Error`. The 422 override (F6) is the one place where the report
  crate owns a wire decision.

## 6. Proposed target structure

```
ferris-report/src/
├── lib.rs                    (docs; private modules; the deliberate re-export list)
├── domain/
│   ├── mod.rs                (`QueryReport`, `ReportColumn`, `ReportFilter`, `ReportResult`,
│   │                          `Chart*`, `Prepared*`, `PREPARED_PAGE_SIZE`)
│   ├── export.rs             (unchanged writer, minus the F10 comment)
│   └── chart.rs              (value_label/row_number/aggregate_values)
├── engine/
│   ├── mod.rs                (`ReportEngine`, constructors, `run`, `export`, `validate_filters`)
│   ├── lexer.rs              (one mask/token scanner shared by validation and binding; F3)
│   ├── read_only.rs          (`validate_read_only`, `limit_query`)
│   ├── filters.rs            (`merge_filters`, `build_sql`, `declared_filters`, `read_value`)
│   └── deadline.rs           (`Deadline`, `with_deadline`)
├── store.rs                  (`PreparedStore`, the two table schemas; `pub(crate)`)
├── runner.rs                 (`run_report`, `run_prepared_report`, `run_saved`, `prepared_report`,
│                              `report_engine`; private, used by http and job; F4)
├── script.rs                 (unchanged, plus the F8 error class)
├── job.rs                    (unchanged, imports `runner` instead of `http`)
├── http/
│   ├── mod.rs                (Module impl, route table, re-exports; ~150)
│   ├── routes.rs             (the ten handlers + request DTOs; ~250)
│   ├── prepared.rs           (queue/list/load/page/cancel/export orchestration + summaries; ~160)
│   ├── authz.rs              (`report_service_user`, `report_roles_allow`, scoped read seam; F2)
│   ├── openapi.rs            (the fragment)
│   ├── wire.rs               (`parse_export_format`, `file_response`, `sanitize_filename`,
│   │                          error mapping — or delete it per F6)
│   └── tests/                (moved unchanged from the in-file module, split by concern)
```

`query/` disappears: its fragments move to `domain/`, `engine/` and `store.rs`.

Moves and visibility changes: `http.rs` becomes a folder at the same module
path, so `ferris_report::http::{available_reports, run_report}` keeps working;
the OpenAPI fragment and the route table move out of the handler file; the
runner leaves the adapter so `job.rs` stops importing `http`; the store becomes
`pub(crate)`; `lib.rs` re-exports only `ReportModule`,
`PreparedReportJob`/`PREPARED_REPORT_JOB`, the engine/types used by the console
and the export pair. `export`, `job`, `store` and the engine internals stop
being `pub mod`. No route, wire shape or SQL semantic changes are implied by the
move.

## 7. Risks and open questions

- F2's fix is the only cross-crate one: it needs a scoped `Report` read seam in
  `ferris-api`/`ferris-document` (or a Core policy). Until then, the vertical's
  copy is correct for the current `allowed_roles` semantics and must not be
  "fixed" locally.
- The raw-SQL trust model (a report may read any table) is a product/security
  decision, not a layout one. It is documented in `http.rs:11-17` and mirrored
  by the console (`console.rs:32-37`); `AGENTS.md` does not state it. Whether to
  narrow reports to `ref_doctype` tables is for the Core/security owner.
- Splitting `http.rs` touches no public signature, but the test module uses
  private helpers (`app`, `http`, `create_report_*`, `RecordingQueue`); the
  split must keep them `pub(super)`/in the test module rather than widening the
  public surface.
- Moving `JobHandler` to Core (F9) is a Core contract change and ships Core
  first; if Core declines, the server-adapter alternative is local.
- The prepared table shape (`query/prepare.rs:27-52`) is storage; renaming
  tables or columns is a data migration, not part of this refactor.
- F8 is filed independently by the `ferris-script` audit (its F2); whichever
  change lands first owns the trait widening.
- Not verified: no build, test, clippy or runtime was executed (audit rules).
  All behavioural claims come from reading the code. The Desk's consumption of
  `/api/report*` and the exact `Report` DocType declaration were not traced
  (outside this front).

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/export.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/http.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/job.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/script.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/query/chart.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/query/engine.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/query/filters.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/query/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/query/prepare.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/query/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-report/src/query/types.rs
