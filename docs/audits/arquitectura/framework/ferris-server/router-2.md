# ferris-server/router-2 — architecture audit

## 1. Scope

Front `fw-server-router-2`: 29 files, 6,028 lines of `ferris-server/src/router/**`. It is
the *second half* of the router slice (the first half, `fw-server-router`, owns
`build.rs`, `pages.rs`, `plugin_stream.rs`, `plugins.rs`, `process_routes.rs`,
`plugin_net`-facing pieces and `plugin_routes/stream.rs`).

What this half does:

- **Composition of the native registry** (`modules.rs`): builds the ordered
  `ModuleRegistry` from the compile-time feature set plus the operator's
  `[features]` switch and mounts every `public_mount()` router.
- **Cross-cutting HTTP policy**: security headers + CSP nonce (`security.rs`),
  CORS allow-list (`cors.rs`), locale endpoints (`i18n.rs`), operational
  endpoints (`system.rs`), the read-only SQL console (`console.rs`) and the
  Desk static bundle terminal (`desk.rs`).
- **The guest HTTP surface**: request projection into the WIT `types.request`
  (`plugin_http.rs`), app-owned namespaces `/api/plugins/<app>/*`
  (`plugin_app.rs`), declared-route validation and mounting
  (`plugin_routes/{mod,table,mount}.rs`), plugin dispatch errors
  (`plugin_error.rs`), and the process-app method bridge (`process_app.rs`).
- **The method chain**: framework base methods (`base_methods/**`), the
  `/api/method/script.*` catalogue and `Server Script` hooks (`scripts/**`),
  the `data::call-method` resolver (`method_bridge.rs`).
- **Administrator downloads** (`backups.rs`) and realtime shutdown wiring
  (`realtime.rs`).

Wiring (read by grep, not owned by this front): `ferris-server/src/router/mod.rs:9-50`
declares the modules with per-feature `#[cfg]`; `ferris-server/src/router/build.rs`
composes them (`:459` `mount_public`, `:587/:593` system + client-script routes,
`:606` console, `:780/:812/:860/:886` plugin/declared/process layers, `:828`
method bridge, `:874` process methods); `ferris-server/src/server/run.rs:215`
calls `native_modules(&settings.config.features)`.

## 2. Published API surface

| Item | Declared at | Consumers (grep) |
|---|---|---|
| `native_modules(&FeatureFlags) -> ModuleRegistry` | `ferris-server/src/router/modules.rs:22` | `ferris-server/src/server/run.rs:215`, `ferris-server/src/catalog.rs:53`, `ferris-server/src/catalog.rs:117` |
| `mount_public(router, modules, state)` (`pub(super)`) | `ferris-server/src/router/modules.rs:108` | `ferris-server/src/router/build.rs:459` |
| `BackupsModule` (`Module`, `public_mount = "/backups"`), `BACKUPS_DIR_ENV`, `DEFAULT_BACKUPS_DIR` | `ferris-server/src/router/backups.rs:43`, `:28`, `:31` | `ferris-server/src/router/modules.rs:97`; the two constants have **no** consumer (`grep -rn BACKUPS_DIR_ENV ferris-server/src ferris-cli/src` → only the definition) |
| `register_process_methods(&ApiState, &Arc<ProcessApps>)`, `pub use ferris_appd::registry::ProcessApps` | `ferris-server/src/router/process_app.rs:24`, `:16` | `ferris-server/src/router/build.rs:874` |
| `DeclaredRouteState`, `RouteMode`, `build`, `collect`, `declared_route_router` | `ferris-server/src/router/plugin_routes/mount.rs:42`, `:66`, `:101`, `:155`, `:384` | re-exported `ferris-server/src/router/mod.rs:54`, `ferris-server/src/router/plugin_routes/mod.rs:66-67`; `ferris-server/src/plugin_net/tls_routes.rs:37,306`, `ferris-server/src/plugin_net/mod.rs:35,99`, `ferris-server/tests/declared_routes.rs:108`, `ferris-server/tests/plugin_net/declared.rs:75` |
| `CAPABILITY_HEADER`, `constant_time_eq`, `authorize`, `tail` (`pub(super)`) | `ferris-server/src/router/plugin_routes/mount.rs:27,344,284,357` | `plugin_routes/{mount,stream}.rs` only |
| `bind_plugin_user`, `plugin_response`, `to_wit_request(_with_limit)`, `PluginUser` | `ferris-server/src/router/plugin_http.rs:38,421,463,477,31` | `ferris-server/src/router/build.rs:65,780,812,860,886`, `ferris-server/src/router/plugin_app.rs:28`, `ferris-server/src/router/plugin_routes/mount.rs:22` |
| `plugin_error_response(&anyhow::Error) -> Response` (`pub(crate)`) | `ferris-server/src/router/plugin_error.rs:25` | `plugin_http.rs:402`, `plugin_app.rs:271`, `plugin_routes/mount.rs:265` |
| `FrameworkMethodsModule`, `install`, `install_core`, method-name consts | `ferris-server/src/router/base_methods/mod.rs:78,112,119,34-69` | `ferris-server/src/router/modules.rs:90`; `install_core`/`install_email` from `base_methods/mod.rs:107-151` and tests |
| `ScriptCatalog`, `ScriptMethod`, `ServerScript`, `ClientScript`, `ScriptType`, `install`, `api_routes`, `EVENT_POINTS`, `SERVER_SCRIPT`, `CLIENT_SCRIPT` | `ferris-server/src/router/scripts/{catalog.rs:56, method.rs:15, mod.rs:93,158,66,48,50}` | `ferris-server/src/router/build.rs:411,415,593`, `ferris-server/src/router/state.rs:32`, `scripts/catalog.rs:225` |
| `ApiMethodResolver` / `install(methods)` (`pub(super)`) | `ferris-server/src/router/method_bridge.rs:20,49` | `ferris-server/src/router/build.rs:828`, `base_methods/tests.rs:770,816` |
| `DeskAssets` (`pub(crate)`, `load`/`serve`), `SecurityPolicy`, `CspNonce` (`pub(super)`) | `ferris-server/src/router/desk.rs:34,45,68`, `security.rs:30,19` | `build.rs` (router assembly outside this front), `pages.rs:159`, `tests/security.rs:76` |
| HTTP routes published here | `GET/POST /api/console/{methods,metrics,query}` (`console.rs:96-101`), `GET /api/system/{health,storage}` (`system.rs:24,29`), `GET /api/i18n`, `GET /api/i18n/{locale}` (`i18n.rs:23,32`), `GET /api/scripts/client/{doctype}` (`scripts/mod.rs:158`), `GET /backups/{*name}` (`backups.rs:58-60`), `ANY /api/plugins/{app}/{*rest}` (`plugin_app.rs:50-52`) | — | mounted by `ferris-server/src/router/build.rs:586-609,780-812` |

Errors: this slice has no error type of its own. Handlers answer
`ferris_api::router::error_response` (Core taxonomy) in `console.rs:314`,
`scripts/mod.rs:178`, or a bespoke `(status, Json{"error": …})` shape in
`console.rs:342-344`, `plugin_error.rs:44-53`, `system.rs:44-48`,
`backups.rs:201-227`, and the plugin edge handlers return bare
`StatusCode` (`plugin_http.rs:58`, `plugin_routes/mount.rs:229`).

## 3. Internal structure map

Layout rule check (README §2): every folder here uses `Name/mod.rs` + fragments
(`plugin_routes/`, `scripts/`, `base_methods/`) **except** one mixed
`Name.rs` + `Name/` pair: `base_methods/tests.rs` coexists with
`base_methods/tests/` (F7).

```
router/
├── modules.rs            342   native registry + public mounts + 6 registry tests
├── security.rs           284   CSP/headers, HSTS policy, cache policy, 3 tests
├── console.rs            630   read-only SQL console + ConsoleRateLimiter + 10 tests
├── desk.rs               150   Solid SPA resolution + ServeDir terminal
├── i18n.rs                40   /api/i18n policy + catalogue
├── system.rs              50   /api/system/{health,storage}
├── cors.rs                48   allow-list CORS layer
├── realtime.rs            26   socket.io drain watcher
├── backups.rs            371   BackupsModule (public_mount /backups) + 4 tests
├── plugin_http.rs        709   describe/asset/widget/ETag/cache + WIT request projection + 7 tests
├── plugin_app.rs         285   /api/plugins/<app>/* dispatch + policy resolution (no tests)
├── plugin_error.rs       103   anyhow -> HTTP mapping + 2 tests
├── process_app.rs        217   ProcessMethodHandler + 1 test
├── method_bridge.rs       51   MethodResolver -> MethodRegistry
├── base_methods/
│   ├── mod.rs            187   consts, FrameworkMethodsModule, install/register, helpers
│   ├── collab.rs         267   collab.comment/comments/share/assign/attachments
│   ├── data.rs           180   data.export/import/versions/restore/activity
│   ├── email.rs           45   email.send (owns its own EmailRateLimiter)
│   ├── report.rs          90   report.list/run
│   ├── search.rs          36   search.query
│   ├── tour.rs            33   tour.list
│   ├── workspace.rs       62   workspace.list/get
│   ├── tests.rs          842   all base-method tests (incl. `mod email; mod report;`)
│   └── tests/{email,report}.rs  99 + 231
├── plugin_routes/
│   ├── mod.rs             70   contract docs + re-exports only
│   ├── table.rs          431   FRAMEWORK_PREFIXES, RouteConflict, RouteTable, normalize
│   ├── mount.rs          403   build/method_router/authorize/read_config/constant_time_eq
│   └── (stream.rs, tests.rs belong to the sibling front)
├── scripts/
│   ├── mod.rs            180   EVENT_POINTS, install(), /api/scripts/client handler
│   ├── catalog.rs        283   ScriptCatalog + system-context document reads
│   ├── method.rs          76   ScriptMethod (/api/method/script.<name>)
│   └── (hook.rs, tests.rs split: tests.rs is in this front)
└── tests/
    ├── not_found.rs       34   HTML 404 regression
    ├── plugin_request.rs  51   WIT request projection
    └── url.rs             39   public_base_url
```

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | duplication | `ferris-server/src/router/plugin_app.rs:108` | The app namespace re-implements the CSRF gate instead of using `ferris_auth::middleware::require_csrf` (`FerrisCore/ferris-auth/src/middleware/csrf.rs:101`); a third variant exists in `ferris-server/src/router/pages.rs:497`. | Two (three) owners of one security rule; the copies already disagree — see quote below. | Delete `csrf_ok`; mount `require_csrf` on the namespace or call the Core helper from `ferris-auth`. |
| F2 | P1 | duplication | `ferris-server/src/router/plugin_routes/mount.rs:344` | A second `constant_time_eq` next to `ferris_auth::crypto::constant_time_eq` (`FerrisCore/ferris-auth/src/crypto.rs:35`), while `plugin_app.rs:167-172` hand-rolls a third XOR fold. Cookie parsing is likewise triplicated (`FerrisCore/ferris-auth/src/middleware/csrf.rs:33`, `plugin_app.rs:111-118`, `pages.rs:520`). | A security primitive copied three times cannot be fixed once, and the copies already disagree (one compares lengths first, one does not), so the same secret is compared by two different rules. | Import one helper and one cookie reader from `ferris-auth`. |
| F3 | P1 | duplication | `ferris-server/src/router/plugin_app.rs:154` | The `capability` secret is read by two different code paths: `plugin_routes/mount.rs:293-337` (`read_config` + `CONFIG_TABLE`, line 32) and the inline SQL here. | One credential, two owners, and the table name exists twice (`mount.rs:32` vs this literal) — a schema rename silently breaks one path. | Extract the capability lookup into one function used by both dispatch paths. |
| F4 | P1 | layering | `ferris-server/src/router/modules.rs:25` | `native_modules` rebuilds the compiled-vertical set from a per-vertical `#[cfg]` ladder plus a hand-written name list, instead of projecting `host_features` (`ferris-server/src/host_features.rs:72`), and it is called with `FeatureFlags::default()` by `ferris-server/src/catalog.rs:53`. | The "single source of truth" is asserted by `host_features` (`build.rs` boot gate, `ferris-cli` mismatch check) yet restated here; a feature added to one list and not the other compiles and boots. | Drive the registry from one declarative table (`(feature, name, builder)`) shared with `host_features`, and pass the settings' flags from `catalog.rs`. |
| F5 | P1 | fragmentation | `ferris-server/src/router/plugin_http.rs:309` | 709 lines holding five unrelated concerns: plugin dispatch, WIT request projection (`:463-506`), static-asset filesystem serving (`:309-325`), HTTP cache/ETag policy (`:160-251`), and widget SSR (`:266-303`). | README §1.4: a 600+ line file with several concerns must be split; the cache policy and the FS reader are reusable on their own. | Split into `plugin_http/{request.rs, asset.rs, cache.rs, widget.rs}` behind the existing `plugin_http` facade. |
| F6 | P2 | fragmentation | `ferris-server/src/router/console.rs:110` | 630 lines: SQL console handlers, a general per-user sliding-window limiter, 270 lines of inline tests, and a hand-written JSON shape for the non-`wasm` build. | A reusable rate limiter is buried in a route module; a second feature needs it and will copy it. | Move `ConsoleRateLimiter` to its own module (or Core) and split the tests out. |
| F7 | P2 | fragmentation | `ferris-server/src/router/base_methods/tests.rs:742` | Mixed layout: `base_methods/tests.rs` and `base_methods/tests/` in the same directory (forbidden Rust-2018 style, README §2). Also 842 lines in one test file. | Hides where a test module lives; the children are only reachable through the attribute inside the parent file. | Move to `base_methods/tests/mod.rs` + `tests/{email,report,...}.rs` and split the remaining cases by method family. |
| F8 | P2 | fragmentation | `ferris-server/src/router/scripts/mod.rs:158` | `mod.rs` carries logic (`install()`, `EVENT_POINTS`, the `/api/scripts/client` handler), not just children and surface; same pattern in `base_methods/mod.rs:112`. | README §2: `mod.rs` declares children and the public surface; logic lives in fragments. | Extract `scripts/install.rs` + `scripts/http.rs`, `base_methods/install.rs`. |
| F9 | P2 | error-handling | `ferris-server/src/router/plugin_http.rs:324` | Blocking `std::fs::read` on the async request path (and one `ServeDir` built per request at `desk.rs:81`). | A large asset read parks a Tokio worker; the async contract is broken on a hot path. | `tokio::fs::read` / cache the read, and build `ServeDir` once in `DeskAssets`. |
| F10 | P2 | error-handling | `ferris-server/src/router/system.rs:46` | A `500` answers `{"error": error.to_string()}`, leaking the driver message; `console.rs:314` deliberately routes through `ferris_api::router::error_response` to avoid exactly that. | Two error policies on the same `/api/*` prefix; one of them leaks internals. | Use `ferris_api::router::error_response` here too. |
| F11 | P2 | error-handling | `ferris-server/src/router/process_app.rs:118` | A worker transport failure (RPC error, non-2xx body, invalid JSON) becomes `Error::Validation(Invalid)`, i.e. a `400`. | The taxonomy says a failed dependency is not a client mistake; a caller cannot tell "your params" from "the app process died". | Map transport/JSON failures to `Error::Job`/`Error::Internal`, keep `Validation` for params. |
| F12 | P2 | error-handling | `ferris-server/src/router/plugin_error.rs:31` | The HTTP status is derived by substring-matching the error text (`"not loaded"`, `"mismatch"`) instead of a typed variant. | A message edit changes the public status; the mapping is invisible to the compiler. | Give the host guard a typed `WasmError`/enum variant and match on it. |
| F13 | P2 | duplication | `ferris-server/src/router/console.rs:214` | The `not(wasm)` branch hand-writes the `MetricsSnapshot` JSON (counters, outbox) that `ferris_wasm::MetricsSnapshot` serialises in the `wasm` branch. | Two shapes of one payload; the no-plugin build drifts silently whenever the struct gains a field. | Serialise `MetricsSnapshot::default()` (or a shared DTO) in both branches. |
| F14 | P2 | duplication | `ferris-server/src/router/console.rs:68` | The admin role pair is declared here and again as a literal at `ferris-server/src/router/backups.rs:152`. | One authorization concept, two owners; a new admin role must be added twice. | One `is_instance_admin(&User)` next to the permission engine. |
| F15 | P2 | duplication | `ferris-server/src/router/backups.rs:31` | `DEFAULT_BACKUPS_DIR` claims to match `ferris backup`, but the CLI hardcodes `PathBuf::from("backups")` (`ferris-cli/src/commands/backup.rs:51`) and the constant has no consumer (module `backups` is private in `router/mod.rs:10`, so even the `pub` is unreachable). | The documented shared default is enforced by two literals in two crates; moving one silently breaks the route. | Publish one constant from a shared crate and import it on both sides. |
| F16 | P2 | coupling | `ferris-server/src/router/plugin_routes/table.rs:376` | The server compiles a file from the out-of-scope Desk world (`ferris-desk-web/src/App.tsx`) into its own binary to keep `FRAMEWORK_PREFIXES` honest. | It is the right *test*, but it makes `ferris-server` compilation depend on a sibling frontend checkout and duplicates the Desk route table as a source of truth. | Let the Desk publish its route prefixes as generated data (or a metadata row) the server reads at test time. |
| F17 | P2 | test-gap | `ferris-server/src/router/plugin_app.rs:68` | `resolve_policy` (which decides whether a route is public, session or capability), `capability_ok` and `dispatch` have **no** test in this file (`grep -c '#\[cfg(test)\]' plugin_app.rs` → `0`). | This is the code that decides whether a webhook is public; a regression here is a security regression with no gate. | Add unit tests for the longest-prefix match, the `None` default and the capability/403/401 split. |
| F18 | P2 | contract-drift | `ferris-server/src/router/scripts/mod.rs:158` | Three host-mounted route families (`/api/system/*` `system.rs:24,29`, `/api/console/*` `console.rs:96-101`, `/api/scripts/client/*`) are mounted directly in `build.rs:586-609` and appear in no `Module::openapi()` fragment. | The registry is documented as the only route table that knows what exists; these are invisible to OpenAPI and to the registry tests. | Declare them as modules (or extend `OpenApiFragment`) so the published document matches the server. |
| F19 | P3 | docs-drift | `ferris-server/src/router/security.rs:15` | Doc still describes the retired Leptos SSR: ``provide_desk_context`` stamps inline scripts (same at `:46` "the SSR output styles inline"). The consumer is now `pages.rs:155-163` (`csp_nonce`). | ADR 0002 retired SSR; a new reader looks for a function that no longer exists. | Update the two comments to name `pages::csp_nonce`. |
| F20 | P3 | naming | `ferris-server/src/router/method_bridge.rs:50` | `let _ = ferris_wasm::set_method_resolver(...)` on a function that returns `()` (`FerrisFramework/ferris-wasm/src/host/globals.rs:98`). | The discard reads as "the error is being swallowed" when there is no error. | Drop the `let _ =`. |
| F21 | P3 | duplication | `ferris-server/src/router/modules.rs:331` | A test hardcodes the routed-module names (`"print" \| "report" \| "email" \| "backups"`) — a fourth list of the same registry. | The test passes when a new routed module is added and not documented. | Derive "routed" from `mount()`/`public_mount()` instead of names. |
| F22 | P3 | coupling | `ferris-server/src/router/scripts/catalog.rs:135` | Every catalogue reload re-installs the global hook table (`super::install(self)`, iterating 12 points × every DocType). | A read-path object mutates process-global state; a reload storm rewrites hooks repeatedly. | Install hooks once and let the hook read the snapshot, as the module doc already claims. |
| F23 | P3 | fragmentation | `ferris-server/src/router/tests/mod.rs:6` | The `#[cfg(feature = "web")]` attribute is written twice (lines 6-7) before `mod device_auth;`. | Dead repetition; suggests an edit that lost its second feature gate. | Delete the duplicate. |
| F24 | P3 | coupling | `ferris-server/src/router/desk.rs:146` | A compile-time checkout path (`env!("CARGO_MANIFEST_DIR")` → sibling `ferris-desk-web/dist`) is a runtime resolution candidate. | A packaged binary inherits a build-machine path; resolution order already covers deployments. | Keep the fallback behind `cfg(debug_assertions)` or a dev-only flag. |
| F25 | P3 | test-gap | `ferris-server/src/router/base_methods/tests/email.rs:15` | The test depends on `build_queue` falling back to the database when `redis.url` is invalid. | A future queue change turns this into a hang or a false pass. | Construct the hub with an explicit stub transport. |

### Verbatim evidence for every P1 finding

- **F1 [P1] the app namespace owns a second, looser CSRF gate** — `ferris-server/src/router/plugin_app.rs:108`
  Quote: `pub(super) async fn csrf_ok(app: &AppState, headers: &axum::http::HeaderMap) -> bool {`
  Why: this is the third implementation of one rule; the Core gate lives at
  `FerrisCore/ferris-auth/src/middleware/csrf.rs:101` and another variant at
  `ferris-server/src/router/pages.rs:497`. A rename or a rule change in Core does not reach it.
- **F1 [P1] — the exemption that makes the copy weaker** — `ferris-server/src/router/plugin_app.rs:120`
  Quote: `return true;`
  Why: `csrf_ok` exempts every caller with no session cookie (lines 119-121), while
  `FerrisCore/ferris-auth/src/middleware/csrf.rs:142` answers `csrf_forbidden()` when the session
  layer is absent and exempts only a verified client certificate. The copy also skips the
  `Origin`/`Host` check `pages.rs:497-514` performs for cookie-less callers.
- **F2 [P1] a second constant-time comparison in the router** — `ferris-server/src/router/plugin_routes/mount.rs:344`
  Quote: `pub(super) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {`
  Why: `ferris_auth::crypto::constant_time_eq` already exists
  (`FerrisCore/ferris-auth/src/crypto.rs:35`); a security primitive with two owners cannot be fixed once.
- **F2 [P1] a third one, inline** — `ferris-server/src/router/plugin_app.rs:171`
  Quote: `.fold(0u8, |acc, (a, b)| acc | (a ^ b))`
  Why: the capability token comparison is hand-rolled here instead of calling the helper used on the
  neighbouring line (`plugin_app.rs:133` uses `ferris_auth::crypto::constant_time_eq`), so one module
  holds two ways to compare the same kind of secret.
- **F3 [P1] the capability secret has two readers** — `ferris-server/src/router/plugin_app.rs:154`
  Quote: `"SELECT value FROM tabAppConfig WHERE plugin = ? AND key = ?",`
  Why: `plugin_routes/mount.rs:318-337` reads the same `route.<name>.token` row through `read_config`
  and the `CONFIG_TABLE` constant (`mount.rs:32`); the table name exists as a constant in one place and
  as a string literal here, and the two paths already disagree on the status codes (`mount.rs:305` 403
  vs `plugin_app.rs:239` 401).
- **F4 [P1] the registry restates the compile-time matrix** — `ferris-server/src/router/modules.rs:25`
  Quote: `let _ = features;`
  Why: the function's own contract (`modules.rs:3`, "the only place that knows which verticals are
  compiled and enabled") is implemented as a per-vertical `#[cfg]` ladder plus a name list, while
  `ferris-server/src/host_features.rs:72` is the documented owner of the compiled set and
  `ferris-server/src/catalog.rs:53` calls this function with `FeatureFlags::default()`. Nothing
  compares the two lists.
- **F5 [P1] one 709-line file, five concerns** — `ferris-server/src/router/plugin_http.rs:309`
  Quote: `fn static_asset(world: &std::path::Path, path: &str) -> Option<Vec<u8>> {`
  Why: a filesystem reader sits beside WIT request projection (`:463`), the HTTP cache policy
  (`:160-251`) and widget SSR (`:266-303`) in the same file; README §1.4 requires the split.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B (and C) |
|---|---|---|
| CSRF gate | `FerrisCore/ferris-auth/src/middleware/csrf.rs:101` | `ferris-server/src/router/plugin_app.rs:108`, `ferris-server/src/router/pages.rs:497` |
| Cookie parsing | `FerrisCore/ferris-auth/src/middleware/csrf.rs:33` | `ferris-server/src/router/plugin_app.rs:111-118`, `ferris-server/src/router/pages.rs:520` |
| Constant-time compare | `FerrisCore/ferris-auth/src/crypto.rs:35` | `ferris-server/src/router/plugin_routes/mount.rs:344`, `ferris-server/src/router/plugin_app.rs:167-172` |
| Route capability secret (`route.<name>.token`) | `ferris-server/src/router/plugin_routes/mount.rs:293-337` | `ferris-server/src/router/plugin_app.rs:142-173` |
| App config table name | `ferris-server/src/router/plugin_routes/mount.rs:32` | `ferris-server/src/router/plugin_app.rs:154` (literal SQL) |
| Instance-admin role pair | `ferris-server/src/router/console.rs:68` | `ferris-server/src/router/backups.rs:152` |
| Compiled-feature list | `ferris-server/src/host_features.rs:72` | `ferris-server/src/router/modules.rs:26-99`, `:331` (test list) |
| Backup root default | `ferris-server/src/router/backups.rs:31` | `ferris-cli/src/commands/backup.rs:51` |
| `Version`/`Activity` read paths | `FerrisCore/ferris-api` (`history`, `activity::feed`) | `ferris-server/src/router/base_methods/data.rs:106,157` — correctly delegated, listed as the *good* pattern |
| Report execution | `ferris-report::ReportEngine` | `ferris-server/src/router/console.rs:307`, `base_methods/report.rs:34,75` — correctly delegated (no second SQL runner) |

## 6. Proposed target structure

```
router/
├── modules.rs            registry driven by ONE table shared with host_features
│                         (feature, name, builder, openapi) — no per-vertical cfg ladder
├── security/{mod.rs, headers.rs, cache.rs}      headers vs cache policy split
├── console/{mod.rs, query.rs, metrics.rs, limiter.rs}
├── desk.rs               (unchanged, ServeDir built once)
├── i18n.rs  system.rs  cors.rs  realtime.rs     leaves, unchanged
├── backups.rs            imports DEFAULT_BACKUPS_DIR from a shared location
├── plugin_http/{mod.rs, request.rs, asset.rs, cache.rs, widget.rs}
│                         `to_wit_request*` stays the published surface
├── plugin_app/{mod.rs, policy.rs, dispatch.rs}  policy resolution + its tests
├── plugin_error.rs       match a typed host-guard variant, not the message
├── process_app.rs        transport failures -> Internal/Job, not Validation
├── method_bridge.rs
├── base_methods/
│   ├── mod.rs            consts + Module impl only (install moves to install.rs)
│   ├── {collab,data,email,report,search,tour,workspace}.rs
│   └── tests/{mod.rs, data.rs, collab.rs, email.rs, report.rs, bridge.rs}
├── plugin_routes/{mod.rs, table.rs, mount.rs, stream.rs, tests/…}
└── scripts/{mod.rs, install.rs, http.rs, catalog.rs, method.rs, hook.rs, tests/}
```

Visibility changes:

- `csrf_ok`, `constant_time_eq` (mount), the inline cookie parsers: delete; import from
  `ferris-auth`.
- `console::ConsoleRateLimiter`: `pub(crate)` in its own module (or Core) so `email`
  stops owning a parallel limiter (`base_methods/email.rs:43`).
- `BACKUPS_DIR_ENV` / `DEFAULT_BACKUPS_DIR`: move beside the CLI's backup writer and make
  `router::backups` reachable (`pub mod`), or delete.
- `native_modules`: keep `pub` (used by `catalog.rs`) but take the real `FeatureFlags`.
- `declared_route_router`: keep (integration tests) but implement it by calling the same
  `compose_layers(...)` helper `build.rs` uses, so the test path cannot drift.

## 7. Risks and open questions

- **Feature-flag semantics.** `FeatureFlags` has no `integrations`/`cms`/`script` field
  (`FerrisCore/ferris-core/src/config/models/features.rs:32-51`), so those verticals can only
  be disabled at compile time while `modules.rs:3` claims to know "compiled and enabled".
  Whether the contract wants runtime switches for them is an owner decision.
- **`native_modules(&FeatureFlags::default())` in `catalog.rs:53,117`** means the CLI-facing
  catalogue advertises modules a deployment may have disabled. Not resolved here: the
  catalogue front owns the call site.
- **`/api/console/metrics`** is not in `AGENTS.md` §2's description of the console
  (read-only SQL over `ReportEngine::run`). It is read-only and adds no SQL runner, but the
  contract text and the code disagree; the Docs page needs the same decision.
- **Capability routes on the two dispatch paths.** `mount.rs` answers `403` for an
  unprovisioned capability and `401` for a wrong token; `plugin_app.rs:237-241` answers
  `401` for both. Which status the `/api/plugins` namespace should use is a contract choice,
  and F3 should be fixed after it is made.
- **Not verified:** whether `plugin_routes/table.rs`'s `FRAMEWORK_PREFIXES` still covers
  every prefix `build.rs` mounts after my read of `build.rs` (sampled, not exhaustive); the
  field-by-field equality of `console.rs:206-223`'s JSON with `ferris_wasm::MetricsSnapshot`
  (struct not read in this front); the `FerrisDocs` pages for `/api/console` and `/backups`
  (out of scope for this front).

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/backups.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/console.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/cors.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/desk.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/i18n.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/method_bridge.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/modules.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_app.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_error.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_http.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/process_app.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/realtime.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/security.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/system.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/collab.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/tour.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/workspace.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/tests/email.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/tests/report.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_routes/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_routes/mount.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_routes/table.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/scripts/catalog.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/scripts/method.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/scripts/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/tests/not_found.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/tests/plugin_request.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/tests/url.rs
