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
| WASIp3 / async | Migrate in phases. Phase 1 keeps WIT 0.4 and `wasm32-wasip2` guests and makes the host async. Phase 2 moves our nine exports to WIT `async func` under the 0.4.0 development contract. Phase 4 adds the WASIp3 p3 linker and `wasm32-wasip3` guests. |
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
| Cold cache, full load (`probe_ok`, ~5.8–6.1 MiB) | 521–949 ms |
| Warm cache, new `Engine` | 25.5–39.0 ms |
| Ratio | **20–29×** |

### Prepared component / linker bank

| Case | Before | After | Delta |
|---|---|---|---|
| Reload with identical bytes | 569.1 ms | **14.4 ms** | **39.6×** |
| Trap + recovery | 503.9 ms | **9.1 ms** | **55.7×** |
| Cold load with new bytes | 371–381 ms | ~unchanged | cache miss |

The win survives the async-import change (`reload_same_bytes_cached` 13.8 ms,
`trap_plus_recovery` 9.0 ms at `547ff5b`).

### Per-call latency (release host + release guest, empty body unless stated)

| Operation | Time |
|---|---|
| `handle_request` | 7.15–13.1 µs |
| `handle_request`, 64 KiB body (borrowed) | 20.8–50.9 µs |
| `handle_request`, 64 KiB body (owned) | 19.6–37.3 µs |
| `handle_method` | 7.0–13.5 µs |
| `doctype_event` | 4.1–11.6 µs |

### Streams and datagrams

| Case | Time |
|---|---|
| Stream 1 KiB | 5.1–18.5 µs |
| Stream 64 KiB | 18.9–64.6 µs |
| Stream 512 KiB | 108.5–451.5 µs |
| Datagram 512 B | 5.15 µs |
| Datagram 65 536 B | refused by the 65 535-byte protocol cap |

### Concurrency and memory

| Case | Per-call | Peak RSS (VmHWM) |
|---|---|---|
| 1 app × 1 thread | 19.8–20.4 µs | 51.3 MB at 1 app |
| 1 app × 4 threads | 21.8–36.9 µs (lock serializes) | — |
| 4 apps × 4 threads | 14.4–27.2 µs | 65.3 MB at 4 apps |
| 8 apps | — | 69.6 MB |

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
6. WIT 0.4 with async-lifted exports + regenerated fixtures/templates (`9fd86cd`, `a965350`, merged in `eab8e18`); `&Accessor`/`run_concurrent` adaptation (`86180e5`); async p2 WASI shape (`fa732f6`).
7. WASIp3 p3 linker and `wasm32-wasip3` target (`97106ac`, `5d4704a`, integrated in `1a1d312`, `b045402`, `427c568`).
8. Threads integration: scanner + two engines + cap + `threads` gate (`db1a226`, `3bbb371`, `a9ec0a5`).
9. Copy reductions (asset, headers, stream frames, datagrams, outbound HTTP, cache; merge `cab6307`).
10. CLI/template target switch (`486eea2`, `d3de928`, merge `e569888`).
11. Benchmark/opt-level correction and owned request path (`f67df21`, `5ab7654`, `d068613`).
12. Final gates and docs; `FerrisDocs` branch `feature/wasip3-async-docs` (`b359d15`).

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

## Verification status

- Every P0/P1 item above has a regression test in the cited commit, except the
  items explicitly listed as future phases.
- The benchmark harness is `ferris-wasm/tests/bench_runtime.rs` and the measured
  baseline is `benchmarks/wasm/baseline.json`.
- Numbers are single-session observations unless stated; a final median-of-three
  run is still required.
- FerrisCore and FerrisFramework both remain at 0.4.0 during development. The
  shared-version policy fixes the number at release time; this branch does not
  edit the Core checkout.
