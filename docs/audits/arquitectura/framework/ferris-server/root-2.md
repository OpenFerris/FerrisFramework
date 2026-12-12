# ferris-server/root-2 — architecture audit

## 1. Scope

Second slice of the `ferris-server` root: the app-hook schedule planner, the
background job/scheduler wiring, the DocType/workspace catalog, the Form Tour
and process-app hooks, the host feature matrix, the crate root, the internal
PKI/CA, the request-context task-local, server roles, the SSE bridge, the System
workspace, the document audit, the state-driven mirrors and their tests, plus
the `server/` boot, gating, settings and test seams.

Twenty files, 5 335 lines per the manifest (measured: 5 335). Wiring: declared
in `ferris-server/src/lib.rs:34-59`; `server/mod.rs` (18 lines) re-exports
`bootstrap_authz`, `start_plugin_clock`, `gate_roles`,
`validate_compiled_features`, `Server` and `ServerSettings`. The slice is the
composition root's *host* half: it publishes `host_features`, `ServerRole(s)`,
`HostPki`, `PubsubBus`, the request-context scope and the catalog functions, and
`Server::run` (`server/run.rs`) initializes PKI, authz, queue, scheduler and the
mirror task from it.

Files:
- `ferris-server/src/app_schedules.rs` (436)
- `ferris-server/src/background.rs` (578)
- `ferris-server/src/catalog.rs` (211)
- `ferris-server/src/form_tour_hooks.rs` (59)
- `ferris-server/src/host_features.rs` (158)
- `ferris-server/src/lib.rs` (115)
- `ferris-server/src/pki.rs` (560)
- `ferris-server/src/process_hooks.rs` (171)
- `ferris-server/src/request_context.rs` (223)
- `ferris-server/src/roles.rs` (220)
- `ferris-server/src/sse.rs` (332)
- `ferris-server/src/workspaces.rs` (126)
- `ferris-server/src/observability/audit.rs` (160)
- `ferris-server/src/observability/mirrors.rs` (707)
- `ferris-server/src/observability/tests.rs` (461)
- `ferris-server/src/server/boot.rs` (86)
- `ferris-server/src/server/feature_tests.rs` (79)
- `ferris-server/src/server/gating.rs` (214)
- `ferris-server/src/server/settings.rs` (134)
- `ferris-server/src/server/tests.rs` (305)

Read for context (outside this front, not in the checklist): `lib` siblings
`observability/mod.rs`, `tls.rs`, `shutdown.rs`, `doctypes.rs`,
`server/run.rs`, `router/modules.rs`, `ferris-jobs/src/store/*`,
`ferris-scheduler/src/persistence/store.rs`, and `ferris-cli/src/features.rs`,
`ferris-cli/src/commands/plugin_boot.rs`.

## 2. Published API surface

| Module | Public items | Consumers (grep) |
|---|---|---|
| `app_schedules` | `HOOKS_SOURCE_TAG`, `SCHEDULER_JOB_NAME`, `plan`, `apply`; `SchedulerHookJob` (cfg `jobs`+`wasm`) | `ferris-cli/src/commands/plugin_world.rs:239,298`; `background.rs:168` |
| `background` | `build_default_queue`, `start_app_worker`, `start_scheduler`; `PluginJobHandler` (cfg `wasm`) | `server/run.rs:469,635,662` |
| `catalog` | `register_doctype_catalog`, `register_compiled_doctype_catalog`, `register_workspace_catalog` | `server/boot.rs:29`; `router/build.rs:267,272`; `ferris-cli/src/commands/doctor/checks.rs:590`, `plugin_world.rs:143` |
| `form_tour_hooks` | `install(&Db)` | `server/run.rs:326` |
| `host_features` | `FEATURES`, `is_compiled`, `compiled`, `install_compiled`, `installed` | `server/run.rs:68`, `server/gating.rs:55,83`; `ferris-cli/src/commands/plugin_boot.rs:254`; `ferris-wasm/src/host/features.rs:36-37` |
| `pki` | `HostPki::{load,sign,ca_cert,revoke}`, `CertificateRevocation` impl, `PkiProvider` impl (cfg `wasm`) | `server/run.rs:135`; `tls.rs:375-379`; wasm `pki` imports |
| `process_hooks` | `install_process_hooks` (cfg `wasm`) | `router/build.rs:872` |
| `request_context` | `CONTEXT_HEADERS`, `with_request_headers`, `current_request_headers`, `bind_request_context`; `pub(crate)` `request_id`, `current_request_id` | `router/build.rs:628`; `router/plugins.rs:373`; `observability/audit.rs:66`; `lib.rs:63` |
| `roles` | `ServerRole`, `ServerRoles` | `server/gating.rs:24`; `lib.rs:64`; CLI |
| `sse` | `PubsubBus`, `FanoutBroadcaster`, `EventsQuery`, `sse_events` | `router/state.rs:46`; `router/build.rs:466,673,703` |
| `workspaces` | `OWNER`, `system_workspace`, `register_workspaces` | `catalog.rs:82` |
| `observability` | `AUDIT_DOCTYPE`, `install_document_audit`, `record_document_write`, `spawn`, `Sources`; `pub(crate)` `health_snapshot`, `storage_snapshot` | `server/run.rs:325,677`; `router/system.rs:25,30` |
| `server/boot` | `bootstrap_authz`, `start_plugin_clock` (cfg `wasm`); `pub(super)` `install_secret_keyring` | `server/run.rs:42,244` |
| `server/gating` | `gate_roles`, `validate_compiled_features` | `server/run.rs:43`; `server/mod.rs:16` |
| `server/settings` | `ServerSettings`; `pub(super)` `validate` | `lib.rs:66`; `server/run.rs:99` |

Error taxonomy: `pki` and `roles` use `anyhow`, `gating` uses `anyhow`; the
document/policy paths use `ferris_core::Error`. That is the host boundary's
convention, not a second taxonomy inside a vertical.

## 3. Internal structure map

```
ferris-server/src/
├── app_schedules.rs       436  plan (pure) + apply (ScheduleStore) + SchedulerHookJob (cfg jobs+wasm)
├── background.rs          578  redis/db queue, app worker + dispatcher, integrations sweeps, scheduler
├── catalog.rs             211  DocType + workspace registration; tests
├── form_tour_hooks.rs      59  Form Tour Validate hook over ferris_api::form_tours
├── host_features.rs       158  FEATURES/VERTICALS + cfg! matrix + install/installed
├── lib.rs                 115  module declarations, re-exports, test_scope
├── pki.rs                 560  HostPki: CA load, CSR scoping, issue ledger, revocation ledger
├── process_hooks.rs       171  DocType lifecycle → process worker (cfg wasm)
├── request_context.rs     223  header allowlist, task-local scope, middleware, ids
├── roles.rs               220  ServerRole/ServerRoles + cargo_feature join
├── sse.rs                 332  PubsubBus, FanoutBroadcaster, /events
├── workspaces.rs          126  System workspace + Ferris folder
├── observability/
│   ├── audit.rs           160  document-write audit observer
│   ├── mirrors.rs         707  version/health/storage probes + RQ Job/Worker + schedule mirrors
│   └── tests.rs           461  request-log, path-log, mirror, probe tests
└── server/
    ├── boot.rs             86  bootstrap_authz, secret keyring, epoch clock
    ├── feature_tests.rs    79  feature-matrix pins
    ├── gating.rs          214  gate_roles + validate_compiled_features
    ├── settings.rs        134  ServerSettings + validate
    └── tests.rs           305  boot path, clock, role gating
```

Layout check: `background.rs` coexists with `background/` (`data.rs`, `email/`,
`tests.rs`) and the directory has **no** `mod.rs` — the one mixed pattern in the
crate (F4). `observability/`, `server/`, `router/`, `plugin_net/` all use
`mod.rs`.

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | feature-gate | `ferris-server/src/observability/mirrors.rs:17` | Two stacked cfg attributes gate the `Scheduler` import on `report` **and** `scheduler`, while `write_schedules` is gated on `scheduler` alone. | `--no-default-features --features api,scheduler` (valid: `scheduler` implies only `jobs`) compiles `write_schedules` without the type in scope — an unresolved-type error on a supported matrix cell. | Delete the `#[cfg(feature = "report")]` on line 17; `Scheduler` needs only `scheduler`. |
| F2 | P1 | duplication | `ferris-server/src/doctypes.rs:148` | `Scheduled Job Type` is a one-way mirror (`mirrors.rs:451`) but is declared with full CRUD (`system_manager()` at 148, `.allow_delete()` at 129); `RQ Job`/`RQ Worker` do the same at 203/228. | A writable projection is a second, non-functional owner of schedule/job state: disabling, editing or deleting a row never reaches `schedules`/`jobs` and the next tick recreates or overwrites it. | Declare the three mirrors read-only (`read_only()` + `audit_read()`), like the log DocTypes; keep mutation in the owning vertical's API. |
| F3 | P2 | duplication | `ferris-server/src/observability/mirrors.rs:459` | The schedule mirror upserts every listed definition and never deletes rows whose schedule disappeared; the RQ mirrors prune (`mirrors.rs:324,416`). | Deleting or renaming a schedule (a cadence change mints a new id) leaves a phantom `Scheduled Job Type` row and links forever. | Track the mirrored ids per tick and delete rows not in the list, mirroring `prune_stale_rq_jobs`. |
| F4 | P2 | fragmentation/layout | `ferris-server/src/background.rs:38` | `background.rs` (578 lines) declares `mod email;`/`mod data;`/`mod tests;` whose files live in `background/`, which has no `mod.rs`. | Violates the audit layout rule (`Name.rs` + `Name/` is forbidden) and root-1's "no mixed pattern" claim for the crate. | Move the file to `background/mod.rs` (declarations + re-exports) with `data.rs`, `email/`, `tests.rs` as children. |
| F5 | P2 | contract-drift | `ferris-server/src/pki.rs:76` | `MAX_ISSUED_TTL_SECONDS = i64::MAX / 1000` and `MAX_ISSUED_PER_APP = i64::MAX` (line 83), while the module docs promise a 90-day ceiling and a live-certificate quota. | Both bounds are no-ops (`clamp_ttl` never clamps a real request; the count check never trips), so the stated H2 control does not exist and a renewal loop is unbounded. | Set a real ceiling (90 days) and a small per-app count; rewrite the test at `pki.rs:550-558`, which currently enshrines "not a practical limit". |
| F6 | P2 | duplication/test-gap | `ferris-server/src/host_features.rs:41` | `VERTICALS` is a second hand-maintained list beside `FEATURES` (line 23); the `FEATURES` ↔ `ferris-cli` `Feature::ALL` edge is pinned (`ferris-cli/src/features/tests.rs:30`) but the `FEATURES` ↔ `VERTICALS` edge is not. | Adding a vertical to `FEATURES`/`is_compiled` but not to `VERTICALS` silently makes `full` report `false`; the matrix then under-reports a real capability. | Derive `VERTICALS` from `FEATURES` minus `api`/`full`, or add a test asserting the two lists are exact complements. |
| F7 | P2 | contract-drift | `ferris-server/src/server/run.rs:68` | `Server::run` warns "host features were already installed; keeping the first set" whenever another caller installed first — and `ferris serve` always does (`ferris-cli/src/commands/plugin_boot.rs:254`). | The documented "second boot is a programming error" path fires on the supported boot path, training operators to ignore a real signal. | Accept an identical installed set as success (compare `installed() == compiled()`), or install from one place. |
| F8 | P3 | docs-drift | `ferris-server/src/observability/mirrors.rs:4` | The header promises a `report` mirror ("`report` for the prepared-report rows"), but no prepared-report mirror exists; `report` survives only in the `any(...)` gate for `upsert`/`write_row` (`mirrors.rs:26`). | Misleading module contract; a `report`-only build compiles unused helpers and the stale cfg above produced F1. | Remove the `report` claim and the `report` arm, or implement the mirror. |
| F9 | P3 | dead-code | `ferris-server/src/process_hooks.rs:110` | The hook copies `ctx.request_id` into a local and immediately discards it (`let _ = request_id;`) before forwarding the event. | The process boundary loses the correlation id that every other producer records, for no stated reason. | Forward it in the `doctype_event` payload, or delete the copy and the comment. |
| F10 | P3 | duplication | `ferris-server/src/request_context.rs:117` | The correlation-header precedence list is written three times: `request_id` (102), `current_request_id` (117) and `ferris-wasm/src/host/types.rs:330`. | Three copies of the wire precedence can drift; the middleware half (`CONTEXT_HEADERS`) is already an exported list. | Keep one array in `request_context` and reuse it from both functions; have `ferris-wasm` read the same names from a shared contract. |
| F11 | P3 | naming | `ferris-server/src/roles.rs:77` | The `FromStr` error says "expected: all, api, web, realtime, worker, scheduler", presenting `all` as a role. | `all` is an expansion token handled before `FromStr`; the diagnostic teaches a wrong vocabulary. | Say "expected a role (api, web, realtime, worker, scheduler) or `all`". |
| F12 | P3 | dead-code | `ferris-server/src/background.rs:143` | `#[cfg(not(feature = "report"))] let _ = pool;` is unreachable as a suppression: `DataJob::new(pool.clone(), …)` uses `pool` on every build (lines 141-142). | A cfg-shaped lie that suggests the pool is only conditionally used and will be copied by the next reader. | Delete the attribute and binding. |
| F13 | P3 | duplication | `ferris-server/src/server/gating.rs:86` | The seven gated flags (`realtime`…`report`) are listed here and again in `ferris-cli/src/features.rs:165-181`; no test compares the two. | Two owners for the checked set; the CLI docs already say "when that list changes, this one changes with it" — a manual contract. | Export the list from one crate (or pin it with a cross-crate test) and let the other consume it. |
| F14 | P3 | docs-drift | `ferris-server/src/catalog.rs:6` | The module doc ends a sentence on its own line as `//!.`; `doctypes.rs:5` has the same `//!.` splice. | Cosmetic, but the docs are rendered on the audit/design surface and read as a typo. | Fold the punctuation into the previous line. |

### P0/P1 evidence (verbatim)

- **F1 [P1] scheduler-only builds lose the `Scheduler` type** — `ferris-server/src/observability/mirrors.rs:17`
  Quote: `#[cfg(feature = "report")]`
  Why: the attribute stacks with `#[cfg(feature = "scheduler")]` on line 18, so
  `use ferris_scheduler::Scheduler;` (line 19) exists only with both features,
  while `write_schedules(scheduler: &Scheduler, …)` (line 451) is compiled with
  `scheduler` alone. `ferris-server/Cargo.toml:47` makes `scheduler` imply
  `jobs`, not `report`.

- **F2 [P1] writable mirrors of authoritative stores** — `ferris-server/src/doctypes.rs:148`
  Quote: `.permission(system_manager())`
  Why: `system_manager()` grants read/write/create/delete (lines 22-28) and the
  meta also calls `.allow_delete()` (line 129), but the only host writer of
  `Scheduled Job Type` is `write_schedules` (`mirrors.rs:451`), fed by
  `scheduler.list_schedules()`; the authoritative rows live in the scheduler's
  `schedules` table (`ferris-scheduler/src/persistence/store.rs:13,71`).
  `RQ Job`/`RQ Worker` repeat the same metadata shape (lines 203, 228) over
  `jobs`/`job_workers` (`ferris-jobs/src/store/schema.rs:8-9`).

## 5. Duplication and overlapping ownership

- **Compiled matrix**: the only real `cfg!(feature = …)` calls in the crate are
  `host_features.rs:63-73` (verified by
  `grep -rn 'cfg!(feature' ferris-server/src`: 14 lines, the 11 calls plus three
  comments at `host_features.rs:6`, `server/feature_tests.rs:6`,
  `roles.rs:47`). So `host_features` *is* the single source of
  truth for what was compiled. What is restated is the **name vocabulary**:
  `FEATURES` (13) and `VERTICALS` (11) in `host_features.rs`, `Feature::ALL`
  (12) in `ferris-cli/src/features.rs:72`, the 7-flag list in
  `server/gating.rs:86`, and the role→feature join in `roles.rs:49`. The
  `FEATURES` ↔ CLI edge is pinned (`ferris-cli/src/features/tests.rs:30`) and so
  is the role→feature edge (`roles.rs:210-219`), but `VERTICALS` and the 7-flag
  list are not.
- **Mirrors vs stores**: `RQ Job`/`RQ Worker` (`mirrors.rs:276,366`) project
  `jobs`/`job_workers`; `Scheduled Job Type` (`mirrors.rs:451`) projects
  `schedules`. They are one-way: no code reads the mirrored documents back, so
  the vertical stores remain the source of truth — but F2/F3 give the mirror a
  writable surface and an unpruned lifecycle it should not have.
- **Schedule producers**: three writers reach the same `schedules` table:
  `app_schedules::apply` (hooks.json), `background::register_module_scheduler_events`
  (`Module Def.scheduler_events`) and `background::seed_integration_schedules`
  (integrations sweeps). Ownership is separated by id prefix, tags and
  idempotent-by-job-name seeding, so this is composition, not duplication.
- **DocType registration**: `bootstrap_authz` (`server/boot.rs:29`) and
  `build_router` (`router/build.rs:267`) both run `register_doctype_catalog`;
  documented idempotent (`catalog.rs:22`) and ordered, so it is an accepted
  double call rather than a second owner.
- **Request correlation id**: three copies of the header precedence
  (`request_context.rs:102,117`, `ferris-wasm/src/host/types.rs:330`), see F10.

## 6. Proposed target structure

```
ferris-server/src/
├── background/mod.rs        (declarations + re-exports; was background.rs)
│   ├── data.rs
│   ├── email/
│   └── tests.rs
├── observability/
│   ├── mirrors/mod.rs       (Mirrors, Sources, spawn, tick)
│   ├── mirrors/rq.rs        (write_rq_jobs, write_rq_workers, prune_*)
│   ├── mirrors/schedules.rs (write_schedules + prune)
│   └── mirrors/probes.rs    (version, health_snapshot, storage_snapshot, cache)
├── host_features.rs         (VERTICALS derived from FEATURES; one install path)
├── pki.rs                   (real TTL/quota ceilings, atomic count)
├── doctypes.rs              (mirrors declared read-only)
├── request_context.rs       (one precedence array)
└── …                        (app_schedules, catalog, form_tour_hooks, lib,
                              process_hooks, roles, sse, workspaces, server/)
```

Moves: `background.rs` → `background/mod.rs` (F4); split `mirrors.rs` (707
lines, F1/F3/F8 live there) into the four fragments above; no visibility widening
needed. F2 is a metadata change in `doctypes.rs`, F5 constant/test changes in
`pki.rs`, F6 adds a `VERTICALS`/`FEATURES` consistency test, F7 changes the
`install_compiled` return handling.

## 7. Risks and open questions

- F1 is established by reading `cfg` attributes and `Cargo.toml`; it was **not**
  compiled, so the exact diagnostic (E0412 vs. another unresolved-name error) is
  unverified. The fix must be checked with
  `cargo check -p ferris-cli --no-default-features --features api,scheduler`,
  which no current gate covers.
- F2 is a product decision: Frappe operators expect `Scheduled Job Type` to be
  editable. Making it read-only is correct for this architecture (the mirror is
  not the store) but changes the Desk surface and needs the docs page.
- F3's prune must key on the schedule id, not the document name: renaming a
  schedule changes its display name while the id (cadence-derived) may also
  change (`app_schedules.rs:171-186`), so both paths must be covered.
- F5's ceiling value depends on the mTLS fleet-enrolment plan; 90 days is the
  number the module docs already state, but it is not a decision this slice can
  make alone.
- Whether `sse` should ever compile without `wasm` is **not** a defect: it
  imports `ferris_wasm::RealtimeBroadcaster` (`sse.rs:32`) and is gated
  consistently at `lib.rs:56-57`, `router/build.rs:53` and `router/state.rs:11`.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/app_schedules.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/background.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/catalog.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/form_tour_hooks.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/host_features.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/pki.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/process_hooks.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/request_context.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/roles.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/sse.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/workspaces.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/observability/audit.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/observability/mirrors.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/observability/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/server/boot.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/server/feature_tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/server/gating.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/server/settings.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/server/tests.rs
