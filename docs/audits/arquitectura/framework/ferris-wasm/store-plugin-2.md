# ferris-wasm/plugin + store (second half) — architecture audit

## 1. Scope

This slice is the bottom half of the app-plugin runtime of `ferris-wasm`: the
guest-export boundary (`plugin/exports.rs`, `stream.rs`, `lifecycle.rs`,
`virtual_doctype.rs`, `virtual_field.rs`, `threads.rs`, `errors.rs`) and the
second half of the hot-swappable store (`store/describe.rs`, `load.rs`,
`prepared.rs`, `recovery.rs`, `registry.rs`, `events.rs`, `outbox/{admin,
delivery}.rs`, `tests.rs`, `mod.rs`). 17 files, 5,665 lines (front manifest).

It is wired into the workspace through `ferris_wasm::{Plugin, PluginPool,
PluginStore, LifecycleHook}` (`ferris-wasm/src/lib.rs:80-87`). Consumers:

- `ferris-server/src/router/plugin_http.rs:63` (`describe_json_for`),
  `router/plugins.rs:50` (`method_specs_for`), `router/plugin_routes/mount.rs:162`
  (`network_for`), `router/console.rs:181` (`metrics_snapshot`).
- `ferris-cli/src/commands/plugin_boot.rs:271,416,430` (`with_worlds`,
  `cache_descriptor`, `mark_process_only`).
- `ferris-appd/src/worker.rs:43-51` builds a `Plugin` from a file, calls
  `describe()` and projects it into `ProcessDescriptor`
  (`ferris-appd/src/protocol.rs:139`).

To answer the front's questions the audit also read the files the pool and the
descriptor live in but the manifest assigns elsewhere: `plugin/pool.rs` (1,198),
`plugin/instance.rs` (515), `plugin/call.rs` (499), `plugin/mod.rs` (60),
`store/doctypes.rs` (359), `store/requests.rs` (825), `store/outbox.rs` (513),
`store/hooks.rs` (204), `store/virtual_provider.rs` (559).

No build, test or git command was run. Every claim below is read from source.

## 2. Published API surface

| Item | Where | Consumers |
|---|---|---|
| `Plugin` (one live store + guest) | `plugin/instance.rs:53` | `PluginPool`, `ferris-appd/src/worker.rs:43` |
| `PluginPool` (N stores, selection, app-level descriptor) | `plugin/pool.rs:163` | `PluginStore`, `store/virtual_provider.rs:64` |
| `InstanceLease` | `plugin/pool.rs:135` | tests; internal selection |
| `PluginStore` | `store/registry.rs:27` | server, CLI, appd boot proxy |
| `PreparedApp` / `ScannedArtifact` | `store/prepared.rs:45,39` | store only (unreachable `pub`, see F15) |
| `LifecycleHook`, `lifecycle_request`, `APP_{INSTALL,MIGRATE,UNINSTALL}_ROUTE_ID` | `plugin/lifecycle.rs:27-99` | `ferris-cli`, `PluginStore::lifecycle_hook_for` (`store/requests.rs:183`) |
| `PLUGIN_ROUTE_ID`, `VIRTUAL_ROUTE_ID`, `VIRTUAL_FIELD(S)_ROUTE_ID` | `plugin/exports.rs:22`, `plugin/virtual_doctype.rs:40`, `plugin/virtual_field.rs:42,50` | `ferris-server` router, `plugin/mod.rs:17,29-30` |
| `lower_request` / `drain_response` | `plugin/stream.rs:119,165` | `plugin/exports.rs:418,430`; `tests/p3_wasi.rs` |
| `dispatch_on_fresh_thread` | `plugin/mod.rs:46` | host imports that re-enter (`host_impl`) |
| `EventOutboxRow`, `EventOutboxSnapshot`, `AppEventOutboxStats` | `store/outbox.rs:78,108,97` | re-exported at `store/mod.rs:31`; console metrics |
| Errors | `WasmError`, `PluginErrorKind` (`error.rs`); `ThreadsDisabled`, `ThreadsNotDeclared`, `ThreadsNotApproved`, `SharedMemoryLimit` produced here | HTTP mapping in `ferris-server` |

The published surface is small at the crate root but wide at the type level:
`Plugin` publishes 23 export methods, `PluginPool` 44 public functions,
`PluginStore` 25 in `requests.rs` and 25 in `registry.rs`. Most of them are the
same nine WIT exports forwarded three times (see F4).

## 3. Internal structure map

```
ferris-wasm/src/plugin/                       (front slice)
  mod.rs          60   module list, re-exports, dispatch_on_fresh_thread
  errors.rs       78   WIT types::error -> PluginErrorKind
  exports.rs     889   Plugin: describe/grants/network + 9 exports, 6 request wrappers
  lifecycle.rs   177   install/migrate/uninstall synthetic requests
  stream.rs      513   request/response stream<u8> lowering and bounded drain
  threads.rs     218   engine selection + descriptor gate for shared memory
  virtual_doctype.rs 216  virtual-call bridge (sync block_on)
  virtual_field.rs   244  virtual-field / virtual-fields bridge (sync block_on)
  (out of manifest) instance.rs 515, call.rs 499, pool.rs 1198

ferris-wasm/src/store/                        (front slice, second half)
  mod.rs           35  module list + re-exports
  registry.rs     879  PluginStore (26 fields), swap, compile, ownership lookups
  describe.rs     167  describe / describe_json / methods / network accessors
  load.rs         174  9 load/publish entry points
  prepared.rs     242  per-app compiled InstancePre cache + artifact scan
  recovery.rs     157  trap replacement, fail-fast abort
  events.rs       341  event persist + direct delivery + drainer thread
  outbox/admin.rs 173  stale recovery, dead-letter list/retry, snapshot
  outbox/delivery.rs 350 claim -> deliver -> delivered/retry/dead
  tests.rs        812  store-level unit tests
```

Ownership as it stands:

- **Descriptor**: no single owner. Three caches: instance
  (`plugin/instance.rs:78`), pool (`plugin/pool.rs:171`), store
  (`store/registry.rs:52`); plus `ProcessDescriptor` in appd
  (`ferris-appd/src/protocol.rs:139`) and `DescriptorJson` in
  `descriptor/json.rs`. The pool is documented as authoritative
  (`plugin/instance.rs:75-78`), the store copy survives `unload`
  (`store/registry.rs:47-53`).
- **Pool**: one owner, `PluginStore` (`plugins` map, `app_instances`,
  `instances_of`, `compile`), with `PluginPool` owning per-app instance
  selection and app-level caches.
- **Virtual DocTypes**: registration in `store/doctypes.rs:83-131`, adapter in
  `store/virtual_provider.rs:59`, wire envelope in
  `plugin/virtual_doctype.rs:66`, reserved id in `plugin/mod.rs:29`. The
  process-wide registry itself is Core's (`ferris_document`).

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | duplication | `FerrisFramework/ferris-wasm/src/store/registry.rs:52` | Descriptor cached at instance, pool and store | duplicated source of truth for a core concept | keep one cache (pool) + a store copy only for unloaded apps, named as such |
| F2 | P1 | fragmentation | `FerrisFramework/ferris-wasm/src/plugin/pool.rs:722` | 1,198-line pool mixes gate, lease, selection, descriptor/grants, 30 pass-throughs | 600+ line god file with unrelated concerns | split `pool/{mod,gate,select,descriptor}.rs` |
| F3 | P1 | fragmentation | `FerrisFramework/ferris-wasm/src/store/registry.rs:27` | `PluginStore` is a 26-field, 879-line struct over 5 subsystems | one type owns pools, prepared cache, byte sources, outbox state and identities | extract `PreparedCache`, `EventRuntime`, `ServiceIdentities` |
| F4 | P1 | duplication | `FerrisFramework/ferris-wasm/src/store/requests.rs:25` | the nine exports are forwarded Plugin -> Pool -> Store, 92 public entry points | any export change touches 3 files and 6 clone/owned variants | one forwarding trait/table; drop the clone variants at the top |
| F5 | P2 | fragmentation | `FerrisFramework/ferris-wasm/src/store/outbox.rs:52` | `outbox.rs` + `outbox/` (and `events.rs` + `events/`) coexist | mixed `Name.rs` + `Name/` layout | `outbox/mod.rs`, `events/mod.rs` |
| F6 | P2 | duplication | `FerrisFramework/ferris-wasm/src/plugin/exports.rs:391` | certificate service principal block copied 4x (391, 645, 734, 805) | one rule, four places to drift | one helper on `RequestContext`/identity |
| F7 | P2 | duplication | `FerrisFramework/ferris-wasm/src/plugin/virtual_doctype.rs:133` | HTTP status -> `PluginErrorKind` map duplicated 3x (also `virtual_field.rs:197,229`) | three answers to one mapping | one `fn status_kind(u16)` |
| F8 | P2 | coupling | `FerrisFramework/ferris-wasm/src/plugin/exports.rs:410` | ambient user written by plugin, pool (`pool.rs:745`), call reset (`call.rs:119`) and host_impl | identity has no single writer | keep `call_in` as the only writer |
| F9 | P2 | error-handling | `FerrisFramework/ferris-wasm/src/store/events.rs:266` | drainer thread spawn failure is discarded | outbox never drains and nothing reports it | return/record the failure, retry start |
| F10 | P2 | layering | `FerrisFramework/ferris-wasm/src/store/recovery.rs:51` | library aborts the host process under `fail_fast` | process lifecycle owned by a library, not the supervisor | return a typed fatal error; supervisor decides |
| F11 | P2 | dead-code | `FerrisFramework/ferris-wasm/src/store/describe.rs:68` | name-less `describe/describe_json/methods/network` keep a "most recent app" path; no external caller | duplicate API kept for a single-app mode that no longer exists | delete the name-less pair |
| F12 | P2 | error-handling | `FerrisFramework/ferris-wasm/src/store/describe.rs:42` | `describe_of` answers from `descriptors` when unloaded; `method_specs_for` (`:159`) bails | same app, two answers | use one lookup helper |
| F13 | P2 | test-gap | `FerrisFramework/ferris-wasm/src/plugin/exports.rs:1` | 889 lines, largest file in the slice, zero `#[cfg(test)]` | the export boundary is untested in-file | cover grants/route-id refusal/datagram cap |
| F14 | P2 | fragmentation | `FerrisFramework/ferris-wasm/src/plugin/virtual_doctype.rs:40` | virtual DocType path spans 4 files in 2 layers | no module owns the concept end to end | `plugin/virtual/{mod,doctype,field}.rs` + `store/virtual.rs` |
| F15 | P3 | dead-code | `FerrisFramework/ferris-wasm/src/store/prepared.rs:45` | `pub struct PreparedApp` (and `MAX_DATAGRAM_BYTES`, `exports.rs:32`) are unreachable from outside a private module | `pub` that cannot be named | `pub(super)`/`pub(crate)` |
| F16 | P3 | naming | `FerrisFramework/ferris-wasm/src/plugin/virtual_doctype.rs:138` | `429 => RateLimited(1)` invents a retry-after the guest never sent | misleading error payload | carry no retry hint or document the default |
| F17 | P3 | docs-drift | `FerrisFramework/ferris-wasm/src/store/describe.rs:28` | ticket tags (`SRV17`, `P0-6`, `WASM-007`) used as architecture documentation | rationale not recoverable from the tree | move to ADR/commit references |
| F18 | P3 | duplication | `FerrisFramework/ferris-wasm/src/store/load.rs:54` | 9 load entry points repeat remember+compile+wire+swap | combinatorial borrowed/owned/wire variants | four methods + builder flags |

No P0 finding: no cross-crate reach-in, no crate that fails to be a world, and
no change that forces edits in 3+ crates was found in this slice.

### F1 — the descriptor has three owners, not one

- **F1 [P1] descriptor cached at instance, pool and store** — `FerrisFramework/ferris-wasm/src/store/registry.rs:52`
  Quote: `pub(super) descriptors:`
  The same `Descriptor` is stored as `Plugin::described`
  (`FerrisFramework/ferris-wasm/src/plugin/instance.rs:78`), `PluginPool::described`
  (`FerrisFramework/ferris-wasm/src/plugin/pool.rs:171`) and
  `PluginStore::descriptors` (`FerrisFramework/ferris-wasm/src/store/registry.rs:52`);
  the network surface is duplicated the same way (`instance.rs:70`,
  `pool.rs:174`). appd adds a fourth projection
  (`ferris-appd/src/protocol.rs:139`). The instance copy is justified for the
  uncached `Plugin` API, but nothing enforces that the three copies agree, and a
  change to what a descriptor means must be made in all four places. Fix: the
  pool owns the live cache, the instance keeps only what `describe()` itself
  needs, and the store copy is explicitly the "survives unload" projection.

### F2 — `plugin/pool.rs` is a god module

- **F2 [P1] 1,198-line pool with five responsibilities** — `FerrisFramework/ferris-wasm/src/plugin/pool.rs:722`
  Quote: `pub async fn handle_request(&self, req: &Request) -> FResult<Response> {`
  The file contains: `CallGate` admission control (`:79`), `InstanceLease`
  (`:135`), least-busy/round-robin selection (`:393-525`), the app-level
  descriptor/grants/network cache (`:527-685`), and 44 public functions of which
  most are one-line forwards to the selected `Plugin` (`:717-1164`). Only the
  last group is genuinely mechanical, but it is ~450 of the 1,198 lines. Fix:
  `pool/mod.rs` (struct + constructors), `pool/gate.rs`, `pool/select.rs`,
  `pool/descriptor.rs`; the forwarding surface belongs to one macro/trait, not
  to the same file as selection.

### F3 — `PluginStore` is a 26-field god struct

- **F3 [P1] one struct owns five subsystems** — `FerrisFramework/ferris-wasm/src/store/registry.rs:27`
  Quote: `pub struct PluginStore {`
  The struct holds the app→pool map (`:36`), per-app pool sizes (`:46`), the
  descriptor cache (`:52`), the synced `(app, doctype)` record (`:62`), the whole
  outbox drainer state — readiness flags, two `OnceLock` channels, five counters
  (`:66-95`) — the byte sources and prepared cache (`:101-108`), the world root
  and service users (`:116-119`) and dev trust (`:133`). `store/describe.rs`,
  `load.rs`, `prepared.rs`, `recovery.rs` and `events.rs` are fragments *of this
  struct*, so none of them can be read or tested without the other 25 fields.
  Fix: `PreparedCache`, `EventRuntime` and `ServiceIdentities` as private
  structs; `PluginStore` composes them.

### F4 — the export surface is forwarded three times

- **F4 [P1] Plugin -> PluginPool -> PluginStore pass-through** — `FerrisFramework/ferris-wasm/src/store/requests.rs:25`
  Quote: `pub async fn handle_request(&self, name: &str, req: &Request) -> Result<Response> {`
  `Plugin` publishes 23 export methods (`exports.rs`), `PluginPool` 44 public
  functions (`pool.rs`), `PluginStore` 25 + 25 (`requests.rs`, `registry.rs`).
  Each layer re-declares the same six request variants
  (`handle_request`, `_owned`, `_as`, `_as_owned`, `_for_route`,
  `_for_route_owned`; `exports.rs:270-474`, `pool.rs:722-847`,
  `requests.rs:25-169`), each pool method repeating
  `ferris_document::with_user(...)` 15 times (`pool.rs:745-1110`). A WIT export
  rename is a 3-file, ~90-signature edit; the "compatibility wrapper" comments
  (`exports.rs:263`, `:288`, `:328`) mark the copy that has no product caller.
  Fix: keep owned variants only at the store seam, one forwarding trait for the
  pool, and delete the clone wrappers.

## 5. Duplication and overlapping ownership

Concrete pairs, each `file:line` owning the same thing:

1. **Descriptor**: `plugin/instance.rs:78` (per instance), `plugin/pool.rs:171`
   (authoritative per app), `store/registry.rs:52` (survives unload),
   `ferris-appd/src/protocol.rs:139` (wire projection). One concept, four
   representations.
2. **Network surface**: `plugin/instance.rs:70` and `plugin/pool.rs:174`; both
   written from the same descriptor (`exports.rs:255`, `pool.rs:589`).
3. **Ambient identity**: `plugin/exports.rs:410` (and 596, 654, 743, 814) writes
   the host-state user; `plugin/pool.rs:745` writes the engine task-local;
   `plugin/call.rs:119` clears it; `host_impl/identity.rs:138` owns the storage.
4. **Certificate service principal**: four identical blocks,
   `plugin/exports.rs:391-399, 645-653, 734-742, 805-813`.
5. **Status → error kind**: `plugin/virtual_doctype.rs:133-141`,
   `plugin/virtual_field.rs:197-205` and `:229-237`.
6. **Error taxonomy translation**: `plugin/errors.rs:31` (WIT → `PluginErrorKind`),
   `store/hooks.rs:17` (`PluginErrorKind` → core),
   `store/virtual_provider.rs:459` and `:522` (`WasmError` → core),
   `store/outbox/delivery.rs:103` (row user JSON). Four mappers, no shared enum
   table.
7. **Entry points**: `plugin/stream.rs:119,165` vs `plugin/exports.rs:363-441`
   (the request path is the only caller of the stream seam); the p3 test drives
   it directly, which is why it is public (`plugin/mod.rs:25-28`).
8. **Load paths**: `store/load.rs:20,33,54,67,90,100,120,142,161` — nine methods
   for four behaviours.
9. **Virtual DocTypes**: `store/doctypes.rs:83` (binding), 
   `store/virtual_provider.rs:59,164,293` (adapters), 
   `plugin/virtual_doctype.rs:66`, `plugin/virtual_field.rs:71,133` (bridges),
   `plugin/mod.rs:29-30` (ids).
10. **Docs as source of truth**: the module header of `plugin/pool.rs:1-52`
    restates selection, backpressure and recovery semantics that are also
    documented on `store/recovery.rs:14-78` and `store/outbox.rs:1-50`; the
    three drift independently.

## 6. Proposed target structure

```text
ferris-wasm/src/plugin/
  mod.rs                 declarations + the 4 re-exports consumers need
  instance.rs            Plugin (store, budgets, poison flag, serial)
  call.rs                invoke/call_in, call stack, epoch deadline
  errors.rs              one WIT-error -> WasmError mapping
  exports/{mod,request,event,job,stream,ui}.rs
                         one file per export family; owned variants only
  lifecycle.rs           unchanged
  stream.rs              unchanged
  threads.rs             unchanged
  virtual/{mod,doctype,field}.rs
                         reserved ids, envelopes, answer mapping in one place
  pool/{mod,gate,select,descriptor}.rs
                         struct+constructors, CallGate, selection/lease,
                         app-level descriptor/grants/network cache

ferris-wasm/src/store/
  mod.rs                 declarations only
  registry.rs            PluginStore = pools + current + ownership lookups
  prepared.rs            PreparedCache (private struct, pub(crate))
  describe.rs            one describe/methods/network lookup, no name-less twins
  load.rs                4 entry points (preload, publish, swap, swap+wire)
  recovery.rs            trap replacement; returns a fatal error instead of abort
  events/{mod,tests}.rs  dispatch + drainer
  outbox/{mod,admin,delivery}.rs
  tests.rs               store-level tests
```

Visibility changes: `PreparedApp`/`ScannedArtifact` → `pub(crate)`;
`MAX_DATAGRAM_BYTES` → `pub(crate)`; drop `PluginStore::{describe,
describe_json, methods, network}`; `PluginPool::set_current_user` (no caller,
`pool.rs:693`) deleted; `InstanceLease` stays public only if the server needs it
(today only tests do).

## 7. Risks and open questions

- **Descriptor consolidation vs appd**: moving the store copy out of
  `PluginStore` changes how a metadata-only app answers `/plugins/{name}` after
  `unload` (`registry.rs:47-53`). appd's `ProcessDescriptor`
  (`ferris-appd/src/protocol.rs:139`) is a lossy projection of the same
  descriptor; unifying it needs a protocol change in `ferris-appd`, which is
  outside this front.
- **Pool split ordering**: selection reads `Plugin::in_flight` while holding the
  instances lock; the descriptor lock (`describe_lock`) and the recovery lock
  (`recovery_lock`) serialize against selection in a specific order
  (`pool.rs:545`, `pool.rs:348`). Moving the descriptor cache to its own
  fragment must keep `describe_lock` outside the instances lock.
- **Fail-fast ownership**: `recovery.rs:51` aborts the host process. Whether
  that belongs to the library or to the supervisor is a product decision; the
  contract (`AGENTS.md`, appd supervisor) implies the supervisor.
- **`dispatch_on_fresh_thread` / `setup::block_on`**: the virtual bridges are
  the only request-path `block_on` (`virtual_doctype.rs:107`,
  `virtual_field.rs:110,170`). Making the Core provider traits async would
  remove it but is a Core change, not decidable here.
- **Unverified**: no build or test was run, so "the export boundary is
  untested" is a static observation (`grep -c "cfg(test)"
  ferris-wasm/src/plugin/exports.rs` = 0), not a coverage measurement. The
  grep for external callers of the name-less accessors
  (`grep -rn "describe_json" ferris-wasm/src ferris-server/src ferris-cli/src`)
  returns only `store/describe.rs` and its doc comment; the same was not checked
  against `FerrisCore`.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/errors.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/exports.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/lifecycle.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/stream.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/threads.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/virtual_doctype.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/plugin/virtual_field.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/describe.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/events.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/load.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/prepared.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/recovery.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/registry.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/outbox/admin.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-wasm/src/store/outbox/delivery.rs
