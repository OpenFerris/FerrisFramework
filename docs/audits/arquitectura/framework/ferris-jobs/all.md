# ferris-jobs — architecture audit

Slice `fw-jobs-all` of front manifest: 20 files, 4,351 lines, all under
`FerrisFramework/ferris-jobs`. Read-only audit; nothing but this file was written.

## 1. Scope

`ferris-jobs` is the background-job crate of the Framework: the job record
(`Job`, `JobContext`, `JobResult`), the durable queue (`JobQueue` over the
`jobs` / `job_workers` / `job_dependencies` tables plus a Redis sorted set used
as a *gauge*), the retry policy, the worker (`Worker`, `WorkerPool`,
heartbeat, orphan sweep, panic supervision), the handler registry
(`JobDispatcher`) and the optional `Module` descriptor.

Wiring: seven crates depend on it —
`ferris-server` (`ferris-server/Cargo.toml:91`, feature `module`),
`ferris-email` (`ferris-email/Cargo.toml:33`),
`ferris-scheduler` (`ferris-scheduler/Cargo.toml:24`),
`ferris-wasm` (`ferris-wasm/Cargo.toml:55`),
`ferris-cli` (`ferris-cli/Cargo.toml:80`),
`ferris-report` (`ferris-report/Cargo.toml:22`, optional),
`ferris-integrations` (`ferris-integrations/Cargo.toml:30`, optional).
It is a `default-members` crate (`AGENTS.md` §2), so it must stay cheap.

Answer to the front's question, up front: the crate owns the **job record, the
durable queue, the retry arithmetic, the worker lifecycle and the queue gauges**,
and it owns the *code* of all of them. It does **not** own its own
**construction**: `JobQueue::new` takes a `redis::Client` and `JobQueue::new_db`
takes a `ferris_db::Db`, so every host (server, wasm host, CLI benchmark)
decides the backend itself and re-implements the "Redis if reachable, else
database" rule (F1, F2). Worker lifecycle is started by `ferris-server`
(`ferris-server/src/background.rs:120`, `:175`,
`ferris-server/src/background/email/mod.rs:559`) through the published
`Worker`/`WorkerPool` API — legitimate per `AGENTS.md` §2, and the reason
`JobsModule` is an inert marker (F14).

## 2. Published API surface

Everything below is reachable from `ferris_jobs::` today (`ferris-jobs/src/lib.rs:13-20`).

| Item | Where | Consumers |
|---|---|---|
| `Job`, `JobPriority`, `JobStatus`, `JobResult`, `JobContext`, `JobHandler` | `ferris-jobs/src/job.rs:95,13,29,42,246,223` | `ferris-email/src/queue.rs:316`; `ferris-email/src/handlers.rs:8`; `ferris-report/src/job.rs:20`; `ferris-integrations/src/runtime/jobs.rs:14`; `ferris-scheduler/src/schedule.rs:21`; `ferris-server/src/background.rs:255`; `ferris-wasm/src/host_impl/scheduler.rs:7` |
| `JobDispatcher` | `ferris-jobs/src/dispatcher.rs:12` | `ferris-server/src/background.rs:26` (`dispatcher.register`/`set_fallback` at `:138-169`) |
| `JobQueue`, `QueueConfig`, `QueueStats` | `ferris-jobs/src/queue/core/mod.rs:51,24,571` | `ferris-email/src/queue.rs:7,355`; `ferris-scheduler/src/scheduler/core/mod.rs:41`; `ferris-server/src/background.rs:26`; `ferris-server/src/observability/mod.rs:70`; `ferris-wasm/src/host_impl/real.rs:25`; `ferris-cli/src/commands/benchmark/scenarios.rs:180` |
| `ExponentialBackoff`, `RetryPolicy` | `ferris-jobs/src/retry.rs:20,13` | internal only — `ferris-jobs/src/queue/core/mod.rs:43` |
| `Worker`, `WorkerConfig`, `WorkerPool` | `ferris-jobs/src/worker/mod.rs:73,29,329` | `ferris-server/src/background.rs:175`; `ferris-server/src/background/email/mod.rs:559`; `ferris-server/src/server/run.rs:28,606` |
| `JobWorker` (read model) | `ferris-jobs/src/store/workers.rs:24` | `ferris-server/src/observability/mirrors.rs:372` (via `list_live_workers`) |
| `JobStore`, `RecoveredJob`, `TAB_JOBS`, `TAB_JOB_WORKERS`, `TAB_JOB_DEPENDENCIES` | `ferris-jobs/src/store/mod.rs:16-17` | **none** outside the crate (F11) |
| `JobQueuePort` | `ferris-jobs/src/ports.rs:14` | `ferris-server/src/server/run.rs:519` (`handles.install_queue`) |
| `JobsModule` | `ferris-jobs/src/module.rs:14` | `ferris-server/src/router/modules.rs:74` |

Errors: all failures go through `ferris_core::error::JobError` (no crate-local
error type), which is correct for the seam: `JobError::NotFound`,
`Connection`, `Timeout`, `Failed` are the ones the crate produces (F8 covers the
three it does not).

Routes: none. `JobsModule` claims no route and mounts nothing — the crate has no
HTTP surface, which matches `AGENTS.md` §2 ("the queue/workers stay host
services").

## 3. Internal structure map

```
src/lib.rs                27   feature-gated re-exports; `#[cfg(test)] use ferris_macro as _`
src/job.rs               361   Job record + builders, JobStatus/JobPriority/JobResult, JobHandler, JobContext
src/dispatcher.rs        107   JobDispatcher: name→handler map + fallback, itself a JobHandler
src/ports.rs             106   JobQueuePort: ferris_core::ports::QueuePort adapter (spawn + log)
src/retry.rs              81   RetryPolicy trait + ExponentialBackoff (jitter, cap)
src/module.rs             20   JobsModule marker (name only, no boot/shutdown)
src/queue/mod.rs           9   re-export shim over `core`
src/queue/core/mod.rs    581   QueueConfig, JobQueue (enqueue/claim/complete/fail/retry/cancel/recover/purge/stats), Redis zset gauge, QueueStats
src/queue/core/tests.rs  307   11 queue tests (backoff, DLQ, deps, principal, stats)
src/store/mod.rs          21   table re-exports
src/store/schema.rs       89   DDL fragments: jobs/job_workers/job_dependencies columns
src/store/columns.rs      95   row↔Job encoding, MUTABLE_COLUMNS
src/store/jobs.rs        565   persist, claim (FOR UPDATE SKIP LOCKED per dialect), update_guarded, recover_orphaned, purge, list, counts
src/store/workers.rs     171   heartbeat upsert, list_workers/list_live_workers, prune
src/store/tests.rs       610   16 store tests
src/worker/mod.rs        368   WorkerConfig/Info/Status, Worker (4 tasks), WorkerPool, JobSlot
src/worker/processing.rs 217   intake loop: permit → claim → run task → supervisor task
src/worker/tests.rs      318   7 worker tests (pool shutdown, slot, orphan, panic, principal)
tests/macro_job.rs        48   `#[job]` expansion over ferris-macro
tests/redis_e2e.rs       250   5 Redis e2e tests, skipped when no server answers
```

Layout rule (`README.md` §2): **clean, no violations.** `queue/`, `store/` and
`worker/` are folders with `mod.rs` + fragments; every leaf is a `Name.rs`; no
`foo.rs` lives beside `foo/`. `store/mod.rs` (21 lines) and `worker/mod.rs`
(368) put logic in the fragments; `queue/mod.rs` is a pure shim.

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | layering | `ferris-jobs/src/queue/core/mod.rs:64` | The only Redis constructor takes a `redis::Client` | third-party type in the published API; the crate cannot choose its own backend | publish `JobQueue::connect(&QueueConfig, &Db)`; keep `redis` private |
| F2 | P1 | duplication | `ferris-server/src/background.rs:64` | Redis-or-DB selection implemented in 2 hosts | two owners for "which store a queue uses"; env vs settings drift | move the probe into the crate; both hosts call it |
| F3 | P1 | error-handling | `ferris-jobs/src/ports.rs:62` | `QueuePort::enqueue` always returns `Ok` | Core's port promises `Err` when the job cannot be accepted | enqueue inline (or a bounded channel with a real error), return the failure |
| F4 | P1 | duplication | `ferris-jobs/src/job.rs:234` | `JobHandler`'s queue/priority/max_retries/timeout never build a `Job` | second source of truth for four knobs the row already carries | drop the trait knobs, or apply them in `enqueue` |
| F5 | P2 | fragmentation | `ferris-jobs/src/queue/core/mod.rs:51` | 581 lines: config, state machine, Redis gauge, stats | one file, four reasons to change; 19 lines from the P1 threshold | split into `queue/{backend,zset,stats}.rs` (F5 noted in §6) |
| F6 | P2 | duplication | `ferris-jobs/src/store/columns.rs:44` | one row stores the whole `Job` twice (`payload` + a column per field) | two representations, drift already caused JOB5/JOB6 | keep the columns authoritative; drop `payload` |
| F7 | P2 | layering | `ferris-jobs/src/store/jobs.rs:45` | dialect matrix (`FOR UPDATE SKIP LOCKED`) written in the vertical | ferris-db is no longer the sole owner of portable SQL | `ferris_db::sql::row_lock()` |
| F8 | P2 | error-handling | `ferris-jobs/src/queue/core/mod.rs:390` | concurrency loss and encoding failures flattened into `Failed(String)` | `MaxRetriesExceeded`/`DependencyFailed`/`QueueNotFound` are never produced | map the real conditions onto the Core variants |
| F9 | P2 | duplication | `ferris-jobs/src/queue/core/mod.rs:535` | `queued` is `ZCARD` of a set nothing rebuilds | after a Redis restart the gauge reports 0 while rows wait | backfill the zset in `init`, or count rows |
| F10 | P2 | coupling | `ferris-jobs/src/store/jobs.rs:247` | a dead-lettered/cancelled dependency blocks its dependent forever | blocked job has no terminal state and stays "queued" | dead-letter the dependent, or release on failed dependencies |
| F11 | P2 | dead-code | `ferris-jobs/src/lib.rs:19` | `JobStore`, table constants, `has_handler`, `job_names`, `WorkerInfo`, `get_info`, `is_due`, `is_ready`, `enqueue_batch`, `retry_job`, `with_*` setters have no external caller | dead public surface invites a second entry path | delete or make `pub(crate)` |
| F12 | P2 | layering | `ferris-jobs/src/lib.rs:10` | `pub mod store`/`queue`/`worker` expose the internals the facade also re-exports | the published API is not a closed list; `store::JobStore` bypasses the zset | private modules + explicit re-exports only |
| F13 | P2 | coupling | `ferris-jobs/src/queue/core/mod.rs:118` | a new multiplexed Redis connection per `zadd`/`zrem`/`zcard` | per-operation connection churn in the hot path | hold a `ConnectionManager` |
| F14 | P2 | contract-drift | `ferris-jobs/src/module.rs:16` | `JobsModule` names a registry entry but boots nothing | the one registry lists a feature that cannot initialize itself | either give `boot` the queue handle or drop the module |
| F15 | P3 | duplication | `ferris-jobs/src/worker/mod.rs:274` | heartbeat status is a lowercase `Debug` of `WorkerStatus` | a third enum→string encoding beside serde and `as_db_str` | serialize `WorkerStatus` once |
| F16 | P3 | naming | `ferris-jobs/src/queue/mod.rs:7` | submodule named `core` | shadows the `core` crate/prelude; misleading | `queue/mod.rs` + `queue/queue.rs` |
| F17 | P3 | dead-code | `ferris-jobs/src/job.rs:31` | `JobStatus::Queued` is never written | a status the state machine cannot reach | delete it |
| F18 | P3 | test-gap | `ferris-jobs/tests/redis_e2e.rs:27` | five Redis tests skip silently with no server | the Redis half of the gauge is untested on a normal host | mark them `#[ignore]` or gate on CI |
| F19 | P3 | error-handling | `ferris-jobs/src/store/jobs.rs:448` | `affected.0` reaches into ferris-db's tuple while siblings use `.rows()` | inconsistent use of the same result type | use `.rows()` |
| F20 | P3 | test-gap | `ferris-jobs/src/worker/processing.rs:92` | 100-line block indented as if nested one level deeper | formatting drift hides where the permit is owned | `cargo fmt` the file |

### P0/P1 detail

- **F1 [P1] `JobQueue::new` publishes `redis::Client`** — `ferris-jobs/src/queue/core/mod.rs:64`
  Quote: `    pub async fn new(config: QueueConfig, redis: RedisClient) -> Result<Self> {`
  Why: README §1.1 forbids re-exported third-party types in a crate's published
  surface. Because of this line, `ferris-server` (`ferris-server/Cargo.toml:115`),
  `ferris-wasm` (`ferris-wasm/Cargo.toml:57`), `ferris-cli`
  (`ferris-cli/Cargo.toml:87`) and `ferris-scheduler`'s e2e suite each carry a
  direct `redis` dependency and each build the client themselves
  (`ferris-server/src/background.rs:52`, `ferris-wasm/src/host_impl/real.rs:90`,
  `ferris-cli/src/commands/benchmark/scenarios.rs:178`). The queue cannot
  answer "am I backed by Redis?" on its own, and replacing the sorted-set half
  touches four crates.
  Fix: `JobQueue::connect(&QueueConfig, &Db)` + a private `RedisBackend` inside
  the crate; `redis` stays an implementation detail and leaves the consumers'
  manifests.

- **F2 [P1] backend selection has two owners** — `ferris-server/src/background.rs:64`
  Quote: `async fn build_queue(settings: &ServerSettings, pool: &Db, config: QueueConfig) -> JobQueue {`
  Why: `build_queue` (`:64-73`) and `create_job_queue`
  (`ferris-wasm/src/host_impl/real.rs:83-104`) implement the same policy — "try
  Redis, fall back to the durable table" — from two different inputs
  (`settings.config.redis.url` vs the `REDIS_URL` env var). One concept, two
  owners, two failure messages, and the `QueueConfig` handed to the queue is
  built at `:90-94` and `real.rs:84` from different sources. A third host (the
  CLI benchmark) drops the fallback entirely and refuses to run without Redis.
  Fix: one `JobQueue::connect` in the crate taking a URL-or-`None` plus the
  `Db`; hosts pass configuration, not policy.

- **F3 [P1] `JobQueuePort::enqueue` cannot fail** — `ferris-jobs/src/ports.rs:62`
  Quote: `        self.handle.spawn(async move {`
  Why: `QueuePort`'s contract in Core says `Err` when the host cannot accept the
  job (`FerrisCore/ferris-core/src/ports/queue.rs:46-49`), and a module is told
  not to retry blindly. The adapter spawns, logs the failure
  (`ports.rs:64`) and returns `Ok(())` at `:67`; the caller believes the job is
  accepted while it may never be persisted. The `# Errors` section of the only
  fallible path here (`try_new`, `:40-47`) is about the Tokio runtime, not the
  queue.
  Fix: `await` the enqueue in the adapter (it is already on a runtime — the
  struct holds a `Handle` precisely for that) and return the mapped
  `ferris_core::Result`; keep a spawn only where the port is documented as
  best-effort.

- **F4 [P1] `JobHandler`'s four knobs are inert** — `ferris-jobs/src/job.rs:234`
  Quote: `    fn max_retries(&self) -> u32 {`
  Why: the trait declares `queue()`, `priority()`, `max_retries()` and
  `timeout()` (`job.rs:228-239`) with defaults that duplicate `Job::new`
  (`job.rs:131-138`, e.g. `max_retries: 3` at `:136`). Nothing in the crate
  reads them when a job is enqueued or claimed: the worker takes the timeout
  from the row (`worker/processing.rs:142-145`), the retry cap from the row
  (`queue/core/mod.rs:373`), and the queue from `WorkerConfig.queues`
  (`worker/processing.rs:57`). `JobDispatcher::queue()` even answers `"default"`
  (`dispatcher.rs:76-78`) while the worker consumes `jobs.default_queue`. The
  only readers in the workspace forward them to a *different* handler
  (`ferris-server/src/background/email/log.rs:439-451`), never to `Job`. A
  handler author who sets `max_retries = 5` changes nothing.
  Fix: delete the four methods (the row is the record) or have the enqueue path
  take them from the registered handler; either way one owner.

- **F5 [P2] `queue/core/mod.rs` holds four responsibilities** — 581 lines:
  configuration (`:24-48`), enqueue/claim/complete/fail/cancel/retry state
  machine (`:198-433`), Redis gauge maintenance (`:100-161`, woven into eight
  methods), and stats aggregation (`:513-566`). Under the 600-line P1 line but
  the same shape: a change to the gauge forces a read of the whole file.
  Proposed split in §6.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B (and C) |
|---|---|---|
| Which backend a queue uses | `ferris-server/src/background.rs:64-73` | `ferris-wasm/src/host_impl/real.rs:83-104` |
| Priority integer ladder (`-10/0/10/20`) | `ferris-jobs/src/job.rs:14-17` (discriminants) | `ferris-scheduler/src/persistence/record.rs:68-87`; `FerrisCore/ferris-macro/src/job.rs:25-31` |
| Retry cap | `Job::can_retry` `ferris-jobs/src/job.rs:207-210` | `recover_orphaned` `ferris-jobs/src/store/jobs.rs:361`; `JobHandler::max_retries` `ferris-jobs/src/job.rs:234` |
| Queue gauges | `JobQueue::get_queue_stats` `ferris-jobs/src/queue/core/mod.rs:525` | `EmailQueueStats` `ferris-email/src/queue.rs:355-374`; RQ mirror `ferris-server/src/observability/mirrors.rs:276-310` |
| Enum→string for job/worker state | `JobStatus::as_db_str` `ferris-jobs/src/job.rs:53-64` | serde `rename_all = "snake_case"` `ferris-jobs/src/job.rs:28`; lowercase `Debug` `ferris-jobs/src/worker/mod.rs:274` |
| One job row | `payload` column (whole `Job`) | the 19 sibling columns (`ferris-jobs/src/store/columns.rs:35-68`) |

The priority ladder is the sharpest one: `JobPriority` publishes explicit
discriminants but no `from_i32`/`as_i32`, so the scheduler and the `#[job]`
macro each re-derive the mapping. Adding a tier breaks neither at compile time.

`EmailQueueStats` is a per-vertical DTO over `QueueStats`; that belongs to the
email front, but it means the "how full is the mail queue" number has two
owners, and the server's mirror is the third projection.

## 6. Proposed target structure

No code; the moves and the visibility changes only.

```
ferris-jobs/src/
  lib.rs                 private mods; explicit facade:
                         Job, JobPriority, JobStatus, JobResult, JobContext,
                         JobHandler, JobDispatcher, JobQueue, QueueConfig,
                         QueueStats, Worker, WorkerConfig, WorkerPool, JobWorker,
                         RetryPolicy, ExponentialBackoff, JobQueuePort, JobsModule
  job.rs                 leaf (record + context + handler stay together: 361 lines, one concept)
  dispatcher.rs          leaf
  retry.rs               leaf
  ports.rs               leaf, enqueue awaited (F3)
  module.rs              leaf — or deleted if `boot` cannot own the worker (F14)
  queue/mod.rs           children only
  queue/queue.rs         QueueConfig + JobQueue state machine (the SQL half)
  queue/backend.rs       Redis-vs-DB construction, probe, connection manager (F1, F2, F13)
  queue/zset.rs          the gauge: insert/remove/requeue/backfill (F5, F9)
  queue/stats.rs         QueueStats + terminal counts
  store/mod.rs           children only
  store/tables.rs        schema + column constants, `pub(crate)` (F11)
  store/rows.rs          row↔Job encoding; columns authoritative, no `payload` (F6)
  store/jobs.rs          persist / claim / update_guarded / recover / purge
  store/workers.rs       heartbeat + reads
  worker/mod.rs          WorkerConfig, Worker, WorkerPool
  worker/intake.rs       the current `processing.rs`
  worker/liveness.rs     heartbeat + orphan sweep (today `worker/mod.rs:218-287`)
  tests/…                unchanged
```

Visibility changes: `pub mod` → `mod` for `store`, `queue`, `worker` (F12);
`JobStore`, `TAB_*`, `RecoveredJob` become `pub(crate)` (F11); `Dialect` knowledge
leaves `store/jobs.rs:45-50` for `ferris_db` (F7); `WorkerStatus` gets one
string encoding (F15); `JobStatus::Queued` and the `JobHandler` knobs go away
(F17, F4).

## 7. Risks and open questions

- **Can `JobsModule::boot` own the worker?** Not today: `Module::boot` receives
  `ServiceContext`, whose `handles` bag exposes only `Arc<dyn QueuePort>`
  (`FerrisCore/ferris-core/src/ports/handles.rs:15-30`), never the concrete
  `Arc<JobQueue>` a `Worker` needs. Making the module real requires a new
  Core-side handle (a *worker* capability, not just an enqueue capability), i.e.
  a Core change before a Framework change. Until then F14 stays a P2.
- **Dropping the `payload` column (F6)** changes the on-disk shape of `jobs`.
  Under `AGENTS.md` §5 (greenfield, no legacy) that is allowed, but the server's
  `ferris migrate` path and any existing bench database must be considered; the
  fixtures use `memory_db` (`store/tests.rs:11`), so only real installs are
  affected. Decision belongs to the migration wave, not this crate alone.
- **The Redis half may be unnecessary.** Every claim and every count already
  reads the `jobs` table (`store/jobs.rs:227-295`, `:493-527`); the sorted set
  only feeds `queued`. If the gauge is fixed to read rows (F9), the entire Redis
  backend and the four consumer `redis` dependencies can disappear — a much
  larger simplification than F1 suggests, and one that needs the owner's call.
- **`ferris-server/src/observability/mirrors.rs:277`** mirrors at most 200 jobs
  and prunes the rest; not this front, but it makes the queue's *observable*
  history depend on a server-side limit.
- **Not verified:** no build or test was run (audit rules, `README.md` §7). The
  claims about `redis` connection churn (F13) are read from the code, not
  measured.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/dispatcher.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/job.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/ports.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/retry.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/queue/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/queue/core/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/queue/core/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/store/columns.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/store/jobs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/store/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/store/schema.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/store/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/store/workers.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/worker/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/worker/processing.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/src/worker/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/tests/macro_job.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-jobs/tests/redis_e2e.rs
