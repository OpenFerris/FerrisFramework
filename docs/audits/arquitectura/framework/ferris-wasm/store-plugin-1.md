# ferris-wasm/store-plugin-1 — architecture audit

Front `fw-wasm-store-1`: `ferris-wasm/src/store/{doctypes,hooks,metrics,outbox,requests,virtual_provider}.rs`,
`ferris-wasm/src/store/events/tests.rs` and `ferris-wasm/src/plugin/{call,instance,mod,pool,wasi}.rs`.
12 files, 5,356 lines. Report is read-only work: no build, no test, no `git` was run.

## 1. Scope

The slice is the host half of the WASM app runtime: the per-app **document-store
adapter** (`ferris-wasm/src/store/`) plus the instance/call machinery (`ferris-wasm/src/plugin/`). It does not
render UI, does not serve HTTP and does not own a database schema of its own.

**Is it a second document engine? No — it is a projection over
`ferris_document` plus one host-private table.** Evidence:

- There is no document write in the slice: no `INSERT`/`UPDATE` against a
  `tab<DocType>` exists under `ferris-wasm/src/store/` (only
  `app_event_outbox`, `ferris-wasm/src/store/outbox.rs:269`).
  All document I/O goes through `ferris_document::engine::DocumentEngine`
  (`ferris-wasm/src/host_impl/docstore.rs:438`).
- Schema registration is delegated: `ferris_schema::try_register_app_doctype`
  (`ferris-wasm/src/store/doctypes.rs:209`) validates and records, and
  `DocumentEngine::ensure_table` (`ferris-wasm/src/store/doctypes.rs:215`) owns the DDL.
- Virtual `DocType`s are an **implementation of a Core trait**, not a parallel
  engine: `impl VirtualDoctypeProvider for WasmVirtualProvider`
  (`ferris-wasm/src/store/virtual_provider.rs:112`); the engine still authorizes
  (`ferris-wasm/src/store/virtual_provider.rs:12-14`).
- Hooks are Core's registry with a guest closure:
  `HookRegistry::replace_global` (`ferris-wasm/src/store/hooks.rs:129`).

**Who owns what.**

| Concern | Owner | The slice's role |
|---|---|---|
| Schema / DDL | `ferris-schema` (validate + `Origin::App`) and `ferris-document` (`ensure_table`) | triggers both; keeps a second `(app, doctype)` index (`synced`) |
| Transactions | `ferris-document` (`DocumentEngine::apply`, one tx per batch, `FerrisCore/ferris-document/src/engine/write/apply.rs:126`) | **none** — its outbox rows are autocommit statements |
| Outbox | `ferris-wasm` exclusively (`app_event_outbox`, `ferris-wasm/src/store/outbox.rs:68`) | owns table, drainer, admin surface |
| Events | hook contract `ferris_core::hooks`; delivery `ferris-wasm` | bridges engine hook → guest export, durably |
| Notifications | `ferris_api::notify::Notifier` (realtime) | **not used**; a third, unrelated path |

**Columnar rule: no divergence found.** Nothing in the slice writes a JSON
`data` blob into a DocType row; the store only sees `DoctypeMeta` JSON files
(`ferris-wasm/src/store/doctypes.rs:3-6`) which are metadata, not stored documents. The one
wording that invites confusion is the phrase "one JSON document per file" for
metadata; it does not affect storage.

## 2. Published API surface

| Item | Path | Consumer (file:line) |
|---|---|---|
| `PluginStore::register_app_doctypes` | `ferris-wasm/src/store/doctypes.rs:152` | `ferris-cli/src/commands/plugin_boot.rs:445,535,952,997`; `ferris-wasm/tests/{virtual_doctype,virtual_field,trap_recovery}.rs` |
| `PluginStore::wire_app_doctypes` | `ferris-wasm/src/store/doctypes.rs:240` | internal only (`ferris-wasm/src/store/doctypes.rs:356`) |
| `PluginStore::wire_engine_events` | `ferris-wasm/src/store/doctypes.rs:336` | **no caller** (see F8) |
| `PluginStore::handle_request_for_route_owned` | `ferris-wasm/src/store/requests.rs:109` | `ferris-server/src/router/plugin_app.rs:255`, `.../plugin_routes/mount.rs:257` |
| `PluginStore::handle_job_bounded` | `ferris-wasm/src/store/requests.rs:485` | `ferris-server/src/background.rs:314` |
| `PluginStore::ui_asset` / `ui_widget_as` | `ferris-wasm/src/store/requests.rs:564,600` | `ferris-server/src/router/plugin_http.rs:139,291` |
| `PluginStore::metrics_snapshot` | `ferris-wasm/src/store/metrics.rs:22` | `ferris-server/src/router/console.rs:181` |
| `PluginStore::handle_*` / `*_as` cloning variants | `ferris-wasm/src/store/requests.rs:25,53,90,138,449,583` | tests only (see F7) |
| `EventOutboxSnapshot` / `AppEventOutboxStats` / `EventOutboxRow` | `ferris-wasm/src/store/outbox.rs:78,97,108` | re-exported `ferris-wasm/src/lib.rs:87`; consumed by `crate::metrics::MetricsSnapshot` |
| `Plugin`, `PluginPool`, `InstanceLease` | `ferris-wasm/src/plugin/instance.rs:53`, `ferris-wasm/src/plugin/pool.rs:163,135` | `PluginPool` by `ferris-cli/src/commands/plugin_boot.rs:981,1016`; `Plugin`/`InstanceLease` no external user (F9) |
| `TAB_APP_EVENT_OUTBOX`, `STATUS_*` | `ferris-wasm/src/store/outbox.rs:68-74` | `ferris-wasm/src/store/outbox/{admin,delivery}.rs`, `ferris-wasm/src/store/registry.rs` |

Errors: the slice publishes no error type of its own. It **translates**
`WasmError` into `ferris_core::Error` in three separate places
(`ferris-wasm/src/store/hooks.rs:17`, `ferris-wasm/src/store/virtual_provider.rs:459,522`) and consumes the
canonical `PluginErrorKind::status()` (`ferris-wasm/src/error.rs:33`) only
implicitly at the HTTP edge.

## 3. Internal structure map

```
ferris-wasm/src/
├── store/                                    5,356-line front starts here
│   ├── mod.rs                    35   children + 2 re-exports (rule-conformant)
│   ├── doctypes.rs              359   DocType registration, descriptor registries, hook wiring
│   ├── hooks.rs                 204   HookPoint→event table, one global hook per (doctype, point)
│   ├── metrics.rs                42   counters + outbox → MetricsSnapshot
│   ├── outbox.rs                513   durable after-point queue: DDL, enqueue, claim
│   ├── outbox/admin.rs                stale-claim recovery, dead-letter reprocess, snapshot
│   ├── outbox/delivery.rs             claim→deliver→settle
│   ├── requests.rs              825   HTTP/stream/datagram/job/UI/asset forwarding (+tests)
│   ├── virtual_provider.rs      559   VirtualDoctypeProvider + field/batch providers
│   ├── events.rs                341   before-points, after-point persistence, drainer thread
│   └── events/tests.rs          417   outbox + ownership regressions
└── plugin/
    ├── mod.rs                    60   children + re-exports + dispatch_on_fresh_thread
    ├── call.rs                  499   instance lock, epoch budget, task-local re-entry stack
    ├── instance.rs              515   Plugin: store, budgets, metrics, grants, stream state
    ├── pool.rs                1,198   N instances: admission gate, selection, describe cache, forwarders
    └── wasi.rs                  165   selective preview-2 / preview-3 linking (no sockets)
```

Concern split by fragment is real: `doctypes` = schema seam, `hooks` = engine
adapter, `events` = dispatch policy, `outbox` = durability. `pool.rs` and
`requests.rs` are the two that break that principle (F5, F10).

## 4. Findings

**Verdict: no P0.** The store does not duplicate the document engine — it
implements Core traits and delegates DDL and writes. What it does duplicate is
two *policies* around the engine (DocType ownership, durable retry) and it
diverges once on error taxonomy; those are the P1s below.

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | duplication/correctness | `ferris-wasm/src/store/outbox.rs:291` | outbox row is inserted **after** the document commit and **outside** any transaction: the crash window the module claims to close stays open |
| F2 | P1 | error-handling | `ferris-wasm/src/store/hooks.rs:47` | the same guest error kind maps to different HTTP statuses depending on which door it comes through |
| F3 | P1 | duplication | `ferris-wasm/src/store/doctypes.rs:217` | a second DocType-ownership registry beside the schema registry's `Origin::App` |
| F4 | P1 | duplication | `ferris-wasm/src/store/outbox.rs:36` | a second durable retry/backoff/dead-letter queue beside `ferris-jobs` |
| F5 | P1 | fragmentation | `ferris-wasm/src/plugin/pool.rs:163` | 1,198-line file owning six unrelated responsibilities |
| F6 | P2 | fragmentation | `ferris-wasm/src/store/outbox.rs:52` | `outbox.rs` + `outbox/`, `events.rs` + `events/`: mixed layout (also `host/grants.rs`, `sandbox/shared_memory.rs`) |
| F7 | P2 | contract-drift | `ferris-wasm/src/store/requests.rs:46` | six cloning "Compatibility wrapper" variants with no product caller |
| F8 | P2 | dead-code | `ferris-wasm/src/store/doctypes.rs:336` | `wire_engine_events` is public with zero callers |
| F9 | P2 | layering | `ferris-wasm/src/plugin/instance.rs:53` | `Plugin` is re-exported at the crate root with 15 `pub` methods; no external user |
| F10 | P2 | fragmentation | `ferris-wasm/src/store/requests.rs:1` | 825 lines, four unrelated call families, one shape repeated 10× |
| F11 | P2 | coupling | `ferris-wasm/src/store/doctypes.rs:175` | process-global registration latch used for a per-app phase |
| F12 | P2 | error-handling/test-gap | `ferris-wasm/src/store/hooks.rs:23` | fabricated `doctype: "plugin"` in every mapped document error; mapper untested |
| F13 | P3 | docs-drift | `ferris-wasm/src/store/metrics.rs:25` | `max_memory_bytes` hardcoded to `0` while the callee documents a configured ceiling |
| F14 | P3 | fragmentation | `ferris-wasm/src/plugin/mod.rs:46` | logic in `mod.rs`, which should only declare children and the public surface |
| F15 | P3 | duplication | `ferris-wasm/src/store/outbox.rs:471` | the SELECT column list duplicates the DDL column list |
| F16 | P3 | naming/liveness | `ferris-wasm/src/store/events.rs:323` | retry sleep ignores `delivering` rows and falls back to a magic 1 h |
| F17 | P3 | docs-drift | `ferris-wasm/src/store/hooks.rs:164` | Spanish comment block in an otherwise English file |
| F18 | P3 | error-handling | `ferris-wasm/src/store/doctypes.rs:190` | `std::sync::Mutex` guard held across two `block_on` DB calls |

- **F1 [P1] the durable outbox is not transactional with the write it reports**
  — `ferris-wasm/src/store/outbox.rs:291`
  Quote: `if let Err(error) = self.pool.execute(&stmt).await {`
  Why: the module claims "A row survives a restart, a hot reload and a trap"
  (`ferris-wasm/src/store/outbox.rs:9`), but the row is written by a **separate** statement
  after the engine already committed: `tx.commit().await?;` then
  `run_deferred_hooks(...)` (`FerrisCore/ferris-document/src/engine/write/apply.rs:170,180`).
  A crash between commit and `enqueue_event` loses the event with no trace —
  exactly the loss the outbox exists to prevent. `PluginStore` owns no
  transaction at all, so it cannot fix this locally.
  Fix: move the enqueue into the batch transaction (a Core seam: the engine
  exposes an after-commit outbox writer, or `apply` accepts a journal handle), or
  state the guarantee as at-least-once *modulo process death between commit and
  enqueue* and add a reconciliation pass.

- **F2 [P1] one guest error kind, three different statuses**
  — `ferris-wasm/src/store/hooks.rs:47`
  Quote: `crate::PluginErrorKind::Timeout => ferris_core::Error::Validation(`
  Why: the canonical mapping is `PluginErrorKind::status()`
  (`ferris-wasm/src/error.rs:33-44`: 504 for `Timeout`, 429 for
  `RateLimited`), and `virtual_provider.rs` honours it, but `hooks.rs` folds
  `Timeout` and `RateLimited` into `Validation::Invalid` (422), and
  `Unsupported`/`Unimplemented`/`Internal` into `JobError::Failed` (500).
  Contrast — `ferris-wasm/src/store/virtual_provider.rs:496`
  Quote: `PluginErrorKind::Timeout => Error::Document(DocumentError::VirtualDoctypeProviderTimeout {`
  Result: a guest returning `timeout` from `before-save` answers 422 while the
  same guest returning it from a virtual `DocType` answers 504; a `rate-limited`
  hook answers 422 instead of 429 with the retry-after swallowed.
  Fix: one `PluginErrorKind → ferris_core::Error` function in `ferris-wasm`
  (beside `status()`), used by `hooks.rs` and both bridges; carry
  `RateLimited(seconds)` into a retry-after-aware core variant or explicitly
  document that the hook path degrades it.

- **F3 [P1] the host keeps a second registry of who declared which DocType**
  — `ferris-wasm/src/store/doctypes.rs:217`
  Quote: `synced.insert(key, fingerprint);`
  Why: `ferris_schema` already records the owner
  (`FerrisCore/ferris-schema/src/registry/validate.rs:129`:
  `self.insert_meta(&mut meta, Origin::App(app.trim().to_string()));`), yet
  ownership, routing and hook wiring are answered from the wasm-side map:
  `pub fn owner_of_doctype(&self, doctype: &str) -> Option<String>`
  (`ferris-wasm/src/store/registry.rs:688`) iterates `synced`,
  and `owner_plugin`/`on_doctype_event`/`wire_app_doctypes` all depend on it.
  Two registries of one fact must be kept in step by hand; a DocType registered
  through any other Core path (`schema::declare-doctype`) is invisible here and
  its events reach nobody.
  Fix: keep only the fingerprint (the reload cache) in `synced` and ask the
  schema registry for `Origin::App` when resolving an owner.

- **F4 [P1] a second durable retry queue beside `ferris-jobs`**
  — `ferris-wasm/src/store/outbox.rs:36`
  Quote: `//! A failing delivery is retried with exponential backoff and, after`
  Why: `ferris-jobs` already owns exactly this lifecycle for work items —
  backoff, attempt counting, dead-lettering and stale-claim recovery
  (`ferris-jobs/src/queue/core/mod.rs:383-386` moves an
  exhausted job to the configured dead-letter queue;
  `recover_orphaned_jobs`, `:225`), while `outbox/admin.rs:13-20` reimplements
  the same three operations (`recover_stale_event_deliveries`,
  `list_dead_events`, `retry_dead_events`) over a different table and a
  different status vocabulary. Two owners for "durable retry with dead letters".
  Fix: either declare `app_event_outbox` the single **SQL** queue and make
  `ferris-jobs` a Redis driver over a shared trait, or route the after-points
  through `ferris-jobs` with a `job_type = doctype-event` profile. Until one is
  picked, the semantics will keep drifting.

- **F5 [P1] `pool.rs` is a 1,198-line god file**
  — `ferris-wasm/src/plugin/pool.rs:163`
  Quote: `pub struct PluginPool {`
  Why: one file holds admission control (`CallGate`, `:79`), instance selection
  (`:393-525`), stream pinning (`:499`), the `describe()` cache and method
  projection (`:541-636`), grants (`:644-685`), and ~35 request/stream/job/UI
  forwarders (`:717-1164`) — six responsibilities README §1.3 says must not
  share an owner. Every new export or config knob lands here.
  Fix: split into `pool/{gate,select,describe,grants,forward}.rs` behind a
  `pool/mod.rs` that keeps `PluginPool` as the only public type.

- **F6 [P2] mixed `foo.rs` + `foo/` layout, twice in this front**
  — `ferris-wasm/src/store/outbox.rs:52`
  Quote: `mod admin;`
  Why: `outbox.rs` declares `mod admin; mod delivery;` and also holds the whole
  queue implementation; `events.rs` declares `#[cfg(test)] mod tests;`
  (`ferris-wasm/src/store/events.rs:341`) beside `ferris-wasm/src/store/events/tests.rs`. README §2 forbids the mix.
  The crate has four such pairs (`host/grants.rs`+`host/grants/`,
  `sandbox/shared_memory.rs`+`sandbox/shared_memory/`).
  Fix: `ferris-wasm/src/store/outbox/mod.rs` + `{enqueue,claim,admin,delivery}.rs`;
  `ferris-wasm/src/store/events/mod.rs` + `{dispatch,drainer,tests}.rs`. Same for the two
  outside this front.

- **F7 [P2] "compatibility wrappers" with no product caller**
  — `ferris-wasm/src/store/requests.rs:46`
  Quote: `/// Compatibility wrapper over [`Self::handle_request_as_owned`]: it clones`
  Why: `handle_request` (`:25`), `handle_request_as` (`:53`),
  `handle_request_for_route` (`:90`), `handle_method` (`:138`), `handle_job`
  (`:449`) and `ui_widget` (`:583`) exist only to clone a request; the server
  calls the `_owned`/`_as` forms (`plugin_app.rs:255`,
  `plugin_routes/mount.rs:257`, `background.rs:314`, `plugin_http.rs:291`).
  AGENTS.md §5 (greenfield) rules out compatibility shims and aliases.
  Fix: delete the cloning variants; keep the tests that use them on the
  `_owned` form.

- **F8 [P2] `wire_engine_events` is public and dead**
  — `ferris-wasm/src/store/doctypes.rs:336`
  Quote: `pub async fn wire_engine_events(self: &Arc<Self>) -> Result<()> {`
  Why: `grep -rn --include='*.rs' "wire_engine_events" FerrisFramework FerrisCore`
  returns only this definition and two doc mentions
  (`ferris-wasm/src/store/events.rs:246`, `ferris-wasm/src/store/hooks.rs:114`). The live path is
  `wire_app_doctypes` (`:240`) from `wire_events_of` (`:353`).
  Fix: delete it, or make it the only public entry and have the load path use it.

- **F9 [P2] the crate publishes its per-instance internals**
  — `ferris-wasm/src/plugin/instance.rs:53`
  Quote: `pub struct Plugin {`
  Why: `Plugin` is re-exported at the root
  (`pub use plugin::{…, InstanceLease, …, Plugin, PluginPool, …}`,
  `ferris-wasm/src/lib.rs:80-84`) with `in_flight`, `serial`, `memory_bytes`,
  `grants`, `set_current_user`, `approve_declared_grants*`, `register_stream`,
  `adopt_host_state_from` all `pub`, and `InstanceLease` derefs to it — so any
  consumer can bypass the pool's admission and re-entry rules. No crate outside
  `ferris-wasm` names `Plugin`/`InstanceLease` (only `PluginPool`,
  `plugin_boot.rs:981,1016`).
  Fix: keep `Plugin` `pub(crate)`, publish only `PluginPool` and the value types
  (`NetworkSpec`, `GrantSet`, `MethodSpec`).

- **F10 [P2] `requests.rs` mixes four call families**
  — `ferris-wasm/src/store/requests.rs:1`
  Quote: `//! Request, stream, job and UI-asset entry points into a registered app.`
  Why: 825 lines, ten near-identical `let Some(plugin) = self.get(name) else
  { anyhow::bail!("plugin `{name}` is not loaded") }` blocks
  (`:118,163,217,243,259,298,342,382,566,608`), plus the job principal/owner
  logic (`:390-555`) and the UI surface. Each new export copies the shape again.
  Fix: one private `fn pool(&self, name: &str) -> Result<&Arc<PluginPool>>`, then
  split `requests/{http,stream,job,ui}.rs`.

- **F11 [P2] a process-global latch for a per-app phase**
  — `ferris-wasm/src/store/doctypes.rs:175`
  Quote: `self.mark_registration_complete();`
  Why: `registration_complete` is one `AtomicBool` on the store
  (`ferris-wasm/src/store/registry.rs:201`) and `register_app_doctypes` sets it after **every**
  app. With several apps the drainer's gate opens after the first app's bundle,
  so apps registered later perform their `ensure_table` DDL while the drainer
  queries the outbox — the SQLite `pool exhausted` race the doc describes
  (`ferris-wasm/src/store/events.rs:26-36`, `ferris-wasm/src/store/registry.rs:145-151`) returns for app 2..N.
  Not verified at runtime; see §7.
  Fix: count registrations (or pass the expected app count) and open the gate
  once the boot's registration phase ends.

- **F12 [P2] every mapped document error claims DocType `plugin`**
  — `ferris-wasm/src/store/hooks.rs:23`
  Quote: `doctype: "plugin".to_string(),`
  Why: `NotFound`/`AlreadyExists` from a `before-*` hook surface as
  "Document `plugin`/… not found", which points the operator at a DocType that
  does not exist; the mapper (`plugin_error_to_core`, `:17`) has no unit test in
  `ferris-wasm/src/store/tests.rs` or `ferris-wasm/src/store/events/tests.rs` (`grep -rn "plugin_error_to_core"
  ferris-wasm/src ferris-wasm/tests` → only the definition and its one call
  site at `ferris-wasm/src/store/hooks.rs:182`).
  Fix: carry the real `doctype` (available as the hook closure's argument) and
  add one table-driven test per `PluginErrorKind`.

- **F13 [P3] `max_memory_bytes` is a lie by construction**
  — `ferris-wasm/src/store/metrics.rs:25`
  Quote: `let max_memory_bytes = 0;`
  Why: `PluginPool::metrics_snapshot` documents it as "the configured
  per-instance ceiling" (`ferris-wasm/src/plugin/pool.rs:311-312`) and the
  console prints it next to the gauge. The runtime has no `StoreLimits` at all
  (`ferris-wasm/src/plugin/instance.rs:147-149`), so the honest value is `None`,
  not `0`.
  Fix: make the field `Option<u64>` and stop threading a constant.

- **F14 [P3] logic inside `ferris-wasm/src/plugin/mod.rs`**
  — `ferris-wasm/src/plugin/mod.rs:46`
  Quote: `pub async fn dispatch_on_fresh_thread<T, F>(make: F) -> T`
  Why: README §2 keeps `mod.rs` to children plus the public surface; this is a
  real re-entrancy helper with two product call sites
  (`ferris-server/src/app_hooks.rs:496`). `ferris-wasm/src/store/mod.rs:18-35` shows the rule.
  Fix: move it to `ferris-wasm/src/plugin/call.rs` (where the task-locals live) and re-export.

- **F15 [P3] the SELECT list duplicates the DDL**
  — `ferris-wasm/src/store/outbox.rs:471`
  Quote: `"SELECT id, app, doctype, event, docname, payload, event_user, request_id, \`
  Why: the same 14 names are enumerated in `outbox_columns()` (`:153-174`) and
  again here (plus in `outbox/admin.rs:70`), and `decode_row` (`:176`) is a third
  copy. A new column silently stops being read.
  Fix: build both the DDL and the projection from one column table.

- **F16 [P3] the drainer can sleep an hour on a stuck `delivering` row**
  — `ferris-wasm/src/store/events.rs:323`
  Quote: `.unwrap_or(std::time::Duration::from_secs(3_600));`
  Why: `next_event_retry_delay` considers `pending` only
  (`ferris-wasm/src/store/outbox.rs:385-387`), so with no pending row and no wake the loop
  sleeps up to the 1 h fallback before the next stale-claim sweep
  (`ferris-wasm/src/store/events.rs:309-319`) releases rows a dead process left `delivering`.
  Fix: include `MIN(next_attempt_at)` over `delivering` rows and clamp the
  fallback to the sweep interval.

- **F17 [P3] Spanish comment block in an English file**
  — `ferris-wasm/src/store/hooks.rs:164`
  ```text
  // `data` debe ser la forma canónica (claves ordenadas) que el
  ```
  Why: the rest of the file, and the crate, comment in English (AGENTS.md §8
  keeps Spanish for `FerrisDocs`). Also the reason given is stale: the sorted
  map is `serde_json`'s `preserve_order`-dependent behaviour, not a contract the
  engine guarantees.
  Fix: translate, or state the canonical-form rule once where the wire contract
  lives.

- **F18 [P3] a `std::sync::Mutex` guard held across `block_on` DDL**
  — `ferris-wasm/src/store/doctypes.rs:190`
  Quote: `let mut synced = self`
  Why: the guard is a `std::sync::Mutex` (poison recovery at `:193`) and is held
  across `crate::setup::block_on(NamingSeriesStore::ensure_table(..))` (`:200`)
  and `block_on(engine.ensure_table(..))` (`:215`) — a blocking runtime hop
  under a sync lock, with `#[allow(clippy::significant_drop_tightening)]` (`:181`)
  silencing the lint that would flag it. No deadlock is reachable today (the
  futures do not touch `synced`), which is why this is P3.
  Fix: collect the work under the lock, drop it, then run the DDL, re-checking
  `synced` before recording.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| DocType ownership | `synced` map, `ferris-wasm/src/store/doctypes.rs:217`, read at `ferris-wasm/src/store/registry.rs:688` | `ferris-schema` registry, `Origin::App`, `FerrisCore/ferris-schema/src/registry/validate.rs:129` | F3 |
| Durable retry + dead letters + stale-claim recovery | `app_event_outbox` (`ferris-wasm/src/store/outbox.rs:68`, `ferris-wasm/src/store/outbox/admin.rs:13-20`) | `ferris-jobs` (`ferris-jobs/src/queue/core/mod.rs:383-386`, `:225`) | F4 |
| After-commit persistence | engine transaction, `FerrisCore/ferris-document/src/engine/write/apply.rs:170` | outbox autocommit INSERT, `ferris-wasm/src/store/outbox.rs:291` | F1 |
| Guest error → core error | `ferris-wasm/src/store/hooks.rs:17` | `ferris-wasm/src/store/virtual_provider.rs:459`, `:522` (and canonical `ferris-wasm/src/error.rs:33`) | F2 |
| Event fan-out | `app_event_outbox` → guest `doctype-event` | `ferris_api::notify::Notifier` → realtime (`FerrisCore/ferris-api/src/notify.rs:22`) | by design, but the Desk sees `Notifier` only; a guest event is invisible to realtime unless the app republishes it — worth a contract sentence |
| `(name → app)` lookup | `PluginStore::get` | `PluginStore::loaded`, `owner_of_doctype`, `owner_of_job` (`ferris-wasm/src/store/registry.rs:688,742`) | four resolutions of "the app", two of them fuzzy (lexicographic owner, single-app job fallback) |
| Request-entry forwarding | `PluginPool::handle_request*` (`ferris-wasm/src/plugin/pool.rs:722-847`) | `Plugin::handle_request*` (`ferris-wasm/src/plugin/exports.rs:271,281`) | one forwarding layer per level; fine, but the `Plugin` copy is unreachable without the pool except in tests (F9) |

## 6. Proposed target structure

```
ferris-wasm/src/
├── store/
│   ├── mod.rs                 children + PluginStore re-export only
│   ├── registry.rs            PluginStore, pools, name→pool, fingerprints (no ownership truth)
│   ├── schema/{mod,providers}.rs      register_app_doctypes, hook wiring, virtual bindings
│   ├── events/{mod,hooks,drainer}.rs  hook table, before-points, outbox drain thread
│   ├── outbox/{mod,enqueue,claim,admin,delivery}.rs   DDL, enqueue, claim, settle, operator surface
│   ├── requests/{http,stream,job,ui}.rs   one private `pool(name)` helper
│   ├── virtual_provider.rs
│   └── metrics.rs
└── plugin/
    ├── mod.rs                 children + published surface (no logic)
    ├── call.rs                + dispatch_on_fresh_thread
    ├── instance.rs            `Plugin` becomes pub(crate)
    ├── pool/{mod,gate,select,describe,grants,forward}.rs
    └── wasi.rs
```

Visibility changes: `Plugin`, `InstanceLease`, `TAB_APP_EVENT_OUTBOX` and the
status constants become `pub(crate)`; `wire_engine_events` disappears;
`PluginStore`'s cloning wrappers disappear; `PluginPool` stays the only
published runtime type beside `PluginStore`.

Cross-crate moves (Core first, per AGENTS.md §6): the identity of the app that
owns a DocType belongs to `ferris-schema` (F3); a transactional outbox write
belongs to `ferris-document` (F1); one `PluginErrorKind→Error` mapping belongs
beside `status()` in `ferris-wasm` (F2).

## 7. Risks and open questions

1. **F1 cannot be fixed inside this slice.** It needs a Core seam (a journal
   handle on `DocumentEngine::apply`) or an explicit weakening of the documented
   guarantee. Whether the owner prefers "exactly-once" or "at-least-once modulo
   crash" is a product decision.
2. **F4 is a scope question for the whole framework.** Merging the outbox into
   `ferris-jobs` would put a guest event behind a Redis dependency the
   single-site SQLite install does not have; keeping both queues means a
   documented rule for which one a new subsystem uses.
3. **F11 is unverified at runtime.** The multi-app race is read from the code,
   not observed; the boot order in `ferris-cli/src/commands/plugin_boot.rs`
   (five `register_app_doctypes` sites) and the drainer start in
   `ferris-wasm/src/store/load.rs:121,149,169` decide whether it is reachable. Needs a
   two-app SQLite boot test.
4. **Guest-side state is not recoverable.** `Plugin::adopt_host_state_from`
   (`ferris-wasm/src/plugin/instance.rs:502`) carries host state only; the guest's linear memory
   is lost on a trap. That is documented, but it means a trap mid-`handle-stream`
   loses protocol state the transport still believes in — whether the pool should
   also refuse new frames to a rebuilt instance is a server-side decision.
5. **`PluginPool` is published and used by `ferris-cli`** (`plugin_boot.rs:981`).
   Tightening F9 requires moving that map behind a store method.
6. **No compile or test evidence was produced** (audit rules); every behavioural
   claim above is a read of the cited lines.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/call.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/instance.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/pool.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/wasi.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/doctypes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/hooks.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/metrics.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/outbox.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/requests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/virtual_provider.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/events/tests.rs
