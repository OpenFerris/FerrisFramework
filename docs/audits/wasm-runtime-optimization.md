# WASM runtime optimization — investigation and rollout

Branch: `feature/wasm-runtime-opt` (from `41d279a`, the WIT rewrite).
Contract under test: `ferris:framework@0.4.0`, wasmtime/wasmtime-wasi `49.0.1`,
Rust `1.100.0`.

This page records the findings, the decisions taken, the implementation order and
the measured evidence. It is an engineering audit, not public product
documentation; public changes still belong in `FerrisDocs`.

## Decisions

| Topic | Decision |
|---|---|
| WASIp3 / async | The development contract stays at `ferris:framework@0.4.0`. All 63 Ferris imports and the nine exports are `async func`; request/response bodies are `stream<u8>`; the host is async end-to-end. WASIp3 adds the p3 linker and `wasm32-wasip3` guests. No 0.5.0/0.6.0 bump is created for this dev wave. |
| Threads | Opt-in. The host scans the component before instantiation, selects a threaded engine only when the artifact actually uses shared memory/atomics, caps declared shared memory, and requires the app to declare the `threads` capability. |
| Instance pool | Not now. One instance per app is the correct unit until per-call identity and stream registries are moved out of `RealHostApi`. The high-ROI reuse is the compiled component and its `InstancePre`. |
| AOT | Use wasmtime's serialized-code cache, keyed by the component and engine/compiler state. Explicit `.cwasm` loading needs `Component::deserialize`, which is `unsafe` in wasmtime 49 and is forbidden by the repository contract. |

## P0 findings fixed in this branch

| Finding | Fix | Commit |
|---|---|---|
| A trap recovery published a compiled but undescribed instance: specific grants, subscriptions, secret-key enforcement, network and virtual providers were lost, and `may_publish`/secret reads failed open. | Recovery now describes the candidate before publishing, refuses to publish if that fails, rebinds virtual providers, adopts live stream state and preserves the enforcement sets. | `30c21c2` |
| A `doctype-event` bound an ambient user and never cleared it; `ui_asset`/`describe` then ran as the previous caller. | `HostScope` clears user, certificate-service mode and request context on entry and drop of every guest call, including the `try_lock` path. | `cb7f1ad` |
| The epoch clock started only in `Server::run`, after the CLI had already compiled, instantiated and described every app; boot guest code had a deadline that could never fire. | `SharedRuntime::ensure_epoch_clock()` is idempotent and starts from `PluginStore::new`; the server seam delegates. | `c0dcaef` |

## P1 findings fixed in this branch

| Finding | Fix | Commit |
|---|---|---|
| Every `/api/method` call re-ran the guest's `describe()`, and every describe restaged `schema.declare-doctype` JSON into a vector nothing drained. | Per-`Plugin` `Description` cache with the descriptor, projected methods and drained declarations; boot does one describe per app. | `927858b` |
| Every load built a fresh `Linker`; every reload and trap recovery recompiled unchanged bytes and re-ran import type-checking. | `LinkerBank` per runtime and a per-app `PreparedApp` (SHA-256 + linker shape + `InstancePre`). | `713a7a2` |
| The compile-cache directory was wasmtime's default and a read-only home failed the boot. | `compile_cache_dir` + `FERRIS_WASM_CACHE_DIR`, `<project>/.cache/wasmtime`, probe for writability and degrade to no cache with a warning. | `c0dcaef` |
| The full component bytes were copied into `sources` on every load. | `sources: Arc<[u8]>` and `*_owned` load paths. | `3b9ac90` |
| `wasm_threads(true)` compiled shared memory but could not instantiate it; the test only compiled. | `Config::shared_memory(wasm_threads)` and an instantiation test. | `c0dcaef` |
| Guest calls panicked on a current-thread runtime (`block_in_place`, nested `Handle::block_on`). | `ferris_wasm::run_blocking` runs the call on a helper thread for current-thread runtimes; current-thread test added. | `a1fc27f` |
| The instantiation epoch deadline was armed when the store was created, so a slow preload/compile could let it expire before `instantiate_async` (a real `wasm trap: interrupt` in the CLI integration test). | Arm `INSTANTIATE_EPOCH_BUDGET` immediately before `instantiate_async`, after any compile/preload wait. | `fc55c31` |
| 74 host imports parked a thread through `block_on`; a store with async imports only accepts `*_async` entry points. | All imports are real futures; exports use the generated `*_async` entry points. The public API is still sync in phase 1a. | `547ff5b` |
| A shared-memory component was not scanable before instantiation. | `sandbox::shared_memory::scan_component` walks nested modules/components, counts shared memories and atomics, and fails closed on an unbounded shared memory. | `49aa582` |

## Measured evidence

All numbers are release builds in `rust_env`, `-j 2`, on a shared 12-core host.
They are indicative, not a controlled benchmark lab.

### Compile cache

| Case | Time |
|---|---|
| Cold cache, full load (release `probe_ok`, 256 KiB) | **139 ms** |
| Warm cache, new `Engine` | **10.1 ms** |
| Ratio | **13.8×** |

The earlier debug-fixture baseline measured 521–949 ms cold and 25–39 ms warm
(20–29×); the release guest is much smaller and faster to compile. The ratio is
still the same in-process warm-cache win.

### Prepared component / linker bank

| Case | First load | After | Delta |
|---|---|---|---|
| Reload with identical bytes | 125.5 ms | **6.63 ms** | **18.9×** |
| Trap + recovery | 503.9–848 ms (pre-prepared) | **4.85 ms** | **~100–175×** |
| Cold load with new bytes | 128–137 ms | ~unchanged | cache miss |

The win survives every later change: the prepared component is reused by hot
reload and trap recovery without recompiling or re-typechecking.

### Per-call latency (release host + release guest, stream bodies)

| Operation | Time |
|---|---|
| `handle_request` | 13.25 µs |
| `handle_request`, 64 KiB body (borrowed) | 33.65 µs |
| `handle_request`, 64 KiB body (owned) | 31.63 µs |
| `handle_method` | 12.08 µs |
| `doctype_event` | 3.48 µs |

The stream contract adds a fixed ~10–15 µs per round trip versus the previous
list-body path (empty request was ~7 µs). That is the price of the
`stream<u8>` request/response contract; it is not the async ABI. The 64 KiB
body cost is ~32–34 µs, still well below the old debug-fixture 323 µs.

### Streams and datagrams

| Case | Time |
|---|---|
| Stream 1 KiB | 6.51 µs |
| Stream 64 KiB | 17.56 µs |
| Stream 512 KiB | 82.37 µs |
| Datagram 512 B | 5.15 µs |
| Datagram 65 536 B | refused by the 65 535-byte protocol cap |

### Concurrency and memory

| Case | Per-call | Peak RSS (VmHWM) |
|---|---|---|
| 1 app × 1 thread | 22.1 µs | 55.8 MB at 1 app |
| 1 app × 4 threads | 23.5 µs (lock serializes) | — |
| 4 apps × 4 threads | 13.9 µs | 68.7 MB at 4 apps |
| 8 apps | — | 74.0 MB |

### The opt-level trap

The first post-migration benchmark showed 64 KiB request/stream cases ~15×
slower. A controlled sync-vs-async microbenchmark (`/tmp/opencode/wasm-opt/async-perf`)
showed the cause was the **guest fixture built at `opt-level = 0`**, not the
async ABI: the async lift's staging-buffer alloc/free costs 3–4 ns/byte when
unoptimised. At `opt-level = 1`/`3` the fixed async cost is ~0.3 µs and the
per-byte cost is effectively zero. The fix is operational, not architectural:
the benchmark now requires release guest fixtures, and `ferris new` emits
`[profile.dev] opt-level = 1`. No dual sync/async WIT worlds are needed.

The single-app 4-thread slowdown is the expected cost of one `Store` per app. It
is why the pool is deferred: `RealHostApi` still holds `current_user`,
`request_context`, `certificate_service`, `streams` and `stream_buffers` per
app, and `handle-stream` needs session affinity.

## Async imports and streamed app bodies

- WIT 0.4.0 now marks all 63 Ferris imports `async func`; guests `.await` every
  call. The nine app exports remain `async func`.
- `types.request.body` and the new `types.response.body` are `stream<u8>`.
  Outbound `http.request`/`http.response` bodies stay `list<u8>`; `handle-stream`
  and `handle-datagram` keep their list payloads.
- Guest pattern: `wit_stream::new::<u8>()` yields `(writer, reader)`; keep the
  writer, `wit_bindgen::spawn_local` the write and return the reader immediately.
  The guest crate enables `wit-bindgen` feature `async-spawn`. A guest that
  writes the body and only then returns the reader deadlocks: a stream write is
  a rendezvous with the host consumer.
- Host pattern: `Request`/`Response` are host records with `body: Vec<u8>`; the
  adapter lowers the request into a `StreamReader<u8>` inside the `Accessor` and
  drains the response `StreamReader<u8>` inside the same `run_concurrent` pass,
  before the store lock is released.
- Current boundary limits: the server still buffers the request (enforcing the
  body limit) and the response is drained into a `Vec` before returning to axum.
  This is not zero-copy end-to-end; true response streaming needs the store lock
  for the body lifetime and is a separate design.
- A stream timeout cannot rely on the epoch timer (a guest parked on a stream is
  not interrupted); a timed-out stream call must replace the instance, like a
  trap.

## Threads and WASIp3: current limits

- `StoreLimits` does not call `memory_growing` for shared memories. The initial
  minimum is checked, growth is not. The declared maximum is the only hard
  ceiling. Two engines (base / threaded) plus a scan-time cap are the planned
  enforcement.
- `wasm32-wasip2`/`wasm32-wasip3` are not atomics-capable; `wasm32-wasip1-threads`
  is a core-module target. `wit-component` rejects a shared memory as the
  canonical-ABI memory, so a threaded `ferris-app` in Rust is not shippable
  today. The host-side gate and scanner land first; a real threaded guest is
  blocked on the toolchain and is documented as such.
- `memory.atomic.wait` without a timeout parks the OS thread and epoch
  interrupts cannot fire inside the hostcall. Threads stay operator-opt-in and
  trusted-app-only until a watchdog or process boundary exists.
- `wasmtime-wasi` 49's `p3` is explicitly experimental, unstable and
  incomplete. The migration is feature-scoped in the branch and pinned to
  49.0.1; it is not a general production promise for arbitrary guests.

## Rollout order

1. Security/correctness P0 (`cb7f1ad`, `30c21c2`), describe cache (`927858b`).
2. Runtime policy: clock, cache, sources (`3b9ac90`, `c0dcaef`).
3. Prepared components and linker bank (`713a7a2`).
4. Host imports as futures (`547ff5b`).
5. Async `Plugin`/`PluginStore` and server/CLI call sites (`651511e`, `27caf57`, `742c129`, `dc61e03`).
6. WIT 0.4 with async-lifted exports (`9fd86cd`, `a965350`, merged in `eab8e18`); `&Accessor`/`run_concurrent` adaptation (`86180e5`); async p2 WASI shape (`fa732f6`). Later, all imports became async and app bodies became `stream<u8>` (`f6fc822`, `4dbf16f`, `1b346bc`, `8f64a6a`, `76823d6`, `996b8c3`, merged in `bd77456`).
7. WASIp3 p3 linker and `wasm32-wasip3` target (`97106ac`, `5d4704a`, integrated in `1a1d312`, `b045402`, `427c568`).
8. Threads integration: scanner + two engines + cap + `threads` gate (`db1a226`, `3bbb371`, `a9ec0a5`).
9. Copy reductions (asset, headers, stream frames, datagrams, outbound HTTP, cache; merge `cab6307`).
10. CLI/template target switch (`486eea2`, `d3de928`, merge `e569888`).
11. Benchmark/opt-level correction and owned request path (`f67df21`, `5ab7654`, `d068613`).
12. Final gates and docs; `FerrisDocs` branch `feature/wasip3-async-docs` (`3c56fed`).

## WASIp3 evidence

- `probe-p3` is a real `wasm32-wasip3` guest (5,137,229 bytes, debug) that
  imports `wasi:cli`, `wasi:clocks`, `wasi:filesystem` and `wasi:random` at
  `0.3.0`, and no `wasi:sockets`.
- The shared `LinkerBank` registers both the p2 (`wasm32-wasip2`) and p3
  (`wasm32-wasip3`) selective WASI surfaces for the world and no-world shapes.
- End-to-end tests load p3 and p2 guests on the same `PluginStore`, read
  `/world/hello.txt` through a p3 async export, and prove that the p3 guest is
  refused when no world is mounted.
- `wasmtime-wasi` 49's p3 module remains upstream-experimental; the branch pins
  `49.0.1` and documents that risk.

## Threads evidence

- `wasm_threads` defaults to `false`. When enabled, `SharedRuntime` owns a base
  and a threaded engine, each with its own linker bank; one clock ticks both.
- The load path scans the artifact before compiling. Shared memory or atomics
  with threads off is a typed rejection; a shared memory without a declared
  maximum or above `max_shared_memory_bytes` (64 MiB default) is rejected before
  guest code runs.
- The base engine has `shared_memory(false)`, so it is a physical barrier
  independent of the scanner.
- After instantiation, a threaded artifact must declare `threads` and have it
  approved in `grants.toml`, or it is not published.
- A real threaded `ferris-app` is still blocked by the toolchain: pinned Rust
  targets do not emit a component with an unshared canonical memory plus a
  shared memory, and `wit-component` rejects a shared canonical-ABI memory. The
  host support is ready for trusted out-of-band artifacts; `atomic.wait` without
  a timeout remains a trusted-app-only DoS risk.

## Hardening pass (2026-12-04)

A strict audit of the merged runtime found and closed:

- capability approval was bypassed for `http-unrestricted`, `tls-client
  verify:false` and declared `%stream` listeners; the two-gate rule now applies
  to all of them and `platform.grants` reports the effective set;
- response streams had no byte cap and no wall-clock deadline (host OOM and a
  permanently parked instance); the drain is capped at 8 MiB / 30 s, the
  instance is replaced on either failure, and a partial 200 is never returned;
- a SQLite pool of one connection deadlocked `Virtual DocType` registration
  against the event drainer; naming-series preparation and a registration gate
  serialize the two;
- `workspace.items` recursion could overflow the host stack from a guest
  descriptor; it is now iterative with bounded depth;
- the global plugin semaphore serialized unrelated apps; each pool gates its own
  calls, and one-instance pools keep the store lock as their only queue so the
  lock-wait metric stays honest;
- every instance rebuilt Redis, the job queue, the config DDL and the HTTP
  client; a store-level `HostServices` shares them, and the SHA-256/scan are
  cached per load;
- `unsupported`/`unimplemented` now map to 501 on direct routes, and the WIT
  prose no longer claims that declaring a specific capability is the grant;
- `ferris dev` now trusts declared capabilities and hosts (including after a
  trap), runs worker/scheduler, watches metadata, honours `RUST_LOG`, exposes
  backtraces, returns JSON error bodies and supports `--no-desk`;
- CI builds every probe and sets `FERRIS_TEST_REQUIRE_FIXTURES=1`, so the
  end-to-end suites cannot silently skip.

## Verification status

- Every P0/P1 item above has a regression test in the cited commit, except the
  items explicitly listed as future phases.
- The benchmark harness is `ferris-wasm/tests/bench_runtime.rs` and the measured
  baseline is `benchmarks/wasm/baseline.json`.
- The 2026-12-04 baseline was regenerated at `08c36e8`; a concurrent
  `ferris dev` process was active, so its absolute call numbers are noted in
  `measurement_note` and are not directly comparable to the earlier idle-host
  baseline. The in-process ratios and the separately measured RSS are the
  useful signal; a quiet median-of-three run is still required before quoting
  absolute latency.
- FerrisCore and FerrisFramework both remain at 0.4.0 during development. The
  shared-version policy fixes the number at release time; this branch does not
  edit the Core checkout.
