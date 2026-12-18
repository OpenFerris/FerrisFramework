# ferris-server/plugin_net + background (part 1) — architecture audit

Front `fw-server-net-1` — 19 files, 4,889 lines.

## 1. Scope

This slice is the **transport and background-runtime half** of the composition
root. It owns nothing the router dispatches and nothing the CLI parses; it owns
the sockets, the datagram/DNS surfaces and the background consumers.

- `ferris-server/src/plugin_net/**` — the app network surface:
  - `mod.rs` builds `PluginNetwork` at boot (`PluginNetwork::start`), registers
    the process-wide `StreamService` and the `ProcessService`, binds the
    `%stream` listeners an app declared and spawns one TLS listener per app that
    declares `tls-server` routes.
  - `streams/**` is the `StreamService` implementation: byte streams
    (`tcp`/`tls`/`ws`/`wss`), datagram sockets (`udp`, raw/ICMP), authoritative
    DNS, the entry table and the pump.
  - `tls_routes.rs` binds and serves the per-app TLS HTTP listener.
  - `egress.rs` is the outbound allow-list/private-address policy shared by
    every stream, datagram and DNS path.
- `ferris-server/src/background/**` — the job-side runtime: the bulk
  export/import handler (`data.rs`) and the email hub, its worker, its IMAP
  pollers and the two mailer-port adapters (`email/mod.rs`).
- `ferris-server/tests/**` — the black-box proofs of the same seam:
  `plugin_net/{main,process,datagram,rpc_connectors}.rs` drive real loopback
  sockets and the real worker RPC chain; `host_doctype_audit.rs` audits the
  compiled host DocType catalog (unrelated to the network, assigned here).

Wiring: `ferris-server/src/lib.rs:38` (`pub mod background`, gated on `jobs`) and
`ferris-server/src/lib.rs:47` (`pub mod plugin_net`, gated on `wasm`).
`plugin_net::PluginNetwork` is started once in
`ferris-server/src/server/run.rs:584`; `background::*` is called from
`ferris-server/src/server/run.rs:448,495,525,623` and from
`ferris-server/src/router/build.rs:261`. The seam itself is
`ferris_wasm::set_stream_service` (`ferris-server/src/plugin_net/mod.rs:75`), so
the app worker (`ferris-appd`) reaches it over RPC rather than opening its own
socket: `RemoteHostApi` → `host_rpc::serve` → `RealHostApi` →
`ServerStreams` (`ferris-server/tests/plugin_net/rpc_connectors.rs:5-8`).

Target check, short form: **one seam holds** (single `StreamService` registered
process-wide and proxied to workers — no second transport anywhere in this
slice), but the *policy* half of the seam is **not** single-owner: the outbound
allow-list is implemented twice, in two crates, and has already drifted (§4 F1).

## 2. Published API surface

Public types/functions of this slice and who consumes them (consumer found by
grep, excluding the definition site):

| Item | Declared | Consumers |
|---|---|---|
| `pub struct PluginNetwork`, `start`, `Drop` | `ferris-server/src/plugin_net/mod.rs:44,66,51` | `ferris-server/src/server/run.rs:584` (only) |
| `pub use streams::{ServerStreams, bind_declared_listeners}` | `ferris-server/src/plugin_net/mod.rs:26` | `ferris-server/tests/plugin_net/support.rs:13,75`; `ferris-server/src/router/plugin_routes/mod.rs:45` (doc link) |
| `pub mod tls_routes` (`TlsRoutePlan`, `plan`, `spawn`, `build_server_config`) | `ferris-server/src/plugin_net/mod.rs:24`; `tls_routes.rs:45,66,294,181` | `ferris-server/src/plugin_net/mod.rs:107,115`; `ferris-server/src/plugin_net/streams/tls.rs:64` |
| `ServerStreams::describe`, `live`, `new` | `ferris-server/src/plugin_net/streams/mod.rs:162,168,146` | `ferris-server/tests/plugin_net/datagram.rs:38,55` |
| `impl StreamService for ServerStreams` (connect/listen/send/close, udp/raw/dns) | `ferris-server/src/plugin_net/streams/service.rs:58` | the runtime bridge `ferris-wasm/src/host_impl/streams.rs:26-70` via `ferris_wasm::stream_service()` |
| `pub struct DataJob`, `DataJobKind`, `JobHandler` | `ferris-server/src/background/data.rs:34,28,104`; re-exported `ferris-server/src/background.rs:45` | `ferris-server/src/background.rs:141-142` only |
| `pub struct EmailHub`, `build_email_hub`, `start_email_worker`, `EmailHubMailer`, `QueueMailer`, `email_hub_mailer`, `integrations_mailer` | `ferris-server/src/background/email/mod.rs:62,124,544,584,631,611,664` | `ferris-server/src/server/run.rs:448,495,525,623`; `ferris-server/src/router/build.rs:261` |
| `pub struct ImapPollers`, `start_imap_pollers`, `imap_config` | `ferris-server/src/background/email/mod.rs:91,719,684` | **none** outside `background/email/` (see F8) |
| `pub use log::{DbMailLog, LoggedEmailHandler, settings_default_account}` | `ferris-server/src/background/email/mod.rs:32` | `settings_default_account` only inside `ferris-server/src/background/email/mod.rs:160` (see F8) |

Error surface: every admission check returns
`ferris_wasm::host::BridgeError` (`unsupported`/`unimplemented`), while the
per-stream operations return `anyhow` strings (`ferris-server/src/plugin_net/streams/service.rs:221`)
— the two conventions coexist in one seam (F7).

## 3. Internal structure map

```
ferris-server/src/
├── background.rs                          578   queue build, app worker, push sweep,
│                                                  dispatcher fallback, scheduler, module events
└── background/
    ├── data.rs                            141   DataJob / DataJobKind (bulk export-import)
    ├── email/
    │   ├── mod.rs                         790   hub, EmailTransport impl, EmailHubMailer,
    │   │                                          QueueMailer, IMAP pollers, account mapping
    │   ├── log.rs                         485   (out of front)
    │   └── tests.rs                       508   (out of front)
    └── tests.rs                            68   (out of front)
plugin_net/
├── mod.rs                                 130   PluginNetwork: stream service + process
│                                                  service + declared listeners + TLS routes
├── egress.rs                              216   allow-list, private-address rule, wildcard bind
├── tls_routes.rs                          452   per-app TLS listener, rustls config, SNI
└── streams/
    ├── mod.rs                             219   ServerStreams, budgets, Limits constants
    ├── service.rs                         329   StreamService impl (connect/listen/send/close)
    ├── tests.rs                           270   address parsing, source/sink, max-frame slicing
    ├── datagram/
    │   ├── parse.rs                        37   peer/destination parsing
    │   ├── policy.rs                       66   udp/raw admission, datagram egress policy
    │   ├── pump.rs                        106   shared receive loop for UDP and raw
    │   ├── raw.rs                         145   raw-open/raw-send/raw-close
    │   └── udp.rs                         203   udp-connect/listen/send/close
    └── dns/
        ├── tests.rs                       131   answers, CNAME, refusals, loopback bind
        └── zone.rs                        492   zone parse + DNS wire codec
ferris-server/tests/
├── host_doctype_audit.rs                  569   compiled catalog invariants
└── plugin_net/
    ├── main.rs                             26   test-target root (mod declarations)
    ├── process.rs                          96   platform::process-* against the supervisor
    ├── datagram.rs                        183   UDP + authoritative DNS over real sockets
    └── rpc_connectors.rs                  418   every connector through the worker RPC seam
```

Layout: `plugin_net` + `plugin_net/`, `streams` + `streams/`, `datagram` +
`datagram/`, `dns` + `dns/` all follow `Name/mod.rs` + children. The single
violation in the slice is `background.rs` **plus** `background/` (F3), and
`tests/plugin_net/main.rs` beside its siblings is the conventional
`tests/<name>/main.rs` target, not a violation.

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P0 | duplication / layering | `ferris-server/src/plugin_net/egress.rs:33,106,118` vs `ferris-wasm/src/host_impl/http/policy.rs:199,116,141` | The outbound allow-list and the private-address rule are implemented twice, in two crates, and already disagree | Two owners for one concept; a stream and an `io::request` to the same host can be judged differently | Move the rule into one crate (Core/wasm `HttpPolicy`) and have `egress` wrap it |
| F2 | P1 | duplication / coupling | `ferris-server/src/plugin_net/tls_routes.rs:181` vs `ferris-server/src/tls.rs:200` | Two public `build_server_config` functions assemble a rustls server config; the plugin one has no revocation gate | Two owners for one responsibility; a plugin TLS listener silently lacks a control the host listener enforces | One builder in `tls.rs`, parameterised by material source and revocation |
| F3 | P1 | fragmentation / naming | `ferris-server/src/background.rs:44` (`mod data;`) with `ferris-server/src/background/` | `Name.rs` + `Name/` mixed pattern, and the file holds six unrelated concerns | Explicitly forbidden layout; hides where the module lives | Move to `background/mod.rs` + `queue.rs`, `worker.rs`, `scheduler.rs`, `sweep.rs` |
| F4 | P1 | fragmentation | `ferris-server/src/background/email/mod.rs:472` (+790 lines) | Hub, HTTP transport impl, two mailer-port adapters, IMAP pollers and config mapping in one file | 600+ line file with several unrelated concerns | Split into `hub.rs`, `transport.rs`, `mailer.rs`, `pollers.rs`, `config.rs` |
| F5 | P2 | dead-code / contract-drift | `ferris-server/src/plugin_net/streams/mod.rs:109`, `ferris-server/src/background/email/mod.rs:37`, `ferris-server/src/plugin_net/streams/dns/zone.rs:20` | Every host-wide budget is `usize::MAX` (or `1<<40`), so `admit_*` can never refuse, while the doc comments still describe the cap | Dead guard code presented as a live control | Either delete the budget machinery and the comments, or restore real limits |
| F6 | P2 | dead-code / duplicated surface | `ferris-server/src/plugin_net/tls_routes.rs:171`, `ferris-server/src/plugin_net/streams/tls.rs:51` | `BuiltTls::routes` is hard-coded to `1`, so `TlsRoutePlan.routes` and its log line always say 1; `tls_routes::build_for_app` duplicates `ServerStreams::server_tls` | Observable metric is wrong, and two paths resolve the same `tls-server` record | Count `tls_routes.len()`; keep one resolver |
| F7 | P2 | error-handling | `ferris-server/src/plugin_net/streams/service.rs:221` | Admission returns typed `BridgeError`; stream ops return `anyhow` strings | Same seam, two error contracts | Return `BridgeError` from every `StreamService` method |
| F8 | P3 | dead-code | `ferris-server/src/background/email/mod.rs:684,719,91,32` | `imap_config`, `start_imap_pollers`, `ImapPollers`, `settings_default_account` are `pub` (via `pub use email::*`) with no consumer outside the module | Published surface nobody uses | Make them `pub(crate)` or private |
| F9 | P3 | naming | `ferris-server/src/plugin_net/streams/raw.rs` vs `ferris-server/src/plugin_net/streams/datagram/raw.rs`; `ferris-server/src/plugin_net/mod.rs:84` | Two modules named `raw` with unrelated meanings; `PluginNetwork::start` also registers the *process* supervisor | Misleading names; a network constructor owning process supervision | Rename `datagram/raw.rs` → `datagram/raw_sockets.rs`; move `set_process_service` to `plugin_process` |
| F10 | P3 | test-gap | `ferris-server/src/plugin_net/tls_routes.rs:444`; `ferris-server/tests/plugin_net/rpc_connectors.rs:42`; `ferris-server/src/plugin_net/streams/dns/tests.rs:127` | SNI matching is asserted on a copy of the predicate, not the resolver; the "second `set_stream_service` is refused" branch is unreachable in tests (global is never reset); `dns_host` is tested outside the front's file | Untested real branches | Build a real `ClientHello` fixture; inject the registry instead of a `OnceLock` |
| F11 | P3 | docs-drift | `ferris-server/src/plugin_net/streams/mod.rs:103-108`; `ferris-server/src/plugin_net/streams/dns/mod.rs:37-40` (context) | Comments justify a cap that the constant no longer enforces | The comment asserts a property the code does not have | Fold into F5 |

### F1 [P0] The outbound allow-list and private-address rule have two owners, and they have drifted

- **F1 [P0] the egress policy is implemented twice** — `ferris-server/src/plugin_net/egress.rs:33`
  Quote: `let allowed_hosts = std::env::var("FERRIS_HTTP_ALLOWED_HOSTS").map_or_else(`
  and `ferris-wasm/src/host_impl/http/policy.rs:199` reads the same variable with
  the same default list and the same `*.suffix` matcher, declared as
  `pub(super) fn host_in` at `ferris-wasm/src/host_impl/http/policy.rs:116` and
  re-declared here, with an identical body, at
  `ferris-server/src/plugin_net/egress.rs:106`:
  Quote: `pub fn host_in(allowed: &[String], host: &str) -> bool {`
  Why: `egress.rs` is a copy of `HttpPolicy`'s rule
  inside `ferris-server`, while the HTTP path keeps the original in
  `ferris-wasm`. One concept, two sources of truth, in two crates.
- **F1b [P0] the two copies already disagree on the private ranges** —
  `ferris-server/src/plugin_net/egress.rs:118`
  Quote: `pub fn ip_is_private(addr: IpAddr) -> bool {`
  The `ferris-wasm` copy classifies the documentation ranges as private
  (`ferris-wasm/src/host_impl/http/policy.rs:150-153`: `192.0.2.0/24`,
  `198.51.100.0/24`, `203.0.113.0/24`); the server copy (`ferris-server/src/plugin_net/egress.rs:118-139`) does
  not. Consequence: an app without `http-unrestricted` is refused
  `io::request` to `192.0.2.10` and allowed `connect-stream`/`udp-connect` to
  the same address. The drift is silent, in the security-relevant direction, and
  only a shared owner can prevent the next divergence.
- **F1c [P0] the drift is invisible to the tests** — the server test asserts the
  weaker rule (`ferris-server/src/plugin_net/egress.rs:162`
  Quote: `for raw in ["93.184.216.34", "2001:4860:4860::8888"] {`) and never
  compares against the `ferris-wasm` copy, so no test can fail when the two
  diverge further.

### F2 [P1] Two `build_server_config` functions own the same responsibility; the plugin one drops the revocation gate

- **F2 [P1] duplicated TLS server-config builder** —
  `ferris-server/src/plugin_net/tls_routes.rs:181`
  Quote: `pub fn build_server_config(`
  against `ferris-server/src/tls.rs:200`
  Quote: `pub fn build_server_config(`
  Same crate, same public name, two implementations of "assemble a rustls
  `ServerConfig` from PEM material, client-auth policy, min version and ALPN".
- **F2b [P1] the divergence is a dropped security control** —
  `ferris-server/src/tls.rs:202`
  Quote: `revocation: Option<Arc<dyn CertificateRevocation>>,`
  The host builder accepts a revocation gate (`ferris-server/src/tls.rs:240-247`); the plugin
  builder (`ferris-server/src/plugin_net/tls_routes.rs:181-255`) has no such parameter and its verifier is
  built straight from `WebPkiClientVerifier` (`ferris-server/src/plugin_net/tls_routes.rs:212`). A route
  served on a plugin TLS listener with `client-auth: required` therefore
  validates the chain but never consults the revocation store the host listener
  uses. Two owners means a control added to one is absent from the other with no
  compiler or test signal.

### F3 [P1] `background.rs` + `background/` is the forbidden mixed layout, and the file holds six concerns

- **F3 [P1] mixed `Name.rs` + `Name/`** — `ferris-server/src/background.rs:44`
  Quote: `mod data;`
  `background.rs` declares `mod email;` (line 38) and `mod data;`, which resolve
  to `background/email/mod.rs` and `background/data.rs`: the file is both a
  module and a directory of modules. This is the exact pattern README §2 forbids
  ("Never both `foo.rs` and `foo/` in the same parent directory").
- **F3b [P1] the file is a god file by concern, not by size only** —
  `ferris-server/src/background.rs:64`
  Quote: `async fn build_queue(settings: &ServerSettings, pool: &Db, config: QueueConfig) -> JobQueue {`
  The same 578-line file also owns the default queue (`:85`), the app worker
  and its dispatcher policy (`:120`), the in-process push sweep (`:216`), the
  plugin `handle-job` fallback (`:248`) and the scheduler plus module
  `scheduler_events` registration (`:338`, `:393`). Three of those are policy
  decisions about *which* consumer runs where (`push_sweep_is_inline`, `:206`),
  and they are only discoverable by reading the whole file.

### F4 [P1] `background/email/mod.rs` is a 790-line file with five responsibilities

- **F4 [P1] one file, five independent contracts** —
  `ferris-server/src/background/email/mod.rs:472`
  Quote: `impl ferris_email::EmailTransport for EmailHub {`
  The file holds: the hub and its queue (`:62-196`), the `ferris_email` transport
  impl (`:472-526`), the `ferris_core::ports::MailerPort` adapter (`:584-606`),
  the `ferris_integrations` `Mailer` adapter (`:631-656`), the IMAP pollers
  (`:91-111`, `:719-758`) and the config mapping (`:684-707`, `:764-787`). The
  two mailer adapters are the same code twice (see §5), which is what makes the
  file grow: a new delivery path adds a fourth copy rather than a new module.
- **F4b [P1] the file is over the 600-line judgment line with unrelated
  concerns** — `ferris-server/src/background/email/mod.rs:790`
  Quote: `mod tests;`
  The test module lives outside (508 lines), so the 790 lines are all
  production code.

### P2/P3 findings

- **F5 [P2] the per-process budgets are neutralised while their comments still
  claim them.**
  `ferris-server/src/plugin_net/streams/mod.rs:109`
  Quote: `const MAX_STREAM_LISTENERS: usize = usize::MAX;`
  — preceded by `ferris-server/src/plugin_net/streams/mod.rs:103-108` "Before this cap an app could bind
  listeners until the process ran out of descriptors", followed by
  `admit_stream_listener` (`:198`) and `fills_listener_budget` (`:117`) that can
  never refuse, and a test that asserts exactly that
  (`ferris-server/src/plugin_net/streams/mod.rs:215` `fn the_listener_budget_is_effectively_unbounded`).
  Same shape in the same slice:
  `ferris-server/src/background/email/mod.rs:37`
  Quote: `const MAX_GROUP_RECIPIENTS: usize = usize::MAX;`
  — glued to the comment "unbounded, a single request could enqueue an
  arbitrary number of jobs. The route reports the refusal." and to the guard at
  `:434` that can never fire. Also `ferris-server/src/plugin_net/streams/dns/zone.rs:20`
  (`if zone.records.len() > MAX_DNS_RECORDS {`, with `MAX_DNS_RECORDS =
  usize::MAX` at `ferris-server/src/plugin_net/streams/dns/mod.rs:40`) and `ferris-server/src/plugin_net/streams/dns/mod.rs:46`
  (`MAX_DNS_TCP_CONNECTIONS: usize = 1 << 40`) — the latter is the permit count
  of `spawn_dns_tcp`'s semaphore (`ferris-server/src/plugin_net/streams/dns/service.rs:173`), a cap no
  peer can reach. This is dead code that reads as a live control; a reader
  auditing DoS exposure is actively misled. (Not every constant in the slice is
  neutralised: `MAX_LISTENER_CONNECTIONS` is 128 —
  `ferris-server/src/plugin_net/streams/raw.rs:62` — and so are the datagram
  payload caps and `MAX_ATTACHMENT_BYTES`, which makes the disabled ones look
  deliberate only by contrast.)
- **F6 [P2] the planned route count is always 1.**
  `ferris-server/src/plugin_net/tls_routes.rs:171` (`routes: 1,` inside
  `build_for_app`) and `ferris-server/src/plugin_net/tls_routes.rs:121-131`, which reports
  `routes: count` from that single builder while the loop above
  (`:104-120`) may have validated several TLS routes. `TlsRoutePlan.routes` and
  the boot log (`ferris-server/src/plugin_net/tls_routes.rs:320-325`) therefore under-report. The building
  itself is also duplicated: `tls_routes::build_for_app` (`:144-173`) resolves
  cert/key/ca exactly as `ServerStreams::server_tls` does
  (`ferris-server/src/plugin_net/streams/tls.rs:56-63`), so the same `tls-server` record has two resolvers.
- **F7 [P2] two error contracts in one seam.**
  `ferris-server/src/plugin_net/streams/service.rs:221`
  (`.ok_or_else(|| anyhow::anyhow!("unknown or closed stream \`{stream_id}\`"))?;`)
  and `ferris-server/src/plugin_net/streams/service.rs:235` (`.map_err(|_| anyhow::anyhow!("stream \`{stream_id}\` closed before the write"))`)
  return opaque strings, while the same trait's admission path returns
  `BridgeError::unsupported` (`ferris-server/src/plugin_net/streams/datagram/policy.rs:14`, `ferris-server/src/plugin_net/streams/service.rs:38`). The
  caller in `ferris-wasm/src/host_impl/streams.rs:26-70` passes both through
  unchanged, so the guest cannot distinguish "you asked for something the host
  does not grant" from "that id is gone".
- **F8 [P3] dead public surface in the email module.**
  `ferris-server/src/background/email/mod.rs:684` (`pub fn imap_config`),
  `:719` (`pub fn start_imap_pollers`), `:91` (`pub struct ImapPollers`) and the
  re-export at `:32` (`settings_default_account`) are reachable through
  `ferris-server/src/lib.rs:38` + `ferris-server/src/background.rs:40` (`pub use email::*`) but have no consumer
  outside `background/email/` (`grep -rn "imap_config\|ImapPollers\|settings_default_account\|start_imap_pollers" --include='*.rs' .`
  → only the definition/uses inside that directory). Same for
  `DataJobKind` (`ferris-server/src/background/data.rs:28`): `grep -rn "DataJobKind" --include='*.rs' .`
  finds only its definition and `ferris-server/src/background.rs:141-142`.
- **F9 [P3] naming and misplaced responsibility.**
  `ferris-server/src/plugin_net/streams/raw.rs` is "tcp/tls byte streams" while
  `ferris-server/src/plugin_net/streams/datagram/raw.rs` is "raw IP sockets" —
  two `raw` modules, unrelated meanings, one import away from confusion
  (`ferris-server/src/plugin_net/streams/datagram/raw.rs:12` imports `bind_authority` from
  `super::super::raw`). Also `ferris-server/src/plugin_net/mod.rs:84`:
  `PluginNetwork::start` registers the *process* supervisor
  (`set_process_service`), so the network constructor owns a non-network global.
- **F10 [P3] test gaps and untestable branches.** The SNI resolver is never
  exercised: `ferris-server/src/plugin_net/tls_routes.rs:444`
  Quote: `assert!(resolver.names.iter().any(|entry| "example.test" == entry));`
  — the test re-implements the matching predicate instead of calling
  `SniResolver::resolve`, and the comment at `:442-443` says so. The "second
  registration is refused" branch (`ferris-server/src/plugin_net/mod.rs:77-81`) cannot be reached
  because `set_stream_service` is a `OnceLock` with no reset
  (`ferris-wasm/src/host/globals.rs:363`), which is why
  `ferris-server/tests/plugin_net/rpc_connectors.rs:42`
  (`assert!(set_stream_service(Arc::new(streams)));`) has to serialise itself
  with a private `Once` (`:36`) instead of the crate's `test_scope` lock — and
  `test_scope` is `#[cfg(test)] pub(crate)` (`ferris-server/src/lib.rs:79-80`),
  so an integration test can never use it. `dns_host` is tested in
  `ferris-server/src/plugin_net/streams/dns/tests.rs:127` while the function lives in `ferris-server/src/plugin_net/streams/dns/service.rs:111` (outside
  this front), which is fine but means this file's test does not cover its own
  code.
- **F11 [P3] doc drift on the removed caps.** `ferris-server/src/plugin_net/streams/mod.rs:104-108` and
  `ferris-server/src/plugin_net/streams/dns/mod.rs:37-40` ("512 names is far past a real app's zone") describe
  limits the constants no longer impose. Folded into F5 for the fix, listed
  separately because the comment is the misleading artefact.
- **F12 [P3] duplicated expression.** `ferris-server/src/plugin_net/streams/datagram/udp.rs:151` and `:160`
  build `datagram_info("udp", local_addr.to_string(), None, local_addr.port())`
  twice for one entry; `ferris-server/src/background/email/mod.rs:584-606` and `:631-656` are the
  same `send` body (build `Email`, clone the queue, `handle.spawn`) against two
  traits, and `:611-619` / `:664-673` build the same `(queue, handle)` pair twice.

## 5. Duplication and overlapping ownership

Concrete pairs, each with the two owners:

| Concept | Owner A | Owner B | State |
|---|---|---|---|
| Outbound host allow-list + `*.suffix` matcher | `ferris-server/src/plugin_net/egress.rs:106-115` | `ferris-wasm/src/host_impl/http/policy.rs:116-125` | identical code, two crates |
| Private/loopback address classification | `ferris-server/src/plugin_net/egress.rs:118-139` | `ferris-wasm/.../http/policy.rs:141-166` | **drifted** (TEST-NET missing in A) |
| Default allow-list (`localhost`, `127.0.0.1`) | `ferris-server/src/plugin_net/egress.rs:33-42` | `ferris-wasm/.../http/policy.rs:199-208` | identical |
| rustls `ServerConfig` assembly | `ferris-server/src/plugin_net/tls_routes.rs:181-255` | `ferris-server/src/tls.rs:200-260` | B has revocation + mTLS policy; A does not |
| PEM cert/key/CA parsing | `ferris-server/src/plugin_net/tls_routes.rs:341-367` | `ferris-server/src/tls.rs:382-416` (and `ferris-wasm/src/tls.rs:149,165`) | three copies |
| `tls-server` record resolution | `ferris-server/src/plugin_net/tls_routes.rs:144-173` | `ferris-server/src/plugin_net/streams/tls.rs:51-73` | two paths, same builder |
| Certificate `*.suffix` matching rule | `ferris-server/src/plugin_net/tls_routes.rs:274-278` (resolver) | `ferris-server/src/plugin_net/tls_routes.rs:445-450` (test) | rule copied into the test |
| "queue + spawn the enqueue" mailer | `ferris-server/src/background/email/mod.rs:584-606` (`MailerPort`) | `ferris-server/src/background/email/mod.rs:631-656` (`integrations::Mailer`) | two adapters, one body |
| Datagram/stream id lifecycle (`closed` event) | `ferris-server/src/plugin_net/streams/mod.rs:197` (`close_datagram`) | `ferris-server/src/plugin_net/streams/service.rs:295-328` (`close`/teardown) | one concept, two implementations by table |
| Engine field vocabulary | `ferris-server/tests/host_doctype_audit.rs:18-31` (`ENGINE_FIELDS`, 12 names) | `FerrisCore/ferris-document/src/engine/support/shape.rs:27-36` (`SYSTEM_COLUMNS`, 8 names) and `FerrisCore/ferris-document/src/engine/support/perm.rs:478-489` (10 names) | three overlapping lists; the test's list adds `idx`/`parent`/`parenttype`/`parentfield` (child-table columns) without saying so |

The "one seam, proxied to workers" invariant itself is **not** duplicated:
`TransportCore::announce`/`event` (`ferris-server/src/plugin_net/streams/core.rs:63-90`) are the only places
that decide between the in-process store and the process app's RPC caller, and
`ServerStreams` is the only `StreamService` implementation in the workspace
(`ferris-appd/src/remote.rs:686-830` forwards to it over RPC, it does not open
sockets).

## 6. Proposed target structure

No code, just the moves and visibility changes.

1. **One egress owner.** Keep `ferris-wasm`'s `HttpPolicy` as the single
   implementation and expose a narrow, published policy type from it
   (`allow_list()`, `classify(ip)`, `is_wildcard_bind(host)`). `plugin_net/egress.rs`
   becomes a thin adapter (or disappears) that holds the *caller's bits*
   (`unrestricted`, `allow_private`) and delegates the rule. The stream,
   datagram and DNS paths then share the decision with `io::request` by
   construction, not by copy. This is the wave that must land first: every other
   fix here depends on it.
2. **One TLS builder.** `plugin_net/tls_routes.rs` stops building rustls;
   `src/tls.rs::build_server_config` grows a material-source parameter
   (`Paths` | `Pem`) and the revocation argument. `TlsRoutePlan` stops exposing
   `rustls::ServerConfig` (see risks) and carries the inputs instead.
3. **`background/` becomes a folder.** `src/background/mod.rs` declares only
   children: `queue.rs` (`build_queue`, `build_default_queue`), `worker.rs`
   (`start_app_worker`, `PluginJobHandler`, `push_sweep_is_inline`,
   `spawn_push_sweep`), `scheduler.rs` (`start_scheduler`,
   `register_module_scheduler_events`, `seed_integration_schedules`,
   `INTEGRATION_SWEEPS`), `data.rs` (unchanged).
4. **`background/email/` becomes a folder of fragments.** `mod.rs` keeps the
   re-exports only; `hub.rs` (the type + `build_email_hub` + attachment access),
   `transport.rs` (`EmailTransport` impl), `mailer.rs` (both port adapters,
   one shared `enqueue` helper), `pollers.rs` (`ImapPollers`,
   `start_imap_pollers`), `config.rs` (`imap_config`, `email_account`,
   `attachment_file_id`). Visibility: `imap_config`, `start_imap_pollers`,
   `ImapPollers`, `settings_default_account`, `DataJobKind` become `pub(crate)`.
5. **Budgets either real or gone.** Keep the `admit`/`fills_*` machinery only if
   the constants carry a number that can be reached; otherwise delete the
   functions, the tests that assert they never fire, and the comments. If the
   intent is "the OS is the ceiling", say that in one line and remove the
   per-call checks.
6. **`PluginNetwork::start` stops registering the process supervisor**; the
   registration moves to the boot sequence beside `plugin_process`, so the
   network constructor owns sockets only.
7. **Error contract**: every `StreamService` method returns `BridgeError` (or a
   typed error converted to it) so "not granted", "wrong owner" and "already
   closed" stay distinguishable at the guest boundary.

## 7. Risks and open questions

- **F1 is cross-crate and cannot be decided here.** Moving the rule to
  `ferris-wasm` means `ferris-server` depends on a *policy* type from the host
  runtime crate — acceptable (it already depends on the `StreamService` trait
  there), but it may belong in Core instead. Whether `plugin_net` should own the
  rule and `ferris-wasm` consume it (the owner's stated direction: "plugin
  networking is one seam owned by the server") is the real question; the audit
  records the duplication either way. **Unresolved:** which crate wins.
- **The TEST-NET drift (F1b) may be intentional** (a stream target on
  `192.0.2.0/24` is a legitimate lab destination, unlike an HTTP call). Nothing
  in the code or comments says so; if it is intentional it must be stated in
  both places, which is again only possible with one owner.
- **`TlsRoutePlan.server_config` is a published `rustls::ServerConfig`**
  (`ferris-server/src/plugin_net/tls_routes.rs:51`). Removing it from the public surface is part
  of the target ("no re-exported third-party types") but `spawn` needs the
  config; the plan should carry the resolved material and build internally.
  Whether tests need to inspect the config is not verified here.
- **The neutralised budgets (F5) might be a deliberate operator decision** made
  during hardening ("the OS fd limit is the real ceiling"). The audit does not
  judge the decision, only that the code and the comment disagree; whether the
  product wants a listener cap is the owner's call.
- **`host_doctype_audit.rs` is in this front but is not network code.** Its
  `ENGINE_FIELDS` duplication (§5) is reported here; whether the Core vocabulary
  should be *published* for tests to import is a Core-side question.
- **Not verified:** whether a plugin TLS listener is reachable in a build without
  `wasm` (the whole module is gated at `ferris-server/src/lib.rs:46-47`), whether
  `tests/plugin_net/*` actually run in CI (they skip when the `probe-ok` fixture
  is absent — `tests/plugin_net/main.rs:11-16`), and whether any operator
  configuration can reach `MAX_DNS_TCP_CONNECTIONS`'s 1 TiB semaphore budget.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/background/data.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/background/email/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/egress.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/tls_routes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/service.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/datagram/parse.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/datagram/policy.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/datagram/pump.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/datagram/raw.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/datagram/udp.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/dns/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/dns/zone.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/host_doctype_audit.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/plugin_net/datagram.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/plugin_net/main.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/plugin_net/process.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/plugin_net/rpc_connectors.rs
