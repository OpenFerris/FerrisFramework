# ferris-wasm/host — architecture audit

Paths are repo-relative from `/home/stvll/environments/rust/ferris/`. Every
primary finding cites the full `FerrisFramework/...` path; shorthand such as
`host/state.rs` in the tables and secondary clauses means
`FerrisFramework/ferris-wasm/src/host/state.rs`.

## 1. Scope

`ferris-wasm/src/host/` is the seam between the component runtime and the
framework services. Its own module doc states the intent: "the [`HostApi`]
plugins call, the [`HostState`] the linker talks to, and the wire records both
exchange" (`FerrisFramework/ferris-wasm/src/host/mod.rs:1-3`). It is the
surface `ferris-server`, `ferris-appd` and the WIT bridges program against.

28 files, 7 724 lines (`wc -l` matches the manifest: 12 top-level files
including `grants/tests.rs`).

Wiring:

- `pub mod host` (`FerrisFramework/ferris-wasm/src/lib.rs:39`) and the bulk
  re-export at the crate root (`ferris-wasm/src/lib.rs:58-71`), so
  `ferris_wasm::Capability`, `StreamService`, `HostApi`, … are the names
  consumers actually use.
- `ferris-wasm` is a workspace member but **not** in `default-members`
  (`FerrisFramework/Cargo.toml`), so this slice is only built by
  `cargo check-cli` / `make check`.
- Producers of the seams live outside the crate: `ferris-server` registers
  `StreamService` (`ferris-server/src/plugin_net/mod.rs:75`),
  `ProcessService` (`ferris-server/src/plugin_net/mod.rs:84`),
  `PkiProvider` (`ferris-server/src/server/run.rs:137`),
  `RealtimeBroadcaster` (`ferris-server/src/router/build.rs:673`),
  `MethodResolver` (`ferris-server/src/router/method_bridge.rs:31`).
- `ferris-appd` implements the trait for the RPC half
  (`ferris-appd/src/remote.rs:184`) and builds the store data
  (`ferris-appd/src/worker.rs:41`).

The slice is one crate-internal module tree; nothing here is a vertical. The
debt is that the published contract and the runtime's private machinery share
the same module and the same `pub` list.

## 2. Published API surface

| Item | Where | Disposition | Consumers (`grep -rn`) |
|---|---|---|---|
| `trait HostApi` (82 methods) | `host/api.rs:22` | `pub`, default bodies answer `BridgeError::unsupported` | `host_impl/api_impl.rs:18` (`RealHostApi`), `host/null.rs:22` (`NullHost`), `ferris-appd/src/remote.rs:184` (`RemoteHostApi`) |
| `struct HostState` | `host/state.rs:137`, re-exported `host/mod.rs:39` | `pub`; wasmtime `Store` data + WASI ctx | `ferris-appd/src/worker.rs:41` (as `RealHostState`), `ferris-wasm/tests/p3_wasi.rs:61` |
| `struct MeasuredLimits` | `host/state.rs:24`, `host/mod.rs:39` | `pub`; `ResourceLimiter` impl | `host/state.rs` only |
| `enum Capability` (21 variants) | `host/grants.rs:41` | `pub` | `ferris-server/src/plugin_net/streams/datagram/policy.rs:4`, `plugin/exports.rs:188,205` |
| `struct GrantSet` (manifest request) | `host/grants.rs:255` | `pub` | `plugin/pool.rs:67,645`, `plugin/exports.rs:208` |
| `struct ApprovedGrants` | `host/grants.rs:320` | `pub` **only** via `ferris_wasm::host::…` (absent from the crate-root list) | `host/state.rs` only |
| `trait RealtimeBroadcaster` | `host/globals.rs:15` | `pub` | `ferris-server/src/sse.rs:113` |
| `trait NotificationSender` | `host/globals.rs:27` | `pub` | **no implementation in either workspace** (see F14) |
| `trait SmsPort`, `SmsReceipt` | `host/globals.rs:53,38` | `pub` | `host_impl/sms.rs:121` |
| `trait MethodResolver` | `host/globals.rs:69` | `pub` | `ferris-server/src/router/method_bridge.rs:31` |
| `trait PkiProvider` | `host/globals.rs:143` | `pub` | `ferris-server/src/pki.rs:355` |
| `trait StreamService` (+ datagram/DNS defaults) | `host/globals.rs:186` | `pub` | `ferris-server/src/plugin_net/streams/service.rs:58` |
| `trait ProcessService` | `host/globals.rs:390` | `pub` | `ferris-server/src/plugin_process.rs:461` |
| `host::log::{validate, write, is_level, LEVELS}` | `host/log.rs:24,41,64,10` | `pub mod log` | `host/null.rs:154`, `host_impl/api_impl.rs` |
| Wire records (`DocRecord`, `Request`, `Response`, `StreamInfo`, `DnsZone`, `ProcessSpec`, …) | `host/types.rs` | `pub` | `ferris-server/src/plugin_net/streams/mod.rs:162` (`StreamInfo`), `plugin/*`, `store/*` |
| `HostError`, `BridgeError`, `classify_host_error` | `host/error.rs:11,44,82` | `pub` | `host_impl/*` |
| `host_features`, `host_has_feature`, `HostFeatures` | `host/features.rs:36,47,28` | `pub` | `host/imports/platform.rs:70` only |
| `NullHost` | `host/null.rs:19` | `pub` | `ferris-wasm/tests/p3_wasi.rs:71`, `store/*` tests |

Two published names mean different things and are documented as such:
`GrantSet` (the runtime capability set, `host/grants.rs:255`) vs
`OperatorGrantSet` (the `grants.toml` file, `ferris-wasm/src/trust.rs:401`),
separated by the crate-root comment at `ferris-wasm/src/lib.rs:88-92`.

## 3. Internal structure map

```
host/                          7 724 lines total
├── mod.rs            48   re-export list only; the module's public surface
├── api.rs           689   trait HostApi: 12 service families in one trait
├── types.rs       1 077   41 wire records/enums (documents, queries, HTTP,
│                          streams, datagrams, DNS, process, schema, context)
├── state.rs         953   HostState: store data + WASI mount + grant gate +
│                          host matcher + 290 lines of tests
├── conversions.rs   682   WIT record <-> host record (all `From`/`from_wit`)
├── cache.rs         498   process-wide per-app cache (implementation, not a seam)
├── globals.rs       436   six `OnceLock`/`RwLock` seams + their traits
├── grants.rs        420   Capability / GrantSet / ApprovedGrants
├── null.rs          342   rejecting HostApi default
├── log.rs           200   level validation + one tracing event
├── error.rs         164   HostError taxonomy + classify + to_wit_error
├── features.rs       78   adapter over `ferris_core::host_features`
├── grants/tests.rs  166   (folder holding only a test module)
└── imports/       1 971   15 files, one WIT interface each
    ├── mod.rs       150   `Call`, `with_state`, `classify`, `bridge`
    ├── data.rs      572   documents (list/get/write/apply/count/aggregate)
    ├── data_refs.rs 180   `$ref` / name-vs-ref validation
    ├── http.rs      163   egress gate + TLS material resolution
    ├── datagrams.rs 128   UDP/raw
    ├── streams.rs   130   byte streams
    ├── platform.rs  130   identity, grants, features, context, log
    ├── jobs.rs      120   schedules and one-shot jobs
    ├── config.rs     77   non-secret config
    ├── pki.rs        69   CSR signing
    ├── process.rs    66   host programs
    ├── dns.rs        64   authoritative zones
    ├── events.rs     57   pubsub + notifications
    ├── cache.rs      52   app cache
    └── markers.rs    13   empty `Host` impls for the data-only interfaces
```

Three different kinds of code live in one module: the **contract**
(`api`, `types`, `grants`, `globals`, `error`, `features`, `log`), the
**runtime's private machinery** (`state`, `cache`, `conversions`,
`imports/`), and a **rejecting implementation** (`null`).

## 4. Findings

No P0. The module is a real seam — one `HostApi`, one error taxonomy, one
grant model, and every bridge funnels through `HostState::require` — but the
published contract is entangled with the wasmtime store, `platform.grants`
contradicts its own WIT record, and the operator approval is re-read and
re-enforced outside this module.

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | contract-drift | `host/imports/platform.rs:53` | `platform.grants` returns the intersection; the WIT record says primordial+declared |
| F2 | P1 | layering | `host/mod.rs:39` | the wasmtime store type is part of the crate's public API |
| F3 | P1 | fragmentation | `host/state.rs:315` | 953-line file mixing store data, WASI mount, grant gate and host matcher |
| F4 | P1 | duplication | `ferris-server/src/plugin_process.rs:690` | `process` approval re-implemented with the opposite (fail-open) default |
| F5 | P2 | duplication | `host/grants.rs:341` | `grants.toml` is read at four sites with three policies |
| F6 | P2 | fragmentation | `host/grants.rs:420` | `grants.rs` + `grants/` mixed layout |
| F7 | P2 | docs-drift | `host/imports/datagrams.rs:5` | "declaring one is both the request and the grant" contradicts WIT and `grants.rs` |
| F8 | P2 | duplication | `host/state.rs:644` | the allowed-hosts matcher exists three times, one copy per layer |
| F9 | P2 | contract-drift | `host/imports/platform.rs:84` | `platform.features` infers `udp`/`raw-sockets`/`dns-server` from a transport registration |
| F10 | P2 | error-handling | `host/null.rs:28` | `NullHost` answers `internal` for most services, `unsupported` for sockets |
| F11 | P2 | fragmentation | `host/api.rs:22` | one flat 82-method trait for 12 WIT interfaces |
| F12 | P2 | docs-drift | `host/cache.rs:4` | the documented "hard ceiling" is `usize::MAX`/`u32::MAX` |
| F13 | P2 | dead-code | `ferris-wasm/src/trust.rs:451` | capability names are free strings; `Capability::from_name` has no production caller |
| F14 | P2 | dead-code | `host/globals.rs:114` | `NotificationSender` has no implementation and its installer has no caller |
| F15 | P3 | dead-code | `host/error.rs:59` | `BridgeError::Timeout` is never constructed |
| F16 | P3 | coupling | `host/globals.rs:79` | six once-only seams, one replaceable one |
| F17 | P3 | naming | `host/mod.rs:20` | three visibility levels for sibling modules |
| F18 | P3 | dead-code | `host/api.rs:37` | trait methods with no WIT caller |
| F19 | P3 | coupling | `host/api.rs:621` | the plugin contract carries concrete Core types |
| F20 | P3 | docs-drift | `host/state.rs:179` | the `threads` invariant is documented here, enforced elsewhere |

- **F1 [P1] contract-drift — `platform.grants` reports the effective set, the WIT record says the declared set** — `FerrisFramework/ferris-wasm/src/host/imports/platform.rs:53`
  Quote: `        with_state(accessor, |state| Ok(state.effective_grants().to_wit()))`
  Problem: `effective_grants` (`host/state.rs:395-403`) filters `Capability::ALL` through `require`, so a declared-but-unapproved specific capability is **dropped**. The record it fills says the opposite: "A specific capability also needs the operator's approval in `grants.toml`: it can appear here and still fail the call with `permission-denied` when the operator did not approve it" (`ferris-wasm/wit/ferris.wit:219-221`), and the `capability` doc repeats "primordial plus the declared specific capabilities" (`:143-144`). The bridge comment even states the code's choice as if it were the contract: "a declared-but-unapproved capability must not appear here" (`imports/platform.rs:49-52`).
  Why: the WIT is the published contract and `grants` exists so "a guest can branch instead of probing for failures" (`ferris.wit:221-222`). Under the code, a guest that branches on `grants` silently loses a surface it declared and the operator simply has not approved yet, instead of receiving the documented `permission-denied`. Two guests written against the two readings disagree, and the test `effective_grants_intersect_the_manifest_with_the_approval` (`host/state.rs:754-775`) pins the undocumented behaviour.
  Fix: pick one and make the WIT say it. Either return the declared set and let the call deny (WIT as written) or make the record's doc say "the set that will actually be honoured" and add a `denied` field the guest can read. One test must assert the WIT text.

- **F2 [P1] layering — the published contract re-exports the wasmtime store data** — `FerrisFramework/ferris-wasm/src/host/mod.rs:39`
  Quote: `pub use state::{HostState, MeasuredLimits};`
  Problem: `HostState` is the `wasmtime::Store` data: it owns `WasiCtx`, `ResourceTable`, a `StoreLimits` wrapper and the preopen (`host/state.rs:8-10,137-183,185-192,315-361`). It is re-exported at the crate root (`ferris-wasm/src/lib.rs:58-71`), aliased as `RealHostState` (`host_impl/state.rs:14`), built by `ferris-appd` (`ferris-appd/src/worker.rs:41`) and by integration tests that then drive `mount_world`/`limits_mut` themselves (`ferris-wasm/tests/p3_wasi.rs:61-71`).
  Why: a wasmtime bump, a switch of the WASI flavour or a change to the preopen scheme is a breaking change for every embedder, even though none of them asked for the store — they asked for the services. The module that is supposed to publish "traits, typed records and grants" instead publishes the runtime's private state machine, and `set_limits`/`limits_mut`/`mount_world` let an outside caller re-shape the sandbox (`host/state.rs:255-262,315`).
  Fix: keep the store type in `host_impl` (where `RealHostState` already is) and publish nothing but `HostApi`, the records, the grants and the seam traits from `host`. Embedders that need to build a store get one constructor (`PluginStore`) plus the observability accessors (`memory_gauge`), not the whole struct.

- **F3 [P1] fragmentation — `state.rs` is four modules in one 953-line file** — `FerrisFramework/ferris-wasm/src/host/state.rs:315`
  Quote: `    pub fn mount_world(&mut self) -> wasmtime::Result<()> {`
  Problem: one file holds the resource ceiling and its `ResourceLimiter` impl (24-98), the store data (137-183), the WASI mount and world creation (296-361), the grant/approval state machine (381-460, 522-639), the pubsub and secret-key enforcement (462-520), the host allow-list matcher (642-655) and 290 lines of tests (663-953). `mount_world` is the clearest symptom: the capability gate, the filesystem boundary and the WASI context all meet in one method.
  Why: the README's rule (§1.4/§2) makes a 600+ line file with several concerns a folder. Grant policy is the module's security core and it currently cannot be read, reviewed or tested without the wasmtime store; conversely the store cannot be replaced without touching the policy.
  Fix: see §6 — `state/` with `limits.rs`, `mod.rs` (store data + accessors), `world.rs` (mount), `grants.rs` (require / require_http_host / effective set).

- **F4 [P1] duplication — the `process` approval is enforced twice, with opposite defaults** — `FerrisFramework/ferris-server/src/plugin_process.rs:690`
  Quote: `        return Ok(());`
  Problem: the bridge already gates the call (`host/imports/process.rs:26` → `HostState::require(Capability::Process)`, fail-closed). The server's supervisor then re-reads `grants.toml` on its own (`plugin_process.rs:687-711`) and, when the file is absent, **allows** the run — documented as "A world without the file predates trusted installs (or is a test), so the policy and the world boundary remain the only gates, exactly as before" and asserted by `the_operator_grant_is_what_admits_a_bin` ("no grants.toml keeps the pre-trust behaviour", `:804-807`). `host/grants.rs:28-30` says the reverse for the same capability: "A missing `grants.toml` therefore fails **closed for specific capabilities only**". The two also read different candidates: `ApprovedGrants::load` tries `<app>/grants.toml` then `<app>/world/grants.toml` (`host/grants.rs:341-345`), the server only `world.join(GRANTS_FILE)` (`plugin_process.rs:688`).
  Why: two owners for one responsibility, with contradictory fail-open/fail-closed defaults and two file-resolution policies. `HostState::require` is `pub(crate)` (`host/state.rs:548`), so the server *cannot* reuse the single gate — the duplication is forced by the visibility choice, which is the architectural defect.
  Fix: publish one approval object + one gate (`ApprovedGrants::load` + a public `HostState::require`-equivalent, or a free `grants::require(&ApprovedGrants, Capability, plugin)`), delete `check_process_grant`, keep only the `process_bins` allow-list in the server (that part *is* server policy).

- **F5 [P2] duplication — `grants.toml` is loaded at four sites with three policies** — `FerrisFramework/ferris-wasm/src/host/grants.rs:341`
  Quote: `    pub fn load(app_dir: &Path) -> Result<Self, TrustError> {`
  Problem: the same file is parsed by `host/grants.rs:341` (root, then `world/`, missing = empty approval), `ferris-wasm/src/service_identity.rs:49` (`world/grants.toml` only, for service roles), `ferris-server/src/plugin_process.rs:692` (`world/` only, missing = allow) and `ferris-cli/src/commands/app/mod.rs:361` (app dir, for re-install). `TrustError` is handled differently at each (error vs default vs allow).
  Why: one file, one format (`trust::GrantSet`), four readers that can disagree about which candidate wins and what "absent" means. Changing the layout means finding four call sites that no type system links.
  Fix: one `ApprovedGrants::load` that every consumer calls (service identity can use its `grant_set()`), and a single documented candidate order.

- **F6 [P2] fragmentation — `grants.rs` and `grants/` coexist** — `FerrisFramework/ferris-wasm/src/host/grants.rs:420`
  Quote: `mod tests;`
  Problem: `host/grants.rs` (420 lines) plus `host/grants/tests.rs` (166 lines). The README's layout rule (§2) forbids `Name.rs` + `Name/` in the same directory and names this exact pattern.
  Why: it hides where the module lives; a reader sees `grants.rs` and has to know that a sibling folder also belongs to it.
  Fix: `grants/mod.rs` + `grants/tests.rs`, or keep the tests inline in `grants.rs` like every other file in this module (`state.rs:663`, `cache.rs:330`, `log.rs:68`).

- **F7 [P2] docs-drift — two bridges claim a declaration is the grant** — `FerrisFramework/ferris-wasm/src/host/imports/datagrams.rs:5`
  Quote: `//! opens the descriptor, so declaring one is both the request and the grant.`
  Problem: the same claim is in `host/imports/process.rs:3-4` ("`process` is specific: … declaring it is the request and the grant"). Both contradict the WIT ("Specific: declare it **and** have the operator approve it", `ferris-wasm/wit/ferris.wit:153`), the AGENTS contract ("a declaration alone is only the request"), `host/grants.rs:20-22` and the actual code path (`datagrams.rs:29` calls `state.require(Capability::Udp)`, which enforces both halves at `host/state.rs:548-563`).
  Why: a future maintainer who trusts the module header will "simplify" the gate to the manifest set — exactly the regression the comment at `host/imports/http.rs:44-47` says was already fixed once.
  Fix: say "declaring it is the request; `grants.toml` is the grant", as `host/imports/http.rs` already does.

- **F8 [P2] duplication — the `*.suffix` host matcher exists three times** — `FerrisFramework/ferris-wasm/src/host/state.rs:644`
  Quote: `/// and the transport enforces. Duplicated from the transport's matcher because`
  Problem: identical bodies at `host/state.rs:646-655` (`declared_host`), `host_impl/http/policy.rs:114-124` (`host_in`) and `ferris-server/src/plugin_net/egress.rs:105-115` (`host_in`). The comment justifies one copy as "must not depend on the server-side HTTP stack"; two of the three copies are in the *same crate*.
  Why: this is an authorization rule ("exact or `*.suffix`, case-insensitive"). Three implementations mean a future wildcard case (`*.a.b`, IDNA, trailing dot) can be added to the gate but not to the transport, producing a gate/transport mismatch in one direction.
  Fix: one `pub(crate) fn host_in` in a crate module both layers already share (`http.rs` or `host/types.rs`), re-exported for `ferris-server`; the server's copy becomes a re-export.

- **F9 [P2] contract-drift — `platform.features` advertises datagram surfaces from a byte-stream registration** — `FerrisFramework/ferris-wasm/src/host/imports/platform.rs:84`
  Quote: `            if crate::host::stream_service().is_some() {`
  Problem: any registered `StreamService` makes the host report `udp`, `raw-sockets` **and** `dns-server` (`:85-88`), even though those methods are optional defaults that answer `unsupported` (`host/globals.rs:231-360`). The comment two lines above states the rule this breaks: "a process that never registered them answers `unsupported`, so it must not advertise the surface either" (`:82-83`). The same file's doc calls the list "what the **running** host compiled" (`host/features.rs:1-2`), yet three names come from a runtime `Some` and `threads` from an engine flag.
  Why: the WIT makes this a hard requirement: "a host that cannot serve one omits any corresponding entry and answers `unsupported`" (`ferris-wasm/wit/ferris.wit:1007-1010`), where `process`, `udp`, `raw-sockets` and `dns-server` must each reflect an existing surface. Today it holds only because `ferris-server`'s `ServerStreams` happens to override all three (`plugin_net/streams/service.rs:238,242,260,278`); any other `StreamService` (the `ferris-appd` worker, a test transport, a future TLS-only transport) advertises sockets it will refuse.
  Fix: make the seam declare what it carries (`StreamService::supports() -> SurfaceSet`, or split the trait into `ByteStreams`/`Datagrams`/`Dns`), and advertise exactly that.

- **F10 [P2] error-handling — `NullHost` uses two different failure classes for "no backend"** — `FerrisFramework/ferris-wasm/src/host/null.rs:28`
  Quote: `        anyhow::bail!("docstore service is not enabled in this runtime")`
  Problem: 45 services use `anyhow::bail!`, which `classify_host_error` maps to `HostError::Internal` → WIT `internal` → HTTP 500 (`host/error.rs:114,162`). Sockets, DNS and process use `BridgeError::unsupported` → WIT `unsupported` → 501 (`null.rs:222-303`). For the *same* condition the trait's own default already answers `unsupported` (`host/api.rs:25`), so `NullHost` is not only inconsistent with itself, it is less correct than the default it overrides.
  Why: the contract documents `unsupported`/`unimplemented` as "this host has no such surface" and maps them to 501 (`host/error.rs:35-42,147-150`). A guest that retries on 500 or alerts an operator on `internal` sees a broken host where the truth is "this build has no docstore".
  Fix: delete the overrides that only repeat the default; where `NullHost` must say something, return `BridgeError::unsupported` uniformly. Add a test that every `NullHost` method answers `unsupported`/`unimplemented`.

- **F11 [P2] fragmentation — one flat trait for twelve interfaces** — `FerrisFramework/ferris-wasm/src/host/api.rs:22`
  Quote: `pub trait HostApi: Send + Sync + 'static {`
  Problem: 689 lines, 82 methods (73 `async`), grouped only by comment banners (`// -- docstore`, `// -- pubsub`, `// -- streams`, `// -- datagrams`, `// -- dns`, `// -- host programs`, `// -- pki`, …). The WIT defines twelve callable interfaces; the host seam collapses them into one implementor, and `RealHostApi`'s bodies are spread over seventeen modules under `host_impl/` (`docstore.rs`, `query.rs`, `aggregate.rs`, `schema.rs`, `identity.rs`, `scheduler.rs`, `streams.rs`, `pki.rs`, `process.rs`, `pubsub.rs`, `cache.rs`, `config.rs`, `notification.rs`, …), each implementing one slice of the same trait.
  Why: every implementor (including `ferris-appd`'s RPC client, `ferris-appd/src/remote.rs:184`) must accept the whole surface, so the trait cannot express "this host carries no sockets" — F9 is a direct consequence.
  Fix: split by interface (`DocstoreApi`, `StreamApi`, `DnsApi`, `ProcessApi`, `PkiApi`, `ConfigApi`, `JobApi`, `PubsubApi`, `NotifyApi`, `IdentityApi`, `CacheApi`, `SchemaApi`) and let `HostState` hold `Arc<dyn …>` per family with a `NullX` default. No implementor changes its behaviour; each host opts in by family.

- **F12 [P2] docs-drift — the cache's "hard ceiling" is not a ceiling** — `FerrisFramework/ferris-wasm/src/host/cache.rs:4`
  Quote: `//! a hard ceiling on key, value, TTL and per-app memory. The store is shared by`
  Problem: every ceiling is the type maximum: `MAX_KEY_BYTES`/`MAX_VALUE_BYTES`/`MAX_ENTRIES_PER_APP`/`MAX_BYTES_PER_APP = usize::MAX` (`:30-42`), `MAX_TTL_SECONDS = u32::MAX` (`:36`). The `validate_*` functions therefore never fail on size, and the comment above each constant says so ("the cache is not resource-capped"), contradicting the header. The eviction loop (`:232-237`) is dead for the same reason.
  Why: a guest can fill host memory with one namespace; the module documents the opposite, so the operator's expectations and the audit trail are wrong. No test asserts a cap because none can fire: `set_get_delete_and_clear_round_trip` (`:335-356`) and `the_byte_total_tracks_insert_overwrite_and_delete` (`:444-467`) only exercise values orders of magnitude below `usize::MAX`.
  Fix: either state "unbounded, bounded only by the process" in the header and delete the dead validation/eviction, or set real defaults (e.g. 1 MiB per app) as the WIT `cache` doc claims ("Capacity pressure is eviction", `host/api.rs:519-522`).

- **F13 [P2] dead-code — capability names are free strings and the parser has no production caller** — `FerrisFramework/ferris-wasm/src/trust.rs:451`
  Quote: `    pub fn allows_capability(&self, capability: &str) -> bool {`
  Problem: `trust::GrantSet.capabilities` is `Vec<String>` (`trust.rs:396-408`) compared with `==`; nothing validates a name against `Capability::ALL` (21 variants, `host/grants.rs:88-110`). `Capability::from_name` (`host/grants.rs:143`) is the parser that could do it, and its only call sites are its own test (`host/grants/tests.rs:55-59`).
  Why: `grants.toml` is operator-authored. A typo (`docstore-writ`, `streams_listen`) is silently accepted at parse time and surfaces as "not approved" at call time, i.e. the operator is told the wrong thing, and the denial message (`host/state.rs:568-588`) cannot distinguish "you did not approve this" from "you typed it wrong". It also means the capability vocabulary exists as strings in three places (WIT enum, `Capability::name`, the TOML) with no type linking the third.
  Fix: validate on load (`from_name(entry).ok_or(TrustError::UnknownCapability)`), and use `from_name` in `allows_capability`'s caller so an unknown name is a load error. That makes `from_name` live and the TOML closed.

- **F14 [P2] dead-code — `NotificationSender` is a published seam with no implementation** — `FerrisFramework/ferris-wasm/src/host/globals.rs:114`
  Quote: `pub fn set_notification_sender(sender: std::sync::Arc<dyn NotificationSender>) -> bool {`
  Problem: `grep -rn "impl NotificationSender" .` returns nothing, and `grep -rn "set_notification_sender(" --include='*.rs' .` returns only the definition and the two re-exports (`host/mod.rs:33`, `lib.rs:68`). Meanwhile `notifications` is **primordial** (`host/grants.rs:171`), so every guest holds it and `events.notify(channel="email"|"webhook"|"all")` always ends in "the host has no notification sender configured" (`host_impl/notification.rs:43-46,59-62`).
  Why: a primordial capability whose only backend is unwired contradicts the split's premise (primordial = "the services an app needs to exist", `host/grants.rs:24-27`). The host is honest at the call, but the seam is dead surface published to `ferris-server`, and `platform.features` does not report `notifications` as missing.
  Fix: wire it from the email vertical (or `ServerRole` boot) and assert the installer was called when the role runs; or demote `notifications` to a specific capability whose absence is reported by `platform.features`.

- **F15 [P3] dead-code — `BridgeError::Timeout` is never constructed** — `FerrisFramework/ferris-wasm/src/host/error.rs:59`
  Quote: `    Timeout(String),`
  Problem: `grep -rn "BridgeError::Timeout(" ferris-wasm/src` returns only the two match arms in `classify_host_error` (`error.rs:91,105`); no constructor and no `Timeout` builder (only `unimplemented`/`unsupported` exist, `error.rs:62-74`).
  Why: a variant the classifier promises but nothing can raise; either a host timeout is not classified (it falls to `internal`) or the variant is speculative.
  Fix: add `BridgeError::timeout()` and use it where a deadline fires, or delete the variant and let `HostError::Timeout` come from `ferris_core::JobError::Timeout` only.

- **F16 [P3] coupling — six once-only seams, one replaceable** — `FerrisFramework/ferris-wasm/src/host/globals.rs:79`
  Quote: `static REALTIME: std::sync::OnceLock<std::sync::Arc<dyn RealtimeBroadcaster>> =`
  Problem: `REALTIME`, `NOTIFY`, `SMS`, `PKI`, `STREAMS`, `PROCESS` are `OnceLock` (first installer wins, later calls return `false`), while `METHOD_RESOLVER` is a `RwLock` precisely because "a hot reload or a second router must re-point the bridge at its own registry" (`:93-100`).
  Why: the same argument applies to every seam — `ferris dev` and the test harness both build routers in one process, and the second registration is silently ignored (`ferris-server/src/router/build.rs:673-678` logs only on success).
  Fix: one registration mechanism for all (replaceable `RwLock`, or a `OnceLock` plus an explicit `_replace` variant) and one rule about what wins.

- **F17 [P3] naming — three visibility levels for sibling modules** — `FerrisFramework/ferris-wasm/src/host/mod.rs:20`
  Quote: `pub mod log;`
  Problem: `pub mod log` (`:20`), `pub(crate) mod cache` (`:13`), `mod …` for the other ten (`:12-23`). `host/cache.rs` even carries `#![allow(clippy::redundant_pub_crate)]` to keep its items `pub(crate)` (`cache.rs:19-21`).
  Why: the module's own contract cannot be read from the declarations; a reader must open each file to learn what is published.
  Fix: after F2, `mod` everything except what `mod.rs` deliberately re-exports, and let the `pub use` list be the whole public surface.

- **F18 [P3] dead-code — trait methods with an implementation but no WIT caller** — `FerrisFramework/ferris-wasm/src/host/api.rs:37`
  Quote: `    async fn docstore_get(&self, doctype: &str, name: &str) -> Result<DocRecord> {`
  Problem: no bridge calls `docstore_get` (the bridge uses `docstore_get_many`, `imports/data.rs:69`) or `schema_get_doctype` (`api.rs:563`; the bridge uses `docstore_doctype_json`/`schema_list_doctypes`, `imports/data.rs:350,370`), yet both are implemented (`host_impl/api_impl.rs:29,378`) and published.
  Why: every trait method is a commitment for the three implementors (`RealHostApi`, `NullHost`, `RemoteHostApi`); two of them exist only because they were once needed.
  Fix: delete both, or call them from a bridge so they are part of the contract under test.

- **F19 [P3] coupling — the plugin contract carries concrete Core types** — `FerrisFramework/ferris-wasm/src/host/api.rs:621`
  Quote: `    fn set_current_user(&self, user: Option<ferris_auth::User>) {`
  Problem: `HostApi` also takes `ferris_document::AppCommandScope` (`api.rs:5,131`) and returns `ferris_core::ClientIdentity` (`api.rs:685`, `types.rs:40`). `types.rs:3-4` claims the trait "stays free of the generated WIT records" — true — but it is not free of `ferris-auth`/`ferris-document`, so a change to either is a change to the plugin host contract.
  Why: `host/` is the crate's most stable surface; every Core type in a signature widens the blast radius of a Core refactor into the WIT-adjacent seam.
  Fix: express the identity as the existing wire record (`UserContext`) and the scope as a host record (`struct AppCommand { app, key, payload_hash, ttl_seconds }`) converted in `host_impl` — the conversion already exists in spirit at `imports/data.rs:412-435`.

- **F20 [P3] docs-drift — the `threads` invariant is documented on the state, enforced elsewhere** — `FerrisFramework/ferris-wasm/src/host/state.rs:179`
  Quote: `    /// store that never saw an engine (a tool, a unit test), which keeps the`
  Problem: the field doc says `threads_supported = false` "keeps the grant out of `platform.grants` and `threads` out of `platform.features`" (`:176-181`), but `effective_grants` (`:395-403`) never reads `threads_supported`; the filter lives in `plugin/exports.rs:200-206`, and `platform.features` reads the flag separately (`imports/platform.rs:77`).
  Why: three places must agree for the documented invariant to hold, and the one that documents it is not one of the two that enforce it.
  Fix: move the filter into `GrantSet::for_declaration`/`effective_grants` (pass `threads_supported`), so the invariant is true where it is written.

## 5. Duplication and overlapping ownership

| Concept | Owners | Divergence |
|---|---|---|
| The effective grant | `host/state.rs:395` (`effective_grants`, intersection), `host/imports/platform.rs:53` (projection), `ferris-wasm/wit/ferris.wit:216-227` (declared set) | WIT and code disagree (F1) |
| Operator approval file `grants.toml` | `host/grants.rs:341`, `service_identity.rs:49`, `ferris-server/src/plugin_process.rs:692`, `ferris-cli/src/commands/app/mod.rs:361` | 4 readers, 3 candidate orders, 2 absent-file policies (F5) |
| `process` capability gate | `host/state.rs:548` (`require`, fail-closed) and `ferris-server/src/plugin_process.rs:687` (fail-open) | opposite defaults, different candidates (F4) |
| Capability vocabulary | `ferris.wit:147-213` (enum), `host/grants.rs:115-139` (`name()`), `trust.rs:396-408` (free strings in TOML) | no validation links the third (F13) |
| `allowed-hosts` matcher | `host/state.rs:646`, `host_impl/http/policy.rs:114`, `ferris-server/src/plugin_net/egress.rs:105` | 3 identical bodies (F8) |
| "No backend" failure | `host/api.rs:25` (`unsupported`), `host/null.rs:28` (`internal`), `host/null.rs:224` (`unsupported`) | same condition, two classes (F10) |
| Feature surface | `host/features.rs:36` (Core registry), `host/imports/platform.rs:69-92` (adds `threads`, sockets, process) | 4 of the names come from `Some`/flags, not the registry (F9) |

Also note what is already right and must not be disturbed:

- one gate: every bridge calls `HostState::require` before the service
  (`host/imports/*.rs`, 56 call sites), and it is the only place a capability
  is checked (`host/state.rs:548-563`);
- one error taxonomy: `classify_host_error` + `to_wit_error` are the single
  mapping from any host failure to the WIT variant (`host/error.rs:82-164`),
  and the bridges use them exclusively (`imports/mod.rs:53-61`);
- one record conversion: every WIT↔host conversion is in `conversions.rs`, so a
  WIT field change is one compile error (its own doc, and the exhaustive
  `match`es at `:49-61,104-113,135-143,236-242,380-392`);
- the grants split itself (manifest request vs operator approval, fail-closed
  for specific capabilities) is the contract's design and is tested
  (`host/grants/tests.rs`, `host/state.rs:663-953`);
- `types.rs` redacts payloads and key material in its `Debug` impls
  (`:187-201,607-644`) — keep that when splitting.

## 6. Proposed target structure

```text
host/                       the published contract only
├── mod.rs                  re-exports; no `pub use` of runtime types
├── api/
│   ├── mod.rs              `HostApi` as the union of the family traits
│   ├── docstore.rs         documents/query/apply/schema
│   ├── egress.rs           http + streams + datagrams + dns
│   ├── platform.rs         identity, config, cache, jobs, pubsub, notify, pki, process
│   └── records.rs          or keep `types/`
├── types/                  split by family, ~1 file per 250 lines
│   ├── mod.rs  documents.rs  http.rs  streams.rs  datagrams.rs  dns.rs
│   ├── process.rs  schema.rs  context.rs
├── grants/
│   ├── mod.rs              `Capability`, `GrantSet`, `ApprovedGrants`
│   └── tests.rs
├── globals.rs              one registration mechanism
├── error.rs  features.rs  log.rs  null.rs
host_impl/                  the runtime (moves out of `host/`)
├── state/                  limits.rs  mod.rs  world.rs  grants.rs
├── cache.rs  conversions.rs
└── imports/                unchanged (submodule of the runtime, not of the contract)
```

Concrete moves and visibility changes, no code:

1. Move `state.rs`, `cache.rs`, `conversions.rs` and `imports/` under
   `host_impl/`; `host/state.rs` becomes `host_impl/state/` split as above
   (limits / store data / world mount / grant gate) — F2, F3.
2. Stop re-exporting `HostState`/`MeasuredLimits` from `host/mod.rs`; publish
   `RealHostState` from `host_impl` only, plus the accessors embedders need
   (`memory_gauge`, `has_world`) — F2.
3. `grants.rs` → `grants/mod.rs` + `grants/tests.rs` — F6.
4. Make `require`/`require_http_host` reusable outside the crate (free
   functions over `&ApprovedGrants` + `&GrantSet`), and delete
   `plugin_process::check_process_grant` — F4.
5. One `ApprovedGrants::load` call path for `service_identity` and the
   `process` supervisor — F5.
6. Split `HostApi` into the family traits and give `HostState` one
   `Arc<dyn X>` per family so a host can implement a subset — F9, F11.
7. One `host_in` matcher in a shared module; `host_impl` and `ferris-server`
   import it — F8.
8. Decide `platform.grants` and edit whichever side is wrong (WIT or
   `effective_grants`) plus the one test — F1.

## 7. Risks and open questions

- **F1 is a contract decision, not a refactor.** Returning the declared set
  (WIT as written) makes `platform.grants` a request list; returning the
  intersection (code today) makes it a capability answer. Guests already built
  against either reading exist only outside this repo, so the owner must
  choose; the WIT text, `host/state.rs:387-393`, `imports/platform.rs:49-53`
  and the test `effective_grants_intersect_the_manifest_with_the_approval` all
  have to change together.
- **F4 touches `ferris-server`.** Deleting `check_process_grant` is a
  behaviour change for a world with no `grants.toml` (today: runs; after: the
  bridge denies). That is the documented intent for a specific capability
  (`host/grants.rs:28-30`), but it is a compatibility break for any install
  that predates approvals; only the owner can confirm the fail-closed switch
  is acceptable (AGENTS §5 says it is, greenfield).
- **`ferris-appd` complies `HostApi` over RPC** (`ferris-appd/src/remote.rs:184`).
  Splitting the trait (F11) changes the RPC surface if the worker proxies the
  families separately; today one proxy forwards a flat enum of calls. That
  crate is outside this front and must be read before the split.
- **What `HostFeatures` should report** is not decidable here: three names are
  runtime registrations (F9), one is an engine flag, the rest come from
  `ferris_core::host_features` (installed by `ferris-server`). The registry's
  owner (Core) must decide whether the set is "compiled" or "available".
- **Not verified:** whether any out-of-tree guest or embedder depends on
  `HostState`/`MeasuredLimits` being at `ferris_wasm::host` (F2); whether the
  `ferris-cli` `app install` path validates capability names before writing
  `grants.toml` (it compares against the manifest's `GrantSet`, so a typo in a
  `--grant` value is rejected — `ferris-cli/src/commands/app/mod.rs:224-240` —
  but a hand-edited file is not validated, F13); and whether `ferris dev`
  rebuilds more than one router in one process (the F16 impact).
- **Out of scope but adjacent:** `ferris-wasm` depends on `ferris-api`,
  `ferris-jobs` and `ferris-scheduler` (`ferris-wasm/Cargo.toml:49-52`), so the
  runtime crate is coupled to two framework verticals. It does not affect
  `host/` signatures, but it means the "runtime" is not a neutral substrate.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/api.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/cache.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/conversions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/error.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/features.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/globals.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/grants.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/log.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/null.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/state.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/types.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/grants/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/cache.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/data.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/data_refs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/datagrams.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/dns.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/events.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/http.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/jobs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/markers.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/pki.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/platform.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/process.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/host/imports/streams.rs
