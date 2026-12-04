# `ferris-wasm` runtime benchmarks

Micro-benchmarks for the wasm host: cold compile vs warm compile-cache boot,
component load (compile + link + instantiate), per-call latency, stream chunk
round-trips, trap recovery, concurrency across apps, and process memory.

The harness is `ferris-wasm/tests/bench_runtime.rs`. It is `#[ignore]`d, so
`cargo test` never runs it; it adds no dependency and touches no production
code. It drives the public `PluginStore` API against the existing probe guest
components in `ferris-wasm/tests/fixtures/`.

## 1. Build the guest fixtures (once per checkout)

The fixtures are separate workspace crates and are **not** prebuilt. Build them
**in release** for `wasm32-wasip2`, ideally into a directory shared with other
builds:

```sh
distrobox enter rust_env -- bash -lc '
  cd /home/stvll/.local/share/opencode/worktree/62dee7/wasm-runtime-opt &&
  export CARGO_TARGET_DIR=/tmp/opencode/wasm-opt/fixture-target &&
  for f in probe-ok probe-trap probe-fs probe-virtual; do
    cargo build --release --target wasm32-wasip2 --manifest-path ferris-wasm/tests/fixtures/$f/Cargo.toml
  done &&
  sha256sum $CARGO_TARGET_DIR/wasm32-wasip2/release/probe_*.wasm'
```

Point the harness at that directory with `FERRIS_BENCH_FIXTURES`. Without the
variable it looks for each fixture crate's own
`tests/fixtures/<crate>/target/wasm32-wasip2/release/<stem>.wasm`.

**A release guest is required.** At `opt-level = 0` the async lift's
allocator/copy path costs ~3–4 ns/byte, so 64 KiB of body measures hundreds of
microseconds of guest glue rather than host dispatch. A debug artifact is never
measured: when only a debug guest exists the run fails with the
`cargo build --release …` command.

A missing artifact **fails the run** with the build command in the message. The
harness never skips silently.

## 2. Run

```sh
distrobox enter rust_env -- bash -lc '
  cd /home/stvll/.local/share/opencode/worktree/62dee7/wasm-runtime-opt &&
  export CARGO_TARGET_DIR=/home/stvll/.local/share/opencode/worktree/62dee7/wasm-runtime-opt/target &&
  export FERRIS_BENCH_FIXTURES=/tmp/opencode/wasm-opt/fixture-target/wasm32-wasip2/release &&
  cargo test -p ferris-wasm --test bench_runtime --release -j 2 -- --ignored --nocapture'
```

Rules that keep the numbers honest:

- **Always `--release`.** A debug build of wasmtime is several times slower and
  the absolute numbers mean nothing.
- **`-j 2`.** AGENTS.md §4: full parallelism exceeds this machine's memory.
- **One mode (or one `FERRIS_BENCH_APPS` value) per process.** `rss` and `conc`
  read process-wide state; two concurrent runs invalidate both.
- **Do not** `cargo clean`, and **do not** point `CARGO_TARGET_DIR` at another
  checkout's `target/`.

### Modes (`FERRIS_BENCH_MODE`, default `all`)

| Mode | Cases |
|---|---|
| `load` | `engine_new`, `component_from_binary` (cranelift, no cache), `plugin_from_bytes` (store limits + grants + fresh `Linker` + `instantiate` + `_start`), derived `link_instantiate_derived` |
| `warm` | `first_boot`, `second_boot_new_engine` (cache on, new `Engine` each boot), `second_over_first` ratio |
| `call` | `handle_request` (empty), `handle_request_64k_body`, `handle_request_owned_64k_body` (request moved, no clone), `handle_method`, `doctype_event` |
| `stream` | `handle_stream` at 1 KiB / 64 KiB / 512 KiB (guest echoes the chunk) |
| `trap` | `trap_plus_recovery` (5 rounds, each verified by a `/ping` that must answer `pong`) |
| `conc` | `handle_request` for 1 app × 1 thread, 1 app × 4 threads, 4 apps × 4 threads |
| `rss` | `after_engine`, `after_load` per plugin, `after_drop_store` (`VmRSS` + `VmHWM`) |

`all` runs everything except `rss` (memory needs one `FERRIS_BENCH_APPS` value
per process) and prints a reminder.

### Environment

| Variable | Meaning | Default |
|---|---|---|
| `FERRIS_BENCH_MODE` | case group: `load`, `warm`, `call`, `stream`, `trap`, `conc`, `rss`, `all` | `all` |
| `FERRIS_BENCH_APPS` | apps loaded by `rss` | `4` |
| `FERRIS_BENCH_FIXTURES` | directory holding the built release `probe_*.wasm` | per-fixture `target/wasm32-wasip2/release/` |
| `WASMTIME_CACHE_DIR` | wasmtime's compile-cache directory (used by `warm`) | wasmtime's default |

For a genuine **cold** cache boot, delete the directory the run will use before
starting. Two variables can select it: `WASMTIME_CACHE_DIR` is read by wasmtime
itself, and `FERRIS_WASM_CACHE_DIR` is read by this crate's `RuntimeConfig`
(where that knob exists). Pin **both** to the same directory so the same command
works on any tree:

```sh
CACHE=/tmp/opencode/wasm-opt/wasmtime-cache
rm -rf "$CACHE"
export WASMTIME_CACHE_DIR="$CACHE" FERRIS_WASM_CACHE_DIR="$CACHE"
```

The harness prints one `{"case":"meta","op":"cache_env","var":…,"value":…}` line
per variable, so a saved run always says which directory was in effect. With
both unset, the first boot may already be a cache hit and `first_boot` is not
"cold" — the recorded baseline shows `second_over_first: 29`, which is only
reachable from an empty directory.

## 3. Output schema

One JSON object per line (JSON Lines). Latencies are nanoseconds.

```json
{"case":"load","op":"engine_new","bytes":0,"iters":1,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"load","op":"component_from_binary","bytes":6088489,"iters":5,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"load","op":"plugin_from_bytes","bytes":6088489,"iters":5,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"load","op":"link_instantiate_derived","bytes":6088489,"iters":1,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"warm","op":"first_boot","bytes":6088489,"iters":1,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"warm","op":"second_boot_new_engine","bytes":6088489,"iters":1,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"warm","op":"second_over_first","ratio":0.0}
{"case":"call","op":"handle_request","bytes":0,"iters":500,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"call","op":"handle_request_64k_body","bytes":65536,"iters":100,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"call","op":"handle_request_owned_64k_body","bytes":65536,"iters":100,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"call","op":"handle_method","bytes":0,"iters":500,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"call","op":"doctype_event","bytes":0,"iters":500,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"stream","op":"handle_stream","bytes":1048576,"iters":100,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"trap","op":"trap_plus_recovery","bytes":4870126,"iters":5,"min_ns":0,"p50_ns":0,"p95_ns":0,"mean_ns":0}
{"case":"conc","op":"handle_request","apps":4,"threads":4,"calls":1200,"total_ns":0,"per_call_ns":0}
{"case":"rss","op":"after_load","plugins":4,"rss_kb":0,"peak_kb":0}
{"case":"rss","op":"after_drop_store","plugins":0,"rss_kb":0,"peak_kb":0}
{"case":"meta","op":"compile_cache_dir","value":"/tmp/…"}
{"case":"meta","op":"end","mode":"all","rss_kb":0,"peak_kb":0}
```

Percentiles use the nearest-rank rule of `ferris-cli`'s `ferris benchmark`
(`rank = ceil(n·p/100)`, clamped into range), so the two surfaces are
comparable. Warmup is discarded: 20 calls for the cheap cases, 10 for the
≥64 KiB ones.

Byte-rate derived values are not printed; compute them from the JSON, e.g.
`2 * 65536 / (p50_ns * 1e-9)` bytes/s for the echoed 64 KiB stream chunk.

## 4. Committed baseline

`benchmarks/wasm/baseline.json` carries the numbers that were actually
reproduced on this machine, plus a `null` + `unverified` list for everything
else. It is a reference, not a gate: a run on different hardware may only be
compared through **ratios measured in the same process** (`warm.second_over_first`,
64 KiB vs 1 KiB stream, `conc` apps vs single thread).

The committed file has `"git_dirty": false` and was regenerated at `08c36e8`.
That run had a concurrent `ferris dev` process on the same host, so its
absolute per-call numbers are higher than an idle-host run; the file records
that caveat in `measurement_note`. Compare **in-process ratios** and RSS, and
re-run the recipe below on a quiet tree before treating any absolute number as
a regression baseline. The fixture SHA-256 values identify the guest artifacts,
not the host source, and the load/trap numbers move when other builds share the
machine.

### Pristine baseline (HEAD without local changes)

The working tree may carry uncommitted changes to the runtime. Record a
baseline from a clean tree so the comparison is meaningful, reusing the
dependency cache so wasmtime is not rebuilt:

```sh
git worktree add /tmp/opencode/wasm-base 41d279a
# edit the two path dependencies of a copy of this harness, OR simply run the
# test from that checkout with the same shared target dir:
distrobox enter rust_env -- bash -lc '
  cd /tmp/opencode/wasm-base &&
  export CARGO_TARGET_DIR=/home/stvll/.local/share/opencode/worktree/62dee7/wasm-runtime-opt/target &&
  export FERRIS_BENCH_FIXTURES=/tmp/opencode/wasm-opt/fixture-target/wasm32-wasip2/release &&
  cargo test -p ferris-wasm --test bench_runtime --release -j 2 -- --ignored --nocapture'
```

A shared `CARGO_TARGET_DIR` is what makes this cheap: both trees then reuse the
same wasmtime/cranelift artifacts instead of compiling them twice. Because the
harness only uses the public API, the same file runs on both trees.

## 5. Interpreting the numbers

- **Guest components are release builds** (`wasm32-wasip2`, `--release`). A
  debug guest is never measured: at `opt-level = 0` the async lift's
  allocator/copy path dominates (3–4 ns/byte), which is what once made the
  64 KiB cases look like a runtime regression. Record the `.wasm` SHA-256 (the
  harness's fixture names, not the sources, are what a run measures).
- **`link_instantiate_derived` is derived**: `plugin_from_bytes.p50 −
  component_from_binary.p50`. It is the budget a `Linker`/`InstancePre` reuse
  would shrink; it is not a direct measurement.
- **Concurrency**: 1 app × 4 threads is expected to be *slower* than 1 × 1,
  because every call takes the single per-instance store lock. Only 4 apps × 4
  threads shows parallel throughput.
- **Memory**: `VmRSS` differencing across loads is not monotonic (allocator and
  wasmtime page reclamation), so compare `peak_kb` between app counts, each in
  its own process. The 64 MiB per-instance ceiling is virtual memory, not
  resident.
- **Traps**: `trap_plus_recovery` includes the full recompile of the component
  inside the trapping request; that is the real user-visible cost today.
