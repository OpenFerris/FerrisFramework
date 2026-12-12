# ferris-wasm/host_impl — architecture audit

## 1. Scope

`ferris-wasm/src/host_impl/**` is the **real** implementation of the
`HostApi` trait: the object every WASM instance is instantiated against when a
plugin actually runs. It is 31 files / 6,655 lines, one file per WIT import
group (`docstore`, `scheduler`, `streams`, `http`, `cache`, `config`,
`identity`, `notification`, `pki`, `process`, `pubsub`, `schema`, `sms`,
`query`, `aggregate`, `context`) plus `real.rs` (the type) and `state.rs` (the
`HostState` alias), and two test trees (`http/tests.rs`, `tests/**`).

Wiring: `PluginStore` opens one `HostServices` per store
(`ferris-wasm/src/store/registry.rs:263`) and every instance (and every trap
recovery) gets a `RealHostApi` that holds a cheap handle to it
(`ferris-wasm/src/host_impl/real.rs:169`). `lib.rs:72-74` republishes
`RealHostApi`, `RealHostState`, `SmsWebhookConfig`, `WebhookSms` and
`install_sms_from_env`; `ferris-server` consumes the SMS installer at boot
(`ferris-server/src/server/run.rs:80`).

The slice is the seam where the sandbox meets the framework. A rule that lives
here is a rule the HTTP API, the Desk and the CLI do **not** necessarily
enforce — which is why the duplicates below matter more than their size.

## 2. Published API surface

| Item | Where | Consumed by |
|---|---|---|
| `RealHostApi` | `ferris-wasm/src/host_impl/real.rs:114` | `RealHostState` (`state.rs:12`), `plugin/exports.rs:14`, `crate::lib.rs:73` |
| `impl HostApi for RealHostApi` (~70 methods) | `ferris-wasm/src/host_impl/api_impl.rs:18` | wasmtime linker (`runtime.rs:666`) |
| `RealHostState` (alias of `HostState`) | `ferris-wasm/src/host_impl/state.rs:14` | `store/prepared.rs:59`, `plugin/instance.rs:56`, `config`  |
| `HostState::for_pool` / `for_services` | `state.rs:19`, `state.rs:31` | `plugin/virtual_doctype.rs:185`, `store/registry.rs:545` |
| `HostServices` (crate-private) | `real.rs:37` | `store/registry.rs:129` |
| `SmsWebhookConfig`, `WebhookSms`, `install_sms_from_env` | `sms.rs:34`, `sms.rs:75`, `sms.rs:170` | `ferris-server/src/server/run.rs:80`; docs `ferris-wasm/src/host/globals.rs:47` |
| `HttpPolicy` (`pub`, but the module is private) | `http/policy.rs:74`, `http/mod.rs:21` | only this crate's tests — **unnameable outside** |

The trait contract itself (`HostApi`) lives in `host/api.rs` (front
`fw-wasm-host`), so this front publishes *behaviour*, not signature.

## 3. Internal structure map

```
host_impl/
  mod.rs            32   re-exports; declares 17 children + tests
  real.rs          198   HostServices (engine, pool, queue, scheduler, http) + RealHostApi
  state.rs          61   RealHostState alias, for_pool/for_services, Default
  api_impl.rs      442   the single HostApi impl (pure forwarding)
  docstore.rs      595   CRUD, upsert, bulk, apply, doctype-json
  query.rs         436   typed-query → engine/ListRequest mapping; ne/between + sort
  aggregate.rs      86   Decimal accumulator for `docstore::aggregate`
  scheduler.rs     628   cron engine, schedule/enqueue/status/cancel/list + tests
  streams.rs       305   forwarding + stream registry/carry-over buffers
  http/mod.rs       23   re-exports
  http/policy.rs   421   allow-list, private ranges, GuardedResolver, redirects, caps
  http/request.rs  167   the outbound call
  http/tests.rs    148   policy regressions
  context.rs       297   ambient user, engine ctx, execution ctx, in-app notifications
  identity.rs      145   naming + session.can
  notification.rs  206   channel routing, SMS log
  sms.rs           288   HTTP-webhook SmsPort
  config.rs         64   tabAppConfig CRUD
  cache.rs          37   forwarding to host::cache
  pubsub.rs         38   forwarding to the process broadcaster
  schema.rs         42   schema.get-doctype / list-doctypes
  pki.rs            56   forwarding to the internal CA
  process.rs        52   forwarding to the process supervisor
  tests/            9+106+120+131+142+288+984  helpers, cache, context, docstore, policy, streams, transitions
```

Layout rule: **compliant**. `host_impl/` and `host_impl/http/` and
`host_impl/tests/` each have a `mod.rs` and only leaf files beside it; there is
no `host_impl.rs`, no `http.rs` and no `tests.rs`. No finding.

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P1 | duplication | `ferris-wasm/src/host_impl/http/policy.rs:116` vs `ferris-server/src/plugin_net/egress.rs:106` | the egress allow-list, wildcard matcher and private-range classifier exist twice, already drifted | one published helper (Core or `ferris-wasm`) used by both |
| F2 | P1 | duplication | `ferris-wasm/src/host_impl/real.rs:88` vs `ferris-server/src/background.rs:65` | the plugin host picks its own job backend and queue config | inject the process queue from the composition root |
| F3 | P1 | duplication | `ferris-wasm/src/host_impl/scheduler.rs:36` vs `ferris-server/src/background.rs:351` | a second cron engine, started outside the role and `enable_scheduler` gates | inject the server's `Arc<Scheduler>`; host only mutates schedules |
| F4 | P1 | error-handling | `ferris-wasm/src/host_impl/scheduler.rs:48` | re-locks the same non-reentrant mutex inside `map_or_else` (self-deadlock on first schedule build) | clone the guard value into a local before the closure |
| F5 | P1 | duplication | `ferris-wasm/src/host_impl/context.rs:184` vs `FerrisCore/ferris-api/src/panel/notifications.rs:56` | the `Notification` producer and the service principal are re-implemented while a public owner exists; metadata is dropped | call `ferris_api::panel::push_notification` |
| F6 | P1 | duplication | `ferris-wasm/src/host_impl/query.rs:390` vs `FerrisCore/ferris-document/src/filters.rs:294` | `cell_value`/`cmp_str`/`compare_docs` copy Core's filter helpers and disagree on timestamps and empty cells | move the Rust predicates/sort into `ferris-document` |
| F7 | P1 | contract-drift | `ferris-wasm/src/host_impl/query.rs:152` vs `FerrisCore/ferris-document/src/filters.rs:60` | `ne`/`between` are answered here and silently become `equals` on the `list-json` path | one grammar owned by `FilterOp` |
| F8 | P2 | contract-drift | `ferris-wasm/src/host_impl/http/policy.rs:176`, `:184` | the named caps are `usize::MAX`/`u64::MAX`; the response body is buffered unbounded | real caps or delete the constants and the prose |
| F9 | P2 | docs-drift | `ferris-wasm/src/host_impl/query.rs:19` vs `ferris-wasm/wit/ferris.wit:439` | the WIT promises a bounded scan cap that no longer exists | say "unbounded" in the WIT or restore a number |
| F10 | P2 | duplication | `ferris-wasm/src/host_impl/real.rs:63` vs `ferris-cli/src/commands/plugin_boot.rs:674` | `tabAppConfig` DDL and table name defined twice | export the const/`ensure_table` from `ferris-wasm` |
| F11 | P2 | duplication | `ferris-wasm/src/host_impl/state.rs:47` vs `FerrisCore/ferris-db/src/pool.rs:104` | a hand-built `:memory:` config with 5 connections, in an impl with no callers | `ferris_db::memory_db()` |
| F12 | P2 | coupling | `ferris-wasm/src/host_impl/schema.rs:11` vs `ferris-wasm/src/host_impl/docstore.rs:581` | two answers to "what fields does this DocType have" (compiled vs effective) | `effective_meta` in both |
| F13 | P2 | dead-code | `ferris-wasm/src/host_impl/notification.rs:44` | `email`/`webhook` channels always fail: the sender seam has no install site; `push` is silently in-app | wire the sender at boot, or reject the channels |
| F14 | P3 | naming | `ferris-wasm/src/host_impl/api_impl.rs:4` | doc comment lists `docstore.rs` twice | fix the list |
| F15 | P3 | dead-code | `ferris-wasm/src/host_impl/real.rs:190` | `set_execution_context` is `pub` with one test caller | drop or use it at boot |
| F16 | P3 | duplication | `ferris-wasm/src/host_impl/scheduler.rs:303` vs `ferris-wasm/src/service_identity.rs:74` | `app:<name>` formatted in three places | `service_user_id(app)` |
| F17 | P3 | test-gap | `ferris-wasm/src/host_impl/notification.rs:24` | `notification_send` (channel parsing/`all`/sms) has no test | table-driven channel test |

### P0/P1 evidence

- **F1 [P1] The outbound allow-list rule exists in two crates and has already drifted** — `ferris-wasm/src/host_impl/http/policy.rs:116`
  Quote: `pub(super) fn host_in(allowed: &[String], host: &str) -> bool {`
  Owner: `ferris-server/src/plugin_net/egress.rs:106`
  Quote: `pub fn host_in(allowed: &[String], host: &str) -> bool {`
  Drift: `ferris-wasm/src/host_impl/http/policy.rs:151`
  Quote: `|| (a == 192 && b == 0 && v4.octets()[2] == 2)`
  The HTTP copy refuses TEST-NET (`192.0.2.0/24`, `198.51.100.0/24`,
  `203.0.113.0/24`, `policy.rs:150-153`); the streams copy
  (`egress.rs:120-128`) does not, so an app may open a TCP/TLS stream to an
  address the same app may not `http::request`. The environment parser is also
  a verbatim copy (`policy.rs:199` and `egress.rs:33`), and `egress.rs:3-7`
  claims the two share one vocabulary. Neither copy is reachable from the other
  crate (`pub(super)` vs a `ferris-server` module), so the drift is structural,
  not accidental.
  Why: two owners for "which destinations an app may reach" is exactly the
  hole the sandbox exists to close, and the two protocols disagree today.
  Fix: publish one `egress` helper (candidate: `ferris_core`, since both
  crates already depend on it) with `host_in`, `ip_is_private`,
  `parse_allowed_hosts`; delete both copies and keep only the protocol-specific
  parts (`GuardedResolver`, `EgressPolicy::resolve`).

- **F2 [P1] The "Redis else DB" job backend is chosen twice, from different configuration** — `ferris-wasm/src/host_impl/real.rs:88`
  Quote: `let queue = std::env::var("REDIS_URL")`
  Server owner: `ferris-server/src/background.rs:65`
  Quote: `match redis_client(settings) {`
  Drift: `ferris-wasm/src/host_impl/real.rs:84`
  Quote: `let config = ferris_jobs::QueueConfig::default();`
  versus `ferris-server/src/background.rs:90`
  Quote: `QueueConfig {`
  The server builds the queue from `settings.config.redis.url` and
  `[jobs]` (`default_queue`, `retry_backoff_base_secs`, `dead_letter_queue`);
  the plugin host reads the process env and takes `QueueConfig::default()`.
  A deployment that configures Redis or a non-default queue in `ferris.toml`
  therefore gets two different queues in one process: `jobs.enqueue` from a
  guest lands on `default` with default backoff while the app worker claims a
  different queue name — the job is accepted and never runs. `real.rs:15-16`
  states the intent ("exactly as before") which is itself the problem: the
  server moved on.
  Why: two owners of "the process's job queue", one of them invisible to
  configuration, and the host silently fabricates a working queue.
  Fix: `HostServices::with_queue(Arc<JobQueue>)` supplied by the composition
  root (`ferris-server`/`ferris-cli` already own `build_default_queue`);
  `HostServices::new` keeps only the `plugin_config` DDL. Where no queue is
  injected, `jobs.*` answers `unsupported` as it already does when `None`.

- **F3 [P1] A second cron engine is built and started outside the scheduler role and `enable_scheduler`** — `ferris-wasm/src/host_impl/scheduler.rs:36`
  Quote: `let built = ferris_scheduler::Scheduler::new(queue.clone(), self.pool.clone())`
  Started here: `ferris-wasm/src/host_impl/scheduler.rs:62`
  Quote: `if fresh && let Err(e) = scheduler.start().await {`
  Owner: `ferris-server/src/background.rs:351`
  Quote: `let scheduler = Scheduler::with_config_and_retention(`
  Gate the host bypasses: `ferris-server/src/server/run.rs:653`
  Quote: `let scheduler_role = settings.roles.has(ServerRole::Scheduler);`
  The server starts **one** scheduler, from `[scheduler]`/`[retention]`, only
  when the role is enabled *and* `System Settings.enable_scheduler` is on
  (`run.rs:653-662`). The host starts one per `PluginStore` whenever a job
  queue exists, with `Scheduler::new` (defaults: UTC, default tick), and starts
  it lazily from `jobs.schedule`. Consequences: an operator who disabled cron
  still gets a ticking engine as soon as an app schedules; the host engine
  loads the installation-wide `schedules` table with the wrong timezone/tick if
  it wins the `scheduler` lease; N stores mean N tick loops contending for the
  one lease. The comment at `real.rs:41-43` only solves the per-store case.
  Why: two owners of "who runs cron", and the sandbox path re-enables a role
  the operator and the feature matrix deliberately removed.
  Fix: `HostServices` receives `Option<Arc<ferris_scheduler::Scheduler>>` from
  the composition root (the server's started instance, `None` in a build/role
  without `scheduler`); `host_impl/scheduler.rs` keeps only
  `add_schedule`/`remove_schedule`/`list_schedules` and reports
  `unsupported` when the handle is `None`. Delete `scheduler()` entirely.

- **F4 [P1] `scheduler()` re-locks its own mutex inside the default closure** — `ferris-wasm/src/host_impl/scheduler.rs:48`
  Quote: `let (scheduler, fresh) = self.scheduler.lock().clone().map_or_else(`
  Re-lock: `ferris-wasm/src/host_impl/scheduler.rs:51`
  Quote: `let mut guard = self.scheduler.lock();`
  The guard produced by `self.scheduler.lock()` is a temporary of the enclosing
  `let` statement, so it is still alive while `map_or_else`'s default closure
  runs; that closure then calls `self.scheduler.lock()` again on the same
  non-reentrant `parking_lot::Mutex`. On the `None` arm — the first
  `jobs.schedule`/`list`/`cancel` after boot, i.e. the normal path — the thread
  blocks forever holding the guard. No test reaches it
  (`schedule_without_a_backend_is_an_error` returns at `scheduler.rs:33`
  because `job_queue` is `None`; the other schedule tests fail before the call).
  Why: the happy path of the `scheduler` import wedges a tokio worker, and the
  test suite cannot see it.
  Fix: `let current = self.scheduler.lock().clone();` then `match current`,
  building outside any guard (the pattern the file's own comment at
  `scheduler.rs:25-29` describes but does not implement), plus a test that
  schedules against a live queue.

- **F5 [P1] The `Notification` producer and the framework service principal are re-implemented; the public owner is unused** — `ferris-wasm/src/host_impl/context.rs:184`
  Quote: `pub(super) fn notification_service_user() -> User {`
  Public owner: `FerrisCore/ferris-api/src/panel/notifications.rs:56`
  Quote: `pub async fn push_notification(`
  Principal owner: `FerrisCore/ferris-api/src/service.rs:34`
  Quote: `pub(crate) fn service_user(id: &str, label: &str) -> User {`
  `ferris_api::panel::push_notification` is re-exported from
  `ferris-api/src/panel/mod.rs:28-31` and `ferris-wasm` already depends on
  `ferris-api` (`docstore.rs:113`). The host instead re-creates the document,
  the payload and the principal. Drift is already present:
  `ferris-wasm/src/host_impl/context.rs:214`
  Quote: `let mut ctx = EngineContext::new("Notification", "");`
  Core passes `effective_meta` (`panel/notifications.rs:74`) so the DocType's
  custom fields and validation apply; the host passes no metadata, so a
  customized `Notification` is written unvalidated. The fan-out payload is
  hand-built (`context.rs:223-230`) instead of `to_notif(&created)`
  (`panel/context.rs:84-95`), so the wire shape is a second copy of
  `ferris_schema::contract::Notification`. `service.rs:20-24` says "This is the
  one place that principal is minted"; `context.rs:184` is a second one, and
  `ferris-api`'s is `pub(crate)` so it cannot be reused.
  Why: the row the Desk feed reads is produced by two owners that already
  disagree about metadata; a `Notification` field added in one place is
  invisible in the other.
  Fix: delete `notification_service_user` and `notify_in_app_async`; call
  `ferris_api::panel::push_notification(&self.pool, to, title, message, "/")`
  (the core publisher hook is already installed for `ferris-wasm`, see
  `ferris-api/src/notifications.rs:56-67`). If the host must stay
  `ferris-api`-free, expose one `Notifier` trait in `ferris_core` and implement
  it in `ferris-api`, as the module contract already requires for document
  notifications.

- **F6 [P1] The Rust filter/sort helpers are copied from `ferris-document` and already disagree** — `ferris-wasm/src/host_impl/query.rs:390`
  Quote: `fn cmp_str(a: &str, b: &str) -> Ordering {`
  Core copy: `FerrisCore/ferris-document/src/filters.rs:294`
  Quote: `fn cmp(a: &str, b: &str) -> Ordering {`
  (`cell_value` at `query.rs:375` is `cell_str` at `filters.rs:278`, byte for
  byte in behaviour.)
  Drift 1 — ordering: `query.rs:404` `compare_docs` sorts with `cmp_str` only,
  while Core's `order_documents` (`filters.rs:224`) sets
  `filters.rs:237` `let empty_last = true;`. A `data.list` with
  `order-by: [a asc, b asc]` goes through the host sort (`query.rs:312`
  `query.order_by.len() > 1`) and puts empty cells first; the same query with
  one key goes through the engine and puts them last. The result order of the
  same doctype depends on how many sort keys the guest sent.
  Drift 2 — filters: Core's `single_matches` compares timestamps at the
  needle's precision (`filters.rs:121` `if let Some(ord) = timestamp_cmp(&cell, &needle) {`)
  while `query.rs:417 row_matches` compares display strings, so
  `between "2026-01-01,2026-01-31"` on a `Datetime` excludes the whole last day
  for a guest and includes it for the Desk.
  Why: two implementations of "how a filter compares a cell", with the same
  doctype answering differently depending on the caller.
  Fix: move `ne`/`between` and the composite sort into `ferris-document`
  (`FilterOp` + `order_documents_multi`), make `cell_str`/`cmp` `pub`, and let
  `query.rs` call them; delete the three copies here.

- **F7 [P1] `ne`/`between` are a host-only grammar, and the "complete" `list-json` path silently rewrites them as equality** — `ferris-wasm/src/host_impl/query.rs:152`
  Quote: `"ne" | "between" => {`
  Core behaviour: `FerrisCore/ferris-document/src/filters.rs:60`
  Quote: `.unwrap_or(FilterOp::Equals);`
  The typed path accepts `ne`/`between` and implements them here
  (`query.rs:417-435`); the structural path (`docstore_list_json` →
  `ferris_api::DocStore::list_requested` → `parse_list_filters`) has no such
  operator, and an unknown op is **not** rejected: it falls back to
  `Equals`. So `{"filters":"[[\"status\",\"ne\",\"open\"]]"}` returns exactly
  the rows the guest asked to exclude, with `total` agreeing, and no error.
  The WIT advertises `list-json` as the escape hatch for that very pair, and
  `query.rs:152-157` refuses the combination on the typed path "pointing at
  `data.list-json`".
  Why: one predicate vocabulary with two owners; the guest is told the escape
  hatch works and gets a silently inverted filter.
  Fix: add `Ne`/`Between` to `ferris_schema::contract::list::FilterOp` (the
  enum comment says it is the contract), implement them once in
  `ferris_document`, and make `parse_list_filters` **reject** an unknown token
  instead of defaulting to `Equals`.

## 5. Duplication and overlapping ownership

Concrete pairs (owner → copy):

| Concept | Owner | Copy | Drift |
|---|---|---|---|
| outbound allow-list + private ranges | `ferris-server/src/plugin_net/egress.rs:106-139` | `ferris-wasm/src/host_impl/http/policy.rs:116-166` | TEST-NET ranges + `localhost` literal only in the HTTP copy |
| `FERRIS_HTTP_ALLOWED_HOSTS` parsing | `egress.rs:33-42` | `policy.rs:199-208` | identical, already duplicated |
| job queue selection + `init()` | `ferris-server/src/background.rs:64-99` | `ferris-wasm/src/host_impl/real.rs:83-104` | env vs settings; `[jobs]` ignored in the host |
| cron engine | `ferris-server/src/background.rs:338-384` | `ferris-wasm/src/host_impl/scheduler.rs:24-76` | defaults vs `[scheduler]`; role/`enable_scheduler` gate missing |
| `Notification` document | `ferris-api/src/panel/notifications.rs:56-82` | `context.rs:200-233` | no `effective_meta`; hand-built payload |
| service principal (`System Manager`) | `ferris-api/src/service.rs:34` | `context.rs:184-188` | copied literal id/role |
| filter cell compare | `ferris-document/src/filters.rs:278-315` | `query.rs:375-401` | timestamp precision lost |
| sort | `filters.rs:224-262` (`empty_last`) | `query.rs:404-413` | empty cells sort first |
| structural filter grammar | `filters.rs:40-70` (`FilterOp`) | `query.rs:110-170`, `417-435` | `ne`/`between` only here |
| `tabAppConfig` DDL + name | `ferris-wasm/src/host_impl/config.rs:64`, `real.rs:59-72` | `ferris-cli/src/commands/plugin_boot.rs:32`, `671-681` | identical today, no shared const |
| `:memory:` pool config | `ferris-db/src/pool.rs:104-112` (1 conn) | `state.rs:35-56` (5 conns) | drifted, and Core's doc names this exact failure |
| `app:<name>` id | `ferris-wasm/src/service_identity.rs:71-75` | `scheduler.rs:303`, `ferris-scheduler/src/scheduler/core/mod.rs:86` | three literals |

What is **already correct and must not be disturbed**:

- `docstore_list`/`list_json`/`count` delegate advanced queries to
  `ferris_api::DocStore::list_requested` (`docstore.rs:103-119`) — one list
  runner, one permission policy. Do not "fix" F6/F7 by replacing it.
- `session_can` on a named row delegates to `engine.get_for`
  (`identity.rs:70`) exactly to avoid a second authorization path.
- `streams`, `udp`, `raw`, `dns`, `process`, `pki`, `pubsub` are pure
  forwards to process-wide seams and answer `unsupported`/`unimplemented`
  instead of fabricating a socket or a certificate.
- `write-disposition.silent` → `ctx.suppress_events` is mapped once per write
  path and covered by tests (`tests/docstore.rs:791-850`,
  `tests/transitions.rs:140-211`).
- The stream registry's recreation rules (`streams.rs:232-268`) are host-only
  by design (H4) and are tested (`tests/streams.rs:167-249`).

## 6. Proposed target structure

```
host_impl/
  mod.rs                re-exports only
  real.rs               RealHostApi + HostServices { engine, pool, queue: Option<Arc<JobQueue>>,
                        scheduler: Option<Arc<Scheduler>>, http: Egress }   // injected, never built
  state.rs              RealHostState; Default -> ferris_db::memory_db()
  api_impl.rs           unchanged (mechanical)
  docstore.rs           unchanged
  query.rs              map typed query -> ListRequest / EngineListQuery; no cell/cmp code
  aggregate.rs          unchanged
  scheduler.rs          schedule/enqueue/status/cancel/list over the injected Scheduler
  streams.rs            unchanged
  egress/               thin: policy_check, client_for, GuardedResolver (uses ferris_core::egress)
  http/{mod,request,tests}.rs
  context.rs            ctx/doc_context/execution_context/log only
  notification.rs       channel routing, calls ferris_api::panel::push_notification
  identity.rs config.rs cache.rs pubsub.rs schema.rs pki.rs process.rs sms.rs
```

Moves and visibility:

1. New `ferris-core` (or `ferris-wasm::egress`) module with `host_in`,
   `ip_is_private`, `parse_allowed_hosts`; `ferris-server/src/plugin_net/egress.rs`
   and `host_impl/http/policy.rs` both consume it (F1).
2. `HostServices::new(pool)` → `HostServices::new(pool, HostBackends { queue,
   scheduler })`; the composition root (`ferris-server`, `ferris-cli`,
   `ferris-appd`) passes what it already built (F2, F3). `HostServices` stops
   reading `REDIS_URL` and stops calling `Scheduler::start()`.
3. Delete `context::notification_service_user` and `notify_in_app_async`;
   `notification.rs` calls `ferris_api::panel::push_notification` (F5).
4. `ferris-document` owns `ne`/`between` + composite sort; delete
   `query::{cell_value, cmp_str, compare_docs, row_matches}`, keep
   `to_list_request`/`structural_filter_rows` (F6, F7).
5. `ferris-wasm::host::config::{CONFIG_TABLE, ensure_config_table}` exported;
   `ferris-cli` imports it (F10).
6. `HttpPolicy` becomes crate-private (it is unnameable today) and the caps
   become real numbers or disappear (F8, F15).
7. Nothing else changes: the forwarding files and the `HostApi` impl stay as
   they are.

## 7. Risks and open questions

- **Who owns the queue is a composition-root decision.** F2/F3 cannot be fixed
  inside `ferris-wasm`: `PluginStore::new` is called from `ferris-server`,
  `ferris-cli` and `ferris-appd`, and all three would have to pass the queue
  (and the scheduler) they already build. That is a `ferris-server` +
  `ferris-cli` change, plus a decision for `ferris appd`, which runs
  process-per-app with no server role at all — does an app process get the
  server's scheduler handle over RPC, or no scheduler?
- **The scan "cap" may be intentional.** `query.rs:16-19` and
  `tests/streams.rs:148` read as a deliberate "unbounded, the cgroup is the
  limit" decision (R-FW-2). If so, F8/F9 are documentation fixes, not
  behaviour fixes — but the WIT and the module docs still promise a cap, and
  the report cannot decide which document is authoritative.
- **`ne`/`between` in `FilterOp` is a contract change.** Adding the two
  variants touches `ferris-schema` (enum), `ferris-document` (evaluator +
  planner), the WIT `op` enum, and the Desk's filter builder. It is the right
  fix for F7, but it is a release-versioned change.
- **mTLS/certificate policy** (`context.rs:53-101`) is host-only by design and
  was not compared against `ferris-server`'s transport; a certificate identity
  could differ between the TLS listener and the `cert:<fingerprint>` principal.
  Not verified in this audit.
- **`HostServices` lifetime vs `enable_scheduler`** cannot be observed from
  here: the host has no access to `System Settings`, so even an injected
  scheduler would not know the operator switched cron off at runtime. That
  belongs to the server's scheduler handle.
- Two claims in this report (F4's deadlock, F13's "no install site") are
  static-only: no test was run in this phase. F13's negative is a repo-wide
  `grep -rn "set_notification_sender" --include='*.rs' FerrisFramework
  FerrisCore` returning only the definition (`ferris-wasm/src/host/globals.rs:114`)
  and the two re-exports (`lib.rs:68`, `host/mod.rs:33`).

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/aggregate.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/api_impl.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/cache.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/context.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/docstore.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/identity.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/notification.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/pki.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/process.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/pubsub.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/query.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/real.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/scheduler.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/schema.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/sms.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/state.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/streams.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/http/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/http/policy.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/http/request.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/http/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/tests/cache.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/tests/context.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/tests/docstore.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/tests/helpers.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/tests/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/tests/policy.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/tests/streams.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host_impl/tests/transitions.rs
