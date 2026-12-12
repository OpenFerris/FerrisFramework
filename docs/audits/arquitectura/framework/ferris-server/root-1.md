# ferris-server/root-1 — architecture audit

Fresh audit of front `fw-server-root-1`. Every file of the front was read in
full; surrounding files were read only to confirm a consumer or an ownership
claim. No build, test or git command was run (read-only phase).

## 1. Scope

Ten files, 5 556 lines: the host's `hooks.json` installer, the client-identity
bridge, the System `DocType` declarations, the app process supervisor, the
shutdown helper, the TLS terminator, the observability facade and request
logger, the `server` facade and the `Server::run` boot sequence.

| File | Lines |
|---|---:|
| `ferris-server/src/app_hooks.rs` | 1 072 |
| `ferris-server/src/client_identity.rs` | 80 |
| `ferris-server/src/doctypes.rs` | 547 |
| `ferris-server/src/plugin_process.rs` | 898 |
| `ferris-server/src/shutdown.rs` | 160 |
| `ferris-server/src/tls.rs` | 537 |
| `ferris-server/src/observability/logs.rs` | 693 |
| `ferris-server/src/observability/mod.rs` | 785 |
| `ferris-server/src/server/mod.rs` | 18 |
| `ferris-server/src/server/run.rs` | 766 |

Wiring: every module is declared in `ferris-server/src/lib.rs:34-59`; the
optional ones (`plugin_process`, `plugin_net`, `sse`) are behind `wasm` and
`background` behind `jobs`. This slice is the half of the composition root that
decides *what the process is*: the compiled-feature matrix, role gating, the
session/auth stack, PKI, TLS, the process supervisor, the hook registry and the
observability producers. The other half (`router/`, `background/`,
`app_schedules`, `pki`, `plugin_net`) is audited in other fronts and is cited
here only when it takes over a responsibility this slice claims to own.

The question this front had to answer: **is boot a sequence of published
initializers, or one large method that knows every vertical, and who owns the
process policy (grants, quotas, TLS, identity)?**

## 2. Published API surface

| Module | Published items | Consumers found by grep |
|---|---|---|
| `app_hooks` | `HOOK_TAG`, `HookError`, `check_server_scripts`, `check_methods`, `install`, `install_live`, `install_if_live`, `describe_errors`; `pub(crate)` `SERVER_SCRIPT_PREFIX`, `live_methods` | `ferris-cli/src/commands/plugin_world.rs:223,229`, `plugin_boot.rs:453,457,579,584`; `ferris-server/src/router/build.rs:235,238,831`; `app_schedules.rs:424` (`live_methods`) |
| `client_identity` | `ClientIdentity` (re-export), `PluginClientIdentity`, `with_client_identity`, `current_client_identity`, `bind_client_identity` | `lib.rs:61`; `router/plugin_stream.rs:21`, `plugin_app.rs:31`, `plugin_http.rs:24`, `plugins.rs:16`, `process_routes.rs:26`, `process_app.rs:96`, `plugin_routes/mount.rs:21`, `plugin_routes/stream.rs:44`; applied as a layer at `router/build.rs:623,781,813,861,887` and `plugin_net/tls_routes.rs:308` |
| `doctypes` | `MODULE`, eleven `*_meta()` functions, `doctype_metas`, `register_doctypes` | `catalog.rs:38` (`register_doctype_catalog`); the `*_meta()` functions have no consumer outside the file |
| `plugin_process` | `ProcessPolicy`, `ProcessSupervisor` + `ProcessService` impl | `plugin_net/mod.rs:85` (the only production constructor); `tests/plugin_net/process.rs:44,59,75,89` |
| `shutdown` | `pub(crate)` `DRAIN_TIMEOUT`, `shutdown_signal`, `serve_with_drain` | `server/run.rs:35,715-740` only |
| `tls` | `ClientIdentity` (re-export), `client_identity_from_der`, `sha256_hex`, `TlsClientInfo`, `CertificateRevocation`, `CombinedRevocation`, `build_server_config`, `TlsListener` | `run.rs:37,708-709`; `lib.rs:67-70`; `pki.rs:56,375`; `router/plugin_http.rs:201` and `ferris-cli/src/commands/backup.rs:476,491` (`sha256_hex`); `observability/logs.rs:32`; `plugin_net/tls_routes.rs:331`; `tests/mtls.rs`, `tests/pki.rs` |
| `observability` | `AUDIT_DOCTYPES`, `install_append_only_guard`, `install_document_audit`, `record_document_write`, `record_request`, `record_activity`, `record_access`, `spawn`, `Sources`, `RequestUser`, `set_trusted_proxies`; `pub(crate)` `health_snapshot`, `storage_snapshot` | `doctypes.rs:368`; `run.rs:325,334-403,671-677`; `router/build.rs:324,947`; `router/system.rs:25,30`; `ferris-cli/src/commands/lifecycle.rs:55` |
| `server` | `Server`, `ServerSettings`, `bootstrap_authz`, `start_plugin_clock`, `gate_roles`, `validate_compiled_features` | `ferris-cli/src/commands/serve.rs:172,630` via `ServerSettings::new`; `server/tests.rs:10` |

Error vocabularies at this boundary: `app_hooks::HookError` (its own type),
`plugin_process` (`anyhow::Result` + `ferris_wasm::host::BridgeError`), `tls`
(`anyhow::Result`), `observability` (`ferris_core::Result` + swallowed
`debug!`), `server` (`anyhow::Result`). Five shapes, each locally defensible;
the ownership problem is not the taxonomy but the fact that the boot method
itself translates between them inline (F12).

## 3. Internal structure map

```
ferris-server/src/
├── app_hooks.rs            1072  prod 631 · HookError, check_*, install, LIVE_METHODS,
│                                 dispatch (call_published, method_hook), PatchHook, tests
├── client_identity.rs        80  task-local, PluginClientIdentity, bind_client_identity
├── doctypes.rs              547  prod 370 · 11 System metas, register_doctypes, guard install, tests
├── plugin_process.rs        898  prod 731 · ProcessPolicy, Core/Slot quota, ProcessSupervisor,
│                                 resolve_program/cwd, collect/read_capped_with, tests
├── shutdown.rs              160  prod 128 · DRAIN_TIMEOUT, shutdown_signal, serve_with_drain
├── tls.rs                   537  prod 417 · identity extraction, revocation traits/verifier,
│                                 build_server_config, TlsListener, tests
├── observability/
│   ├── mod.rs               785  prod 659 · Sources, system_ctx, upsert/write helpers,
│   │                             AUDIT_DOCTYPES + guard, trusted proxies, origin parsing
│   ├── logs.rs              693  prod 629 · record_request layer, bounded queue + worker,
│   │                             retention, write_request_rows, audit producers
│   ├── audit.rs             160  (child, other front) document-write observer
│   ├── mirrors.rs          ~730  (child, other front) state-driven snapshots
│   └── tests.rs            ~430  (child, other front)
└── server/
    ├── mod.rs                18  facade: boot/gating/run/settings + tests + re-exports
    └── run.rs               766  Server::run — 704-line method, no tests
```

Layout: the front conforms to the rule — `observability/mod.rs` and
`server/mod.rs` are folders with children, and `app_hooks.rs`,
`client_identity.rs`, `doctypes.rs`, `plugin_process.rs`, `shutdown.rs` and
`tls.rs` are leaves. `server/mod.rs` is the good example: it declares children
and re-exports, nothing else. The one violation in the same parent directory is
adjacent to this front (F14).

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P0 | fragmentation / contract-drift | `server/run.rs:62` | Boot is one 704-line method; no published initializer sequence exists for the verticals that need a lifecycle |
| F2 | P1 | layering | `router/build.rs:324` | `build_router` is a second composition root: it performs host-wide global installs, and `run()` depends on it |
| F3 | P1 | duplication / error-handling | `server/run.rs:137` | Process-wide install-once globals have four different failure policies and no owner |
| F4 | P1 | duplication | `tls.rs:209` | Two independent rustls server-config builders, each owning min-version, verifier and cert policy |
| F5 | P1 | contract-drift | `plugin_process.rs:95` | Process containment is advertised but disabled by `usize::MAX`; the real ceiling lives in `ferris-appd` |
| F6 | P1 | fragmentation | `observability/mod.rs:396` | The facade holds request-origin/proxy *security policy*; `mod.rs` is 659 production lines of logic |
| F7 | P2 | error-handling | `app_hooks.rs:391` | `install` mutates the global hook registry before returning its errors: a refused app leaves hooks live |
| F8 | P2 | coupling | `client_identity.rs:77` | Identity is bridged to `ferris-auth` through a second, unwitnessed request extension |
| F9 | P2 | coupling / config | `plugin_process.rs:616` | The process policy is read from ambient env at two different moments; the server never composes it |
| F10 | P2 | coupling | `doctypes.rs:368` | A declaration module installs enforcement hooks as a side effect of registration |
| F11 | P2 | duplication | `plugin_net/tls_routes.rs:329` | Two listener lifecycles: the main listener drains 30 s, app TLS listeners are aborted on `Drop` |
| F12 | P2 | duplication | `run.rs:386` | The `AuditEvent` → row adapter exists twice, and one copy is 80 lines inside the boot method |
| F13 | P2 | docs-drift | `observability/mod.rs:17` | The module header promises snapshots and prepared-report mirrors that `spawn` does not write |
| F14 | P2 | fragmentation | `background.rs:44` | Adjacent layout violation: `Name.rs` and `Name/` coexist (cross-front) |
| F15 | P2 | duplication | `process_hooks.rs:30` | The hook registry has a dozen production install sites and a duplicated 20-point event table (cross-front) |
| F16 | P3 | dead-code | `app_hooks.rs:56` | Dead public surface: `HOOK_TAG`, eleven `pub *_meta()`, and two module paths for one Core type |
| F17 | P3 | docs-drift | `doctypes.rs:5` | Broken doc sentence and a list of report families that are not declared |
| F18 | P3 | docs-drift | `observability/logs.rs:582` | Audit-process artifacts shipped as documentation ("this agent's file set", `line ~207`) |
| F19 | P3 | error-handling / naming | `run.rs:629` | `expect` on a boot invariant plus a stale comment about what `build_router` re-installs |

### P0 / P1

- **F1 [P0] Boot is one 704-line method, not a sequence of published initializers** — `ferris-server/src/server/run.rs:62`
  Quote: `pub async fn run(self) -> Result<()> {`
  Why: the body runs to line 765 with 32 `#[cfg(feature = …)]` attributes, 51 top-level bindings and 22 log statements, and every optional vertical is
  wired in place: PKI 133-147, session/auth stack 156-210, LDAP 299-317, audit
  sink 325-414, scheduler switch 420-429, email hub 435-453, default queue
  464-472, integrations 482-503, worker/scheduler consumers 605-666,
  observability 671-677, listener/TLS 679-743, shutdown 745-762. The only
  published initializer protocol, `ferris_api::Module::boot`
  (`FerrisCore/ferris-api/src/module.rs:199,242`), is called once
  (`run.rs:552`) and covers route/DocType registration only: the verticals whose
  lifecycle matters ship `boot` as a documented no-op — "its `boot`/`shutdown`
  stay no-ops because starting a worker needs the host's composed
  `ServerSettings`" (`ferris-jobs/src/module.rs:8-10`) — and are started by
  `crate::background::start_*` from inside this method. Consequences: the boot
  order is prose in a doc comment (`run.rs:3-18`), cannot be tested in pieces
  (`boot.rs:22` only claims that for `bootstrap_authz`), and adding a vertical
  edits `run.rs`, `router/build.rs`, `host_features.rs`, `Cargo.toml`,
  `ferris-cli/src/features.rs` and the vertical itself — more than the three
  crates/files the P0 rule names.
  Fix: a `server/boot/` fragment per vertical exposing
  `fn start(&BootContext) -> Result<Guard>` and a declared order
  (`BootPlan`); `run()` becomes validate → plan → start → serve → stop in
  reverse. The vertical keeps its `Module::boot` for declarations and gains a
  runtime entry point instead of being reached through `background`.

- **F2 [P1] `build_router` is a second composition root** — `ferris-server/src/router/build.rs:324`
  Quote: `crate::observability::set_trusted_proxies(settings.config.server.trusted_proxies.iter());`
  Why: the router builder takes the whole `ServerSettings` and performs
  host-wide installations that have nothing to do with routing: DocType and
  workspace catalogs (`build.rs:267,272`, already done by
  `bootstrap_authz` → `server/boot.rs:29`), host widgets (`278`), the
  notification publisher (`312`), the realtime notifier (`319`), the
  trusted-proxy list (`324`, the line quoted), the script catalogue and its
  hooks (`411-416`), `app_hooks::install_live` (`831`), `install_app_hooks`
  (`847`) and `install_process_hooks` (`872`). The comment above the quote
  claims "the composition root owns the settings", but the composition root is
  `Server::run`; `build_router` is a constructor for an axum `Router`. Two
  callers now define boot: `run()` does authz/keyring/schema/seeds/roles and
  `build_router` does catalogs/hooks/notifiers, with correctness resting on
  every step being idempotent (twice asserted in comments: `run.rs:222`,
  `catalog.rs:22-23`).
  Fix: a `composition` module (`server/compose.rs` or `host.rs`) that performs
  every host install exactly once from `ServerSettings`, and a `build_router`
  that only assembles routes from an already-composed `AppState`. Tests that
  need a router call the composer, not the router builder.

- **F3 [P1] Install-once globals have four failure policies and no owner** — `ferris-server/src/server/run.rs:137`
  Quote: `if !ferris_wasm::set_pki_provider(pki.clone()) {`
  Why: the same "register a process singleton" operation is answered four ways
  in one method — **fatal** (`run.rs:137-139`, `bail!("a pki provider was
  already registered")`), **warn and keep the first**
  (`run.rs:176-178` password policy, `run.rs:179-186` password hasher,
  `run.rs:68-74` host features, `run.rs:328,412-414` audit sink), **ignore the
  result** (`run.rs:80`, `let _ = ferris_wasm::install_sms_from_env();`), and
  **replace the previous** (`app_hooks.rs:401-405` `install_live`). A second
  boot in the same process (a test, an embedded server, a dev reload) therefore
  gets a different outcome per subsystem, and only the PKI one fails loudly. No
  type or trait owns the convention; each module invents its own warning text.
  Fix: one `host::install` helper returning a typed `AlreadyInstalled` (or a
  `Singleton<T>` guard), and one documented policy — refuse, or keep-first with
  a single warning — applied to all of them.

- **F4 [P1] Two rustls server-config builders own the same policy** — `ferris-server/src/tls.rs:209`
  Quote: `let provider = Arc::new(rustls::crypto::ring::default_provider());`
  Why: `tls::build_server_config` (`tls.rs:200-266`) builds a config from
  `TlsConfig` files, and `plugin_net/tls_routes::build_server_config`
  (`plugin_net/tls_routes.rs:181-240`) rebuilds the whole thing from PEM strings
  for an app's `tls-server` declaration. The quoted line is byte-identical at
  `plugin_net/tls_routes.rs:192`, as are the version mapping
  (`tls.rs:211-215` vs `tls_routes.rs:194-197`), the client-verifier
  construction (`tls.rs:222-249` vs `tls_routes.rs:202-227`) and the
  `with_single_cert` step. Neither composes the other, so a change to the
  min-version policy, the provider or the client-auth rule must be made twice,
  and only the `tls.rs` path knows about `CertificateRevocation` — app TLS
  listeners therefore cannot refuse a revoked certificate.
  Fix: one builder parameterized by a `CertSource` (`Files(TlsConfig)` |
  `Inline { cert, key, ca, sni, alpn }`), with revocation, verifier and version
  policy in one place; `tls_routes` calls it.

- **F5 [P1] The process quota is advertised and disabled; the real ceiling is elsewhere** — `ferris-server/src/plugin_process.rs:95`
  Quote: `const MAX_RUNNING_PER_APP: usize = usize::MAX;`
  Why: the module header states "* At most [`MAX_RUNNING_PER_APP`] children run
  per app at once" (`plugin_process.rs:25-28`) and "* Output is read
  concurrently and capped" (`:29-31`), but both constants are `usize::MAX`
  (`:58`, `:95`) — the `charge`/`Slot` machinery (`:349-370`) is dead policy, and
  `read_capped_with` (`:584-610`) cannot fail under the default. A guest that
  writes forever is stopped only by the 30 s deadline, and one that spawns
  children in a loop meets the OS limit, not a framework one. Meanwhile
  `ferris-appd/src/cgroup.rs:19-35,92-110` owns the real resource policy
  (`memory.max`, `cpu.max`, nice) for *process-isolated* apps. So "the process
  policy" has two owners — a disabled one here and an effective one in
  `ferris-appd` — and an in-process app is covered by neither.
  Fix: either give `ProcessPolicy` real defaults and compose it from
  `ServerSettings` (F9), or delete the quota constants and say in the header
  that the OS/cgroup is the only ceiling; one crate must own the sentence.

- **F6 [P1] The observability facade holds security policy and 659 lines of logic** — `ferris-server/src/observability/mod.rs:396`
  Quote: `fn is_external_api_request(headers: &axum::http::HeaderMap, base_origin: Option<&str>) -> bool {`
  Why: the module header says the two producers live in fragments
  (`mod.rs:8-19`), yet `mod.rs` itself defines the trusted-proxy store
  (`:539-594`), origin parsing and comparison (`:422-521`), the audit-doctype
  list and append-only guard (`:110-159`), the engine write helpers
  (`:161-207`), the upsert/mirror helpers (`:216-278`) and the request-path
  *security* predicates (`may_log`, `should_log`, `api_request_is_external`). The
  decision "is this request same-origin, may I trust X-Forwarded-For" is an
  access-control decision consulted by a logger; it has no natural home in the
  module that writes `Path Log` rows, and its only composer is a router builder
  (F2).
  Fix: `observability/mod.rs` keeps declarations and re-exports only;
  `observability/peer.rs` owns the proxy/origin policy (with its tests),
  `observability/writes.rs` the engine helpers, and `policy.rs` the append-only
  guard.

### P2 / P3

- **F7 [P2] `app_hooks::install` is not transactional** — `ferris-server/src/app_hooks.rs:391`
  Quote: `Err(errors)`
  Why: `install` validates and installs per entry inside the same loops, then
  returns the accumulated errors (`:388-392`). A `hooks.json` with one bad
  handler therefore leaves every earlier hook in the process-global
  `HookRegistry`, while the caller only logs — `router/build.rs:238-243` prints
  "their document events fail closed" and continues. The doc promise "The caller
  refuses the app instead of booting a hook that would answer `NotFound` on
  every write" (`:305-309`) is not what the code does. Fix: validate all entries
  into a `Vec<PendingHook>`, then mutate; or return an `InstallHandle` the
  caller can drop to unregister the tag prefix.
- **F8 [P2] Identity reaches `ferris-auth` as an unwitnessed extension** — `ferris-server/src/client_identity.rs:77`
  Quote: `request.extensions_mut().insert(identity.clone());`
  Why: the server's own `PluginClientIdentity` (`:33`) is invisible to
  `ferris-auth`, so `bind_client_identity` inserts the bare Core struct as a
  second request extension, and both `ferris-auth/src/middleware/csrf.rs:137,153`
  and `router/auth_layers.rs:54` treat its *presence* as "verified certificate".
  `ClientIdentity` is a struct with `pub` fields
  (`FerrisCore/ferris-core/src/identity.rs:21-31`), so the credential is a
  type-shaped claim: any layer that inserts one opens the CSRF exemption. The
  contract is a comment, not an API. Fix: a non-constructible witness
  (`VerifiedClient<TlsClientInfo>`) inserted only by the TLS listener path.
- **F9 [P2] The process policy is ambient and read twice** — `ferris-server/src/plugin_process.rs:616`
  Quote: `std::env::var(ALLOWED_PROGRAMS_ENV).map_or_else(`
  Why: `ProcessPolicy::from_env` (`:162-167`) freezes the bin allow-list,
  timeout and output cap when the supervisor is built
  (`plugin_net/mod.rs:85`), but `allowed_programs()` re-reads
  `FERRIS_APP_ALLOWED_PROGRAMS` on *every* `resolve_program` call (`:615-631`),
  so one policy is half-frozen and half-live. Neither half is composed by the
  server from `ferris.toml`; the only other source of truth is the world's
  `grants.toml` (`:687-711`). Fix: one `ProcessPolicy::from_config(&Config)`
  read once in `Server::run` and passed in, with env as a documented override
  applied at construction.
- **F10 [P2] Declaration installs enforcement** — `ferris-server/src/doctypes.rs:368`
  Quote: `crate::observability::install_append_only_guard();`
  Why: `register_doctypes()` (`:364-369`) is called from
  `catalog::register_doctype_catalog` on every boot, every hot reload and by
  `register_compiled_doctype_catalog` (`catalog.rs:52-55`, i.e. `ferris doctor`).
  A read-only schema registration therefore mutates the global hook registry;
  the same function is documented as "only declares the metas and registers
  them" (`doctypes.rs:1-7`). Fix: register metas here, install the guard from
  the composition step (and from `observability::install`).
- **F11 [P2] Two listener lifecycles** — `ferris-server/src/plugin_net/tls_routes.rs:329`
  Quote: `if let Err(e) = axum::serve(`
  Why: the main listener is served under
  `with_graceful_shutdown` + `serve_with_drain` (`run.rs:715-740`,
  `shutdown.rs:90-123`), while the app's `tls-server` listener is a detached
  `tokio::spawn` with no shutdown receiver (`tls_routes.rs:328-337`) and is
  stopped by aborting the task on `PluginNetwork` drop
  (`plugin_net/mod.rs:51-57`). Shutdown policy therefore has two owners, and a
  guest connection on an app port is cut without the drain the HTTP listener
  guarantees. Fix: pass the shutdown watch into `tls_routes::spawn` and await
  (or drain) it from `PluginNetwork`.
- **F12 [P2] The audit adapter lives twice, one copy inside `run()`** — `ferris-server/src/server/run.rs:386`
  Quote: `// write's task scopes); this branch exists for an embedder`
  Why: `observability::audit::install` already turns the committed document
  event into an `Audit Event` row (`audit.rs:54-124`), and the sink closure in
  `run()` re-implements the same `match event { … }` mapping for login, logout,
  failed login, file access, app lifecycle *and* a `DocumentWrite` arm the
  comment itself calls redundant (`run.rs:388-408`). 80 lines of business logic
  sit in the boot method, which is the main reason F1 is 704 lines. Fix:
  `observability::sink::install(pool)` owning the whole adapter; `run()` calls
  it and nothing else.
- **F13 [P2] The observability header promises rows that are never written** — `ferris-server/src/observability/mod.rs:17`
  Quote: `//!   queue, scheduler and prepared-report stores onto their System mirrors, and`
  Why: `Sources` has only `queue` and `scheduler` (`mod.rs:66-74`), and
  `snapshot_once` writes `App Version`, `RQ Job`, `RQ Worker` and schedule
  mirrors (`mirrors.rs:50-68`) — no prepared-report mirror, and no health/storage
  rows: those are computed on demand for `GET /api/system/health`
  (`mirrors.rs:111-114`, `router/system.rs:25,30`). The same drift appears in
  `doctypes.rs:1-4`, which advertises "health and version reports … storage
  reports" in a list of eleven metas that contains neither. Fix: state the four
  things `spawn` actually writes.
- **F14 [P2] Adjacent layout violation: `background.rs` + `background/`** — `ferris-server/src/background.rs:44`
  Quote: `mod data;`
  Why: `background.rs` declares `mod email;` (`:38`), `mod data;` (`:44`) and
  `mod tests;` (`:48`) while the children live in `ferris-server/src/background/`
  (`data.rs`, `email/`, `tests.rs`) with no `background/mod.rs` — the Rust 2018
  mixed pattern the audit forbids (`README` §2). It is outside this front
  (`fw-server-net`) and is recorded here only because this front owns the
  layout question for `ferris-server/src`. Fix: move to
  `background/mod.rs` + fragments.
- **F15 [P2] The hook registry has no single owner (cross-front)** — `ferris-server/src/process_hooks.rs:30`
  Quote: `const EVENT_POINTS: [(HookPoint, &str); 20] = [`
  Why: `replace_global`/`replace_hook_global`/`replace_global_all` is called
  from twelve production sites across seven modules (`app_hooks`,
  `process_hooks`, `form_tour_hooks`, `router/scripts`, `observability`,
  `ferris-wasm/store/hooks`, `ferris-integrations/runtime`; 17 including the
  tests), and the 20-point `HookPoint` → WIT-event table exists twice:
  `ferris-wasm/src/store/hooks.rs:66` and the quoted copy here, whose doc calls
  itself a mirror. Two copies of a WIT contract must stay identical with no
  test tying them. `app_hooks` is the installer this front owns. Fix: export
  the table from `ferris-wasm` and let the server import it; give the registry
  an `installer` handle per owner instead of free functions.
- **F16 [P3] Dead public surface** — `ferris-server/src/app_hooks.rs:56`
  Quote: `pub const HOOK_TAG: &str = "ferris-app-hooks";`
  Why: `HOOK_TAG` has no consumer outside the file (only `:344,370` build tags
  from it); the eleven `pub fn *_meta()` in `doctypes.rs:46-330` are consumed
  only by `doctype_metas()` in the same file; and `ClientIdentity` is
  re-exported from both `tls.rs:45` and `client_identity.rs:22` in addition to
  `lib.rs:68`, giving three import paths for one Core type. Fix: make these
  `pub(crate)`/private, and keep one re-export path.
- **F17 [P3] Broken module documentation** — `ferris-server/src/doctypes.rs:5`
  Quote: ``//!. The registry lives in `ferris-schema`; this``
  Why: a mangled sentence (`//!.`) in the first doc block; the same block
  describes report families that are not declared (F13). Fix: rewrite the
  header.
- **F18 [P3] Audit-process artifacts in shipped docs** — `ferris-server/src/observability/logs.rs:582`
  Quote: `/// Call sites (outside this agent's file set; they must call this after the`
  Why: `record_activity`/`record_access` carry "outside this agent's file set"
  and line references such as "line ~207" and "line ~479" (`:584-587`,
  `:602-604`). These describe one audit run, not the contract, and the numbers
  will rot. Fix: name the call sites by symbol.
- **F19 [P3] Boot invariant via `expect` and a stale comment** — `ferris-server/src/server/run.rs:629`
  Quote: `.expect("the background role built the default queue above");`
  Why: unreachable by construction (the queue is built for worker/scheduler at
  `:465-472`), but a boot path should return a typed error; the checklist
  forbids new `expect`s. On the same function, `run.rs:222` says
  "`build_router` calls it too — it is idempotent" about the authz install, and
  `router/` contains no `install_policies`/`bootstrap_authz` call: in
  `ferris-server/src` those calls appear only in `server/run.rs:42,226` and
  `server/boot.rs:30` (plus the tests; `settings.rs:64` mentions it in a doc
  comment). Fix: propagate the error; delete or correct the comment.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| rustls server config | `tls.rs:200-266` | `plugin_net/tls_routes.rs:181-240` | F4 — the second lacks revocation and SNI/ALPN parity |
| Listener lifecycle / drain | `shutdown.rs:90-123` + `run.rs:715-740` | `plugin_net/mod.rs:51-57` (abort on drop) | F11 |
| `AuditEvent` → row | `observability/audit.rs:54-124` | `server/run.rs:328-411` (sink closure) | F12 |
| Process resource policy | `plugin_process.rs:58,95` (disabled) | `ferris-appd/src/cgroup.rs:19-35,92-110` (effective) | F5 |
| Hook-point → WIT event table | `ferris-wasm/src/store/hooks.rs:66` | `ferris-server/src/process_hooks.rs:30` | F15 |
| `sha256_hex` | `tls.rs:71` | `ferris-wasm/src/trust.rs:735`, `ferris-files/src/store/schema.rs:105` | three copies of a 6-line primitive; the server exports its copy to `ferris-cli/commands/backup.rs:476` |
| Trusted-proxy state | `observability/mod.rs:539` (`TRUSTED_PROXIES`) | `observability/logs.rs:72` (`REQUEST_LOG_WORKER`) | two process-wide statics in one facade, different lock types; not fatal today |
| Audit DocType list | `observability/mod.rs:110-118` | `doctypes.rs` read-only declarations + `ferris-auth/src/doctypes/*` | **intentional defence in depth** (metadata is not enforcement); keep |

Deliberate, documented split that is *not* a defect: the System `DocType`s are
declared by the crate that owns them (`catalog.rs:20-44`) and `Activity Log` /
`Access Log` / `Audit Event` stay in `ferris-auth` (`doctypes.rs:9-12`, asserted
by `doctypes.rs:452-456`). That part of the "crate is a world" rule holds.

## 6. Proposed target structure

```
ferris-server/src/
├── server/
│   ├── mod.rs            declarations + re-exports only
│   ├── run.rs            Server::run: validate → BootPlan::start → serve → stop
│   ├── boot/
│   │   ├── mod.rs        BootContext, BootPlan, Guard (stop in reverse)
│   │   ├── host.rs       compiled features, roles, singletons (F3)
│   │   ├── auth.rs       session stack, password policy, API keys, LDAP
│   │   ├── data.rs       pki, keyring, schema sync, seeds, reference data
│   │   ├── verticals.rs  native module registry + boot/shutdown
│   │   ├── background.rs email hub, default queue, worker, scheduler
│   │   └── network.rs    listener, TLS, plugin network, observability, drain
│   ├── compose.rs        every host-wide install, called once (F2)
│   └── gating.rs, settings.rs, boot.rs (existing seams kept)
├── app_hooks/
│   ├── mod.rs            HookError, InstallHandle, public surface
│   ├── validate.rs       check_server_scripts, check_methods
│   ├── install.rs        validate-then-install (F7), install_live/install_if_live
│   ├── dispatch.rs       call_published, method_hook, hook_params
│   └── patch.rs          PatchHook, apply_patches, PATCH_SYSTEM_FIELDS
├── process/
│   ├── mod.rs            ProcessSupervisor
│   ├── policy.rs         ProcessPolicy::from_config + limits and quota (F5/F9)
│   ├── resolve.rs        program/cwd/grants
│   └── io.rs             collect, read_capped_with
├── tls/
│   ├── mod.rs            TlsListener, TlsClientInfo, CertificateRevocation
│   ├── identity.rs       client_identity_from_der
│   └── config.rs         one builder, CertSource { Files, Inline } (F4)
└── observability/
    ├── mod.rs            Source, spawn re-export, declarations only
    ├── peer.rs           trusted proxies, origin comparison, client ip (F6)
    ├── writes.rs         system_ctx, write_doc/row/named, upsert
    ├── sink.rs           the one AuditEvent adapter (F12)
    ├── policy.rs         AUDIT_DOCTYPES + append-only guard (F10)
    ├── logs.rs, audit.rs, mirrors.rs   (unchanged scope)
```

Visibility changes: `ProcessPolicy` and the boot `Guard`s become the only
public constructors; `doctypes::*_meta` and `HOOK_TAG` go `pub(crate)`; the
`ClientIdentity` re-export keeps one path; `client_identity` publishes a
`VerifiedClient` witness (F8) instead of relying on a bare extension.

Order that must be preserved (the doc comment is load-bearing):
features → roles gate → pki → session/auth → modules registry → authz →
keyring → schema sync → seeds → reference → LDAP → audit sink/hooks → email hub
→ queue → integrations → service handles → module boot → router → plugin
network → workspaces → background roles → observability → listener → shutdown.

## 7. Risks and open questions

- **F1 cannot be answered by moving code alone.** `ferris-jobs`,
  `ferris-scheduler`, `ferris-email` deliberately keep `Module::boot` empty
  because they need `ServerSettings`, so a `BootPlan` needs a `BootContext`
  that carries what they need (settings, pool, handles) — otherwise the
  verticals will keep being reached through `background`. Whether the owner
  wants the vertical to own its runtime or the server to keep owning it is a
  design decision this front cannot make.
- **F2 is protected by tests.** `set_trusted_proxies` and the hook installs sit
  in `build_router` because tests build a router without `Server::run`
  (`router/tests/device_auth.rs:31-44`). Moving them to a composer requires
  changing those fixtures; the audit cannot verify how many call sites rely on
  it without running them.
- **F5 may be intentional** ("the runtime is unbounded", `plugin_process.rs:54-58`).
  If so, the module header and `MAX_RUNNING_PER_APP` must say "no quota" and the
  cgroup story in `ferris-appd` must be named as the only ceiling. Not decided
  here.
- **Cross-front items not audited further**: `background.rs`/`background/`
  (F14), the 1 125-line `router/build.rs` (F2), the `EVENT_POINTS` duplicate
  (F15) and `process_hooks`/`ferris-wasm` hook installers live in
  `fw-server-net` / `fw-server-router` / `fw-wasm-*`; they are cited, not
  re-audited.
- **Not verified**: no build or test was run, so the claim that `run.rs:222`'s
  comment is stale rests on grep (no `install_policies` in `router/`), not on
  runtime behaviour. The 704-line count, cfg counts and binding counts are
  mechanical measurements of the file as read.
- **Rejected claims from the previous report**: "app TLS listeners are not
  implemented in this crate" (they are: `plugin_net/tls_routes.rs:181,328`);
  "`doctypes.rs` declares 12 metas" (it declares 11); "`app_hooks` consumers
  include `app/mod.rs`, `migrate.rs`, `site/mod.rs`" (those import the CLI's own
  `commands::app_hooks`, not the server's); "no P0 / the composition root
  correctly owns boot" (F1-F3 contradict both halves); and "no layout violation
  found here" is true only of the ten files, not of the parent directory (F14).

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/app_hooks.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/client_identity.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/doctypes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/plugin_process.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/shutdown.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/tls.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/observability/logs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/observability/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/server/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/server/run.rs
