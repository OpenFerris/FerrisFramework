# ferris-server/plugin_net + background (part 2) — architecture audit

Front `fw-server-net-2` — 23 files, 5,128 lines.

## 1. Scope

This slice is the **second half** of the app network surface plus the delivery
record and the black-box proofs of the socket seam:

- `ferris-server/src/plugin_net/{mod,material}.rs` — the boot constructor that
  registers the process-wide `StreamService`/`ProcessService`, binds the declared
  listeners and spawns the per-app TLS listeners, and the one resolver for
  `tls-material.secret`.
- `ferris-server/src/plugin_net/streams/{core,io,raw,tls,websocket}.rs` — the
  entry table and the pump (`core`), the two half-traits and the
  `ByteSource`/`WsSource` pairs (`io`), the `tcp`/`tls` listener and outbound TLS
  (`raw`, `tls`), and the outbound `ws`/`wss` client (`websocket`).
- `ferris-server/src/plugin_net/streams/datagram/{mod,tests}.rs` and
  `ferris-server/src/plugin_net/streams/dns/{mod,service}.rs` — the datagram table with its budget gate, the
  datagram/DNS unit proofs, the authoritative-DNS wire constants and the
  UDP/TCP `dns-*` lifecycle.
- `ferris-server/src/background/tests.rs` and `ferris-server/src/background/email/{log,tests}.rs` —
  the push-sweep ownership rule, the `MailLog` implementation over
  `Email Queue`/`Communication`/`Email Group`, and its tests.
- `ferris-server/tests/{declared_routes,document_audit,mtls,pki,process_ws}.rs`
  and `tests/plugin_net/{declared,streams,support,tls}.rs` — the black-box
  proofs: declared routes, the append-only audit, mTLS/PKI, a process-isolated
  WebSocket, the outbound `tcp`/`ws`/`wss` client and the per-app TLS listener.

Wiring: `plugin_net::PluginNetwork::start` is called once from
`ferris-server/src/server/run.rs:584` (part 1); the seam is
`ferris_wasm::set_stream_service` (`ferris-server/src/plugin_net/mod.rs:75`);
`background` is gated on `jobs` (`ferris-server/src/lib.rs:38`) and the email
half on `email` (`ferris-server/src/background.rs:38`).

Answer to the three questions this front was asked:

1. **One owner per transport — yes at the socket level, no at the policy level.**
   `tcp`/`tls` are owned by `ferris-server/src/plugin_net/streams/raw.rs` +
   `ferris-server/src/plugin_net/streams/service.rs`, `ws`/`wss` by
   `ferris-server/src/plugin_net/streams/websocket.rs`, UDP/raw by
   `ferris-server/src/plugin_net/streams/datagram/`, DNS by
   `ferris-server/src/plugin_net/streams/dns/`, inbound WebSocket by the router. No transport is implemented
   twice. The *lifecycle* is not uniform: byte streams fork on
   `process_apps` (`ferris-server/src/plugin_net/streams/core.rs:64,80,103`) while datagrams always go to
   `PluginStore` (`ferris-server/src/plugin_net/streams/datagram/mod.rs:185`, `ferris-server/src/plugin_net/streams/datagram/pump.rs:66`) — see F1.
2. **Egress is *not* applied uniformly.** The owner is
   `ferris-server/src/plugin_net/egress.rs`, but the byte-stream path takes
   `allow_private` from the guest's spec while the datagram path takes it from
   the operator grant (`ferris-server/src/plugin_net/streams/datagram/policy.rs:50` vs `ferris-server/src/plugin_net/streams/service.rs:48-52`) —
   see F3. The cross-crate duplicate in `ferris-wasm` is the P0 of
   `network-background-1.md` F1; it is confirmed here, not re-scored.
3. **Budgets: two are commented out in this half and two upstream.** `MAX_DNS_RECORDS`
   is `usize::MAX` (`ferris-server/src/plugin_net/streams/dns/mod.rs:40`), `MAX_DNS_TCP_CONNECTIONS` is `1 << 40`
   (`ferris-server/src/plugin_net/streams/dns/mod.rs:46`); upstream, `MAX_STREAM_LISTENERS` and
   `MAX_DATAGRAM_SOCKETS` are `usize::MAX` (`ferris-server/src/plugin_net/streams/mod.rs:109,114`). The
   enforcement code is live, the constants make it unreachable — see F5.
4. **Layout:** `plugin_net/`, `streams/`, `datagram/` and `dns/` follow
   `Name/mod.rs` + children. The one violation that touches this slice's tree is
   `background.rs` + `background/` (already reported as `network-background-1.md`
   F3); `tests/plugin_net/main.rs` beside its siblings is the conventional
   `tests/<target>/main.rs` and not a violation.

## 2. Published API surface

| Item | Declared | Consumers |
|---|---|---|
| `pub struct PluginNetwork`, `start` | `ferris-server/src/plugin_net/mod.rs:44,66` | `ferris-server/src/server/run.rs:584` (only) |
| `pub use streams::{ServerStreams, bind_declared_listeners}` | `ferris-server/src/plugin_net/mod.rs:26` (re-export of `ferris-server/src/plugin_net/streams/raw.rs:293`) | `ferris-server/tests/plugin_net/{support,streams,declared,tls}.rs`, `tests/plugin_net/datagram.rs` |
| `pub mod tls_routes` | `ferris-server/src/plugin_net/mod.rs:24` | `ferris-server/tests/plugin_net/tls.rs:7,60,68,189,197` |
| `pub(crate) mod material` → `pub async fn resolve` | `ferris-server/src/plugin_net/material.rs:26` | `ferris-server/src/plugin_net/streams/tls.rs:20,26,32,56,57,60`; `tls_routes` (part 1) |
| `impl StreamService for ServerStreams` (`connect/listen/send/close`, `udp_*`, `raw_*`, `dns_*`) | `ferris-server/src/plugin_net/streams/service.rs:58` | the runtime bridge `ferris-wasm/src/host_impl/streams.rs`; `ferris-appd/src/remote.rs` over RPC |
| `bind_declared_listeners` | `ferris-server/src/plugin_net/streams/raw.rs:293` | `ferris-server/src/plugin_net/mod.rs:94` (only) |
| `pub(super) trait ChunkSource` / `ChunkSink`, `byte_stream`, `websocket_stream` | `ferris-server/src/plugin_net/streams/io.rs:28,35,98,181` | `ferris-server/src/plugin_net/streams/{core,raw,service,websocket}.rs` |
| `pub(super) fn bind_authority`, `split_authority`, `limits_of`, `with_peer`, `spawn_accept_loop` | `ferris-server/src/plugin_net/streams/raw.rs:72,92,123,277,143` | `ferris-server/src/plugin_net/streams/service.rs:22,158`; `ferris-server/src/plugin_net/streams/datagram/{udp,raw}.rs`; `ferris-server/src/plugin_net/streams/dns/tests.rs` |
| `pub(super) struct ServerStreams::client_tls` / `server_tls` | `ferris-server/src/plugin_net/streams/tls.rs:17,51` | `ferris-server/src/plugin_net/streams/service.rs:183`; `ferris-server/src/plugin_net/streams/websocket.rs:100`; `ferris-server/src/plugin_net/streams/raw.rs:251` |
| `pub(super) struct DatagramTable`, `DatagramEntry`, `DatagramKind`, `datagram_info` | `ferris-server/src/plugin_net/streams/datagram/mod.rs:98,88,72,278` | `ferris-server/src/plugin_net/streams/dns/service.rs:15,62` |
| `pub(super) struct Zone`, `DnsListener`, `MAX_QUERY`, `MAX_UDP_ANSWER` | `ferris-server/src/plugin_net/streams/dns/mod.rs:88,95,30,33` | `ferris-server/src/plugin_net/streams/dns/{zone,service,tests}.rs` |
| `pub struct DbMailLog`, `LoggedEmailHandler`, `settings_default_account`, `load_email_templates` | `ferris-server/src/background/email/log.rs:93,417,340,380` | `ferris-server/src/background/email/mod.rs` (re-export `:32`), `ferris-server/src/background.rs:40` |
| `EMAIL_SETTINGS` const | `ferris-server/src/background/email/log.rs:33` | `ferris-server/src/background/email/mod.rs:160` |

Error surface: admission failures are `ferris_wasm::host::BridgeError`
(`ferris-server/src/plugin_net/streams/service.rs:38`, `ferris-server/src/plugin_net/streams/datagram/mod.rs:122`), everything after admission is
`anyhow` (`ferris-server/src/plugin_net/streams/core.rs:91,97,109,115`). The split is reported in part 1
(F7); this half only inherits it.

## 3. Internal structure map

```
ferris-server/src/plugin_net/
├── mod.rs                                  130  PluginNetwork: register seams, bind declared
│                                                 listeners, plan/spawn TLS routes
├── material.rs                              55  tls-material.secret → PEM (world-confined)
└── streams/
    ├── core.rs                             345  Entry table, TransportCore, pump, teardown
    ├── io.rs                               187  ChunkSource/ChunkSink, Byte*, Ws*
    ├── raw.rs                              370  tcp/tls dial + accept loop + declared listeners
    ├── tls.rs                               74  tls-client/tls-server record → rustls
    ├── websocket.rs                        180  ws/wss client, ws URI parsing
    ├── datagram/
    │   ├── mod.rs                          282  Table, budget gate, send/close, entry kinds
    │   └── tests.rs                        119  peer parsing, loopback default, budget, egress
    └── dns/
        ├── mod.rs                           97  wire constants, Record/Zone, DnsListener
        └── service.rs                      222  dns-serve/update/stop, UDP+TCP pumps
ferris-server/src/background/
├── tests.rs                                 68  push-sweep ownership, scheduler wiring
└── email/
    ├── log.rs                              485  DbMailLog, group list, settings reader,
    │                                             template loader, LoggedEmailHandler
    └── tests.rs                            508  hub/IMAP/delivery-record tests
ferris-server/tests/
├── declared_routes.rs                      306  router half of declared routes
├── document_audit.rs                       178  append-only audit
├── mtls.rs                                 205  mTLS accept path
├── pki.rs                                  354  host PKI issuing + revocation
├── process_ws.rs                           124  process-isolated %stream WebSocket
└── plugin_net/
    ├── declared.rs                         213  declared %stream upgrade/auth/token
    ├── streams.rs                          273  outbound tcp/ws/wss + echo servers
    ├── support.rs                          113  store/auth/fixtures
    └── tls.rs                              240  app TLS listener, wss upgrade
```

Dependency direction inside the slice: `mod` → `streams` → `{core, io, raw, tls,
websocket, datagram, dns}`; `datagram` → `egress` + `dns` (the table holds
`DnsListener`); `dns/service` → `datagram`. There is **no cycle** at the module
level, but the datagram table owning the DNS entry (`ferris-server/src/plugin_net/streams/datagram/mod.rs:84,143`)
is the coupling that makes the two transports one table (see F1/F5).

## 4. Findings

No **new** P0 in this half. The one P0 of the slice — the cross-crate duplicate
egress policy — is `network-background-1.md` F1; this half confirms it from the
consumer side (`ferris-server/src/plugin_net/streams/websocket.rs:70`, `ferris-server/src/plugin_net/streams/service.rs:67`,
`ferris-server/src/plugin_net/streams/datagram/policy.rs:50`, `ferris-server/src/plugin_net/streams/datagram/tests.rs:81-85`) and does not re-score it.
Three P1 findings follow.

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P1 | layering / coupling | `ferris-server/src/plugin_net/streams/datagram/mod.rs:185`, `ferris-server/src/plugin_net/streams/datagram/pump.rs:66` | Datagram announce/event/dispatch always go to `PluginStore`, unlike byte streams that fork on `process_apps` | Route datagrams through `TransportCore` like `announce`/`event`/`chunk` |
| F2 | P1 | layering / error-handling | `ferris-server/src/plugin_net/streams/dns/service.rs:44-49` | `dns-serve` binds `0.0.0.0`/`::` without `admit_bind`, which `udp-listen`/`raw-open` enforce | Call `admit_bind` from `dns_serve` before `bind_pair` |
| F3 | P1 | duplication / contract-drift | `ferris-server/src/plugin_net/streams/datagram/policy.rs:50` vs `ferris-server/src/plugin_net/streams/service.rs:48-52` | `allow_private` is the grant for UDP/raw, the grant *and* the guest bit for tcp/tls/ws | One derivation of the two bits, used by every transport |
| F4 | P2 | error-handling | `ferris-server/src/plugin_net/streams/core.rs:134,334` | `unwrap()` on `process_apps`/`get(app)` after a non-atomic `is_some()` check | Destructure once, no unwrap |
| F5 | P2 | test-gap / dead-code | `ferris-server/src/plugin_net/streams/datagram/tests.rs:56`; `ferris-server/src/plugin_net/streams/dns/mod.rs:40,46` | The budget test injects its own cap; the production cap is unreachable | Assert against the real constant, or delete |
| F6 | P2 | contract-drift | `ferris-server/src/plugin_net/egress.rs:32`; `ferris-server/src/plugin_net/streams/service.rs:47-53` | The guest's declared `policy.allowed_hosts` is never read by the stream transport | Pass the list into the policy or delete the field |
| F7 | P2 | duplication | `ferris-server/src/plugin_net/streams/raw.rs:54`, `ferris-server/src/plugin_net/streams/datagram/mod.rs:69`, `ferris-server/src/plugin_net/streams/dns/mod.rs:50` | The WASM-013/014 "loopback by default" decision has three owners | One constant, imported |
| F8 | P2 | duplication / test-gap | `ferris-server/src/background/email/log.rs:457` | The row status re-derives the queue's retry decision; the wrapper is untested | Ask the queue, or expose one predicate; test `handle` |
| F9 | P2 | test-gap | `ferris-server/tests/plugin_net/support.rs:38,45` | The whole socket suite can pass with zero tests when the fixture is absent | Fail unless an explicit env opt-out is set |
| F10 | P2 | test-gap | `ferris-server/src/plugin_net/streams/raw.rs:226` (`connect_raw_tls`) | Outbound `tls://` and a `tls` listener have no integration test | Add a `tls://` spec and a `tls` listener case |
| F11 | P3 | naming | `ferris-server/src/plugin_net/mod.rs:88-90` | Log literal contains a run of spaces mid-sentence | Rejoin the literal |
| F12 | P3 | contract-drift | `ferris-server/tests/document_audit.rs:21`; `ferris-server/tests/pki.rs:332` | Integration tests re-implement the crate's `test_scope` serialisation and leave a global registered | Document the integration-test exception; reset the slot |
| F13 | P3 | test-gap | `ferris-server/tests/process_ws.rs:94` | Boot is awaited with a 400 ms sleep | Wait for the port/route instead |

### F1 [P1] Datagram and DNS lifecycle bypass the process transport that every byte stream uses

- **F1 [P1] datagrams register and report through the store, never the worker** —
  `ferris-server/src/plugin_net/streams/datagram/mod.rs:185`
  Quote: `if let Err(e) = self.core.store.register_stream(app, id, info).await {`
  and the dispatch itself: `ferris-server/src/plugin_net/streams/datagram/pump.rs:66`
  Quote: `.handle_datagram(&app, &id, &buffer[..size], &peer)`
  `close_datagram` does the same (`ferris-server/src/plugin_net/streams/datagram/mod.rs:204-209`: unregister, then
  `handle_stream_event(..., StreamEvent::Closed)` through the store). The
  byte-stream half deliberately does not: `TransportCore::announce`, `event` and
  `chunk` each fork on the process caller —
  `ferris-server/src/plugin_net/streams/core.rs:64`
  Quote: `if let Some(apps) = &self.process_apps {`
  Why: `ServerStreams::new` takes `process_apps` and the whole point of the
  slice is that an `ferris-appd` worker's connectors are proxied to the host
  (`ferris-appd/src/remote.rs`, `host_rpc::serve`). A handler app's host-side
  `PluginStore` instance is released once its worker is up (AGENTS.md §2), so
  for a real process app `store.handle_datagram` cannot reach the guest that
  opened the socket: the pump logs `handle-datagram failed`
  (`ferris-server/src/plugin_net/streams/datagram/pump.rs:72`) and drops every datagram. `ferris-appd` already has
  the path (`ferris-appd/src/supervisor.rs:1082` `AppQueue::datagram` → `worker.datagram`), the
  server simply never calls it. The RPC test that appears to cover this
  (`ferris-server/tests/plugin_net/rpc_connectors.rs:204-243`) passes because its "worker" is
  the in-process `PluginStore`, not an app process, so the gap is invisible.
  (Runtime behaviour not verified by execution; the call graph is.)

### F2 [P1] `dns-serve` can publish a zone on every interface without the grant that guards every other bind

- **F2 [P1] DNS skips the wildcard-bind admission** —
  `ferris-server/src/plugin_net/streams/dns/service.rs:44`
  Quote: `let host = dns_host(zone.address.as_deref());`
  then straight to `bind_pair(ip, requested)` (`ferris-server/src/plugin_net/streams/dns/service.rs:49`). The gate
  exists and is used by the sibling transports:
  `ferris-server/src/plugin_net/streams/datagram/policy.rs:57`
  Quote: `pub(super) async fn admit_bind(&self, app: &str, host: &str, call: &str) -> Result<()> {`
  called from `ferris-server/src/plugin_net/streams/datagram/udp.rs:120` and `ferris-server/src/plugin_net/streams/datagram/raw.rs:46` — and nowhere else
  (`grep -rn 'admit_bind' ferris-server/src` → definition + those two calls).
  Why: `ferris-server/src/plugin_net/egress.rs` documents the rule as universal
  (`ferris-server/src/plugin_net/egress.rs:94-95`: "which is the exposure
  [`crate::plugin_net::streams`] refuses unless the app holds the grant"), and
  AGENTS.md §2 makes the operator's `grants.toml` the only way to widen reach.
  An app holding only `dns-server` can therefore bind `0.0.0.0:53` with a
  one-line `address` in its zone, while the same app is refused the equivalent
  `udp-listen`. The `io::listen-stream` path is the same shape (it calls
  `bind_authority` at `ferris-server/src/plugin_net/streams/service.rs:158` with no `admit_bind`); that line
  belongs to part 1, this finding is the DNS copy in this half.

### F3 [P1] The egress policy is applied differently by transport inside one crate

- **F3 [P1] `allow_private` means "the grant" for datagrams and "grant ∧ guest bit" for bytes** —
  `ferris-server/src/plugin_net/streams/datagram/policy.rs:50`
  Quote: `EgressPolicy::from_env(unrestricted, unrestricted)`
  against `ferris-server/src/plugin_net/streams/service.rs:48-52`
  Quote: `let allow_private = unrestricted`
  … `.is_some_and(|policy| policy.allow_private);` (line 52). The
  websocket path inherits the same two bits (`ferris-server/src/plugin_net/streams/websocket.rs:70`), so
  `tcp`/`tls`/`ws`/`wss` all require the guest to ask, while `udp-connect`,
  `udp-send`, `raw-send` and the DNS bind do not.
  Why: the comment above the datagram policy claims the opposite —
  `ferris-server/src/plugin_net/streams/datagram/policy.rs:45-47`, "which is the
  rule the byte streams and the HTTP client already enforce (WASM-005)" — and
  `ferris-wasm/src/host_impl/http/request.rs:33`
  (`let allow_private = request.unrestricted && request.allow_private;`)
  confirms the HTTP client also requires both. The WIT rule is "the strictest of
  this declaration and the host's caps"
  (`ferris-wasm/wit/ferris.wit:245-247`), and `udp-spec`
  (`ferris-wasm/wit/ferris.wit:783-797`) has no `allow-private` field, so the
  host silently chose the widest reading for one transport and the narrowest for
  the others. Whichever is intended, one of the two is wrong, and the divergence
  is exactly the class of bug the single `ferris-server/src/plugin_net/egress.rs` owner was meant to prevent.

### P2/P3 findings

- **F4 [P2] `unwrap()` on the request path after a check that can race.**
  `ferris-server/src/plugin_net/streams/core.rs:134`
  Quote: `let process = self.process_apps.as_ref().unwrap().get(app).unwrap();`
  (same shape at `ferris-server/src/plugin_net/streams/core.rs:334`). `is_process` is computed at `ferris-server/src/plugin_net/streams/core.rs:128-132` from
  `process_apps.and_then(get)`, then the value is re-read with two `unwrap()`s;
  an app removed between the two reads (unload while a stream tears down) panics
  inside a pump task. `AGENTS.md` §9 forbids new `unwrap`/`panic` on request
  paths. Fix: bind `Option<&Arc<ProcessApps>>` and the caller once.
- **F5 [P2] the budget test proves a cap production never passes.**
  `ferris-server/src/plugin_net/streams/datagram/tests.rs:56`
  Quote: `table.admit("io::udp-listen", 2).expect("under the cap");`
  The test injects `max = 2`, while every production caller passes
  `MAX_DATAGRAM_SOCKETS` (`ferris-server/src/plugin_net/streams/dns/service.rs:42`, `ferris-server/src/plugin_net/streams/datagram/{udp,raw}.rs:113,28`),
  which is `usize::MAX` (`ferris-server/src/plugin_net/streams/mod.rs:114`
  Quote: `const MAX_DATAGRAM_SOCKETS: usize = usize::MAX;`). The DNS budgets in
  this half are the same shape: `ferris-server/src/plugin_net/streams/dns/mod.rs:40`
  Quote: `const MAX_DNS_RECORDS: usize = usize::MAX;` (doc: "512 names is far
  past a real app's zone") and `ferris-server/src/plugin_net/streams/dns/mod.rs:46`
  Quote: `const MAX_DNS_TCP_CONNECTIONS: usize = 1 << 40;` (doc: "keeps a peer
  that opens sockets without reading them from exhausting the process"). The
  constants and the fix are part 1's F5; this half contributes the test that
  makes the dead guard look covered and the `Semaphore::new(1 << 40)` at
  `ferris-server/src/plugin_net/streams/dns/service.rs:173` that no peer can reach.
- **F6 [P2] the guest's declared outbound allow-list is dead.**
  `ferris-server/src/plugin_net/egress.rs:32`
  Quote: `pub fn from_env(unrestricted: bool, allow_private: bool) -> Self {`
  takes no host list: the only list is the process-wide
  `FERRIS_HTTP_ALLOWED_HOSTS` (`ferris-server/src/plugin_net/egress.rs:33`). `OutboundStreamSpec.policy`
  carries `allowed_hosts` (`ferris-wasm/src/host/types.rs:555`), and
  `admit_connect` reads only `allow_private` (`ferris-server/src/plugin_net/streams/service.rs:47-53`), so a
  guest that narrows its own reach is ignored. The host is not widened beyond
  the operator list, which is why this is P2 and not P1, but a published WIT
  field with no effect is contract drift.
- **F7 [P2] three owners for the loopback default.**
  `ferris-server/src/plugin_net/streams/raw.rs:54`
  Quote: `pub(super) const DEFAULT_BIND_HOST: &str = "127.0.0.1";`,
  `ferris-server/src/plugin_net/streams/datagram/mod.rs:69` (`DEFAULT_DATAGRAM_HOST`), `ferris-server/src/plugin_net/streams/dns/mod.rs:50`
  (`DEFAULT_DNS_HOST`), each with its own copy of the WASM-013/014 rationale and
  each with a test pinning it (`ferris-server/src/plugin_net/streams/raw.rs:357`, `ferris-server/src/plugin_net/streams/datagram/tests.rs:36`,
  `ferris-server/src/plugin_net/streams/dns/tests.rs`). One decision, three literals: a future change lands in one of
  them. Same class: `ferris-server/src/plugin_net/streams/raw.rs:92` (`split_authority`) and `ferris-server/src/plugin_net/streams/websocket.rs:153`
  (`host_and_port`) are two `host:port` parsers with bracket handling, plus the
  one in `ferris-server/src/plugin_net/streams/datagram/parse.rs` (part 1).
- **F8 [P2] the email row status re-derives the queue's retry decision.**
  `ferris-server/src/background/email/log.rs:457`
  Quote: `let retrying = ctx.attempt < self.inner.max_retries();`
  `LoggedEmailHandler` decides `Queued` vs `Failed` by re-computing the queue's
  retry policy instead of asking it; if the queue gains per-job retry or
  dead-letter semantics, the `Email Queue` row lies. The wrapper also has no
  test: `ferris-server/src/background/email/tests.rs` exercises `DbMailLog` directly and never
  `LoggedEmailHandler::handle`, so the documented invariant at `ferris-server/src/background/email/log.rs:412-416`
  ("a failure to write the record never changes the job's outcome") is unproven.
- **F9 [P2] the socket suite can be green with zero tests.**
  `ferris-server/tests/plugin_net/support.rs:38`
  Quote: `pub async fn store() -> Option<Arc<PluginStore>> {`
  and `:45` `return None;` when `probe-ok` is missing, with every test starting
  `let Some(store) = store().await else { return };`
  (`ferris-server/tests/plugin_net/streams.rs:22`, `ferris-server/tests/plugin_net/declared.rs:63`, `ferris-server/tests/plugin_net/tls.rs:23`). The same
  pattern is at `ferris-server/tests/declared_routes.rs:36-44` and `ferris-server/tests/process_ws.rs:51-57`.
  A CI job that forgets the fixture build reports four green test binaries and
  covers none of the seam. Part 1 lists this as an open question; the code makes
  it a finding.
- **F10 [P2] outbound `tls://` and a `tls` stream listener are untested.**
  `ferris-server/src/plugin_net/streams/raw.rs:226`
  Quote: `pub(super) async fn connect_raw_tls(`
  Negative claim, by absence: `grep -rn 'ListenerTransport::Tls\|transport: *Tls\|connect_raw_tls' ferris-server/tests ferris-server/src`
  returns only `ferris-server/src/plugin_net/streams/service.rs:68,110,111,174` and the definition — no test builds a
  `tls` spec, so the grant re-check (`ferris-server/src/plugin_net/streams/raw.rs:236`), `ferris_wasm::tls::server_name`
  (`ferris-server/src/plugin_net/streams/raw.rs:253`) and the accept-loop TLS branch (`ferris-server/src/plugin_net/streams/raw.rs:184-204`) have no
  integration proof. `ferris-server/tests/plugin_net/tls.rs` covers `tls_routes`, a different
  module.
- **F11 [P3] broken log literal.** `ferris-server/src/plugin_net/mod.rs:88-90`:
  `"a process supervisor is already registered; \`platform::process-*\` keeps`
  is followed by eighteen spaces before `using the first one"`. Cosmetic, but it
  is the message an operator reads when two supervisors collide.
- **F12 [P3] integration tests re-invent `test_scope`.** `ferris-server/tests/document_audit.rs:21`
  Quote: `static SCOPE: Mutex<()> = Mutex::new(());` — a third private lock beside
  the crate's `test_scope` (`ferris-server/src/lib.rs:80`, `pub(crate)`) that an integration
  binary cannot reach; `ferris-server/tests/pki.rs:332` registers the process-global PKI
  provider and never clears it. The workarounds are reasonable; the contract
  (AGENTS.md §4, "takes the shared `test_scope::lock()`") is silent about
  integration-test binaries and should say so.
- **F13 [P3] sleep-based boot sync.** `ferris-server/tests/process_ws.rs:94`
  Quote: `tokio::time::sleep(Duration::from_millis(400)).await;` before the
  retry loop that already polls the port; the sleep adds latency and a flake
  source without removing the need for the loop.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | State |
|---|---|---|---|
| Outbound host allow-list + private-address rule | `ferris-server/src/plugin_net/egress.rs:32-139` | `ferris-wasm/src/host_impl/http/policy.rs:116-166,197-208` | **P0, already reported** (`network-background-1.md` F1); confirmed here by its consumers `ferris-server/src/plugin_net/streams/service.rs:67`, `ferris-server/src/plugin_net/streams/websocket.rs:70`, `ferris-server/src/plugin_net/streams/datagram/policy.rs:50` |
| `allow_private` derivation | `ferris-server/src/plugin_net/streams/datagram/policy.rs:48-51` (grant only) | `ferris-server/src/plugin_net/streams/service.rs:47-53` (grant ∧ guest bit) | **diverged** (F3) |
| Datagram/stream terminal-event path | `ferris-server/src/plugin_net/streams/core.rs:124-151` (forks on `process_apps`) | `ferris-server/src/plugin_net/streams/datagram/mod.rs:197-211` (store only) | **diverged** (F1) |
| "loopback by default" bind host | `ferris-server/src/plugin_net/streams/raw.rs:54` | `ferris-server/src/plugin_net/streams/datagram/mod.rs:69`, `ferris-server/src/plugin_net/streams/dns/mod.rs:50` | three literals (F7) |
| `host:port` authority parsing | `ferris-server/src/plugin_net/streams/raw.rs:92-120` | `ferris-server/src/plugin_net/streams/websocket.rs:153-180`, `ferris-server/src/plugin_net/streams/datagram/parse.rs` (part 1) | three parsers (F7) |
| DNS budget | `ferris-server/src/plugin_net/streams/dns/mod.rs:40` | `ferris-server/src/plugin_net/streams/mod.rs:109,114` | all `usize::MAX`/`1<<40` (F5 + part 1 F5) |
| Byte-stream frame cap vs HTTP body cap | `ferris-server/src/plugin_net/streams/mod.rs:88` (`DEFAULT_MAX_FRAME` 64 KiB, enforced at `ferris-server/src/plugin_net/streams/core.rs:186`) | `ferris-wasm/src/host_impl/http/policy.rs:176` (`DEFAULT_HTTP_MAX_BODY_BYTES = usize::MAX`) | one real, one disabled; two "cap" vocabularies in one seam |
| "will the queue retry?" | `ferris-jobs` retry policy | `ferris-server/src/background/email/log.rs:457` | re-derived (F8) |
| rustls `tls-server` record resolution | `ferris-server/src/plugin_net/streams/tls.rs:51-73` | `ferris-server/src/plugin_net/tls_routes.rs:144-173` | two resolvers (part 1 F6) |
| Test fixtures: probe path + skip | `ferris-server/tests/plugin_net/support.rs:33-72` | `ferris-server/tests/declared_routes.rs:29-68`, `ferris-server/tests/process_ws.rs:25-47` | three copies (F9) |

One owner that **is** correct and must not be disturbed: `material::resolve`
(`ferris-server/src/plugin_net/material.rs:26-55`) is the only place a `tls-material.secret` is
read, and it is world-confined (`ferris_core::plugins::world_path`, `:44`) and
never logs the value. `ferris-server/src/plugin_net/streams/tls.rs:20,26,32,56,57,60` only calls it.

## 6. Proposed target structure

No code, only moves and visibility.

1. **One lifecycle for every transport.** Move the datagram/DNS announce, event
   and dispatch through `TransportCore` (`announce`/`event`/`chunk` already
   exist). `DatagramTable` keeps only the socket and the id; the guest-facing
   calls become `core.datagram(app, id, bytes, peer)`, which forks on
   `process_apps` exactly like `chunk`. `spawn_udp_pump` takes the `Arc<TransportCore>`
   instead of `Arc<PluginStore>`.
2. **One admission pipeline.** `admit_connect`/`admit_bind`/`admit_datagram`
   return one `EgressPolicy` value; tcp/tls/ws/udp/raw/dns consume it and none
   derives `allow_private` itself. `dns_serve`, `listen` and `udp-listen` all
   call `admit_bind` before `bind_authority`.
3. **One bind default.** `plugin_net::LOOPBACK` (or `egress::DEFAULT_BIND_HOST`)
   replaces `DEFAULT_BIND_HOST`/`DEFAULT_DATAGRAM_HOST`/`DEFAULT_DNS_HOST`; the
   three tests keep one assertion each against the same constant.
4. **One authority parser.** `raw::split_authority` and
   `websocket::host_and_port` collapse into one `Authority::parse(&str,
   default_port) -> (host, port)` beside `bind_authority`, with the URI-scheme
   variant as an argument.
5. **Budgets re-armed or removed.** `MAX_DNS_RECORDS`,
   `MAX_DNS_TCP_CONNECTIONS`, `MAX_DATAGRAM_SOCKETS` and `MAX_STREAM_LISTENERS`
   get reachable numbers (or the machinery and the tests that assert it never
   fires are deleted); `ferris-server/src/plugin_net/streams/datagram/tests.rs` asserts against the production
   constant, not a literal.
6. **`background/email/log.rs` splits by contract**: `mail_log.rs` (`DbMailLog`
   + `MailLog`), `group.rs` (`group_recipients`/`unsubscribe`),
   `templates.rs` (`load_email_templates`), `settings.rs`
   (`settings_default_account`), and the handler keeps one call into the queue
   for "will it retry".
7. **Tests fail closed.** `support::store()` returns `Result` and the skip
   becomes an explicit `FERRIS_TEST_SKIP_WASM=1` opt-out; the `tls://` connect
   and a `tls` `listen-stream` case join `ferris-server/tests/plugin_net/streams.rs`.

## 7. Risks and open questions

- **F1's fix crosses crates.** Making `spawn_udp_pump` speak to
  `TransportCore` is local to `ferris-server`, but it depends on
  `ferris-appd`'s `AppCaller::datagram` being the right seam (`ferris-appd/src/supervisor.rs:1082`
  exists; who calls it from the host is part of the appd front). Whether the
  host is *supposed* to support datagrams for process apps at all is an owner
  decision — the trait default says "not supported by this caller"
  (`ferris-appd/src/supervisor.rs:691-694`), which may be the intended answer.
- **F3 cannot be decided inside this slice.** If the WIT genuinely has no
  per-call private bit for datagrams, the correct reading might be "an app with
  `http-unrestricted` may reach private datagram targets" and the *byte-stream*
  path is the wrong one (requiring a guest bit the guest may not know to send).
  The audit records the divergence; the owner must choose the strictest-of rule
  and write it once.
- **F2's blast radius depends on grant defaults.** Whether `dns-server` is a
  specific capability that requires operator approval (`grants.toml`) is not
  re-verified here; if it is approved by default, F2 is worse than reported.
- **The neutralised budgets (F5)** may be a deliberate "the OS is the ceiling"
  decision taken during hardening. The audit only records that code, comment and
  test disagree, and that a reader auditing DoS exposure is misled.
- **Not verified (no execution, per the audit rules):** whether an appd handler
  app's `PluginStore` instance is really released at the moment its first
  datagram arrives (F1's runtime consequence); whether `dns-serve` is reachable
  in a build without `wasm`; whether the `tests/plugin_net/*` binaries actually
  run in CI with the fixture present (F9); whether any deployment sets
  `FERRIS_HTTP_ALLOWED_HOSTS`.
- **Out of front, cited for context only:** `ferris-server/src/plugin_net/egress.rs`,
  `ferris-server/src/plugin_net/streams/mod.rs`, `ferris-server/src/plugin_net/streams/service.rs`,
  `ferris-server/src/plugin_net/streams/datagram/{udp,raw,pump,policy}.rs`, `ferris-server/src/plugin_net/tls_routes.rs`,
  `ferris-server/src/background.rs`, `ferris-server/tests/plugin_net/main.rs`, `ferris-wasm`/`ferris-appd`
  files. Their findings belong to `network-background-1.md` or their own fronts.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/background/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/background/email/log.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/background/email/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/material.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/core.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/io.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/raw.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/tls.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/websocket.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/datagram/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/datagram/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/dns/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_net/streams/dns/service.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/declared_routes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/document_audit.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/mtls.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/pki.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/process_ws.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/plugin_net/declared.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/plugin_net/streams.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/plugin_net/support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/tests/plugin_net/tls.rs
