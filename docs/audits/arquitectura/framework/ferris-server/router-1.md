# ferris-server/router — architecture audit (part 1)

## 1. Scope

24 files, 6,102 lines of `ferris-server/src/router/**`: the fused axum
constructor (`build.rs`), the global auth/host/fallback layers
(`auth_layers.rs`, `fallback.rs`), the application state (`state.rs`), the realtime
notification adapter (`notifier.rs`), OAuth wiring (`oauth.rs`), the CMS/SPA
catch-all (`pages.rs`), the WASM/process app surfaces (`plugins.rs`,
`plugin_stream.rs`, `process_routes.rs`, `plugin_routes/stream.rs`), the Server
Script bridges (`scripts/`), the framework base methods (`base_methods/`) and the
router tests (`tests/`, plus the two test modules inside the production
directories).

The slice is the composition root of the product: `ferris-server/src/server/run.rs`
calls `build_router` (line 562) after `gate_roles`/`validate_compiled_features`
(`run.rs:91`), and `router/mod.rs:52-55` publishes only `build_router`,
`AppState`, and (with `wasm`) `DeclaredRouteState`, `RouteMode`,
`declared_route_router`. Every mount is guarded either by a Cargo feature
(`web`, `cms`, `wasm`, `realtime`, `report`) or by a `ServerRole`; the API base,
session endpoints, health and the global layers are unconditional, as
`build.rs:1-18` documents.

Wiring into the workspace: the slice owns no crate; it composes `ferris-api`
(`api_router_with_modules`, `ModuleRegistry`, `MethodRegistry`), `ferris-auth`
(`auth_layer`, `require_csrf`, `require_auth`), `ferris-realtime`, `ferris-wasm`,
`ferris-website`, `ferris-email`, `ferris-report`, `ferris-appd` and the
process-local `catalog`/`app_hooks`/`process_hooks` seams.

Verdict: no P0. The composition root is genuinely the only place that mounts
routes, and modules do not mount their own auth or CSRF. The debt is
concentrated in (a) two duplicated security decisions (capability tokens, CSRF)
and (b) two lists of framework-owned prefixes that have already drifted.

## 2. Published API surface

| Item | Where | Consumers (grep) |
|---|---|---|
| `build_router(settings, pool, handles, auth_state, session_handlers, backend, session_store, modules, email_hub)` | `ferris-server/src/router/build.rs:252` | `ferris-server/src/server/run.rs:562` (only call site) |
| `AppState` (`Clone`, `FromRef` impls for `ApiState`, `AuthState`, `SessionHandlers`, `OAuthState`, `PubsubBus`, `I18n`, `Arc<ApiState>`) | `ferris-server/src/router/state.rs:19` | `ferris-server/src/router/system.rs:21`, `ferris-server/src/observability/logs.rs:31` |
| `DeclaredRouteState`, `RouteMode`, `declared_route_router` | `ferris-server/src/router/plugin_routes/mod.rs:66`, re-exported at `router/mod.rs:54` | `ferris-server/src/plugin_net/mod.rs:35`, `plugin_net/tls_routes.rs:37`, `tests/plugin_net/{declared,tls}.rs`, `tests/declared_routes.rs` |
| `scripts::install`, `scripts::api_routes`, `ScriptCatalog`, `EVENT_POINTS`, `SERVER_SCRIPT`, `CLIENT_SCRIPT` | `ferris-server/src/router/scripts/mod.rs:45-180` | `build.rs:415`, `build.rs:593`, `state.rs:32`, `router/console.rs:374`, `router/scripts/{catalog,method,tests}.rs` |
| `base_methods::install` / `install_core`, `FrameworkMethodsModule`, the `*_METHOD` name constants | `ferris-server/src/router/base_methods/mod.rs:78-135` | registered through the `ModuleRegistry`; `base_methods/tests.rs:106` |
| `Fallback`/health: `not_found_fallback`, `health` (both `pub(super)`) | `ferris-server/src/router/fallback.rs:16,73` | `build.rs:59`, `pages.rs:69` |
| `auth_layers::require_auth_or_device`, `bind_ambient_user` (`pub(super)`) | `ferris-server/src/router/auth_layers.rs:17,48` | `build.rs:55,618-622`, `tests/device_auth.rs:12` |
| Route table (not types): `/api/*`, `/api/auth/*`, `/api/scripts/client/{doctype}`, `/api/console/*`, `/api/plugins/*`, `/events`, `/plugins/*`, `/robots.txt`, `/sitemap.xml`, `/{*rest}`, `/health`, declared + process routes | `build.rs:453-1043` | the browser, the Desk SPA and the apps |

Errors: the slice introduces no error enum of its own. It maps into the Core
taxonomy (`ferris_core::Error`, `ferris_api::router::error_response`) and, on the
process/plugin path, degrades to `StatusCode` (`process_routes.rs:156`,
`plugin_stream.rs:163`).

## 3. Internal structure map

| Fragment | LOC | Holds |
|---|---:|---|
| `mod.rs` | 55 | feature-cfg child list and the three re-exports; no logic |
| `build.rs` | 1,125 | `build_router` (lines 252-1046), `AllowedHosts`/`require_allowed_host`, OAuth-from-DocTypes loader, script-catalogue boot loader, app `hooks.json` wiring, `serve_desk_asset`, `allowed_hosts_tests` |
| `auth_layers.rs` | 59 | `bind_ambient_user`, `require_auth_or_device` (device certificate only on `/api/method/*`) |
| `fallback.rs` | 75 | JSON/HTML 404, `escape_html`, `/health` |
| `notifier.rs` | 90 | `ferris_api::notify::Notifier` → `ferris_realtime` adapter |
| `oauth.rs` | 97 | TOML → `OAuthConfig` projection, `public_base_url`, `base_host` |
| `pages.rs` | 711 | CMS guard, form submission + rate limit + CSRF, `robots.txt`, `sitemap.xml`, HTML/XML helpers, 8 unit tests |
| `state.rs` | 114 | `AppState` and its `FromRef` projections |
| `plugin_stream.rs` | 226 | dev-only `handle-stream` WebSocket/REST/EOF endpoints |
| `plugins.rs` | 454 | `/api/method/<name>` → guest forwarding, `map_plugin_error`, 3 tests |
| `process_routes.rs` | 359 | declared route table for process-isolated apps, auth, capability token, stream handler |
| `base_methods/` | 1,193 | `data` (180), `email` (45), `report` (90), `search` (36), `tests` (842); `mod.rs` (not in front) owns the names and registration |
| `plugin_routes/` | 716 | `stream.rs` (239) declared `%stream` upgrade; `tests.rs` (477) table validation |
| `scripts/` | 327 | `mod.rs` (180) hook installation + `/api/scripts/client/{doctype}`; `hook.rs` (147) validate/event/reload hooks |
| `tests/` | 501 | `mod.rs` (16), `modules.rs` (278), `security.rs` (114), `device_auth.rs` (93) |

Layout rule: every directory in the slice has `mod.rs` and no sibling `Name.rs`;
no `Name.rs` + `Name/` pair exists here. The rule holds.

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | fragmentation | `build.rs:252` | 1,125-line constructor that also owns catalogue registration, OAuth boot load, script boot load and hook wiring |
| F2 | P1 | duplication | `oauth.rs:63`, `pages.rs:436` | two `public_base_url` owners with different fallbacks |
| F3 | P1 | duplication | `plugin_routes/table.rs:25`, `process_routes.rs:32` | two framework-prefix lists, already drifted |
| F4 | P1 | duplication | `plugin_routes/mount.rs:284`, `process_routes.rs:304` | two capability-token authorizers, two SQL reads |
| F5 | P1 | duplication | `plugin_app.rs:108`, `pages.rs:497` | two hand-written CSRF checks beside `ferris_auth::middleware::require_csrf` |
| F6 | P1 | fragmentation | `pages.rs:203` | 711-line CMS file with six unrelated concerns |
| F7 | P2 | error-handling | `plugins.rs:271` | error classification by substring of a message |
| F8 | P2 | coupling | `build.rs:932`, `build.rs:1003`, `build.rs:1034` | security/host layers wired three times by hand |
| F9 | P2 | layering | `state.rs:28` | every substate is a public field of the published `AppState` |
| F10 | P2 | test-gap | `router/mod.rs:48` | the whole router test tree is hidden behind `feature = "web"` |
| F11 | P2 | dead-code | `router/mod.rs:46` | `#[cfg(feature = "api")]` on a feature the contract calls always-on |
| F12 | P2 | duplication | `process_routes.rs:295` | `tail()` duplicated from `plugin_routes/mount.rs:357` |
| F13 | P2 | duplication | `pages.rs:518` | a third cookie-name reader beside `ferris_auth`'s |
| F14 | P2 | coupling | `build.rs:267`, `build.rs:312` | a constructor mutates process-global registries |
| F15 | P3 | naming | `plugins.rs:22` | `PLUGIN_BODY_LIMIT_BYTES = usize::MAX` is not a limit |
| F16 | P3 | docs-drift | `build.rs:991` | Spanish comments in an English file |
| F17 | P3 | naming | `process_routes.rs:31` | `CAPABILITY_HEADER` duplicates the constant in `plugin_routes/mount.rs` |
| F18 | P3 | test-gap | `tests/mod.rs:6` | duplicated `#[cfg(feature = "web")]` attribute |

- **F1 [P1] `build_router` is a god function inside a 1,125-line file** — `ferris-server/src/router/build.rs:252`
  Quote: `pub async fn build_router(`
  Why: one function spans lines 252-1046 and does seven separable jobs:
  DocType/workspace catalogue registration (267, 272), host widget registration
  (278), OAuth provider loading + manager construction (347-388), script
  catalogue creation and boot load (411-416), notification and transport
  installation (312-319, 440-449), ~20 conditional mounts (453-906) and the
  final layer stack (910-1010). The README's target #4 ("a 600+ line file with
  several unrelated concerns must be split") and severity P1 ("600+ line god
  file") both apply. The cost is concrete: a change to the CMS mount, the
  process-app mount and the layer order all contend for the same function body,
  and the layer order is documented only in comments interleaved with it.
  Fix: `router/build/mod.rs` with `mount_api`, `mount_cms`, `mount_plugins`,
  `mount_process`, `mount_oauth`, `layers` and `boot` (see §6).

- **F2 [P1] two owners of "the public origin"** — `ferris-server/src/router/oauth.rs:63`
  Quote: `pub(super) fn public_base_url(settings: &ServerSettings) -> String {`
  Also: `ferris-server/src/router/pages.rs:436`
  Quote: `fn public_base_url(state: &AppState, headers: &HeaderMap) -> String {`
  Why: two functions with the same name compute the same concept with different
  rules. `oauth.rs` returns `external_url`, else `scheme://base_host:port` and
  maps `0.0.0.0`/`::` to loopback (92-97); `pages.rs` returns
  `api_log_base_origin` (the same `external_url`) else `http://{Host header}`,
  always `http` (451). Consequences already visible: a deployment with no
  `external_url` advertises OAuth callbacks on the bind port but a sitemap on
  the Host header, and the sitemap silently downgrades to `http` behind a TLS
  proxy while the OAuth URL does not. Two owners for one responsibility (target
  #3) plus a security-relevant inconsistency (canonical-origin construction).
  Fix: one `router/origin.rs` owning `public_origin(settings, headers)`, with the
  OAuth config taking the settings-only form and the CMS handlers the
  request-aware form, both delegating.

- **F3 [P1] two framework-prefix lists that must stay in sync and already do not** — `ferris-server/src/router/plugin_routes/table.rs:25`
  Quote: `pub(super) const FRAMEWORK_PREFIXES: &[&str] = &[`
  Also: `ferris-server/src/router/process_routes.rs:32`
  Quote: `const RESERVED_PREFIXES: &[&str] = &[`
  Why: `FRAMEWORK_PREFIXES` has 22 entries (api, app, assets, calendar, desk,
  events, favicon.ico, files, gantt, health, kanban, login, logout, oauth, pkg,
  plugins, report, settings, socket.io, static, tree, workspace) and carries a
  test that reads the real route table so it "cannot silently drift again"
  (table.rs:19-24, 388-428). `RESERVED_PREFIXES` has 14 entries and is missing
  `app`, `favicon.ico`, `files`, `logout`, `oauth`, `pkg`, `socket.io`,
  `static`, `workspace`; it has no equivalent guard. A process-isolated app can
  therefore declare `/files/{…}`, `/pkg/{…}` or `/workspace/{…}` — paths the
  in-process table refuses and `build.rs:1028-1035` or `ferris-files`'s
  `public_mount` (`ferris-files/src/http.rs:588`) already serve. Same concept,
  two sources of truth, one of them already wrong.
  Fix: move the list to one `router/reserved.rs` (or `ferris_api`'s router) and
  have both `refused_path` and `normalize_path` read it; add the drift test for
  the shared list only.

- **F4 [P1] the `capability:<name>` token is authorized twice, with two SQL reads and two comparators** — `ferris-server/src/router/plugin_routes/mount.rs:284`
  Quote: `pub(super) async fn authorize(`
  Also: `ferris-server/src/router/process_routes.rs:304`
  Quote: `async fn capability_ok(`
  Why: `mount.rs` reads `route.{name}.token` through `read_config` over
  `plugins.pool()` (318-337), refuses an unprovisioned capability with 403 and
  compares with `constant_time_eq` (344-353); `process_routes.rs` builds the same
  `route.{capability}.token` key (310), runs the same `SELECT value FROM
  tabAppConfig WHERE plugin = ? AND key = ?` (313) over `app.api.pool`, and
  compares with an inline XOR fold (326-331). Two owners of one auth decision
  mean two behaviours to keep aligned: today the in-process path answers 403 for
  a missing token, the process path answers 401 (`capability_ok` returns false →
  `UNAUTHORIZED` at 171), so the same misconfiguration is reported differently
  depending on how the app was loaded. Three constant-time comparators also
  coexist in the slice (`mount.rs:344`, the inline fold, and
  `ferris_auth::crypto::constant_time_eq` used at `pages.rs:514`).
  Fix: one `router/capability.rs` with `resolve(app, capability) -> Result<…>`
  and one comparator from `ferris_auth::crypto`; both route tables call it.

- **F5 [P1] CSRF has two hand-written implementations in the router beside the canonical gate** — `ferris-server/src/router/plugin_app.rs:108`
  Quote: `pub(super) async fn csrf_ok(app: &AppState, headers: &axum::http::HeaderMap) -> bool {`
  Also: `ferris-server/src/router/pages.rs:497`
  Quote: `fn csrf_ok(`
  Why: `ferris_auth::middleware::require_csrf` (`FerrisCore/ferris-auth/src/middleware/csrf.rs:101`)
  is the documented gate and it exempts safe methods, verified API keys and a
  certificate-only caller as *layers*. The router re-implements the decision
  twice with different rules: `plugin_app::csrf_ok` returns `true` when no
  session cookie is present (120) and only reads the `x-csrf-token` header
  (123); `pages::csrf_ok` falls back to an `Origin`/`Host` comparison for guests
  (504-505) and also accepts a `_csrf` form field (510). `pages.rs` additionally
  has its own cookie reader (`cookie_value`, 518) instead of
  `ferris_auth::middleware::csrf::cookie_value` (`csrf.rs:33`). Three copies of a
  security decision is exactly "two owners for one responsibility" (P1), and the
  divergence is already behavioural, not stylistic: a guest form post with no
  `Origin` passes `pages` and would pass `plugin_app`, but a cookie session
  without the header fails one and not the other depending on which surface
  received it.
  Fix: one `router/csrf.rs` exposing `check(app, headers, session_csrf,
  field_token) -> bool`, with `plugin_app`, `pages` and `process_routes`
  (which already imports `plugin_app::csrf_ok` at `process_routes.rs:163`)
  calling it; the cookie reader comes from `ferris_auth`.

- **F6 [P1] `pages.rs` mixes six concerns in one 711-line file** — `ferris-server/src/router/pages.rs:203`
  Quote: `pub(super) async fn website_form_submit(`
  Why: the file owns stored-route resolution and the guard (86-124), the SPA
  terminal (181-188), the public form endpoint with its gate order, two rate-limit
  buckets and CSRF (203-299), body parsing for JSON and urlencoded (305-350),
  `robots.txt` (382-393) and `sitemap.xml`/XML escaping (402-475), plus generic
  response helpers and eight tests. `website_form_submit` alone carries
  `#[allow(clippy::too_many_lines, clippy::large_futures)]` (202) — the lint is
  pointing at the split. This is the file that a public-site security review must
  read in full, and half of it is not about the public site at all.
  Fix: `pages/mod.rs` (guard + terminal), `pages/form.rs` (submission + limiter +
  CSRF), `pages/discovery.rs` (`robots.txt`, `sitemap.xml`, base URL).

- **F7 [P2] plugin wiring errors are classified by substring matching** — `ferris-server/src/router/plugins.rs:271`
  Quote: `if msg.contains("not loaded") || msg.contains("mismatch") {`
  Why: `map_plugin_error` already has a typed branch for `WasmError`; the
  fallback decides 404-vs-500 by searching an `anyhow::Error`'s `Display` text.
  A message reworded downstream silently changes a status code. Fix: add the
  guard-rail variants to `WasmError` and match them.

- **F8 [P2] the security-header and allowed-host layers are wired three times** — `ferris-server/src/router/build.rs:932`, `build.rs:1003`, `build.rs:1034`
  Why: the fused router (932-935), the post-state `/health` router (1003-1010)
  and the static Desk router (1034-1041) each repeat
  `SecurityPolicy::new(settings.config.server.tls.is_some())` +
  `security_headers_with_policy` + `configured_allowed_hosts(settings)` +
  `require_allowed_host`, and each repeats its own `CompressionLayer`. A new
  mandatory header or host rule must be added in three places; the second one
  silently keeps the old policy otherwise. Fix: one `layers::public(app)` helper
  used by all three.

- **F9 [P2] `AppState` publishes every substate as a public field** — `ferris-server/src/router/state.rs:28`
  Quote: `pub api: Arc<ApiState>,`
  Why: the struct is re-exported (`router/mod.rs:55`), so `api`, `scripts`,
  `auth`, `session`, `oauth`, `pubsub`, `plugins`, `process_apps`, `i18n` and
  `api_log_base_origin` are all reachable and replaceable from outside the
  router. That is the state graph, not a deliberate API. Fix: make the fields
  `pub(crate)` and expose the reads through the existing `FromRef` impls plus
  narrow accessors.

- **F10 [P2] the router test tree is compiled only with `web`** — `ferris-server/src/router/mod.rs:48`
  Quote: `#[cfg(feature = "web")]`
  Why: `tests/mod.rs` claims its modules "follow the feature of the code they
  exercise, so an `api`-only build has no test reaching for a handler it did not
  compile" (1-4), but the parent gate hides `security` (CSP/headers), `not_found`
  and `url` (the OAuth public-origin tests) from every non-`web` build, though
  none of them needs `web`. An `api`-only deployment has zero router tests. Fix:
  gate `tests` on `cfg(test)` only and move the gates into `tests/mod.rs` per
  module (it already does exactly that for the rest).

- **F11 [P2] a `cfg` on a feature the contract calls always-on** — `ferris-server/src/router/mod.rs:46`
  Quote: `#[cfg(feature = "api")]`
  Why: the attribute guards `mod system;` on line 47. `AGENTS.md` §2 and `build.rs:17-18` treat `api` as the base every build
  carries, and `build.rs:585-587` mounts `system::health`/`system::storage`
  unconditionally inside the API role. The guard can never be false, so it
  invites a reader to believe an API-less build exists. Fix: drop the `cfg`.

- **F12 [P2] `tail()` exists twice with different contracts** — `ferris-server/src/router/process_routes.rs:295`
  Why: `process_routes::tail` returns `/` for an empty tail and otherwise the raw
  remainder (296-301); `plugin_routes::mount::tail` (357-363) also normalizes a
  remainder that does not start with `/`. Two guest-visible path derivations for
  the same "what follows the declared prefix" question. Fix: one helper.

- **F13 [P2] a third cookie-name reader** — `ferris-server/src/router/pages.rs:518`
  Quote: `fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {`
  Why: `ferris_auth::middleware::csrf::cookie_value` documents itself as "One
  parser for every layer that authenticates from a cookie" (`csrf.rs:26-32`);
  `plugin_app::csrf_ok` inlines a fourth variant (110-118). Fix: import the
  auth one here and in `plugin_app`.

- **F14 [P2] a router constructor mutates process-global registries** — `ferris-server/src/router/build.rs:267`
  Quote: `crate::catalog::register_doctype_catalog(modules);`
  Why: `build_router` installs the DocType and workspace catalogues (267, 272),
  host widgets (278), the notification publisher (312), the realtime notifier
  (319), the trusted-proxy list (324), the script hooks (415) and, with `wasm`,
  the method bridge and live hook seams (828, 831). Each is idempotent, but the
  order is load-bearing and documented only in comments; a second caller (a test
  that builds two routers) gets "first install wins" warnings instead of a clear
  contract. Fix: a `router::boot::install_globals(settings, modules)` called once
  from `run.rs`, leaving `build_router` pure in its side effects.

- **F15 [P3] `PLUGIN_BODY_LIMIT_BYTES` is not a limit** — `ferris-server/src/router/plugins.rs:22`
  Quote: `pub(super) const PLUGIN_BODY_LIMIT_BYTES: usize = usize::MAX;`
  Why: the doc says it "keeps the name for the call sites that pass an explicit
  limit to `to_bytes`" — a name kept for compatibility in a 0.x tree that the
  contract says must not keep aliases. Rename to `PLUGIN_BODY_CAP`.

- **F16 [P3] Spanish comments in an English file** — `ferris-server/src/router/build.rs:991`
  Quote: `// ✅ Aquí se resuelve el estado: `Router<AppState>` → `Router<()>`.`
  Why: two consecutive comment lines (991-992) are the only non-English prose in
  the slice; the emoji does not survive every log/terminal. Cosmetic.

- **F17 [P3] the capability header name is declared twice** — `ferris-server/src/router/process_routes.rs:31`
  Quote: `const CAPABILITY_HEADER: &str = "x-ferris-capability";`
  Why: `plugin_routes/mount.rs` declares the same constant and
  `plugin_routes/tests.rs:317` pins it as "the contract the guest never sees".
  Two literals that must agree. Fix: one constant, imported by both.

- **F18 [P3] duplicated attribute and a redundant gate** — `ferris-server/src/router/tests/mod.rs:6`
  Quote: `#[cfg(feature = "web")]`
  Why: lines 6 and 7 are the same attribute twice before `mod device_auth`, and
  lines 12-13 stack `any(web, cms)` with `all(web, wasm)` (the first is implied
  by the second). Harmless today, misleading about intent.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Consequence |
|---|---|---|---|
| public origin | `router/oauth.rs:63` (`external_url` else bind host, loopback mapping) | `router/pages.rs:436` (`api_log_base_origin` else `Host`, always `http`) | OAuth callback and sitemap can advertise different schemes/hosts |
| framework-owned prefixes | `plugin_routes/table.rs:25` (22 entries + drift test) | `process_routes.rs:32` (14 entries, no test) | a process app can claim `/files`, `/pkg`, `/workspace`, `/oauth`, … |
| `capability:<name>` auth | `plugin_routes/mount.rs:284` + `read_config` (403 when unprovisioned) | `process_routes.rs:304` (401 when unprovisioned) | same misconfiguration, two status codes |
| CSRF for non-core routes | `plugin_app.rs:108` (no cookie ⇒ pass, header only) | `pages.rs:497` (no cookie ⇒ `Origin`/`Host`, header or `_csrf`) | two different gates for two app surfaces |
| canonical CSRF | `ferris_auth::middleware::require_csrf` (`csrf.rs:101`), used by `build.rs:574,607` | the two above | the layering rule "modules never mount their own auth/CSRF" is respected vertically but not horizontally inside the router |
| constant-time compare | `plugin_routes/mount.rs:344` | inline XOR fold `process_routes.rs:326-331`; `ferris_auth::crypto` used at `pages.rs:514` | three implementations of one primitive |
| cookie reader | `ferris_auth::middleware::csrf::cookie_value` | `pages.rs:518`, inline in `plugin_app.rs:110-118` | name-suffix/empty-value handling can diverge |
| prefix path tail | `plugin_routes/mount.rs:357` | `process_routes.rs:295` | guest-visible path differs for the same declaration |
| request-body cap | `plugins.rs:22` (`usize::MAX`) | `pages.rs:193` (`256 KiB`), `build.rs:919-923` (global) | three cap vocabularies; only the global one is enforced |

## 6. Proposed target structure

```
ferris-server/src/router/
  mod.rs                 # children + build_router/AppState re-exports only
  boot.rs                # global installs: catalogues, widgets, notifier,
                         # scripts, trusted proxies, method/hook bridges
  build/
    mod.rs               # build_router: calls the mount fns, then layers::stack
    api.rs               # /api base, auth endpoints, method/session layers
    cms.rs               # pages/sitemap/robots + SPA terminal + static assets
    plugins.rs           # /plugins, /api/plugins, declared routes
    process.rs           # process-isolated app routes
    oauth.rs             # /api/oauth mount + provider loading
    layers.rs            # public(app) helper: security headers, allowed host,
                         # compression; the one place a global header is added
  state.rs               # AppState with pub(crate) fields + accessors
  auth_layers.rs         # unchanged contract (ambient user, auth-or-device)
  fallback.rs            # unchanged
  notifier.rs            # unchanged
  origin.rs              # NEW: public_origin(settings, headers)
  reserved.rs            # NEW: one framework-prefix list + drift test
  capability.rs          # NEW: provisioned-token lookup and comparison
  csrf.rs                # NEW: the router's one non-core CSRF check
  pages/
    mod.rs               # guard + terminal
    form.rs              # submission, limiter, body parsing
    discovery.rs         # robots.txt, sitemap.xml
  base_methods/          # unchanged (leaf fragments + tests)
  plugin_routes/         # mount.rs, table.rs, stream.rs, tests.rs
  scripts/               # mod.rs, catalog.rs, hook.rs, method.rs, tests.rs
  plugins.rs             # guest method forwarding; guard rails become typed
  plugin_stream.rs       # unchanged shape (dev-only surface)
  process_routes.rs      # delegates auth to capability.rs/csrf.rs, tail from
                         # plugin_routes, prefixes from reserved.rs
  tests/                 # gated per module, mod.rs NOT gated on `web`
```

Moves: none of these change a route, a status code or a config key. Visibility:
`AppState` fields to `pub(crate)`; `plugin_routes::DeclaredRouteState` /
`RouteMode` / `declared_route_router` stay public (four external test files use
them). `pages::csrf_ok`, `plugin_app::csrf_ok` and `process_routes::capability_ok`
become private to `csrf.rs` / `capability.rs`.

## 7. Risks and open questions

- **Whether the CMS surface should be mountable without a role.** `build.rs:718-734`
  mounts `/{*rest}` in every `cms` build regardless of `settings.roles`
  (deliberately, per the comment at 712-717). The contract does not say whether a
  process running `roles = ["api"]` is expected to answer a public site; I did
  not verify an operator-facing document that states it. If not, `config.features`
  has no `cms` flag to express it — a contract gap, not a code bug.
- **Whether `host_features` should gate the mounts directly.** `gating.rs` gates
  roles and validates 7 config flags, but `build.rs` never consults
  `host_features::compiled()`; it relies on `#[cfg]`, which is equivalent. I
  found no drift, but the two vocabularies (Cargo feature vs `[features]` flag vs
  role) live in three files and a future mount can pick the wrong one silently.
  Deciding whether `ModuleRegistry`/`native_modules` should be the *only* place
  that knows a vertical exists is outside this slice (`router/modules.rs` is in
  another front).
- **Whether the dev-only plugin surfaces should exist at all.** `plugin_stream.rs`
  and the `/{name}/{*rest}` forwarding surface are gated on `settings.dev`
  (758-774) and say so at boot. Their auth model (optional session, fixed
  `plugins` route id) is documented as weaker than a declared route; I did not
  verify that `[server] dev` is impossible to enable accidentally in a
  production config (that check, if any, is in `config`).
- **Test coverage of the fused order.** No test in the slice builds the real
  fused router end-to-end: `tests/modules.rs` builds
  `api_router_with_modules` by hand (70-75), `tests/device_auth.rs` rebuilds the
  layer order by hand (34-45), and `build.rs:1058` tests only `require_allowed_host`.
  A regression in the real mount order (e.g. the CMS catch-all before `/api`)
  would not be caught here. I did not run the suite (§7 rules), so I cannot say
  whether an integration test elsewhere covers it.
- **Not verified:** whether `usize::MAX` body caps on plugin/process routes are
  clamped by the listener's own limits; no compile, test or `docker compose run`
  was executed for this report.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/auth_layers.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/build.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/fallback.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/notifier.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/oauth.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/pages.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_stream.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugins.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/process_routes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/state.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/data.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/email.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/report.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/search.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/base_methods/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_routes/stream.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/plugin_routes/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/scripts/hook.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/scripts/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/tests/device_auth.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/tests/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/tests/modules.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-server/src/router/tests/security.rs
