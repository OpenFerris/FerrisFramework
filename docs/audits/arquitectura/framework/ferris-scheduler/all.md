# ferris-scheduler/all — architecture audit

## 1. Scope

`ferris-scheduler` is the cron vertical of FerrisFramework: it owns the cron
expression, the `schedules` table, a database leader lease (`scheduler_lease`),
the enqueueing tick loop and the leader-only catch-up/retention duties. It is a
member of `default-members` in the workspace root (`Cargo.toml:15,37`) and
publishes a declarative `Module` (`SchedulerModule`) that carries the feature in
the server registry without HTTP routes.

- Files: **18** (17 under `src/`, 1 integration test), **3,504** lines.
- Crate dependencies: `ferris-core`, `ferris-db`, `ferris-document`,
  `ferris-jobs` (sideways, see F2/F3), optional `ferris-api` behind
  `feature = "module"`, plus `tokio`, `chrono`, `chrono-tz`, `uuid`,
  `tokio-cron-scheduler = "0.15"` and `croner = "3.0.1"`.
- Wiring: `ferris-server` builds it in the `scheduler` role
  (`ferris-server/src/background.rs:338-384`), keeps it for observability
  (`ferris-server/src/observability/mod.rs:73`,
  `ferris-server/src/observability/mirrors.rs:452`), registers the module
  (`ferris-server/src/router/modules.rs:78`) and lets the wasm host build a
  second instance lazily (`ferris-wasm/src/host_impl/scheduler.rs:24-76`).
  A deploy-time writer fills the same table from app metadata
  (`ferris-server/src/app_schedules.rs:50,259-282`).

Verdict in one line: the **mechanics** (cron parsing, lease CAS, tick loop,
record round-trip) are a self-contained, well-documented world; the **boundary**
is not — the engine is instantiated twice per process, the crate absorbs three
foreign responsibilities (job-history retention, version purge, signed
version-log anchor) and it exports its persistence layer so `ferris-server`
becomes a second writer of its record.

## 2. Published API surface

| Item | Defined at | Consumers found by grep |
|---|---|---|
| `Scheduler` (`new`, `with_config`, `with_config_and_retention`, `is_leader`, `config`, `timezone`, `add_schedule`, `register_scheduler_events`, `remove_schedule`, `enable_schedule`, `disable_schedule`, `trigger_now`, `get_schedule`, `list_schedules`, `start`, `shutdown`) | `ferris-scheduler/src/scheduler/core/mod.rs:114-591` | `ferris-server/src/background.rs:338,351,364,369,371`; `ferris-server/src/server/run.rs:612-614`; `ferris-server/src/observability/mirrors.rs:452`; `ferris-wasm/src/host_impl/scheduler.rs:24,36,108`; `ferris-wasm/src/host_impl/real.rs:43,126` |
| `SchedulerHandle` (`add/remove/enable/disable/trigger_now/get/list/shutdown`) | `ferris-scheduler/src/scheduler/handle.rs:8-55` | only `ferris-scheduler/tests/redis_e2e.rs:65-106` — **no production consumer** (F11) |
| `Schedule`, `ScheduleConfig`, `ScheduleKind`, `ScheduledEvent`, `parse_scheduler_events`, `parse_scheduler_events_json`, `normalize_cron`, `CronExpression` | `ferris-scheduler/src/schedule.rs:28,58,184,264,279,307,322,331` | `ferris-server/src/app_schedules.rs:50,92,99`; `ferris-wasm/src/host_impl/scheduler.rs:108-113`; `ferris-server/src/background.rs:523` (comment only) |
| `ScheduleStore` (`new`, `init`, `save`, `get`, `list`, `delete`, `update_run_info`) | `ferris-scheduler/src/persistence/store.rs:59-214` | `ferris-server/src/app_schedules.rs:259-282` (deploy-time writer) |
| `ScheduleRecord` | `ferris-scheduler/src/persistence/record.rs:14` | none outside the crate (F11) |
| `SchedulerModule` (`Module::name` only) | `ferris-scheduler/src/module.rs:12-18` | `ferris-server/src/router/modules.rs:78` |
| Errors | no type of its own; reuses `ferris_core::{Error, JobError, DocumentError, ValidationError, DatabaseError}` (`scheduler/core/mod.rs:40,317,400`; `persistence/store.rs:211`; `leader/lease.rs:121`) | — |
| Routes | none (`Module` has no `public_mount`/routes) | — |

Negatives (ripgrep over the whole repository, `--include=*.rs`):

- `ScheduleRecord|normalize_cron|parse_scheduler_events_json|calculate_next_run|record_run|SchedulerHandle|next_occurrence`
  hits **only** inside `ferris-scheduler/` (definitions, the crate's own
  `pub use` in `src/lib.rs:12-16`, and unit tests). `SchedulerHandle` also hit
  `tests/redis_e2e.rs:65`.
- `LeaderLease|try_acquire` outside `ferris-scheduler/`: only
  `semaphore::try_acquire` in `ferris-jobs/src/worker/processing.rs:43` and
  `ferris-server/src/plugin_net/...` — **the lease type is not reachable outside
  the crate**, which is correct (`leader/mod.rs:15` is `mod lease;` inside the
  private `mod leader;` at `lib.rs:3`).

## 3. Internal structure map

```
ferris-scheduler/
  Cargo.toml                          — features: module = ["dep:ferris-api"]
  src/lib.rs                     22   private `mod leader`; public `module/persistence/schedule/scheduler`; re-exports
  src/module.rs                  18   SchedulerModule: Module impl with a name and nothing else
  src/schedule.rs               596   Schedule, ScheduleConfig, ScheduleKind, ScheduledEvent, parse_scheduler_events(_json),
                                      normalize_cron, CronExpression, 25 unit tests
  src/leader/mod.rs              20   leadership doc + `mod lease` + `pub use LeaderLease` (crate-only in practice)
  src/leader/lease.rs           186   scheduler_lease DDL; try_acquire / renew / release / expire_for_test
  src/leader/tests.rs           112   5 lease tests (single holder, expiry takeover, renewal, namespacing, zero TTL)
  src/persistence/mod.rs         15   `mod record; mod store;` + re-exports
  src/persistence/record.rs     221   ScheduleRecord row shape, row <-> model, priority i32 mapping, typed corrupt-column errors
  src/persistence/store.rs      226   schedules DDL, RECORD_COLUMNS, save(get/list/delete/update_run_info), test hooks
  src/persistence/tests.rs      212   7 store tests (round trip, upsert, run accounting, not-found, corruption)
  src/scheduler/mod.rs           11   `mod core; mod handle;`
  src/scheduler/handle.rs        56   Arc<Scheduler> pass-through facade
  src/scheduler/core/mod.rs     595   Scheduler struct: config/timezone, in-memory mirror, CRUD, start/shutdown, build_and_enqueue
  src/scheduler/core/tick_loop.rs 131 TickContext + tick_loop + due_schedules
  src/scheduler/core/lease_loop.rs 118 RuntimeSettings + lease_loop (renew while leader, retry while follower)
  src/scheduler/core/duties.rs  261   LeaderDuties: fencing, missed-run catch-up, job-history purge, version purge, anchor
  src/scheduler/core/tests.rs   597   12 scheduler tests (ids, mirror, persist-then-register, multi-instance, config)
  tests/redis_e2e.rs            107   live-Redis e2e, silently skipped when no Redis answers
```

Module layout: **compliant**. Every module with children is a folder with
`mod.rs` (`leader/`, `persistence/`, `scheduler/`, `scheduler/core/`); every leaf
is a `.rs` (`schedule.rs`, `module.rs`, `handle.rs`); there is no `foo.rs` +
`foo/` pair anywhere in the crate.

## 4. Findings

No **P0**. The crate can be fixed without a workspace-wide redesign; the P1s are
one composition bug and three duplicated sources of truth.

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | coupling | `ferris-wasm/src/host_impl/scheduler.rs:36` | The wasm host builds a **second** `Scheduler` over the same database, with `SchedulerConfig::default()` (UTC, 60 s) and the same `LEASE_NAME` (`scheduler/core/mod.rs:56,190-195`), lazily on the first `jobs.schedule`. | Two engines, one lease, two in-memory mirrors: leadership is nondeterministic, the winner's timezone/cadence governs every row, and rows added to the other instance's mirror after `load_schedules` (`scheduler/core/mod.rs:234`) never fire. | One engine per process, published as a handle; the wasm host receives `SchedulerHandle` instead of calling `Scheduler::new`. |
| F2 | P1 | layering | `ferris-scheduler/src/scheduler/core/duties.rs:193` | The cron crate owns platform retention: job-history purge (`:174-185`), version purge (`:188-204`) and the signed version-log anchor (`:207-233`, key file path, legal hold). | "One crate, one reason to exist": data-retention policy for Core's `tab_version` and for `ferris-jobs` history is decided by the cron loop; a change on either side now requires touching three crates/repos. | Publish these as jobs (`retention.jobs`, `version.purge`, `version.anchor`) owned by the server/Core; the scheduler only enqueues them on a cron. |
| F3 | P1 | duplication | `ferris-scheduler/src/persistence/record.rs:70` | The `JobPriority` <-> integer encoding is hand-written again here (`:68-87`), while `ferris-jobs` persists the same enum with `job.priority as i64` (`ferris-jobs/src/store/columns.rs:45`). | Two owners of one persisted mapping; the scheduler additionally **rejects** unknown values (`record.rs:74`), so a discriminant change in `ferris-jobs` turns every schedule row into a boot-time validation error. | Publish `JobPriority::as_db_int`/`from_db_int` in `ferris-jobs` and call it, or persist the serde string. |
| F4 | P1 | duplication | `ferris-scheduler/src/schedule.rs:227` | The cadence grammar is validated twice: here with the real cron parser, and in Core with a token count — `ferris-api/src/app_metadata/validate.rs:723-732` accepts any 5- or 6-token string and cannot depend on this crate (`:720`). | `hooks.json` passes the Core validator and then fails (or is accepted and never resolves) at scheduler boot: two owners of the same vocabulary, one of them weaker. `app install` promises what the runtime rejects. | Publish the grammar (a `Cadence` newtype with `parse`/`to_cron`) from this crate and make Core's validator reuse the value, or drop Core's cron branch and run `ScheduleKind::parse` in the install pass. |
| F5 | P2 | dead-code | `ferris-scheduler/src/scheduler/core/mod.rs:120,301` | `registered: Arc<RwLock<HashSet<String>>>` is a vestige of per-schedule engine registration (the tick loop replaced the closures). It is written on add/enable/disable/remove and read **only** in `scheduler/core/tests.rs:117,129,133,142`. | Dead mutable state that looks load-bearing; two sources of truth for "is this schedule active" (`enabled` and `registered`). | Delete the set and the assertions that use it. |
| F6 | P2 | duplication | `ferris-scheduler/src/schedule.rs:338,373` | Validation parses with `tokio_cron_scheduler::Job::new`; the deadline is computed with `croner::Cron::from_str`. Two parsers for one grammar, and the whole engine is a dependency only to validate. | A expression can validate and still yield `None`, which the loader only logs (`scheduler/core/mod.rs:286-290`: "it will not fire"). Contradicts the file's own SCH10 claim. | Validate with `croner` only; drop `tokio-cron-scheduler`. |
| F7 | P2 | duplication | `ferris-scheduler/src/schedule.rs:158` (`record_run`) vs `ferris-scheduler/src/persistence/store.rs:173` (`update_run_info`) | Run accounting exists twice: an in-memory mutator that nothing calls, and the SQL that the tick loop and catch-up really use (`tick_loop.rs:93,103`; `duties.rs:146-162`). | One concept, two implementations that can diverge on what `failure_count`/`last_error` mean. | Delete `Schedule::record_run`; keep the store as the only writer. |
| F8 | P2 | error-handling | `ferris-scheduler/src/scheduler/core/mod.rs:317-320,400-403` | A duplicate add is reported as `DocumentError::AlreadyExists { doctype: "Schedule" }` for a DocType that does not exist anywhere in Core; a missing schedule is reported as `JobError::NotFound("Schedule {id} not found")`. | The taxonomy is borrowed to describe concepts it does not own: a caller matching `JobError::NotFound` cannot tell a schedule from a job. | Add a scheduler-owned variant (or `Validation` naming the schedule id) and grep-remove the fictional DocType. |
| F9 | P2 | coupling | `ferris-scheduler/src/scheduler/core/tick_loop.rs:88-108` | Enqueue and the deadline advance are two statements: a crash between them makes the A12 catch-up (`duties.rs:104-166`) enqueue a duplicate, and a failed enqueue still advances `next_run` (`:99-107`), dropping the run for a full period. | At-least-once enqueue with no idempotency key; the same schedule can run twice or not at all, which is the one guarantee a scheduler must hold. | Persist the occurrence (or make the job id deterministic per `(schedule, occurrence)`) before enqueue, and do not advance on a failed enqueue. |
| F10 | P2 | layering | `ferris-scheduler/src/persistence/store.rs:59` + `ferris-scheduler/src/module.rs:14-18` | The record's invariants live in `Scheduler::add_schedule_internal` (`core/mod.rs:270-306`: queue stamping, first `next_run`, persist-then-mirror), but the crate publishes `ScheduleStore` and `ferris-server/src/app_schedules.rs:259-282` writes rows directly, re-implementing the "empty queue / unset next_run" convention by hand. `SchedulerModule` publishes no CRUD seam at all. | Two writers of one table with the rules on only one of them; a third-party writer that forgets the convention produces rows the engine fires on the default queue with a UTC deadline. | Move the invariants into `ScheduleStore::save` (or a published `Scheduler::upsert_declared`) and stop re-exporting the raw store. |
| F11 | P2 | dead-code | `ferris-scheduler/src/lib.rs:12-16` | Re-exports with no consumer outside the crate: `ScheduleRecord`, `normalize_cron`, `parse_scheduler_events_json`, `ScheduledEvent`, `CronExpression::next_occurrence` (UTC form), `Schedule::calculate_next_run`, and `SchedulerHandle` (tests only). | Public surface that no one publishes anything with: it freezes internals (`ScheduleRecord` has 19 public fields) and invites a second caller. | Keep `Scheduler`, `SchedulerHandle`, `Schedule`, `ScheduleConfig`, `ScheduleKind`, `parse_scheduler_events`; make the rest `pub(crate)`. |
| F12 | P3 | naming | `ferris-scheduler/src/scheduler/mod.rs:7` | A module named `core` (`scheduler/core/`) shadows the `core` crate name and holds the 595-line `Scheduler` file mixing construction, config resolution, CRUD and task lifecycle. | One file, four reasons to change; 595 lines sits exactly under the 600-line rule while already having several unrelated concerns. | Rename to `engine/` and split `engine/mod.rs` (constructor) + `state.rs` (CRUD/mirror) + `tasks.rs` (spawn/shutdown). |
| F13 | P3 | docs-drift | `ferris-scheduler/src/leader/mod.rs:8` | Still describes per-schedule engine closures ("cron closures are inert"), which the tick loop removed (`scheduler/core/tick_loop.rs:5-8`). Likewise `scheduler/mod.rs:4` says the server and the plugin host hold a `SchedulerHandle`, but both hold `Arc<Scheduler>` (`ferris-server/src/background.rs:382`; `ferris-wasm/src/host_impl/scheduler.rs:24`). | The docs describe a design that no longer exists, and misname the type the composition root holds. | Rewrite both paragraphs against the current tick loop. |
| F14 | P3 | dead-code | `ferris-scheduler/src/scheduler/core/mod.rs:487-490` | `start()` is documented "Currently infallible", still returns `Result`, and every path is `Ok(())`. | Dead contract: callers handle an error that cannot occur. | Return `()` or make the lease-acquisition failure a real error. |
| F15 | P3 | duplication | `ferris-scheduler/src/scheduler/core/mod.rs:62` | `build_and_enqueue` re-mints `job.id` although `Job::new` already assigns a UUID (`ferris-jobs/src/job.rs:126`). | Two owners of job identity; the first id is discarded. | Drop the assignment. |
| F16 | P3 | contract-drift | `ferris-scheduler/src/persistence/store.rs:13`, `ferris-scheduler/src/leader/lease.rs:18` | `schedules` and `scheduler_lease` are plain runtime tables created with `ensure_table`, not DocTypes, so the operator-visible record is outside the DocType-first rule (ADR 0009) and outside `ferris migrate`. | House pattern for infrastructure tables (files/realtime do the same), but the schedule record is user-facing install data with no form and no migration path. | Decide in the target architecture: either a `Schedule` DocType (read-only form) or an explicit statement that schedules are infrastructure, plus a schema version. |

P0/P1 evidence, verbatim:

- **F1 [P1] the process can host two scheduler engines fighting over one lease** — `ferris-wasm/src/host_impl/scheduler.rs:36`
  Quote: `        let built = ferris_scheduler::Scheduler::new(queue.clone(), self.pool.clone())`
  Why: `Scheduler::new` uses `SchedulerConfig::default()` (`scheduler/core/mod.rs:143-145`), therefore UTC and a 60 s tick, while the server role builds from `[scheduler]` (`ferris-server/src/background.rs:351`); both contend for `LEASE_NAME = "scheduler"` (`scheduler/core/mod.rs:56`) and each loads the table once (`scheduler/core/mod.rs:234`), so the losing engine's read model never sees rows the other writes.

- **F2 [P1] the cron crate owns platform retention** — `ferris-scheduler/src/scheduler/core/duties.rs:193`
  Quote: `        match ferris_document::purge_expired_versions(`
  Why: together with the job-history purge at `:180` and the signed anchor at `:223`, the leader loop decides Core's data-retention window and key paths; no other crate in either repository runs these, so "who purges history" is answered by a cron implementation detail.

- **F3 [P1] the persisted `JobPriority` encoding is duplicated across a crate boundary** — `ferris-scheduler/src/persistence/record.rs:70`
  Quote: `        -10 => Ok(ferris_jobs::JobPriority::Low),`
  Why: `ferris-jobs` writes the same enum as a discriminant (`ferris-jobs/src/store/columns.rs:45`), and this mapping rejects anything else (`record.rs:74`), so the two owners can silently disagree about what a stored `0` means.

- **F4 [P1] the cadence grammar has two validators and the weaker one runs first** — `ferris-scheduler/src/schedule.rs:227`
  Quote: `                CronExpression::validate(key)?;`
  Why: Core's install-time validator cannot call this (`FerrisCore/ferris-api/src/app_metadata/validate.rs:720`) and substitutes a field count (`:731-732`), so a five-token non-cron string passes `hooks.json` validation and fails at boot in `ScheduleKind::parse` — or, worse, passes both and never resolves.

## 5. Duplication and overlapping ownership

| Concept | Owner 1 | Owner 2 | Verdict |
|---|---|---|---|
| Cron/cadence grammar | `ferris-scheduler/src/schedule.rs:213-259,322-347` (full parser) | `FerrisCore/ferris-api/src/app_metadata/validate.rs:723-732` (token count) | F4 — duplicated, weaker copy |
| Cron parser | `ferris-scheduler/src/schedule.rs:338` (`tokio-cron-scheduler`) | `ferris-scheduler/src/schedule.rs:373` (`croner`) | F6 — duplicated, one is a false dependency |
| `JobPriority` encoding | `ferris-scheduler/src/persistence/record.rs:68-87` | `ferris-jobs/src/store/columns.rs:45` | F3 — duplicated mapping |
| Run counters/`last_error` | `ferris-scheduler/src/schedule.rs:158` (`record_run`, dead) | `ferris-scheduler/src/persistence/store.rs:173-214` | F7 — duplicated, one dead |
| Writer of `schedules` | `ferris-scheduler/src/scheduler/core/mod.rs:270-306` (invariants) | `ferris-server/src/app_schedules.rs:259-282` (`ScheduleStore::save` direct) | F10 — split ownership of one record |
| Scheduler engine instance | `ferris-server/src/background.rs:351` (configured) | `ferris-wasm/src/host_impl/scheduler.rs:36` (defaults) | F1 — two engines, one lease |
| Job construction | `ferris-scheduler/src/scheduler/core/mod.rs:60-89` (id, queue fallback, `created_by` from `plugin:` tag) | `ferris-jobs/src/queue/core/mod.rs:251-270` (`enqueue` normalizes status/timestamps only) | Scheduler re-implements the "who is the principal / which queue" rules that only it knows; arguably a missing published constructor in `ferris-jobs` |
| CAS-ownership idiom | `ferris-scheduler/src/leader/lease.rs:75-124` (guarded `UPDATE` + `INSERT`, `Constraint` = "lost") | `ferris-jobs/src/store/jobs.rs:227-260` (`claim`: guarded `UPDATE` + `SKIP LOCKED`) | **Not** a duplicated lease: `ferris-jobs` has no leader concept, and no `LeaderLease`-like type exists outside this crate (grep in §2). The two write the same *pattern* over different tables with no shared helper — acceptable today, a candidate for a `ferris-db` CAS helper. |
| Retention | `ferris-scheduler/src/scheduler/core/duties.rs:174-233` | nobody else | Single owner, wrong crate (F2). `ferris-cli/src/commands/version.rs:19` anchors only when an operator asks. |
| Tick loop | `ferris-scheduler/src/scheduler/core/tick_loop.rs:39-117` | no other loop enqueues cron work | Correct: one loop, leader-gated. |

Answer to the front's question: **leadership is not duplicated with `ferris-jobs`
workers.** Workers own per-job claims (`JobStore::claim`), the scheduler owns one
leader row; the two mechanisms are independent and the scheduler uses only
`ferris-jobs`' published API (`JobQueue`, `Job`, `JobPriority`, `enqueue`,
`default_queue`, `purge_terminal_jobs`), never its tables or private modules.
The duplication that *does* exist is the engine instance (F1) and the record
writer (F10).

## 6. Proposed target structure

```
ferris-scheduler/
  src/lib.rs                # pub use only: Scheduler, SchedulerHandle, Schedule, ScheduleConfig,
                            # ScheduleKind, ScheduledEvent, parse_scheduler_events
  src/module.rs             # unchanged (18 lines)
  src/cron.rs               # CronExpression + normalize_cron, ONE parser (croner); tokio-cron-scheduler deleted
  src/schedule/mod.rs       # Schedule, ScheduleConfig; record_run/calculate_next_run removed
  src/schedule/model.rs
  src/schedule/tests.rs
  src/cadence/mod.rs        # ScheduleKind + parse_scheduler_events(_json) — the published vocabulary
  src/cadence/kind.rs       #   consumed by ferris-api's hooks validator instead of its token count
  src/cadence/events.rs
  src/store/mod.rs          # ScheduleStore, pub(crate); save() owns queue-stamp + first next_run
  src/store/record.rs       # ScheduleRecord stays crate-private
  src/store/tests.rs
  src/leader/mod.rs         # unchanged: private mod, lease stays unreachable
  src/leader/lease.rs       # unchanged behaviour
  src/leader/tests.rs
  src/engine/mod.rs         # Scheduler constructor + start/shutdown (today's core/mod.rs, constructor half)
  src/engine/state.rs       # CRUD + in-memory mirror + build_and_enqueue
  src/engine/tick.rs        # tick_loop + due_schedules
  src/engine/lease.rs       # lease_loop + RuntimeSettings
  src/engine/tests.rs
  src/handle.rs             # the ONE handle the server and the wasm host share (gets the wasm host's engine)
  tests/redis_e2e.rs
  # duties.rs deleted: retention becomes three seeded schedules enqueuing published jobs
```

Moves and visibility changes:

1. `Scheduler::new` / `with_config` become `pub(crate)`; the only constructor
   the composition root may call is the one the server owns, exposed as
   `SchedulerHandle`. `ferris-wasm` stops building engines.
2. `ScheduleStore` stops being re-exported; the server's deploy-time writer
   either goes through a published `upsert_declared` that enforces the
   invariants, or keeps `save` but with the stamping inside it.
3. `LeaderDuties` dissolves: `catch_up_missed_runs`/fencing stays in
   `engine/` (it is the scheduler's own promise), while `purge_history`,
   `purge_versions` and `anchor_versions` become three entries in the seeded
   schedule list pointing at job names published by `ferris-jobs` /
   `ferris-document`.
4. `JobPriority` conversion moves into `ferris-jobs`; the schedules column keeps
   `INTEGER` but reads through that function.
5. `ScheduleKind`/`parse_scheduler_events` move to `cadence/` and become the
   single validator `ferris-api::app_metadata` calls (requires a small
   `ferris-api` change, Core-first per AGENTS §6).

## 7. Risks and open questions

- **F1 needs a trait change outside this front.** `HostApi::scheduler()` returns
  `Result<Option<Arc<Scheduler>>>` (`ferris-wasm/src/host_impl/scheduler.rs:24`)
  and `RealHostApi` stores the slot in two structs
  (`ferris-wasm/src/host_impl/real.rs:43,126`). Handing the server's handle down
  touches the wasm host, the appd worker and the server boot order; it cannot be
  decided from inside `ferris-scheduler`.
- **F4 crosses repositories.** AGENTS says a primitive belongs in Core, but the
  cron vocabulary is this crate's. Either `ferris-api` gains a dependency on
  `ferris-scheduler` (forbidden by `ferris-api/tests/architecture.rs`) or the
  grammar moves to Core and the scheduler consumes it. Needs an owner decision.
- **F2 changes deployment behaviour.** If the scheduler role is off, nothing
  purges versions or anchors the log today; moving the duties to jobs keeps that
  hole unless the server seeds the jobs regardless of role. Not verified by any
  test.
- **F9 needs a job-id scheme** shared with `ferris-jobs` (deterministic
  `(schedule_id, occurrence)` ids or a dedupe column); the fix is not local.
- **Whether both engines actually coexist in production** depends on the role set
  (scheduler role + plugins enabled) and on the plugin host being used. No test
  builds a server scheduler and a wasm-host scheduler in one process, so the
  race is proven by reading the code, not by execution.
- **Unverified:** no build, test, clippy or `cargo tree` was run (audit phase).
  In particular the claim that `tokio-cron-scheduler 0.15` and `croner 3.0.1`
  resolve to the same parser version (the SCH10 comment at
  `ferris-scheduler/src/schedule.rs:6-7`) was **not** checked against
  `Cargo.lock` resolution.
- **Not disturbed / already correct:** the lease CAS and its fencing before every
  recovered run (`duties.rs:77-92,129-131`), the persist-then-register ordering
  (`core/mod.rs:294-303`), the typed corrupt-column errors
  (`persistence/record.rs:41-65`), the DST handling (`schedule.rs:367-378`,
  tested at `:424-488`), and the layout rule (no mixed modules).

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/schedule.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/leader/lease.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/leader/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/leader/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/persistence/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/persistence/record.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/persistence/store.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/persistence/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/scheduler/handle.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/scheduler/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/scheduler/core/duties.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/scheduler/core/lease_loop.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/scheduler/core/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/scheduler/core/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/src/scheduler/core/tick_loop.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-scheduler/tests/redis_e2e.rs
