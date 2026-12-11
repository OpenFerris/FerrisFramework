# ferris-wasm/tests — architecture audit

## 1. Scope

The front is the **verification surface** of `ferris-wasm`: 18 integration-test
binaries, 9 guest crates (`tests/fixtures/probe-*`) and one support module.
29 files, 8,703 lines (test binaries 6,813 / fixtures 1,787 / support 103).

| Part | Files | Lines |
|---|---:|---:|
| Test binaries (`tests/*.rs`) | 18 | 6,813 |
| Fixtures (`tests/fixtures/**`) | 10 | 1,787 |
| Support (`tests/support/mod.rs`) | 1 | 103 |

The suite is wired the way `AGENTS.md` §0/§6 assumes: every test is a separate
Cargo test target; the probes are **not** workspace members
(`ferris-wasm/tests/fixtures/probe-ok/Cargo.toml:20` declares `[workspace]`), so
a normal `cargo test` does not build them and CI builds them explicitly
(`.github/workflows/ci.yml:271-281`). `tests/support/mod.rs` resolves
`$CARGO_TARGET_DIR/<triple>/<profile>/<stem>.wasm` first and the per-fixture
`target/` second; `FERRIS_TEST_REQUIRE_FIXTURES=1` (`ci.yml:221`) turns the
"loud skip on a fresh clone" into a panic (`ferris-wasm/tests/support/mod.rs:69`).

What the slice proves, by type:

| Contract area | Proven by |
|---|---|
| WIT imports/exports/shapes | `wit_parses.rs` (shape only) |
| Version guard | `wit_version.rs` |
| Typed `handle-request` boundary | `typed_request.rs` |
| `handle-job` + job identity | `handle_job.rs` |
| `doctype-event` identity scope | `identity_scope.rs` |
| Trap recovery | `trap_recovery.rs`, `pool.rs` |
| Selective WASI sandbox (p2/p3) | `selective_wasi.rs`, `p3_wasi.rs` |
| World mount / confinement | `selective_wasi.rs` |
| Outbound TLS | `http_tls.rs` |
| Certificate → docstore | `certificate_service.rs` |
| Budgets / typed timeout | `budgets.rs` |
| Metrics, outbox, pool | `metrics.rs`, `pool.rs` |
| Virtual DocType / DocField | `virtual_doctype.rs`, `virtual_field.rs` |
| Describe cache | `describe_cache.rs`, `pool.rs` |
| Unbounded runtime | `unbounded.rs` |
| Benchmark harness | `bench_runtime.rs` (`#[ignore]`) |

Most of it is genuine end-to-end proof: a real component, the real
`PluginStore`, and an assertion on what crossed the boundary. The exceptions
are listed in §4.

## 2. Published API surface

This slice publishes nothing to the workspace. `tests/support/mod.rs` is a
test-local module (no crate exports it) and the fixtures are standalone guest
crates. What it does is pin the **crate's** published surface, so the useful map
is "which public item is asserted where":

| `ferris_wasm` item | Asserted at |
|---|---|
| `PluginStore::swap_load_with_name` / `swap_load_and_wire` / `swap_load_bytes` | `typed_request.rs:74`, `virtual_doctype.rs:99`, `bench_runtime.rs:340` |
| `PluginStore::handle_request` / `_owned` | `typed_request.rs:102`, `:273` |
| `handle_request_as` / `_as_owned` | `identity_scope.rs:140`, `pool.rs:421` |
| `PluginStore::handle_job` / `_bounded` / `_as` | `handle_job.rs:85`, `budgets.rs:136`, `handle_job.rs:148` |
| `on_doctype_event`, `ui_asset` | `identity_scope.rs:106`, `:68` |
| `describe` / `describe_of` / `describe_json_for` / `methods_for` | `selective_wasi.rs:121`, `describe_cache.rs:98-113` |
| `lifecycle_hook_for` + `LifecycleHook` | `budgets.rs:222` |
| `register_app_doctypes`, `register_stream`, `network` | `virtual_doctype.rs:103`, `trap_recovery.rs:257`, `:290` |
| `metrics_snapshot`, `event_outbox_snapshot`, `drain_event_outbox` | `metrics.rs:83`, `pool.rs:305-308` |
| `instances_of`, `set_instances_for_app`, `ensure_min_instances_for_app` | `pool.rs:184`, `:177`, `:330` |
| `RuntimeConfig` (budgets, `instances_per_app`, `enable_epoch_interrupts`, `fail_fast`) | `budgets.rs:59-72`, `pool.rs:22-31` |
| `WasmError::{Timeout,Trap}` + `status()` | `budgets.rs:107-116`, `pool.rs:216-222` |
| `plugin::{add_selective_wasi_p3, lower_request, drain_response}` | `p3_wasi.rs:31`, `:61-67` |
| `plugin::add_selective_wasi` (p2) | `selective_wasi.rs:5` (doc only) |
| `HostState`/`NullHost`/`GrantSet::for_declaration`/`Capability` | `p3_wasi.rs:70-72`, `:172` |
| `RealHostApi::http_request` + `OutboundHttpRequest`/`OutboundTls` | `http_tls.rs:146`, `:118-142` |
| `dispatch_on_fresh_thread` | `pool.rs:398` |
| `ferris::framework::types::ClientIdentity` (WIT type) | `certificate_service.rs:53` |

Consumers outside this slice: none — the tests are a leaf. The one inbound
dependency is the reverse direction and is a finding (F6): `http_tls.rs` reads
`ferris-server`'s test fixtures.

## 3. Internal structure map

```
tests/
  bench_runtime.rs   725  #[ignore] JSON-per-line benchmark (load/warm/call/stream/trap/conc/rss)
  budgets.rs         316  per-export epoch budgets, typed Timeout, boot ceilings
  certificate_service.rs 231  cert principal → docstore denial (H7/R-hot-path)
  describe_cache.rs  121  describe() entered once per pool
  handle_job.rs      188  handle-job round trip + job principal identity
  http_tls.rs        240  loopback mutual-TLS through RealHostApi
  identity_scope.rs  160  R2: identity must not leak between exports
  metrics.rs         308  P1.14 snapshot, trap attribution, lock wait, job id in logs
  p3_wasi.rs         403  wasip3 selective linker + shared LinkerBank
  pool.rs            449  P0.4 instance pool, outbox exactly-once, hook re-entry
  selective_wasi.rs  354  wasip2 selective linker, world mount, confinement, env/stdin
  trap_recovery.rs   388  trap → described recovery, live stream/virtual carry-over
  typed_request.rs   418  typed request/response, streams, multi-app addressing
  unbounded.rs       110  no memory/cpu caps + capability still enforced
  virtual_doctype.rs 253  audit A9 virtual DocType through the engine
  virtual_field.rs   351  audit A10 virtual DocField (+ batch route, redaction)
  wit_parses.rs     1701  WIT shape pinning (16 tests, one parser helper block)
  wit_version.rs      97  one version: Cargo.toml ↔ WIT ↔ test/wit mirror
  support/mod.rs     103  probe path resolution (shared target dir, loud skip)
  fixtures/
    guest_support.rs    40  include!-ed stream mechanics (`response`, `text`)
    probe-ok/          418  echo/time/env/stdin/sleep/job/lifecycle/context routes
    probe-trap/        241  /trap, /contract (grants+subscriptions+secret), virtual-call
    probe-virtual/     349  virtual-call / virtual-field / virtual-fields
    probe-fs/          131  std::fs confinement
    probe-events/       97  doctype_event trap/fail/fail-once/slow
    probe-unbounded/   194  128 MiB, 11 s spin, /http-denied
    probe-p3/          122  wasip3 fs+clock+random
    probe-describe/    113  counts describe()
    probe-describe-trap 82  describe() traps
```

There is **no shared harness**: each binary declares `mod support;` (15 of 18;
`http_tls.rs`, `certificate_service.rs` and `bench_runtime.rs`-style path logic
differ), re-declares its own `store()` (13 copies of the same 25-line
`DatabaseConfig`) and its own `get()`/`body()` helpers (8 and 5 copies). A test
module with children is a folder under the repo rule (`docs/audits/.../README.md`
§2); here that applies to `support/` and to `fixtures/*/` (which are crates, not
modules) — `support/mod.rs` has no children and only survives because a
`tests/support.rs` would be compiled as an extra test binary (F19).

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | fragmentation | `ferris-wasm/tests/wit_parses.rs:19` | 1,701-line single file carrying sixteen independent contract tests |
| F2 | P1 | duplication | `ferris-wasm/tests/wit_version.rs:24` | three hand-maintained copies of the one contract version |
| F3 | P2 | duplication | `ferris-wasm/tests/typed_request.rs:31-58` | harness boilerplate copied into 13 binaries |
| F4 | P2 | duplication | `ferris-wasm/tests/fixtures/probe-fs/src/lib.rs:90` | ~350 lines of identical no-op exports across nine guests |
| F5 | P2 | coupling | `ferris-wasm/tests/certificate_service.rs:66` | test sized around a known host connection leak |
| F6 | P2 | coupling | `ferris-wasm/tests/http_tls.rs:25` | reads `ferris-server`'s test fixtures |
| F7 | P2 | duplication | `ferris-wasm/tests/pool.rs:394` | reproduces production hook wiring instead of calling it |
| F8 | P2 | test-gap | `ferris-wasm/tests/unbounded.rs:80` | fixture never built by CI; passes only from cache |
| F9 | P2 | contract-drift | `ferris-wasm/tests/wit_version.rs:75` | version guard skips `FerrisDocs/project.json` |
| F10 | P2 | test-gap | `ferris-wasm/tests/wit_parses.rs:901` | `data.apply`/`call`, `cache`, `jobs`, `pki`, `process` never exercised by a guest |
| F11 | P2 | test-gap | `ferris-wasm/tests/fixtures/probe-ok/src/lib.rs:352` | `handle-datagram`, `handle-stream-event`, `ui-widget` never dispatched by a test |
| F12 | P2 | test-gap | `ferris-wasm/tests/trap_recovery.rs:236` | no refusal test for a declared-but-unapproved capability |
| F13 | P2 | coupling | `ferris-wasm/tests/virtual_doctype.rs:51` | process-global state guarded by private mutexes, not `test_scope` |
| F14 | P3 | naming | `ferris-wasm/tests/budgets.rs:3` | internal plan ids (`P1.12`, `P0.4`, `R2`, `R3`, `A9`) as file headers |
| F15 | P3 | docs-drift | `ferris-wasm/tests/wit_version.rs:55` | failure message still says "0.4.0 wave" with `WIT_VERSION = "0.4.5"` |
| F16 | P3 | docs-drift | `ferris-wasm/tests/typed_request.rs:3` | "WIT 2.0.0" / "WIT 4.0.0" labels for a contract at 0.4.5 |
| F17 | P3 | coupling | `ferris-wasm/tests/metrics.rs:246` | asserts on log wording rather than a field |
| F18 | P3 | test-gap | `ferris-wasm/tests/describe_cache.rs:116-120` | pins `describe_count == 1`, forbidding any future strategy |
| F19 | P3 | naming | `ferris-wasm/tests/support/mod.rs:44` | `candidates`/`fixture_candidates` duplicate path logic; folder with no child |
| F20 | P3 | test-gap | `ferris-wasm/tests/http_tls.rs:234` | near-vacuous "distinct enum" test |
| F21 | P3 | test-gap | `ferris-wasm/tests/selective_wasi.rs:294` | `#[cfg(unix)]` symlink with an unconditional refusal assertion |
| F22 | P3 | test-gap | `ferris-wasm/tests/unbounded.rs:100` | 11 s busy loop + 128 MiB in the default (non-ignored) suite |

### P1

- **F1 [P1] `wit_parses.rs` is a hand-transcribed copy of the WIT in one 1,701-line file** — `ferris-wasm/tests/wit_parses.rs:19`
  Quote: `const PACKAGE: &str = "package ferris:framework@0.4.5;";`
  Why: the file is *not* a data dump in the pejorative sense — it parses
  `wit/ferris.wit` with `wit-parser` and asserts the published import list,
  export list, async lift, error taxonomy, capability enum, route/TLS/stream
  records, document-store ops, network interfaces, platform/config/jobs/pki/
  process functions, descriptors and the version. That is exactly the right
  target (the contract, not the host internals). The defect is shape: sixteen
  independent contract tests share one file, so a change to `data.write` fails
  ~900 lines away from the change, the review diff for a one-field rename is
  unreviewable, and no area can be extended or deleted on its own. §2 of the
  audit contract ("a 600+ line file with several unrelated concerns must be
  split") applies.
  Fix: `tests/wit/mod.rs` + `world.rs`, `error.rs`, `data.rs`, `network.rs`,
  `platform.rs`, `descriptor.rs`, `version.rs`, keeping the parser helpers in
  `tests/wit/support.rs`; derive the expected lists from one table per area.

- **F2 [P1] The single contract version has three hand-maintained copies** — `ferris-wasm/tests/wit_version.rs:24`
  Quote: `const WIT_VERSION: &str = "0.4.5";`
  Why: `AGENTS.md` §6 makes the version *one* number shared by the workspace,
  the WIT and `FerrisDocs/project.json`. Today it is written by hand in
  `Cargo.toml:44`, `wit_version.rs:24` **and** `wit_parses.rs:19` — the third
  copy exists only to fail a test, and it fails at a different time (test run)
  than the guard that owns the invariant. A release that bumps two of the three
  produces two different messages for the same bug.
  Fix: delete the `PACKAGE` literal in `wit_parses.rs`; have it assert
  `format!("package ferris:framework@{};", env!("CARGO_PKG_VERSION"))` or read a
  `const` from one test-support module shared by both files.

### P2

- **F3 [P2] No shared harness; 13 copies of the store bootstrap** —
  `ferris-wasm/tests/typed_request.rs:31-58` owns the same `store()` as
  `budgets.rs:36-57`, `pool.rs:22-51`, `handle_job.rs:28-55`,
  `identity_scope.rs:30-57`, `trap_recovery.rs:48-76`,
  `virtual_doctype.rs:53-80`, `virtual_field.rs:91-118`, `describe_cache.rs:26-53`,
  `selective_wasi.rs:49-79`, `p3_wasi.rs:247-283`, `unbounded.rs:29-51`,
  `metrics.rs:27-38`; `fn get(path: &str) -> Request` is copied 8 times and
  `fn body(` 5 times. Every copy is a place a `DatabaseConfig` field change must
  be repeated. `tests/support/mod.rs` already exists and is the natural owner.
- **F4 [P2] Fixture duplication** — `ferris-wasm/tests/fixtures/probe-fs/src/lib.rs:90`
  through `:127` and `ferris-wasm/tests/fixtures/probe-p3/src/lib.rs:81-118` are
  byte-for-byte the same seven no-op exports (`doctype_event`, `ui_asset`,
  `ui_widget`, `handle_stream`, `handle_stream_event`, `handle_datagram`,
  `handle_job`), repeated in `probe-ok:307-365`, `probe-trap:200-237`,
  `probe-describe:75-110`, `probe-describe-trap:44-79`, `probe-events:68-94`,
  `probe-virtual:311-346`, `probe-unbounded:150-191` (≈350 of the 1,787 fixture
  lines). `guest_support.rs` is already `include!`-ed by all nine guests, so the
  stubs have a home. Answer to the front's question: **yes, the fixtures are
  duplicated**, but only in the boilerplate, not in the scenario logic
  (each probe's `describe`/routes are genuinely distinct).
- **F5 [P2] A boundary test encodes a host defect** —
  `ferris-wasm/tests/certificate_service.rs:66`: `const HOT_PATH_POOL: u32 = 2;`
  The 46-line module doc (`:24-46`) explains that `ferris-wasm/src/setup.rs::block_on`
  strands one pooled connection per plugin load and that the test therefore uses
  two connections. The certificate assertion is valid, but its greenness now
  depends on the leak's arithmetic: fix the leak and the pool size becomes
  arbitrary; increase the load steps and the test fails for a reason unrelated
  to certificates. The finding belongs in the host, referenced from the test by
  a link — not restated as prose in a test header.
- **F6 [P2] Cross-crate test fixture dependency** — `ferris-wasm/tests/http_tls.rs:25`:
  `.join("../ferris-server/tests/fixtures/tls")`. `ferris-wasm` is the lower
  layer (`ferris-server` depends on it); its test now reads a sibling crate's
  test tree, which no `[dev-dependencies]` entry declares
  (`ferris-wasm/Cargo.toml` adds only `tokio-rustls`/`rustls-pemfile`). Moving or
  deleting `ferris-server/tests/fixtures/tls` silently turns this suite into a
  `SKIPPED` line. The PEMs belong under `ferris-wasm/tests/fixtures/tls/`.
- **F7 [P2] A test reproduces production wiring instead of using it** —
  `ferris-wasm/tests/pool.rs:394`:
  `// helper (\`ferris-server::app_hooks\`): the nested guest`
  The re-entrant-hook test rebuilds the hook body, the `dispatch_on_fresh_thread`
  wrapper and the request by hand because the real helper lives in
  `ferris-server`. If production stops wrapping the dispatch on a fresh thread,
  this test keeps passing while the product deadlocks. Either move the seam the
  test needs into `ferris-wasm` or assert against the server's helper.
- **F8 [P2] `probe-unbounded` is not built by CI** —
  `ferris-wasm/tests/unbounded.rs:80` (`let path = fixture();`) resolves through
  `support::resolve`, which **panics** when `FERRIS_TEST_REQUIRE_FIXTURES=1`
  (`ferris-wasm/tests/support/mod.rs:69`, set at `.github/workflows/ci.yml:221`),
  but the fixture list at `ci.yml:274-276` is
  `probe-ok probe-trap probe-describe probe-describe-trap probe-fs
  probe-virtual probe-events` — no `probe-unbounded`. The suite is green today
  only because `Swatinem/rust-cache` (`ci.yml:266-268`) carries a previously
  built `probe_unbounded.wasm`; a cold cache fails the job, and the "no memory/
  cpu caps, capability still denied" contract is pinned by cache luck rather
  than by a build step.
- **F9 [P2] The version guard covers three of the four places AGENTS names** —
  `ferris-wasm/tests/wit_version.rs:47-97` checks `wit/ferris.wit`,
  `CARGO_PKG_VERSION` and the optional `test/wit/ferris.wit` mirror.
  `AGENTS.md` §2/§6 also names `FerrisDocs/project.json` (currently
  `"version": "0.4.5"`) and both workspace `Cargo.toml`s; neither `project.json`
  nor the Core workspace is read. A release that forgets the docs site passes
  every gate.
- **F10 [P2] Large parts of the contract are pinned by shape only** —
  `ferris-wasm/tests/wit_parses.rs:901` asserts `data.write`/`apply` parameters
  and `:1665` asserts `data.call`'s signature, but no guest call in this front
  exercises `data.apply` (batch + `idempotency-key`), `data.call` (the
  `overrides` + `super` chain), `cache.*`, `jobs.*`, `pki.*` or `process.*`
  (`grep -rn "framework::cache\|framework::jobs\|framework::pki\|framework::process\|framework::data::apply" ferris-wasm/tests`
  → no match). The capability gate for those interfaces is asserted only at the
  type level.
- **F11 [P2] Three of the nine exports are never dispatched** — every probe
  stubs `handle_datagram` (`ferris-wasm/tests/fixtures/probe-ok/src/lib.rs:352`),
  `handle_stream_event` (`:344`) and `ui_widget` (`:330`); `grep -rn "ui_widget\|handle_datagram\|handle_stream_event" ferris-wasm/tests/*.rs`
  matches only `wit_parses.rs:1446-1458` (shape). `handle-stream` itself is
  driven only by the `#[ignore]`d bench (`bench_runtime.rs:541`). A host that
  stopped calling three of the nine published exports would keep the suite green.
- **F12 [P2] No refusal test for an unapproved specific capability** — the only
  `grants.toml` a test writes is the **approval** at
  `ferris-wasm/tests/trap_recovery.rs:236` (`"capabilities = [\"streams\"]\n"`).
  The inverse — app declares `streams`, operator approves nothing, app is not
  published — is the security half of the same rule and has no test in this
  front.
- **F13 [P2] Process-global registries are guarded by private mutexes** —
  `ferris-wasm/tests/virtual_doctype.rs:51` (`static GLOBAL: std::sync::Mutex<()>`),
  `virtual_field.rs:89` (a second private `tokio::sync::Mutex`), while
  `handle_job.rs:128` and `pool.rs:385` replace the process-global
  `HookRegistry` with no lock at all. `AGENTS.md` §4 requires the shared
  `test_scope::lock()`, but that module is `pub(crate)` behind `#[cfg(test)]`
  (`ferris-wasm/src/lib.rs:153`), so integration tests *cannot* use it and each
  binary reinvents exclusion. Today no two tests in a binary race; the next one
  added will.

### P3

- **F14** Internal plan ids as headers/filenames: `budgets.rs:3` (`P1.12`),
  `pool.rs:3` (`P0.4`), `metrics.rs:3` (`P1.14`), `describe_cache.rs:3` (`R3`),
  `identity_scope.rs:3` (`R2`), `virtual_doctype.rs:3` (`audit A9`),
  `virtual_field.rs:3` (`audit A10`). Meaningless outside the plan; the module
  doc already says what is tested two lines below.
- **F15** Stale failure message: `wit_version.rs:55`
  (`"the contract must declare the 0.4.0 wave: bump \`WIT_VERSION\` together \`)
  while `WIT_VERSION` is `"0.4.5"`.
- **F16** Stale contract labels: `typed_request.rs:3` ("WIT 2.0.0"),
  `handle_job.rs:3` ("WIT 4.0.0"), `p3_wasi.rs:133` ("still the 0.4.0 one").
  Three different names for one contract that is at `0.4.5`.
- **F17** `metrics.rs:246` asserts
  `line.contains("job_id=job-42") && line.contains("job finished")`: a
  reworded log line breaks the observability test even though the metric is
  correct. Assert the structured field, not the rendered text.
- **F18** `describe_cache.rs:116-120` (`"the guest must be described once, not once per read"`)
  forbids any strategy other than "never re-describe"; `pool.rs:267-271` pins
  `describe_entries() == 1`. A legitimate re-describe on a grant change would
  fail a cache test instead of a contract test.
- **F19** `support/mod.rs:44-54` (`candidates`) and `:89-102`
  (`fixture_candidates`) build the same shared-target path twice; the module is
  a folder with no child, which the repo layout rule forbids but Cargo requires
  (a `tests/support.rs` would become a test binary) — the rule is silent here.
- **F20** `http_tls.rs:234-240` proves "the host and wire TLS enums are
  distinct" by formatting one with `{:?}` and matching the other against
  itself; the compile-time type distinction already proves it.
- **F21** `selective_wasi.rs:294-295` creates the symlink under `#[cfg(unix)]`
  but asserts the refusal (`:302-305`) unconditionally, so the test fails on a
  non-unix host instead of skipping.
- **F22** `unbounded.rs:100` runs an 11-second busy loop and allocates 128 MiB
  in the **default** suite (only `bench_runtime.rs` is `#[ignore]`d). It is the
  slowest and most memory-hungry test in the crate and belongs behind a gate
  like the benchmark.

**What is already correct and must not be disturbed.** `wit_parses.rs` asserts
against the parsed WIT, never against `src/`; `trap_recovery.rs:334`
deliberately asserts the observable contract because `recover_after_trap` is
private; every fixture path goes through one resolver with an explicit
loud-skip/panic switch; `budgets.rs` proves the *typed* timeout (`WasmError::Timeout`,
status 504) rather than a trap; `p3_wasi.rs` reads the probe's real import
section (`:87-99`) instead of trusting the source; `selective_wasi.rs` proves
fail-closed (`:180-197`, `:276-309`) rather than only the happy path.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| Store bootstrap (`DatabaseConfig`, `PluginStore::new`) | `tests/support/mod.rs` (path only) | 13 test files (`typed_request.rs:31`, `budgets.rs:36`, …) | F3 — support is the right owner |
| Probe boilerplate exports | `fixtures/guest_support.rs` (`response`/`text` only) | 9 fixture crates (`probe-fs:90`, `probe-p3:81`, …) | F4 — same include can hold the stubs |
| Contract version | `Cargo.toml:44` (authority) | `wit_version.rs:24`, `wit_parses.rs:19` | F2 — two guards, one number |
| WIT byte mirror check | `wit_version.rs:76-96` | `wit_parses.rs:1683-1700` | two tests for one invariant; keep `wit_version.rs` |
| `declared_package` helper | `wit_version.rs:40-45` | `wit_parses.rs:296-301` | duplicated verbatim |
| Path resolution | `support::candidates` (`:44`) | `support::fixture_candidates` (`:89`) | F19 |
| Production hook dispatch | `ferris-server::app_hooks` | `pool.rs:389-411` | F7 |
| TLS PEMs | `ferris-server/tests/fixtures/tls` | `ferris-wasm/tests/http_tls.rs:25` | F6 |
| Global-state test lock | `src::test_scope` (`lib.rs:153`) | `virtual_doctype.rs:51`, `virtual_field.rs:89`, `pool.rs:385`, `handle_job.rs:128` | F13 |

## 6. Proposed target structure

```
tests/
  support/
    mod.rs            # probe paths (one implementation)
    store.rs          # store(instances, config) + Request/body helpers, one copy
  wit/
    mod.rs
    world.rs          # imports/exports/async lift  (from wit_parses 338-557)
    error.rs          # types.error                  (498-520)
    data.rs           # data.*, write-op, document   (894-1031)
    network.rs        # http/streams/datagrams/dns/events (1035-1227)
    platform.rs       # platform/config/cache/jobs/pki/process (1231-1405)
    descriptor.rs     # descriptor/descriptor-ui/network (698-890, 1477-1586)
    version.rs        # package line, from CARGO_PKG_VERSION (1610-1701 → merge)
  fixtures/
    guest_support.rs  # + default_doctype_event/ui_asset/ui_widget/handle_stream/
                      #   handle_stream_event/handle_datagram/handle_job
  typed_request.rs … (unchanged files, `mod support;` only)
```

Visibility changes: none in `src/` from this front, except one proposal for F13 —
expose the process-wide test lock to integration tests (a `#[doc(hidden)]`
`test_support::lock()` behind a `test-support` feature, or re-export the lock
from a `tests/support` module in each binary that needs it, which is what
F13 actually requires since `cfg(test)` never compiles for an integration
target).

New tests this slice should host (F8, F10–F12): a `handle-datagram` /
`handle-stream-event` / `ui-widget` dispatch test (reuse `probe-ok`), a
`data.apply` idempotency test, one `cache`/`jobs`/`pki`/`process` guest ray per
interface, and the unapproved-capability refusal next to
`trap_recovery.rs:235`.

## 7. Risks and open questions

- **CI greenness of `unbounded.rs` (F8)** cannot be decided from the tree: it
  depends on whether the Rust cache in the current workflow run still holds
  `probe_unbounded.wasm`. I did not run CI. If the next `Test` job fails on
  `support::resolve`, F8 is the cause; the fix is one line in `ci.yml:275`.
- **`test/wit/ferris.wit`** is git-ignored and absent in this checkout, so both
  mirror guards (`wit_version.rs:76`, `wit_parses.rs:1683`) skip today. The
  contract in `AGENTS.md` §6 ("must stay byte-identical … `cmp`") is only
  enforced on a machine that has built the `ferris new` scaffold; I could not
  verify that CI ever does.
- **`ferris-wasm/src/lib.rs:15`** still documents `ferris:framework@0.4.0`
  while the WIT and the workspace are `0.4.5` — outside this front, but it is
  the doc string every guest author reads; it is the same drift class as F15/F16.
- **Whether `tests/` should keep 18 separate binaries** is a Cargo decision I
  cannot make here: one binary per file is what gives the parallelism, but it is
  also what forces 13 copies of the harness (F3). A single `tests/integration.rs`
  that declares one module per area would fix F3 and cost build parallelism.
- **`data.apply`/`call` behaviour (F10)** may be covered by unit tests under
  `ferris-wasm/src/host/imports/` or by `ferris-server` integration tests; I did
  not open those front's files beyond a `grep`. The claim above is scoped to
  "no guest-level test in `ferris-wasm/tests`".
- Not verified: no builds, no test runs (per the audit contract), so every
  statement about pass/fail is a statement about source, not about a green run.

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/bench_runtime.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/budgets.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/certificate_service.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/describe_cache.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/handle_job.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/http_tls.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/identity_scope.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/metrics.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/p3_wasi.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/pool.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/selective_wasi.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/trap_recovery.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/typed_request.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/unbounded.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/virtual_doctype.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/virtual_field.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/wit_parses.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/wit_version.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/guest_support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-describe-trap/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-describe/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-events/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-fs/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-ok/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-p3/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-trap/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-unbounded/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/fixtures/probe-virtual/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/tests/support/mod.rs
