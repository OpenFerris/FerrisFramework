# ferris-appd/all — architecture audit

## 1. Scope

`FerrisFramework/ferris-appd` runs **one WASM app per OS process**. The host keeps
the database, the network and the policy; the worker loads exactly one component,
serves nine exports (`describe`, `handle-request`, `doctype-event`,
`handle-stream`, `handle-stream-event`, `handle-datagram`, `handle-job`,
`ui-asset`, `ui-widget`) over a Unix socket, and proxies every `HostApi` import
back to the host over a second Unix socket. A FIFO queue in the host process
serialises one in-flight call per app; a trap exits the worker and only that app
is restarted.

- Front: 12 files, 5,585 lines (`ferris-appd/src` 4,534; `ferris-appd/tests` 1,090).
- Two artefacts: `lib` (`ferris_appd`) and `bin` (`ferris-appd`, the worker).
- Workspace wiring: **not** a default member. `ferris-server`, `ferris-cli` and
  the appd tests depend on it; the CLI resolves the binary through
  `FERRIS_APPD_BIN` or a sibling of the running executable
  (`FerrisFramework/ferris-cli/src/commands/plugin_boot.rs:339-353`).
- Composition root: `FerrisFramework/ferris-cli/src/commands/plugin_boot.rs:282-337`
  decides *which* apps get a process (`needs_process`, :419-426), reads
  `[wasm.apps]` policy (`cgroup_root`, `nice`, `call_timeout_ms`, :307-326) and
  builds `ProcessApps`. `ferris-cli/src/commands/dev/run.rs:295-330` does the
  same for hot reload.
- Deps: `ferris-wasm` (the `HostApi` contract, `Plugin`, `RealHostApi`),
  `ferris-auth`, `ferris-db`, `ferris-document`, `ferris-schema`, plus
  `ferris-core` and `tracing` that no source file uses (§4 F18).

Verdict in one line: the **supervisor** is genuinely self-contained and does its
one job (process, FIFO, restart, cgroup/nice, `/proc` metrics), but the **RPC
layer is not a boundary** — it is a hand-maintained mirror of `ferris-wasm`'s
`HostApi` and of the WIT descriptor, with no compile-time link to either, and
the crate publishes all of it.

## 2. Published API surface

`lib.rs:13-20` publishes **eight** modules and nothing else is private:

| Published item | Defined | Consumers (grep) |
|---|---|---|
| `supervisor::Worker` | `src/supervisor.rs:43` | appd tests only (`tests/process_isolation.rs:65,192,272,312`) |
| `supervisor::AppQueue` | `src/supervisor.rs:727` | `ferris-cli/src/commands/plugin_boot.rs:315`, `dev/run.rs:315`, `ferris-server/tests/process_ws.rs` |
| `supervisor::AppCaller` (trait) | `src/supervisor.rs:635` | `ferris-server/src/router/process_app.rs:146`, `process_routes.rs:214`, `ferris-appd/src/registry.rs:8` |
| `supervisor::DEFAULT_APP_NICE` | `src/supervisor.rs:40` | `plugin_boot.rs:320`, `dev/run.rs:317`, `tests/process_isolation.rs:197` |
| `registry::ProcessApp` / `ProcessApps` | `src/registry.rs:12,26` | re-exported by `ferris-server/src/router/process_app.rs:16`; used by `plugin_boot.rs:331`, `dev/run.rs:152`, `plugin_net/streams/core.rs:57`, `process_hooks.rs:78`, `router/console.rs:186` |
| `protocol::{ProcessDescriptor, ProcessRoute, ProcessMethod}` (wire) | `src/protocol.rs:116,129,139` | `ferris-server/src/router/process_app.rs:144`, `process_routes.rs:21` |
| `protocol::{HostToWorker, WorkerToHost, RpcRequest, RpcReply, WireRequest, MAX_FRAME_BYTES, user_from_context}` | `src/protocol.rs:38,87,253,263,149` | no consumer outside the crate (`grep -rn "ferris_appd::protocol"` → only `ProcessDescriptor`/`ProcessMethod`/`ProcessRoute`). |
| `host_rpc::{serve, host_api}` | `src/host_rpc.rs:29,1248` | `plugin_boot.rs:297`, `dev/run.rs:303`, `ferris-server/tests/process_ws.rs:60`, `tests/connectors.rs:16` |
| `remote::RemoteHostApi` | `src/remote.rs:138` | `tests/connectors.rs:17`, `ferris-server/tests/plugin_net/rpc_connectors.rs:18`; production consumer is `src/worker.rs:40` |
| `cgroup::{Cgroup, CgroupLimits}` | `src/cgroup.rs:19,43` | `plugin_boot.rs:18-19,308-325`, `dev/run.rs:15-16,307-322`, server test |
| `metrics::ProcessMetrics` | `src/metrics.rs:12` | `registry.rs:102`, converted to `ferris_wasm::ProcessAppMetrics` at `ferris-server/src/router/console.rs:187-195` |
| `worker::run` | `src/worker.rs:28` | `src/main.rs:48` |
| `worker::default_probe_component`, `worker::text_body` | `src/worker.rs:308,318` | **no caller in the tree** (F19) |

Errors: the crate has no error type of its own. Every public function returns
`anyhow::Result`; the wire turns errors into `String` (`src/host_rpc.rs:38`), and
`ferris-server` re-wraps them as `Error::Validation(ValidationError::Invalid)`
(`ferris-server/src/router/process_app.rs:108-111`). There is no `ferris-core`
error variant for "the app process failed".

## 3. Internal structure map

```
ferris-appd/
├── src/
│   ├── lib.rs        20  module list only; doc comment still says "Phase 0"
│   ├── main.rs       57  hand-rolled argv parser → worker::run
│   ├── protocol.rs  299  frame codec (u32 LE + JSON), HostToWorker/WorkerToHost,
│   │                     ProcessRoute/Method/Descriptor, RpcRequest/RpcReply,
│   │                     user_from_context
│   ├── worker.rs    320  load one component, serve the 9 exports, exit(101) on trap,
│   │                     descriptor→ProcessDescriptor projection, test helpers
│   ├── remote.rs    868  RemoteHostApi: ~80 methods, each a JSON call (worker side)
│   ├── host_rpc.rs 1251  host side: 12 value_to_* codecs + 900-line string dispatch,
│   │                     plus `host_api(db)` that builds a RealHostApi
│   ├── supervisor.rs 1251 Worker (spawn/restart/pause/kill), Queued enum, AppCaller
│   │                     trait, AppQueue FIFO, spawn_parts, socket paths
│   ├── registry.rs  217  ProcessApp/ProcessApps + reload (replace/remove)
│   ├── cgroup.rs    142  cgroup v2 writes (cpu.weight/cpu.max/memory.max/pids.max)
│   └── metrics.rs    70  /proc/<pid>/status + stat parsing
└── tests/
    ├── connectors.rs        765  one test: every outbound connector round-trips
    └── process_isolation.rs 325  spawn/FIFO/priority/liveness/cgroup/stream
```

No module has children, so the layout rule is satisfied: every module is a leaf
`Name.rs`, and no `Name.rs` + `Name/` pair exists. `mod.rs` appears nowhere.

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P0 | duplication | `ferris-appd/src/host_rpc.rs:1239` | `HostApi` has three hand-maintained owners: the trait, `remote.rs`, `host_rpc.rs` |
| F2 | P1 | error-handling | `ferris-appd/src/remote.rs:600` | `process_spawn` sends `args`, the host reads `argv`; the call always fails |
| F3 | P1 | coupling | `ferris-appd/src/host_rpc.rs:35` | one process-wide ambient user shared by every worker |
| F4 | P1 | layering | `ferris-appd/src/host_rpc.rs:29` | RPC frames carry a self-declared `app`; the socket has no identity binding |
| F5 | P1 | duplication | `ferris-appd/src/host_rpc.rs:1250` | a second `RealHostApi`/`HostServices` stack, not the store's |
| F6 | P1 | duplication | `ferris-appd/src/worker.rs:272` | typed `RouteAuth`/`RouteKind` flattened to strings, re-parsed in ferris-server |
| F7 | P1 | fragmentation | `ferris-appd/src/lib.rs:13` | the crate's published API is its wire internals, nothing is private |
| F8 | P1 | fragmentation | `ferris-appd/src/supervisor.rs:635` | two 1,251-line god files, four concerns each |
| F9 | P2 | dead-code | `ferris-appd/src/supervisor.rs:872` | `AppQueue` keeps the boot descriptor; a restart's new descriptor is dropped |
| F10 | P2 | error-handling | `ferris-appd/src/host_rpc.rs:38` | `ferris-core` error taxonomy flattened to a string, arrives as 422 |
| F11 | P2 | error-handling | `ferris-appd/src/host_rpc.rs:140` | silent security defaults when a field is absent |
| F12 | P2 | duplication | `ferris-appd/src/metrics.rs:12` | `ProcessMetrics` duplicates `ferris_wasm::ProcessAppMetrics` |
| F13 | P2 | duplication | `ferris-appd/src/protocol.rs:31` | user identity rebuilt in 4 places; `full_name` becomes the email |
| F14 | P2 | contract-drift | `ferris-appd/src/cgroup.rs:16` | documented hard limits are unreachable; every caller passes defaults |
| F15 | P2 | error-handling | `ferris-appd/src/supervisor.rs:1243` | socket/cgroup paths from unvalidated names in the world-writable temp dir |
| F16 | P2 | coupling | `ferris-appd/src/host_rpc.rs:1249` | global DocType registry initialised from a runtime helper |
| F17 | P2 | test-gap | `ferris-appd/tests/connectors.rs:446` | only connectors are wire-tested; `process_spawn` (F2) proves it |
| F18 | P3 | dead-code | `ferris-appd/Cargo.toml:22` | `ferris-core` and `tracing` declared, never used |
| F19 | P3 | dead-code | `ferris-appd/src/worker.rs:308` | test fixture path and a test helper published from the library |
| F20 | P3 | docs-drift | `ferris-appd/src/lib.rs:8` | "Phase 0"/"Phase 1" comments contradict the code |
| F21 | P3 | error-handling | `ferris-appd/src/worker.rs:100` | `std::process::exit(101)` skips socket unlink/shutdown |
| F22 | P3 | coupling | `ferris-appd/src/supervisor.rs:1179` | external `nice` and `kill` binaries on the spawn path |
| F23 | P3 | naming | `ferris-appd/src/protocol.rs:122` | documents an auth value (`custom`) that no producer emits |

### P0 / P1 evidence

- **F1 [P0] `HostApi` is duplicated by hand on both sides of the RPC, with a silent failure mode** — `FerrisFramework/ferris-appd/src/host_rpc.rs:1239`
  Quote: `        other => anyhow::bail!("RPC method `{other}` is not implemented by the host"),`
  Why: `ferris_wasm::HostApi` (`FerrisFramework/ferris-wasm/src/host/mod.rs`, trait imported at `src/host_rpc.rs:11-16` and `src/remote.rs:184`) is the contract. `ferris-appd` restates it twice: ~80 forwarding methods inside `impl HostApi for RemoteHostApi` (`src/remote.rs:184-868`) and ~80 string-keyed arms with hand-written `Args` structs inside `dispatch` (`src/host_rpc.rs:327-1241`). Nothing links the three. If a method is added to the trait, `RemoteHostApi` still compiles because overrides are optional, and its comment says so: `//! the phase-1 table fall back to the trait's \`unsupported\` default.` (`src/remote.rs:7`) — the guest silently loses the import at runtime instead of failing the build. If a method is *renamed* on one side, the host answers `RPC method … is not implemented`. This is a duplicated source of truth for a core concept (the host import surface), and it is already producing defects (F2).
  Fix: one machine-readable table in `ferris-wasm` (a `HostCall` enum or a generated trait→dispatch macro) that both `RemoteHostApi` and the host dispatcher match **exhaustively**; a missing arm must be a compile error, never a `bail!`.

- **F2 [P1] `process_spawn` loses its arguments and always fails** — `FerrisFramework/ferris-appd/src/remote.rs:600`
  Quote: `                "args": spec.args,`
  Why: the host arm for the same method deserialises `argv: Vec<String>` (`src/host_rpc.rs:867`) with no `#[serde(default)]` (`src/host_rpc.rs:862-873`), so the frame misses a required field and serde returns `missing field `argv``. `process_run` uses `argv` correctly (`src/remote.rs:583` vs `src/host_rpc.rs:839`), which is exactly how the copy-paste diverged. No test exercises `process_spawn` (`tests/connectors.rs:443-765` covers only the net connectors), so the defect is invisible today. Two spellings of one `ProcessSpec` field, one codec each.
  Fix: encode `ProcessSpec` by `Serialize` on a type owned by `ferris-wasm` (or one `spec_to_json`), and add a round-trip test that calls **every** method of the trait once.

- **F3 [P1] The ambient user is one process-global `Mutex` shared by every app worker** — `FerrisFramework/ferris-appd/src/host_rpc.rs:35`
  Quote: `        bind_user(api.as_ref(), request.user);`
  Why: the composition root builds **one** host API (`FerrisFramework/ferris-cli/src/commands/plugin_boot.rs:297`) and clones it into every queue (`:319 Arc::clone(&host_api)`; `dev/run.rs:303` likewise). `RealHostApi::current_user` is `Mutex<Option<User>>` (`FerrisFramework/ferris-wasm/src/host_impl/real.rs:134`), written before every dispatch and cleared after (`src/host_rpc.rs:40`). One `serve` task per worker runs concurrently, so worker B's `bind_user` can land between worker A's `bind_user` and A's `docstore_*`, and A's write executes as B's caller. The process boundary is supposed to isolate identity; here the host re-shares it. Same hazard for `request_context`/`certificate_service`, which are also fields of the single instance.
  Fix: carry the caller in the call itself (an explicit `Execution` argument, or a host API instance per worker built over shared services), never in process state. The `HostApi::set_current_user` mutation should not be reachable from a transport adapter at all.

- **F4 [P1] The worker declares its own app identity; the RPC socket binds nothing** — `FerrisFramework/ferris-appd/src/host_rpc.rs:29`
  Quote: `pub async fn serve(mut stream: UnixStream, api: Arc<dyn HostApi>) -> Result<()> {`
  Why: `serve` receives the socket and the shared API but not the app name, even though the supervisor knows it (`src/supervisor.rs:1211 tokio::spawn(crate::host_rpc::serve(rpc_stream, api));` — `spawn_parts` holds `app`, `Worker` stores it at `:44`). Consequently every arm that touches per-app state trusts the guest's string: `"streams_connect"` → `api.streams_connect(&args.app, &spec)` (`:1009`), `cache_get` (`:596`), `config_get` (`:556`), `process_run` (`:854`) and `docstore_apply_scoped`, where the wire even carries `app`, `key`, `payload_hash`, `ttl_seconds` of the idempotency scope (`:456-476`). A component that names another app acts under that app's cache, config, streams and grants. The isolation achieved is OS-level only; inside the RPC it is nominal.
  Fix: pass the app to `serve(stream, api, app)` and (a) reject/ignore any frame `app` that differs, or better (b) drop `app` from the frame entirely and inject the host-side value; authenticate the peer with `SO_PEERCRED` (F15).

- **F5 [P1] A second `RealHostApi`/`HostServices` stack instead of the store's shared one** — `FerrisFramework/ferris-appd/src/host_rpc.rs:1250`
  Quote: `    Ok(Arc::new(ferris_wasm::RealHostApi::new(db)))`
  Why: `RealHostApi::new` is documented as the wrong constructor for this case — `/// Kept public for tests and tools that own exactly one host. A pool of` / `/// instances must use [`Self::with_shared`] via the store, so the backends` (`FerrisFramework/ferris-wasm/src/host_impl/real.rs:159-160`) — while `with_shared` is `pub(crate)` (`:169`) and unreachable from here. So every process app gets its own job queue, scheduler mutex, `HttpPolicy`, stream registry and stream buffers (`:122-153`), distinct from the in-process path's. A process app's `scheduler_list`/`schedule` and an in-process app's do not describe the same host, and `host_api` even re-registers the global DocType registry (`src/host_rpc.rs:1249`).
  Fix: `ferris-wasm` publishes a `HostServices` handle (or `RealHostApi::from_store`) and the composition root passes it in; `ferris-appd` must not construct host infrastructure at all.

- **F6 [P1] Descriptor policy is flattened to ad-hoc strings and decoded again in `ferris-server`** — `FerrisFramework/ferris-appd/src/worker.rs:272`
  Quote: `            auth: auth_name(route.auth.as_ref()),`
  Why: the WIT contract already carries typed `RouteAuth` and `RouteKind` (`src/worker.rs:294-303` matches `ferris_wasm::RouteAuth`; `:267-271` matches `RouteKind`), and `protocol.rs:116-144` replaces them with `String` fields (`kind: "http"|"stream"`, `auth: "none"|"session"|"capability:<name>"|"inherit"`). `ferris-server` then re-implements the grammar: `resolve_auth` handles `"inherit" | ""` (`FerrisFramework/ferris-server/src/router/process_routes.rs:127-132`) and `authorize_route` parses the prefix with `auth.trim_start_matches("capability:")` (`:168-169`), refusing anything unknown with 403 (`:175-178`). Adding one auth mode therefore touches `ferris-wasm` (enum), `ferris-appd` (projection) and `ferris-server` (parser) — three crates for one enum variant — and the string form has no validation between them (`protocol.rs:122` even documents a `custom` value nothing emits, F23).
  Fix: keep `RouteAuth`/`RouteKind` typed in `ProcessDescriptor` (both are already `Serialize`), delete the string grammars, and let the server `match` on the enum.

- **F7 [P1] The crate is not a world: its published API is the wire protocol** — `FerrisFramework/ferris-appd/src/lib.rs:13`
  Quote: `pub mod cgroup;`
  Why: `lib.rs:13-20` publishes `cgroup`, `host_rpc`, `metrics`, `protocol`, `registry`, `remote`, `supervisor`, `worker` — everything, including the private frame types, the host dispatcher and the worker's `HostApi` proxy. Consumers immediately reach in: `ferris-server` imports `ferris_appd::protocol::{ProcessDescriptor, ProcessMethod}` (`router/process_app.rs:144`) and `ProcessRoute` (`router/process_routes.rs:21`), re-exports `registry::ProcessApps` (`:16`), and the CLI calls `host_rpc::host_api` (`plugin_boot.rs:297`). The `protocol` module is documented as internal ("Length-prefixed JSON frames between the host supervisor and one app process", `src/protocol.rs:1-2`) yet is the type system two other crates are written against. Nothing can change the frame or the descriptor shape without editing three crates.
  Fix: publish `ProcessApp`, `ProcessApps`, `AppCaller`, `Supervisor`/`SupervisorConfig` and a `ProcessError`; make `protocol`, `host_rpc`, `remote`, `cgroup` and `metrics` private (`pub(crate)`), and move the descriptor types the server needs into `ferris-wasm` (§6).

- **F8 [P1] Two god files, four unrelated concerns each** — `FerrisFramework/ferris-appd/src/supervisor.rs:635`
  Quote: `pub trait AppCaller: Send + Sync {`
  Why: `supervisor.rs` (1,251 lines) holds the process handle `Worker` (`:43`), the queue message enum `Queued` (`:576`), the host-facing trait `AppCaller` (`:635`), the queue `AppQueue` plus eight nearly identical forwarding methods (`:727-1160`) and the launch/paths code (`spawn_parts` `:1163`, `control_path` `:1239`). `host_rpc.rs` (1,251 lines) holds twelve hand-written `value_to_*` codecs (`:50-324`) and a 900-line `dispatch` (`:327-1241`). Both exceed the 600-line/one-concern line drawn in `AGENTS.md` §9 and `README.md` §1.4, and the four concerns have different reasons to change (process lifecycle, queueing, RPC codec, OS policy).
  Fix: see §6.

### P2 / P3 evidence

- **F9 [P2] A restart drops the worker's new descriptor** — `FerrisFramework/ferris-appd/src/supervisor.rs:872`
  Quote: `        let descriptor = worker.descriptor().clone();`
  `AppQueue` copies the descriptor once and `Worker::restart` only updates its own field (`:550`); the `AppQueue` clone is never refreshed, so after a liveness restart (`:280`, `:496`) the registry and the router keep answering from the pre-restart descriptor. Harmless today because a restart reuses the same component; wrong the moment a rebuild changes routes/methods.

- **F10 [P2] `ferris-core` error taxonomy is flattened to a string and resurfaces as 422** — `FerrisFramework/ferris-appd/src/host_rpc.rs:38`
  Quote: `            Err(error) => RpcReply::Err(format!("{error:#}")),`
  A permission denial inside the app arrives in `ferris-server` as `Error::Validation(ValidationError::Invalid("process app ... failed: ..."))` (`router/process_app.rs:108-111`), i.e. HTTP 422 instead of 403, and the client sees an internal `anyhow` chain (`:110 {error:#}`). The taxonomy exists in `ferris-core`; the transport throws it away.

- **F11 [P2] Silent security defaults when the wire omits a field** — `FerrisFramework/ferris-appd/src/host_rpc.rs:140`
  Quote: `    let verify = o.get("verify").and_then(Value::as_bool).unwrap_or(true);`
  Same pattern at `:138` (`min_version` → `"tls12"`), `:164` (`client_auth` → `"none"`), `:216-225` (`allow_private`/`unrestricted` → `false`), `:59,64` (TLS material → `""`), `:278,287` (names → `""`). A field a producer forgot is not an error but a *different policy*; an empty `RouteAuth::Capability("")` is accepted at `:95-100`. Since the two sides are separate builds (`protocol.rs` has no version byte, `:18`), a skewed host/worker pair degrades silently.

- **F12 [P2] `ProcessMetrics` duplicates `ferris_wasm::ProcessAppMetrics`** — `FerrisFramework/ferris-appd/src/metrics.rs:12`
  `metrics.rs:12-19` defines `rss_bytes/cpu_user_ms/cpu_system_ms`; `ferris-wasm/src/metrics.rs:254` defines the same three fields plus `app`, and `ferris-server/src/router/console.rs:187-195` hand-converts one into the other. One snapshot type, two owners, one converter.

- **F13 [P2] Identity is rebuilt in four places and loses `full_name`** — `FerrisFramework/ferris-appd/src/protocol.rs:31`
  Quote: `    user.full_name.clone_from(&context.email);`
  `ferris_auth::User` → `UserContext` happens in `src/remote.rs:858-867`, `ferris-server/src/router/process_app.rs:83-87` and `router/process_routes.rs:199-203`; `UserContext` → `User` happens in `src/protocol.rs:27-34` and `src/worker.rs:80,112,209,232`. `full_name` is destroyed on the way out and invented from the email on the way in; the doc comment at `:21-25` documents one past incident of exactly this class. The conversion belongs to `ferris-auth`/`ferris-wasm`, once.

- **F14 [P2] The documented cgroup hard limits are unreachable** — `FerrisFramework/ferris-appd/src/cgroup.rs:16`
  Quote: `/// Resource limits written into the app's cgroup. `None` leaves the controller`
  `cpu_max`, `memory_max` and `pids_max` are only ever `None`: every production call passes `CgroupLimits::default()` (`ferris-cli/src/commands/plugin_boot.rs:325`, `dev/run.rs:322`) and `[wasm.apps]` exposes only `cgroup_root`, `nice`, `call_timeout_ms` (`ferris-cli/src/config/wasm.rs:24-45`). The code path, the test (`tests/process_isolation.rs:280-285`) and the doc claim a capability the operator cannot configure; only `cpu.weight` is written in practice. Either expose the limits in `[wasm.apps]` or delete the fields.

- **F15 [P2] Paths built from unvalidated names, in a world-writable directory, first peer trusted** — `FerrisFramework/ferris-appd/src/supervisor.rs:1243`
  Quote: `    std::env::temp_dir().join(format!(`
  The control/RPC socket names interpolate `app` verbatim (`:1240-1247`), and `Cgroup::new` does `root.join(app)` (`src/cgroup.rs:58`); both rely on a caller having validated the app name elsewhere (the CLI does via `ferris_core::plugins`, the crate does not). `spawn_parts` binds both listeners before the child exists and accepts **the first** connection (`:1202-1210`, unauthenticated, no `SO_PEERCRED`, default socket mode under `/tmp`). A local process racing the worker can take the RPC socket and speak as the app. Fix: a private runtime dir (`XDG_RUNTIME_DIR`/`FERRIS_RUN_DIR`), `0o600` sockets, peer-credential check, and validate the name before it becomes a path component.

- **F16 [P2] A runtime helper boots the global DocType registry** — `FerrisFramework/ferris-appd/src/host_rpc.rs:1249`
  Quote: `    ferris_schema::doctypes::register_doctypes();`
  Global schema registration is a boot responsibility of the composition root; here it runs every time a host API is built, from three call sites (`plugin_boot.rs:297`, `dev/run.rs:303`, tests). `ferris-report/src/http.rs:1233` does the same, so the initialisation has at least two owners and no single ordering guarantee.

- **F17 [P2] Wire tests cover only the connectors** — `FerrisFramework/ferris-appd/tests/connectors.rs:446`
  Quote: `async fn every_outbound_connector_crosses_the_rpc_boundary() {`
  The whole docstore/session/schema/cache/config/jobs/UI/process surface of `remote.rs` (≈70 of ~80 methods) has no round-trip test; F2 is the proof. The test also registers the process-wide `set_stream_service` (`:414-420`) from a private `AtomicU32` rather than the crate's shared `test_scope::lock()` that `AGENTS.md` §4 requires for anything touching a process-wide registry, and it is one `#[allow(clippy::too_many_lines)]` function.

- **F18 [P3] Unused dependencies** — `FerrisFramework/ferris-appd/Cargo.toml:22`
  `ferris-core` (`:22`) and `tracing` (`:29`) have no occurrence in `ferris-appd/src` or `ferris-appd/tests` (`grep -rn "ferris_core\|tracing" ferris-appd/` → only the manifest line for `tracing`, nothing for `ferris_core`). Dead weight on a 12-file crate, and it makes the crate look like it owns policy it does not.

- **F19 [P3] Test-only surface published from the library** — `FerrisFramework/ferris-appd/src/worker.rs:308`
  Quote: `pub fn default_probe_component() -> PathBuf {`
  It bakes `env!("CARGO_MANIFEST_DIR")/../ferris-wasm/tests/fixtures/probe-unbounded/target/wasm32-wasip2/debug/probe_unbounded.wasm` — a build artifact path — into the shipping library, and has no caller (`grep -rn default_probe_component` → the definition only). `text_body` (`:318`) is likewise uncalled. On the opposite side, `ProcessApps::remove` (`src/registry.rs:80`) and `is_empty` (`:93`), `Worker::describe` (`:241`), `AppQueue::start`/`Worker::spawn` (used only by appd's own test) and `Worker::pause`/`resume` (`:192,210`, used only by `tests/process_isolation.rs:214`) are public with no production consumer.

- **F20 [P3] "Phase 0"/"Phase 1" comments describe code that no longer exists** — `FerrisFramework/ferris-appd/src/lib.rs:8`
  Quote: `//! Phase 0 only tunnels `describe` and `handle-request`. Host imports still run`
  The worker now proxies the full `HostApi` over RPC (`src/worker.rs:40`); the same stale framing is in `src/protocol.rs:4-8` ("Host imports … are the next phase"), `src/remote.rs:7` ("phase-1 table") and `tests/process_isolation.rs:3` ("Phase 0"). A reader trusting `lib.rs` would conclude the RPC proxy does not exist.

- **F21 [P3] `exit(101)` from inside the worker** — `FerrisFramework/ferris-appd/src/worker.rs:100`
  Quote: `                            std::process::exit(101);`
  Also at `:130`. It runs after the error frame is written, so the supervisor sees the failure either way, but it skips the socket unlink and any `Shutdown` handling; `Worker::Drop`/`restart` do the cleanup by convention, not by construction. Returning an error from `run` (and letting `main` decide the code) keeps one exit path.

- **F22 [P3] OS policy via external binaries** — `FerrisFramework/ferris-appd/src/supervisor.rs:1179`
  Quote: `    let mut command = std::process::Command::new("nice");`
  `kill -STOP`/`-CONT` (`:194`, `:212`) and `nice` require coreutils in `PATH` of the server process; a minimal image fails to start or pause an app with an opaque error. `libc::setpriority`/`kill` behind one `#[cfg(unix)]` module, or `CommandExt::pre_exec`, removes the shell-tool dependency and the extra `nice` process in the tree.

- **F23 [P3] A protocol value nothing emits** — `FerrisFramework/ferris-appd/src/protocol.rs:122`
  Quote: `    /// `none`, `session`, `capability:<name>` or `custom`.`
  `auth_name` produces `none`/`session`/`capability:<name>`/`inherit` (`src/worker.rs:294-303`) and `ferris-server` refuses anything else with 403 (`process_routes.rs:175-178`), so `custom` is documentation for a value that would be rejected.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B (and C) |
|---|---|---|
| Host import surface | `ferris-wasm` trait `HostApi` | `ferris-appd/src/remote.rs:184-868` (forwarding), `ferris-appd/src/host_rpc.rs:327-1241` (dispatch) |
| Transport/TLS/policy spec encoding | `ferris-wasm` types (`TlsClient`, `OutboundPolicy`, `DnsZone`, …) | encode `src/remote.rs:48-135`, decode `src/host_rpc.rs:50-324`; no version byte (`src/protocol.rs:18`) |
| Route auth policy | `ferris_wasm::RouteAuth` | string form `src/worker.rs:294-303`, parser `ferris-server/src/router/process_routes.rs:127-179` |
| App descriptor | WIT/`ferris_wasm::Descriptor` | `src/protocol.rs:116-144` + projection `src/worker.rs:259-292` |
| Caller identity | `ferris_auth::User` | `UserContext` (wire), 4 conversions: `src/remote.rs:858-867`, `src/protocol.rs:27-34`, `router/process_app.rs:83-87`, `router/process_routes.rs:199-203` |
| Host services (queue, scheduler, http policy, streams) | `ferris-wasm` store `HostServices` (`host_impl/real.rs:169`) | `src/host_rpc.rs:1248-1251` builds a second one per deployment |
| Per-app metrics | `ferris_wasm::ProcessAppMetrics` | `src/metrics.rs:12` + converter `router/console.rs:187-195` |
| Ambient execution state | `RealHostApi` fields (`real.rs:129-153`) | one instance shared by N workers (`plugin_boot.rs:297,319`) |
| OS policy defaults | `[wasm.apps]` (`ferris-cli/src/config/wasm.rs`) | `DEFAULT_APP_NICE` (`src/supervisor.rs:40`), `START_TIMEOUT` (`:33`), `CgroupLimits::default()` (`src/cgroup.rs:30`) |
| DocType registry boot | composition root | `src/host_rpc.rs:1249`, `ferris-report/src/http.rs:1233` |

What appd does **not** duplicate, and must not start duplicating: the transport
implementations. `streams_*`, `udp_*`, `raw_*`, `dns_*` are forwarded as specs to
`ferris-server`'s `StreamService` and nothing in this crate opens a socket to a
peer; that is the right shape and the reason the worker can be trusted with no
credentials. The duplication is in the *encoding* of those specs, not in their
execution.

## 6. Proposed target structure

```
ferris-appd/src/
├── lib.rs                 published API only:
│                          ProcessApp, ProcessApps, AppCaller, AppCallerError,
│                          Supervisor, SupervisorConfig  (re-exported, nothing else)
├── supervisor/
│   ├── mod.rs             Supervisor: spawn/restart/shutdown of one app; owns policy
│   ├── worker.rs          Worker = child handle + control stream + descriptor
│   ├── queue.rs           AppQueue, Queued, FIFO, busy flag, metrics snapshot
│   └── launch.rs          binary resolution, `nice`/cgroup attach, socket paths
├── rpc/
│   ├── mod.rs             private
│   ├── host.rs            serve(stream, api, app, execution) — app from the host, not the frame
│   ├── worker.rs          RemoteHostApi over a `HostCall` enum (exhaustive)
│   └── codec.rs           one encoder/decoder per ferris-wasm spec type
├── protocol/
│   ├── mod.rs             private; version byte + frame limit
│   ├── frame.rs           read_frame/write_frame
│   └── messages.rs        HostToWorker/WorkerToHost
├── policy/
│   ├── cgroup.rs          cgroup v2 writes
│   └── limits.rs          CgroupLimits, populated from `[wasm.apps]`
├── metrics.rs             returns ferris_wasm::ProcessAppMetrics (no local DTO)
└── main.rs                worker entry (arg parsing can stay hand-rolled; it is a private binary)
```

Moves and visibility changes:

1. `protocol::ProcessDescriptor/ProcessRoute/ProcessMethod` → **`ferris-wasm`**, and
   keep `RouteAuth`/`RouteKind` typed (kills F6, F7).
2. `impl HostApi for RemoteHostApi` + `dispatch` → one `HostCall` enum in
   **`ferris-wasm`** with `encode`/`decode`/`dispatch`, matched exhaustively on
   both sides (kills F1, F2, F11).
3. `host_rpc::host_api` → deleted; `ferris-wasm` publishes a shared-services
   handle and the composition root passes it to `Supervisor::start`
   (kills F5, F16).
4. `serve` takes the app name (or the frame loses `app`) and an explicit caller
   per call; `set_current_user` leaves the transport (kills F3, F4, F13).
5. `metrics::ProcessMetrics` → deleted in favour of the `ferris-wasm` DTO (F12).
6. `cgroup`, `metrics`, `protocol`, `host_rpc`, `remote` become `pub(crate)`
   (F7); `ProcessApps::remove`/`is_empty`, `Worker::describe`, `pause`/`resume`,
   `worker::{text_body, default_probe_component}` are deleted or moved behind
   `#[cfg(test)]` (F19).
7. `supervisor.rs` and `host_rpc.rs` split as above (F8); no file over 600 lines.

## 7. Risks and open questions

- **Not verified by execution.** Nothing was built or run (audit rules). F2 rests
  on serde's missing-field behaviour with the `Args` struct read at
  `src/host_rpc.rs:862-873` (no `#[serde(default)]`); it follows from the code,
  not from a failing test. F3/F4 rest on reading the single-instance construction
  (`plugin_boot.rs:297,319`) and `RealHostApi`'s fields (`host_impl/real.rs:134-153`);
  I did not trace every concurrent `serve` task under load.
- **Blast radius of F4** depends on whether `StreamService` re-checks the caller's
  grants against the `app` string; I read only `ferris-server/src/plugin_net`
  enough to see that it receives `app` from the guest, not the whole admission
  path. Whoever takes the fix should confirm whether an app can open a listener
  another app's grant authorises.
- **F5 may be deliberate for the CLI paths** (a bench-local host with no
  `PluginStore`), but `plugin_boot.rs` *has* a store and still uses
  `RealHostApi::new`; the `ferris-wasm` doc says that constructor is for
  "exactly one host", so either the doc or the call site is wrong. This cannot be
  decided inside `ferris-appd`: `with_shared` is `pub(crate)` in another crate.
- **Where the descriptor should live** (F6/F7) is a cross-front decision:
  `ferris-server/src/router`, `ferris-cli` and `ferris-wasm` all have a stake. If
  the orchestrator keeps `ProcessDescriptor` in appd, the alternative is to make
  it appd's *published* type and stop re-exporting `registry` — but then the
  string grammars survive, which is the worse trade.
- **Hot reload and F9**: whether a restarted worker may legitimately change its
  descriptor depends on `ferris dev`'s rebuild policy (`ferris-cli/src/commands/dev/run.rs`
  replaces the whole caller on a component change, so today's answer is "no").
- Unix-only assumptions (Unix sockets, `/proc`, cgroup v2) are undocumented at
  the crate root; `metrics.rs:4-6` and `cgroup.rs:8-10` mention the fallback but
  the supervisor has no non-Linux path.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/cgroup.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/host_rpc.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/main.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/metrics.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/protocol.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/registry.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/remote.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/supervisor.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/src/worker.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/tests/connectors.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-appd/tests/process_isolation.rs
