# ferris-wasm/root-descriptor-sandbox — architecture audit

Paths are repo-relative from `/home/stvll/environments/rust/`. Every finding
cites the full `FerrisFramework/...` path.

## 1. Scope

This slice is the **root of the wasm host crate**: the crate facade, the WIT
component contract (`bindgen!` over `wit/ferris.wit`), the shared wasmtime
runtime and its `RuntimeConfig`, the per-call epoch budget, the artifact
scanner, publisher trust, the host-side descriptor projection, the plugin
HTTP-response and outbound-TLS policies, the metrics registry, the app service
identity and the blocking setup runtime.

28 files, 7 132 lines (matches the manifest; `wc -l` over the 28 files sums to
7132). Workspace member (`FerrisFramework/Cargo.toml:24`) and deliberately
**outside** `default-members` (`FerrisFramework/Cargo.toml:32-39`), because
wasmtime/cranelift dominate the build.

Dependency edges that shape the slice: `wasmtime =49.0.1`,
`wasmtime-wasi(-io) =49.0.1`, `wit-component =0.258.0`,
`wasmparser =0.258.3` (pinned for the scanner), `ring`, `rustls 0.23`,
`reqwest`, plus `ferris-core`, `ferris-auth`, `ferris-document`,
`ferris-schema`, `ferris-api`, `ferris-jobs`, `ferris-scheduler`
(`FerrisFramework/ferris-wasm/Cargo.toml:17-60`).

Consumers found by grep: `ferris-server` (plugin router, console, streams,
TLS), `ferris-cli` (`app`/`build`/`dev`/`plugin_boot`), `ferris-appd`
(`worker.rs`). The slice owns the *only* definition of the component contract,
the *only* artifact scanner and the *only* engine.

## 2. Published API surface

`lib.rs` publishes 15 `pub mod`s (`FerrisFramework/ferris-wasm/src/lib.rs:35-50`)
plus one flat re-export block (`:54-139`). Items, and who actually consumes
them:

| Item | Declared | External consumers (grep) |
|---|---|---|
| `SharedRuntime`, `RuntimeConfig`, `StreamLimits`, `CACHE_DIR_ENV` | `lib.rs:85`, `runtime.rs:551/31/199/16` | `ferris-server/src/server/boot.rs:83` (`plugins.runtime().ensure_epoch_clock()`), `ferris-cli/src/config/wasm.rs:64` (`apply_to`), `ferris-cli/src/commands/plugin_boot.rs:361` |
| `CallBudgets`, `CallKind`, `EpochBudget` | `lib.rs:54`, `budget.rs:84/32/73` | none outside the crate (grep below) |
| `WasmError`, `PluginErrorKind` | `lib.rs:56-57`, `error.rs:49/7` | `ferris-server/src/router/plugin_error.rs:14,28,36-41` |
| `sanitize_response_headers` | `lib.rs:75`, `http.rs:26` | `ferris-server/src/router/plugin_http.rs:17,422` |
| `tls::build_client_config`, `tls::server_name` | `tls.rs:55,131` (module is `pub`) | `ferris-server/src/plugin_net/streams/raw.rs:252-253`, `.../websocket.rs:115,119` |
| `trust::{AppManifest, GrantSet, TrustStore, verify_package, sign_manifest, sha256_*}` | `trust.rs:157,401,100,699,601,735` | `ferris-cli/src/commands/app/mod.rs:28,175-177,417-419`; `ferris-server/src/plugin_process.rs:688-692,808` |
| Root aliases `TrustManifest`, `OperatorGrantSet` | `lib.rs:91-93` | none (grep below) |
| `scan_component`, `ComponentThreads`, `SharedMemoryScanError` | `sandbox/mod.rs:10`, `sandbox/shared_memory.rs:196/78/149` | none outside the crate (grep below) |
| `Descriptor` + 19 inherent accessors, `needs_process()` | `descriptor/mod.rs:54-289` | `ferris-appd/src/worker.rs:259`, `ferris-cli/src/commands/plugin_boot.rs:419,782` |
| `DescriptorJson`, `NetworkSpec`, `RouteSpec`, `MethodSpec` | `descriptor/mod.rs:36-45` | internal (`store/describe.rs:70,111`) |
| `is_component`, `load_component`, `ensure_component` | `component.rs:23,55,36` | `ferris-cli/src/commands/app/mod.rs:599,892,927`, `commands/build.rs:8` |
| `MetricsSnapshot`, `AppMetrics*`, `ProcessAppMetrics` | `metrics.rs:263,83,224,254` | `ferris-server/src/router/console.rs:182,190` |
| `ServiceIdentity`, `service_user`, `service_user_id` | `service_identity.rs:27,80,70` | none outside the crate (grep below) |
| `bindings::ferris` namespace, `FerrisApp`, `FerrisAppPre`, `FerrisAppIndices`, `StreamEvent`, WIT records (`Request`, `Document`, `RouteAuth`, …) | `lib.rs:122-139` | `ferris-appd/src/worker.rs:154-156` (`StreamEvent`) |

Negative greps (excluding `FerrisFramework/ferris-wasm/` itself):

```
$ for p in ferris_wasm::ComponentThreads ferris_wasm::SharedRuntime \
    ferris_wasm::CallBudgets ferris_wasm::EpochBudget ferris_wasm::ServiceIdentity \
    ferris_wasm::StreamLimits ferris_wasm::TrustManifest ferris_wasm::OperatorGrantSet \
    ferris_wasm::scan_component ; do … done
ferris_wasm::ComponentThreads => 0
ferris_wasm::SharedRuntime => 0
ferris_wasm::CallBudgets => 0
ferris_wasm::EpochBudget => 0
ferris_wasm::ServiceIdentity => 0
ferris_wasm::StreamLimits => 0
ferris_wasm::TrustManifest => 0
ferris_wasm::OperatorGrantSet => 0
ferris_wasm::scan_component => 0
```

## 3. Internal structure map

```
lib.rs                        188   facade, bindgen world, test_scope lock
runtime.rs                   1145   RuntimeConfig + 2 engines + compile cache + epoch clock + StreamLimits
trust.rs                     1079   manifest, Ed25519 sign/verify, trust store, grants.toml, sha256
metrics.rs                    384   per-(app,export) counters + snapshot DTOs (console wire)
tls.rs                        347   OutboundTls -> rustls ClientConfig, accept-any verifier
error.rs                      283   WasmError (23 variants), PluginErrorKind, status/504 mapping
budget.rs                     234   CallKind, EpochBudget, CallBudgets (ms -> ticks)
service_identity.rs           178   app:<name> SystemUser from approved roles
http.rs                       142   response-header allow policy (reqwest types out)
component.rs                  129   core module -> component (wit-component), preamble sniff
setup.rs                       94   process-wide tokio runtime for blocking plugin load
linkers.rs                     80   LinkerBank: world / no_world shapes, p2+p3 WASI
test_support.rs                56   probe path resolution for #[cfg(test)]
sandbox/mod.rs                 10   scanner facade
sandbox/shared_memory.rs      205   ComponentThreads, SharedMemoryScanError, scan_component
sandbox/shared_memory/scan.rs 532   payload walk, index spaces, frame stack
sandbox/shared_memory/tests.rs 299  scanner unit tests
descriptor/mod.rs             292   accessors over the flat declaration list, needs_process
descriptor/json.rs            370   DescriptorJson mirror served by /plugins/{name}
descriptor/registries.rs      287   theme/folder/workspace/form-view/widget/website/dashboard specs
descriptor/network.rs         182   NetworkSpec/RouteSpec (host-side mount shape)
descriptor/method.rs           33   MethodSpec
descriptor/tests/{mod,json,process,support,ui,workspaces}.rs  7 / 324 / 54 / 1 / 25 / 172
```

## 4. Findings

**Direct answers.**

*Is the wasm host a world with one published API?* No. It is one crate holding
ten unrelated responsibilities (engine, contract bindings, packaging, scanner,
publisher crypto, grants, TLS policy, HTTP header policy, metrics wire schema,
descriptor projection, service identity, setup runtime), and it publishes all of
them: 15 `pub mod`s and a flat re-export block. There is no single host facade
in this slice; the de-facto entry point is `PluginStore` (`store/`, another
front), which the root API does not represent.

*Who owns what?* The component contract is owned by `mod bindings` (`lib.rs:111-118`)
over `wit/ferris.wit`; the scanner by `sandbox` (independent of the plugin path by
design, `sandbox/mod.rs:1-6`); the capability model is **split** between
`host::Capability` (typed enum) and `trust::GrantSet` (string lists) — see F5;
the runtime config by `runtime.rs` (F3), which also owns outbox and pool knobs it
does not use.

*Is `runtime.rs`/`trust.rs`/`budget.rs`/`metrics.rs` split along
responsibilities?* `budget.rs` and `metrics.rs` are single-concept. `runtime.rs`
and `trust.rs` are not: each carries 4-6 concerns (F3, F4). One concept — "the
deadline of a guest call" — is spread across four files by *data shape*
(config fields in `runtime.rs`, tick math in `budget.rs`, error in `error.rs`,
counter in `metrics.rs`), which is acceptable, but the config-field mapping is
duplicated three times inside that spread (F9).

*Does `#[doc(hidden)]`/`pub` leak wasmtime types?* There is no
`#[doc(hidden)]` in the crate (`grep -rn "doc(hidden)" ferris-wasm/src` → 0
hits). The leak is through plain `pub`: `&wasmtime::Engine`,
`wasmtime::Error` in public enum variants, `wasmparser::BinaryReaderError` in a
public error, and the generated `FerrisApp*` types re-exported at the root
(F1, F2).

*Layout rule.* One violation: `sandbox/shared_memory.rs` next to
`sandbox/shared_memory/` (F6). `descriptor/` and `descriptor/tests/` follow the
rule correctly.

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P0 | layering | `FerrisFramework/ferris-wasm/src/lib.rs:122` | The crate publishes its internals and the generated bindings; no small deliberate API |
| F2 | P1 | layering | `FerrisFramework/ferris-wasm/src/runtime.rs:627` | wasmtime types in the public API; consumers pay a direct wasmtime dependency |
| F3 | P1 | fragmentation | `FerrisFramework/ferris-wasm/src/runtime.rs:31` | 1 145-line god file; `RuntimeConfig` spans five subsystems |
| F4 | P1 | fragmentation | `FerrisFramework/ferris-wasm/src/trust.rs:401` | crypto + authorization + file IO + hashing in one 1 079-line file |
| F5 | P1 | duplication | `FerrisFramework/ferris-wasm/src/lib.rs:92` | Two `GrantSet` owners for the capability/grant concept; the alias is dead |
| F6 | P2 | fragmentation | `FerrisFramework/ferris-wasm/src/sandbox/shared_memory.rs:181` | `Name.rs` + `Name/` in the same directory |
| F7 | P2 | contract-drift | `FerrisFramework/ferris-wasm/src/runtime.rs:256` | AGENTS says the shared-memory cap defaults to 64 MiB; the code defaults to unbounded |
| F8 | P2 | docs-drift | `FerrisFramework/ferris-wasm/src/runtime.rs:207` | Three stale "64 MiB / 8 MiB / never installs StoreLimits" comments |
| F9 | P2 | duplication | `FerrisFramework/ferris-wasm/src/budget.rs:49` | The field-per-call-kind mapping exists three times |
| F10 | P2 | duplication | `FerrisFramework/ferris-wasm/src/descriptor/network.rs:100` | Two host projections of the same descriptor |
| F11 | P2 | layering | `FerrisFramework/ferris-wasm/src/metrics.rs:270` | The runtime crate owns the console HTTP response schema |
| F12 | P2 | contract-drift | `FerrisFramework/ferris-wasm/src/runtime.rs:747` | Legacy `spawn_epoch_clock` wrapper with no caller (AGENTS §5 forbids shims) |
| F13 | P2 | error-handling | `FerrisFramework/ferris-wasm/src/error.rs:183` | Host-side failures have no status, so the server guesses 404 from message text |
| F14 | P2 | error-handling | `FerrisFramework/ferris-wasm/src/component.rs:36` | Four error vocabularies in one crate |
| F15 | P2 | duplication | `FerrisFramework/ferris-wasm/src/descriptor/mod.rs:281` | "Does this app need a process" has two owners |
| F16 | P3 | dead-code | `FerrisFramework/ferris-wasm/src/descriptor/tests/support.rs:1` | Declared test module with no content |
| F17 | P3 | naming | `FerrisFramework/ferris-wasm/src/descriptor/mod.rs:32` | Module name (`network_spec`) differs from its file (`network.rs`) |
| F18 | P3 | dead-code | `FerrisFramework/ferris-wasm/src/lib.rs:1` | Crate-wide `allow(unused_crate_dependencies)` hides a monolith's edges |
| F19 | P3 | naming | `FerrisFramework/ferris-wasm/src/runtime.rs:207` | `StreamLimits::default()` (8 MiB/30 s) is a test-only, stricter default |
| F20 | P3 | layering | `FerrisFramework/ferris-wasm/src/setup.rs:27` | A library-owned global tokio runtime, next to an API that requires an *ambient* one |

### Finding detail

- **F1 [P0] The crate is not a world: every internal module and the generated
  binding surface are published** — `FerrisFramework/ferris-wasm/src/lib.rs:122`
  Quote: `pub use bindings::ferris;`
  Problem: `lib.rs:35-50` declares 15 `pub mod`s (`budget`, `component`,
  `descriptor`, `error`, `host`, `host_impl`, `http`, `metrics`, `plugin`,
  `runtime`, `sandbox`, `service_identity`, `store`, `tls`, `trust`); only
  `setup` (`:47`) is `pub(crate)` and only `linkers`/`bindings` (`:52`,`:111`)
  are private. `:123` adds `FerrisApp`, `FerrisAppIndices`, `FerrisAppPre`.
  Consumers therefore address internals directly: `ferris_wasm::trust::GrantSet`
  (`FerrisFramework/ferris-server/src/plugin_process.rs:692`,
  `FerrisFramework/ferris-cli/src/commands/app/mod.rs:28`) and
  `ferris_wasm::tls::build_client_config`
  (`FerrisFramework/ferris-server/src/plugin_net/streams/raw.rs:252`), while the
  root aliases that were meant to be the seam have no consumer at all (§2).
  Why: README §1.1 requires `lib.rs` to publish a *small, deliberate* API with
  everything else private. Here the crate *is* its API, so no module can move,
  split or go private without a breaking change, and a reader cannot tell which
  surface is contract and which is accident. It is also what makes F3/F4/F5
  invisible: nothing forces the owner to name the seams.
  Fix: make `runtime`, `sandbox`, `trust`, `descriptor`, `metrics`,
  `service_identity`, `setup` private modules and re-export the ~30 names the
  server/appd/cli actually use; publish the contract as one explicit
  `pub mod contract` (bindgen plus the WIT records consumers need) instead of
  the raw `bindings` namespace; delete the unused root aliases.

- **F2 [P1] wasmtime types leak through the published runtime and force a
  direct engine dependency on consumers** —
  `FerrisFramework/ferris-wasm/src/runtime.rs:627`
  Quote: `pub const fn engine(&self) -> &wasmtime::Engine {`
  Problem: `SharedRuntime` (re-exported at `lib.rs:85`) exposes the raw engine
  three times — `:634` `threaded_engine`, `:648` `engine_for` — and the accessors
  have **no consumer outside the crate** (`ferris_wasm::SharedRuntime` → 0 hits);
  inside, they exist only so `store/prepared.rs:80,159` and
  `plugin/instance.rs:135,224` can compile. The only external use of the engine
  is a test that cannot be written any other way:
  `FerrisFramework/ferris-server/src/server/tests.rs:203`
  `wasmtime::Module::new(runtime.engine(), spin)`, which is why
  `FerrisFramework/ferris-server/Cargo.toml:144` declares `wasmtime`. The same
  pattern repeats in the error enum (`error.rs:51` `Wasmtime(#[from]
  wasmtime::Error)`, `:71-72` a `source: wasmtime::Error` field) and in the
  scanner error (`sandbox/shared_memory.rs:152`
  `Parse(#[from] wasmparser::BinaryReaderError)`).
  Why: a crate that publishes a third-party type without re-exporting it makes
  that crate's *version* part of its own contract; the README lists
  "re-exported third-party types" as a leak. Today it is held together by a
  workspace-wide pin, so a wasmtime bump is a coordinated change across
  `ferris-wasm`, `ferris-server` and anything that pattern-matches `WasmError`.
  Fix: keep the engine private (`pub(crate)`), expose the operations the server
  needs (compile/instantiate a probe, epoch deadline for a test) as a small
  `runtime::probe` seam, and turn the engine-carrying error variants into an
  opaque `Backend(String)`/`Trap { message }` so no consumer names wasmtime.

- **F3 [P1] `runtime.rs` is a god file and `RuntimeConfig` is a bag of five
  unrelated subsystems** — `FerrisFramework/ferris-wasm/src/runtime.rs:31`
  Quote: `pub struct RuntimeConfig {`
  Problem: 1 145 lines and one 160-line struct covering (a) compiler/cache
  (`max_wasm_stack_bytes`, `opt_level`, `nan_canonicalization`,
  `compile_cache`, `compile_cache_dir`, `:64-89`), (b) the threads engine
  (`wasm_threads`, `max_shared_memory_bytes`, `:105-115`), (c) per-call epoch
  budgets (`:116-148`), (d) the durable document-event outbox
  (`event_outbox_*`, `:149-170`) and (e) the instance pool
  (`instances_per_app`, `:171-190`), plus `StreamLimits` (`:199`) and the
  compile-cache filesystem probe (`:508-533`). Only one of those fields is
  reachable from product config (`ferris-cli/src/config/wasm.rs:64-66` sets
  `collect_backtraces` and nothing else), so ~30 public knobs are published to
  validate a 1-knob configuration.
  Why: README §1.4 — a 600+ line file with several unrelated concerns must be a
  folder. The outbox quota and the instance pool are `store` policy; the
  compiler/cache knobs are engine construction; the budgets are `budget.rs`
  data. Mixing them means the validation rules (`:290-341`: epoch increment,
  response cap, budgets vs ceilings, outbox batch, pool vs ceiling) can only be
  reviewed as one block, and a change to pool policy edits the engine file.
  Fix: `runtime/{mod.rs, config.rs, engine.rs, cache.rs, clock.rs}` and move the
  outbox/pool fields to the modules that read them (or to a `store::Policy`),
  leaving `RuntimeConfig` as engine + stream policy only.

- **F4 [P1] `trust.rs` mixes publisher cryptography with operator authorization
  and file IO** — `FerrisFramework/ferris-wasm/src/trust.rs:401`
  Quote: `pub struct GrantSet {`
  Problem: one 1 079-line file holds (a) the signed manifest and its canonical
  bytes (`:157-330`), (b) Ed25519 key handling, PKCS#8/PEM decoding and
  sign/verify (`:544-807`), (c) the trust store file loader (`:100-149`), (d)
  `grants.toml` read/write/normalize plus the role/host/bin predicates
  (`:401-541`), (e) the app's service-role *request* reader (`:350-372`) and (f)
  SHA-256 helpers (`:735-748`). The signing half has a single consumer, the CLI
  (`FerrisFramework/ferris-cli/src/commands/app/mod.rs:417-419`), while the host
  only needs (d)/(e) (`FerrisFramework/ferris-server/src/plugin_process.rs:692`,
  `FerrisFramework/ferris-wasm/src/host/grants.rs:341-350`).
  Why: two reasons to exist in one file — "prove who published this artifact"
  and "decide what the operator approved" — and `ring` plus PKCS#8 parsing is
  compiled into every server that only ever reads a TOML approval. The
  `TrustError` enum then has to carry both failure families (`:809-849`).
  Fix: `trust/{mod.rs, manifest.rs, sign.rs (behind a feature the server does not
  enable), grants.rs, store.rs}`; `GrantSet` and its predicates move to
  `grants.rs` next to `ApprovedGrants` (see F5), and the CLI is the only user of
  `sign.rs`.

- **F5 [P1] The grant/capability concept has two `GrantSet` owners and the
  public alias that hides the collision is dead** —
  `FerrisFramework/ferris-wasm/src/lib.rs:92`
  Quote: `AppManifest as TrustManifest, GrantSet as OperatorGrantSet, PublisherKey, TrustStore,`
  Problem: `trust::GrantSet` (`trust.rs:401`) is stringly typed and owns the
  `grants.toml` file (`:493,517,531`) and the predicates `allows_capability(&str)`
  (`:451`), `allows_http_host` (`:458`), `allows_process_bin` (`:465`),
  `allows_role` (`:474`); `host::GrantSet`
  (`FerrisFramework/ferris-wasm/src/host/grants.rs:255`) is the typed effective
  set; `host::ApprovedGrants` (`:320`) wraps the first to answer the second
  (`:384-388` calls `allows_capability(capability.name())`). The root export
  renames one of the two to `OperatorGrantSet`, and nobody uses the alias
  (`ferris_wasm::OperatorGrantSet` → 0 hits; `ferris_wasm::TrustManifest` → 0).
  Why: README §1.3 — two modules must not both own the same concept. The
  capability spelling is `Capability::name()` (`host/grants.rs:115`) while the
  approved spelling is whatever string `grants.toml` holds; the two are only
  reconciled at ask time, so an approval typo is indistinguishable from a
  denial, and the "request vs approval" pair is spread over three types in two
  modules.
  Fix: one `CapabilitySet` value type; `grants.toml` deserializes *into* it
  (rejecting unknown names at load, not at ask time), `ApprovedGrants` becomes
  `Option<CapabilitySet>` plus provenance, and the root exports one name.

### P2 / P3 findings

- **F6 [P2]** Layout rule violated: `FerrisFramework/ferris-wasm/src/sandbox/shared_memory.rs:181`
  `mod scan;` declares children while the sibling directory
  `sandbox/shared_memory/{scan.rs,tests.rs}` holds them. README §2 forbids
  `Name.rs` + `Name/`. Fix: move the file to `sandbox/shared_memory/mod.rs`
  (contract + constants only) and keep `scan.rs`/`tests.rs` as fragments.
- **F7 [P2] Contract drift:** `FerrisFramework/ferris-wasm/src/runtime.rs:256`
  `max_shared_memory_bytes: usize::MAX,` while AGENTS §2 states the cap
  defaults to "64 MiB" and the field's own doc (`:106-115`) describes a
  hard ceiling. Either the contract or the default is wrong; the enforcement
  site (`FerrisFramework/ferris-wasm/src/plugin/threads.rs:52-58`) is only as
  strict as this value.
- **F8 [P2] Stale docs in `runtime.rs`:** `:48` "The default is 8 MiB"
  (`max_response_bytes` defaults to `usize::MAX`, `:241`), `:207`
  `/// Default cap: 8 MiB, below the default 64 MiB guest linear memory.`
  (no 64 MiB default exists), `:183` "the deployment pays roughly N ×
  `max_memory_bytes`", and `:40` "never installs a `StoreLimits`" while
  `FerrisFramework/ferris-wasm/src/host/state.rs:9` imports
  `wasmtime::{ResourceLimiter, StoreLimits}`.
- **F9 [P2] Budget mapping duplicated three times:** `budget.rs:49,60`
  (`budget_field`/`cap_field`), `runtime.rs:371,382`
  (`call_budget_ms`/`call_budget_cap_ms`), and `budget.rs:99-119`
  (`from_config` + `for_kind`). A fifth `CallKind` needs three `match` arms.
- **F10 [P2] Two host projections of one descriptor:** `descriptor/network.rs:83-98`
  and `descriptor/json.rs:163-261` both map capabilities → routes →
  `auth_mode` → http/tls from the same declaration list, and both invent their
  own router shape (`RouteSpec` at `network.rs:25` vs `RouteJson` at
  `json.rs:65`, `route_spec` at `:100` vs `route_json` at `json.rs:270`).
  `RouteKind` exists twice (`network.rs:48`, plus the generated
  `descriptor_network::RouteKind`). A new route field must be added in three
  places.
- **F11 [P2] The runtime crate owns the console's HTTP schema:**
  `metrics.rs:261` `/// The complete snapshot served by `GET /api/console/metrics`.`
  — `MetricsSnapshot` (`:263`) embeds `store::EventOutboxSnapshot` (`:270`) and
  the server maps OS figures into `ferris_wasm::ProcessAppMetrics`
  (`FerrisFramework/ferris-server/src/router/console.rs:190`). The wire shape of
  a server route lives one crate below the route.
- **F12 [P2] Legacy shim:** `FerrisFramework/ferris-wasm/src/runtime.rs:747` `pub fn spawn_epoch_clock`, doc'd at
  `:744-745` as "Kept for callers written against the pre-idempotent API"; the
  only reference is its own test (`:1018`). AGENTS §5 forbids aliases and
  "keep the old name" wrappers.
- **F13 [P2] Unmapped error status forces a string match across crates:**
  `FerrisFramework/ferris-wasm/src/error.rs:183` `_ => None,` leaves host-side variants statusless, so
  `FerrisFramework/ferris-server/src/router/plugin_error.rs:30-32` decides 404
  from `message.contains("not loaded")`. A reworded error message silently
  changes the HTTP contract.
- **F14 [P2] Four error vocabularies:** `WasmError` (`error.rs:49`),
  `TrustError` (`trust.rs:811`), `SharedMemoryScanError`
  (`sandbox/shared_memory.rs:149`) and `anyhow::Result` in the published
  `FerrisFramework/ferris-wasm/src/component.rs:36` / `tls.rs:55` / `tls.rs:147,163`. `ferris-wasm` has no one
  error taxonomy, so the server converts with `downcast_ref` (`plugin_error.rs:27`).
- **F15 [P2] Two owners of "needs a process":** `FerrisFramework/ferris-wasm/src/descriptor/mod.rs:281`
  (`needs_process()` over declarations) and
  `FerrisFramework/ferris-cli/src/commands/plugin_boot.rs:419-423`
  (`|| bundle_needs_process(...)`). The rule in AGENTS §2 is split across a crate
  boundary; an app that only ships fixtures is classified by the CLI, not by the
  descriptor.
- **F16 [P3]** `FerrisFramework/ferris-wasm/src/descriptor/tests/support.rs:1` — declared at
  `descriptor/tests/mod.rs:5` and contains only a doc comment.
- **F17 [P3]** `FerrisFramework/ferris-wasm/src/descriptor/mod.rs:32` `#[path = "network.rs"]` — the module is
  named `network_spec` because `descriptor_network` is imported as `network`
  (`:27`). The path attribute hides that the file is `network.rs`.
- **F18 [P3]** `FerrisFramework/ferris-wasm/src/lib.rs:1` `#![allow(unused_crate_dependencies)]` — with a
  six-concern root, the lint that would show which edge belongs to which
  fragment is off for the whole crate.
- **F19 [P3]** `runtime.rs:207-232` — `StreamLimits::default()` is 8 MiB/30 s
  while `RuntimeConfig::default().stream_limits()` is `usize::MAX/u64::MAX`
  (`:241-242`); the `Default` impl is used only by tests
  (`plugin/stream.rs:354,380,505`). Two "defaults" for one policy.
- **F20 [P3]** `FerrisFramework/ferris-wasm/src/setup.rs:27`
  `static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();` — a
  library that builds and keeps a 2-worker runtime, while
  `runtime.rs:713-722` silently does nothing when there is no ambient runtime.
  Two opposite runtime contracts in one crate; the composition root owns
  neither.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B / C |
|---|---|---|
| Operator approval | `FerrisFramework/ferris-wasm/src/trust.rs:401` (`GrantSet`, strings + `grants.toml`) | `FerrisFramework/ferris-wasm/src/host/grants.rs:255` (`GrantSet`, typed) and `:320` (`ApprovedGrants`) |
| Capability spelling | `FerrisFramework/ferris-wasm/src/host/grants.rs:115` (`Capability::name`) | `FerrisFramework/ferris-wasm/src/trust.rs:451` (`allows_capability(&str)`), `grants.toml` text |
| Budget per call kind | `FerrisFramework/ferris-wasm/src/runtime.rs:371-389` | `budget.rs:49-67` and `:99-119` |
| Route/auth/tls projection | `FerrisFramework/ferris-wasm/src/descriptor/network.rs:83-114` | `descriptor/json.rs:163-291` |
| Route kind | `descriptor/network.rs:48` (`RouteKind`) | generated `descriptor_network::RouteKind`; string in `json.rs:275-279` |
| "Needs a process" | `FerrisFramework/ferris-wasm/src/descriptor/mod.rs:281` | `FerrisFramework/ferris-cli/src/commands/plugin_boot.rs:419` |
| Console metrics schema | `FerrisFramework/ferris-wasm/src/metrics.rs:263` | `FerrisFramework/ferris-server/src/router/console.rs:182-190` (fills it) |
| Stream/response ceiling | `FerrisFramework/ferris-wasm/src/runtime.rs:199-232` | `FerrisFramework/ferris-server/src/plugin_process.rs:63` (`DEFAULT_TIMEOUT_MS = 30_000`) |
| Probe path resolution | `FerrisFramework/ferris-wasm/src/test_support.rs:41` | `FerrisFramework/ferris-wasm/tests/support/mod.rs` (documented duplicate, `test_support.rs:3-4`) |
| 404 decision | `FerrisFramework/ferris-wasm/src/error.rs:174-185` | `FerrisFramework/ferris-server/src/router/plugin_error.rs:30-32` |
| Scan gate application | `FerrisFramework/ferris-wasm/src/store/prepared.rs:205` (cached by sha256) | `FerrisFramework/ferris-wasm/src/plugin/instance.rs:216` (uncached path) — documented, but two call sites enforce one policy |

## 6. Proposed target structure

```
ferris-wasm/src/
  lib.rs                     # facade: ~30 names, all other modules private
  contract/mod.rs            # bindgen world + the WIT records consumers need
    bindings.rs              #   bindgen! (private expansion)
  runtime/mod.rs             # SharedRuntime, engine selection, epoch clock
    config.rs                #   RuntimeConfig: engine + stream policy only
    engine.rs                #   build_engine / opt-level / threads
    cache.rs                 #   cache_directory / prepare_cache_directory
    clock.rs                 #   ensure_epoch_clock
  budget.rs                  # CallKind + EpochBudget; reads config, owns the mapping
  sandbox/mod.rs             # scan_component, ComponentThreads, SharedMemoryScanError
    shared_memory/mod.rs     #   contract + constants  (was shared_memory.rs)
    shared_memory/scan.rs    #   payload walk
    shared_memory/tests.rs
  trust/mod.rs               # AppManifest, TrustStore, verify_package
    grant.rs                 #   GrantSet (approval) + predicates + grants.toml IO
    sign.rs                  #   feature = "sign": SigningKey, sign_manifest (CLI only)
    manifest.rs              #   canonical_bytes, from_package, verify_wasm_file
  descriptor/mod.rs          # accessors + needs_process
    network.rs               # NetworkSpec/RouteSpec — the only projection
    registries.rs
    method.rs
    tests/
  metrics/mod.rs             # AppMetrics registry
    wire.rs                  #   console DTOs (or move to ferris-server)
  error.rs                   # one taxonomy: WasmError { Backend(String), ... }
  http.rs                    # response-header policy (returns own types)
  tls.rs                     # outbound policy -> opaque config (no rustls in the signature)
  service_identity.rs
  setup.rs                   # temp: composition root hands the runtime in
```

Moves and visibility changes:

1. `lib.rs`: `pub(crate)` for `runtime`, `sandbox`, `trust`, `descriptor`,
   `metrics`, `service_identity`, `setup`; publish the items in §2 that have a
   real consumer and delete the dead aliases (`TrustManifest`,
   `OperatorGrantSet`, `ServiceIdentity`, `CallBudgets`, `StreamLimits`,
   `ComponentThreads`) or make them `pub(crate)`.
2. `runtime.rs` → `runtime/`; keep `engine`/`threaded_engine`/`engine_for`
   `pub(crate)`; move `event_outbox_*` to `store::OutboxPolicy` and
   `instances_per_app` to the pool.
3. `trust.rs` → `trust/` with `sign.rs` behind a `sign` feature the server does
   not enable; `GrantSet` becomes the single approval type consumed by
   `host::ApprovedGrants`.
4. `sandbox/shared_memory.rs` → `sandbox/shared_memory/mod.rs` (F6).
5. `component.rs` (core module wrapping, consumed only by `ferris-cli`) moves to
   `ferris-cli` or a `ferris-app-package` helper; `descriptor/json.rs` (dev
   endpoint payload) moves next to the route that serves it, or becomes a
   `#[derive(Serialize)]` on `DescriptorJson` fed by one projection.
6. `metrics::MetricsSnapshot` becomes a server type fed by
   `AppMetrics`/`AppMetricsSnapshot`; the runtime keeps counters only.

## 7. Risks and open questions

- **The `max_shared_memory_bytes` default (F7) cannot be decided here:** the
  code says unbounded, AGENTS says 64 MiB. Which one the contract owner wants
  determines whether `plugin/threads.rs:52` enforces anything by default.
- **Moving `runtime::engine` behind a test seam** removes the only way
  `ferris-server/src/server/tests.rs:203` builds an epoch probe; that test needs
  a replacement seam before the accessor can go private.
- **Splitting `trust.rs`** risks canonical-byte drift: `canonical_bytes`
  (`:300-318`) is signed by the CLI and verified by the host, so `manifest.rs`
  must stay the single implementation even if `sign.rs` moves.
- **`component.rs` removal** touches `ferris-cli` (`app/mod.rs:599,892,927`,
  `build.rs:8`) and the `wit-component` dependency; whether the CLI is allowed
  to own it is a product decision, not an audit one.
- **The setup runtime (F20)** should be injected by the composition root
  (`ferris-server`), but `PluginStore` construction is in another front and the
  current signature (`store/registry.rs:160`) does not take one; the change is
  cross-front.
- **`needs_process` (F15)** is the auto-detection rule in AGENTS §2; unifying it
  requires moving `bundle_needs_process` into the crate or the descriptor
  projection into the CLI, both touching a different front.
- **Not verified:** nothing here was compiled or executed. Line numbers are
  from the files as read; the scanner's over-approximation
  (`sandbox/shared_memory.rs:38-41`) and the second engine's instantiation
  behaviour are described from their tests, not from a run.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/budget.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/component.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/error.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/http.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/linkers.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/metrics.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/runtime.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/service_identity.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/setup.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/test_support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/tls.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/trust.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/json.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/method.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/network.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/registries.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/tests/json.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/tests/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/tests/process.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/tests/support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/tests/ui.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/descriptor/tests/workspaces.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/sandbox/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/sandbox/shared_memory.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/sandbox/shared_memory/scan.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/sandbox/shared_memory/tests.rs
