# ferris-realtime — architecture audit

## 1. Scope

`ferris-realtime` is the socket.io transport of the framework: one Socket.IO
engine (`socketioxide` 0.10), a room registry, a presence registry, and the
process-wide document-notification sink the REST write path publishes to.

- Front: `fw-realtime-all` — 11 files, 3 776 lines (verified with `wc -l`).
- Workspace role: listed in `default-members` (`Cargo.toml:13`, `:35`), so it
  builds in the cheap gate. It depends on Core (`ferris-core`, and `ferris-api`
  only behind the optional `module` feature) and on `ferris-auth`; nothing
  depends on it except `ferris-server` (feature `realtime`,
  `ferris-server/Cargo.toml:45`).
- Wiring: the crate does **not** own an `/api` route table. `ferris-server`
  builds the engine, attaches `AuthState`, installs the process-wide handler,
  spawns maintenance, and mounts only `socket_io_layer()` on the shared
  listener (`FerrisFramework/ferris-server/src/router/build.rs:640-670`);
  `RealtimeModule` is a registry entry (`FerrisFramework/ferris-server/src/router/modules.rs:67`).
- The deployed HTTP surface is therefore: the Socket.IO upgrade on `/socket.io`,
  plus nothing else. The crate's own axum router (`/health`, `/stats`) exists
  only on the standalone-listener path, which no caller uses (see F5).

## 2. Published API surface

`lib.rs` re-exports a curated list **and** keeps every module `pub`, so the
surface has two doors (see F11).

| Item | Kind | External consumer (grep) |
|---|---|---|
| `RealtimeServer` | struct | `ferris-server/src/router/build.rs:640` |
| `RealtimeConfig` | struct (crate-local duplicate) | `ferris-server/src/router/build.rs:640` — constructed field-by-field from Core's `RealtimeConfig` |
| `RealtimeServer::{with_auth, spawn_maintenance, install_handler, handler, socket_io, socket_io_layer}` | methods | `build.rs:650`, `:654`, `:657`, `:669` |
| `RealtimeModule` | `ferris_api::Module` | `ferris-server/src/router/modules.rs:67` |
| `notify_doc_{insert,update,delete,submit,cancel}` | free fns | `ferris-server/src/router/notifier.rs:31,46,56,64,72` |
| `EventType`, `EventPayload`, `EventTarget`, `RealtimeEvent` | wire model | `ferris-server/src/sse.rs:31,133` |
| `PresenceManager`, `Presence`, `PresenceConnection`, `UserStatus`, `Room`, `RoomManager`, `RoomType` | domains | **none** outside the crate (`grep -rn` returned only definitions) |
| `ConnectionInfo` | struct | **none** (`grep -rn ConnectionInfo` → `handler/mod.rs:49`, `lib.rs:14`, plus a doc mention at `presence.rs:47`) |
| `start_realtime_server` | free fn | **none** (`grep -rn start_realtime_server` → `server.rs:301`, `lib.rs:21` only) |
| `broadcast_event`, `send_to_user`, `send_to_room`, `send_to_doctype`, `send_to_list` | free fns | **none** |
| `RealtimeHandler::send_to_*`, `notify_*`, `disconnect_{user,session}` | methods | `disconnect_*` only through the revocation hook installed at `server.rs:331`; the rest are reachable only inside the crate |
| Errors | — | `ferris_core::{Error, RealtimeError}`; the crate defines no error type of its own (correct) |

## 3. Internal structure map

```
ferris-realtime/src/                 3 776 lines
├── lib.rs                     22   module declarations + flat re-exports
├── module.rs                  19   `impl Module` printing only a name
├── events.rs                 484   EventType (manual serde), EventPayload, targets, payload DTOs + tests
├── presence.rs               542   UserStatus/Presence/PresenceConnection + in-memory PresenceManager + tests
├── rooms.rs                  327   Room/RoomType/RoomManager, `can_join`, join/leave/stats + tests
├── server.rs                 527   config, engine builder, standalone axum router, global HANDLER, notify_* fns + tests
└── handler/
    ├── mod.rs                521   ConnectionAuth, connection lifecycle, authenticate_headers, inline lifecycle tests
    ├── authz.rs               87   DocType-room gate (`can_read_doctype`) + rationale
    ├── subscriptions.rs      549   per-socket handlers, wire DTOs, comment/channel scope rules + tests
    ├── emit.rs               275   delivery helpers and notify_* builders
    └── tests.rs              423   handler/authz/permission regression suite
```

No `foo.rs` + `foo/` pair exists, so the layout rule (§2 of the README) is
respected at the top level. `handler/` is the only folder. Tests live in five
different places (`events.rs:399`, `presence.rs:372`, `rooms.rs:280`,
`server.rs:482`, `handler/mod.rs:352`, `handler/subscriptions.rs:418`,
`handler/tests.rs`).

## 4. Findings

| ID | Sev | Type | Title |
|---|---|---|---|
| F1 | P0 | duplication / layering | Superuser and DocType-read authorization re-implemented inside the crate |
| F2 | P1 | duplication | Room authorization has two owners, and they contradict each other |
| F3 | P1 | duplication (cross-crate) | The "channel name is not a capability" rule exists twice |
| F4 | P1 | duplication / contract-drift | Two `RealtimeConfig` schemas; the TOML one still advertises knobs nothing reads |
| F5 | P2 | dead-code | Standalone listener, its router, its endpoints and its config fields are unreachable |
| F6 | P2 | dead-code / duplication | Two process-wide "install the sink" registries for one notification path |
| F7 | P2 | dead-code | Presence is write-only: no producer on the wire, no consumer, no client |
| F8 | P2 | fragmentation | Logic and an inline test module live in `handler/mod.rs` |
| F9 | P2 | duplication | Typed `EventType` vocabulary vs ad-hoc socket event names |
| F10 | P2 | error-handling / dead-code | `RoomType` is never recorded; every room is `Custom` |
| F11 | P2 | dead-code | Wide `pub mod` surface with dead exports (`ConnectionInfo`, free senders, getters) |
| F12 | P2 | duplication | `local_route` is a second, already-divergent copy of the OAuth `safe_next` guard |
| F13 | P2 | duplication | A second session-authentication gate for `/stats` |
| F14 | P3 | naming / contract-drift | `RealtimeModule` contributes nothing to the `Module` contract |
| F15 | P3 | dead-code | `async` free functions with no `.await`; unused `#[must_use]` disconnect helpers |
| F16 | P3 | error-handling | Lookup misses reported as validation errors / `Ok(false)` |
| F17 | P3 | docs-drift | Core comments cite a file that no longer exists |
| F18 | P3 | test-gap / layout | Tests split across five files with a "not mine" rationale |

- **F1 [P0] Superuser and DocType-read authorization re-implemented inside the crate** — `FerrisFramework/ferris-realtime/src/handler/authz.rs:75`
  Quote: `        if roles.iter().any(|r| r == "System Manager") {`
  Why: the "who bypasses" rule is Core's, not this crate's. Core defines it once
  as `is_superuser` = `System Manager` **or** `Administrator`
  (`FerrisCore/ferris-core/src/permissions/permission.rs:271-273`), and both
  `check_permission` and `read_scope` short-circuit on it
  (`FerrisCore/ferris-core/src/permissions/permission.rs:448-450`, `:525-527`).
  The socket gate hardcodes only `System Manager`, and the default engine grants
  the `"*","*"` wildcard only to `System Manager`
  (`FerrisCore/ferris-core/src/permissions/policy.rs:95-99`). Consequence,
  today: an `Administrator` is refused `subscribe-doc`/`subscribe-list` and
  cannot send `typing`, while the same user reads the same DocType over REST.
  The file's own doc claims the two paths "must agree" (`authz.rs:51-56`) and
  the tests pin the agreement only for `System Manager`
  (`handler/tests.rs:65-69`).
  Second duplication in the same function: it assembles principals with
  `principals_for` and reads `global_engine_ref()` directly (`authz.rs:61`,
  `:81`), i.e. it is a second caller of the engine that must mirror every future
  rule in `check_permission` (user permissions, owner shortcut, new superuser
  roles). Changing the superuser rule now requires touching Core, `ferris-auth`
  and `ferris-realtime` — the 3-crate test for a P0.
  Fix: ask the auth crate one question (`check_permission`-style) with an
  explicit `ReadScope::All` request, or export a `can_read_all(user_id, roles,
  doctype)` helper next to `is_superuser` and call it. The crate must not name
  a role.

- **F2 [P1] Room authorization has two owners, and they contradict each other** — `FerrisFramework/ferris-realtime/src/rooms.rs:137`
  Quote: `            // Discussion comments are public to read.`
  Why: `RoomManager::can_join` says `comments:*` is joinable by anyone
  (`rooms.rs:136-139`, asserted by `handler/tests.rs:261`), while the only
  production comment path refuses anonymous connections and non-local routes
  (`handler/subscriptions.rs:386-395`). `can_join` is also blind to the
  `channel:*` family the handler creates (`subscriptions.rs:415`), and
  `subscribe-comments`/`subscribe-channel` bypass `join_authorized` entirely by
  calling `rooms.join` (`subscriptions.rs:110`, `:137`). So the crate has three
  room families, two authorization implementations, and one of them is dead
  **and wrong**. Whoever next calls `join_authorized` for a comment room gets
  the pre-RT-02 answer.
  Fix: one `authorize(room, identity) -> Result<()>` in `rooms.rs`, prefix table
  including `channel:`, and no `join` without a prior authorization check.

- **F3 [P1] The "channel name is not a capability" rule exists twice** — `FerrisFramework/ferris-realtime/src/handler/subscriptions.rs:372`
  Quote: `fn channel_in_user_scope(channel: &str, user_id: &str) -> bool {`
  Why: the identical predicate lives in the composition root as
  `channel_in_scope` (`FerrisFramework/ferris-server/src/sse.rs:179`) and both
  are hand-maintained copies of one security rule; the crate's own comment says
  "Identical to the SSE endpoint's rule" (`subscriptions.rs:369`). The two
  transports then diverge structurally: SSE checks before subscribing,
  socket.io checks in a handler, and neither shares a function or a test. A
  future tweak (`user:` prefix normalization, case folding) must be made twice
  or one transport silently admits `user:420` for user `42`.
  Fix: move the scope rule to one published helper (Core or the crate) and have
  `sse.rs` import it; add the shared test next to it.

- **F4 [P1] Two `RealtimeConfig` schemas; the TOML one still advertises knobs nothing reads** — `FerrisFramework/ferris-realtime/src/server.rs:27`
  Quote: `/// single-process), so they were removed rather than left lying (RT7).`
  Why: the crate removed `workers`, `max_connections_per_worker` and
  `enable_compression` from its own type, but the user-facing schema is Core's
  `RealtimeConfig`, which still carries `workers`, `max_connections_per_worker`,
  `redis_channel` and `enabled`
  (`FerrisCore/ferris-core/src/config/models/runtime.rs:38-47`). The composition
  root hand-maps the overlapping fields and hardcodes the rest
  (`FerrisFramework/ferris-server/src/router/build.rs:640-648`, which passes
  `max_message_size: 1024 * 1024`), so an operator can set `workers`,
  `max_connections_per_worker` or `redis_channel` in `ferris.toml` and the
  engine ignores them — the exact "config that is silently ignored" failure
  AGENTS.md §2 forbids. `host`, `port` and `cors_origins` are also inert on the
  mounted path (F5), so only three of the crate's six fields do anything.
  Fix: the vertical owns its config type; Core's config should embed or
  re-export `ferris_realtime::RealtimeConfig`, or keep only `enabled` and pass
  the rest through untouched. Delete what the engine does not read.

- **F5 [P2] Standalone listener, its router, its endpoints and its config fields are unreachable** — `FerrisFramework/ferris-realtime/src/server.rs:301`
  Cite: `start_realtime_server` has no caller outside the crate and only calls
  `RealtimeServer::start()` (`server.rs:176`), which is the only caller of
  `create_router` (`server.rs:204`), which is the only reader of `config.host`,
  `config.port` and `config.cors_origins`. `grep -rn start_realtime_server` over
  `FerrisFramework` + `FerrisCore` returns only `server.rs:301` and `lib.rs:21`.
  The mounted deployment takes `socket_io_layer()` and mounts it at
  `build.rs:670`; CORS is the server's (`ferris-server/src/router/cors.rs`).
  Why it matters: 120+ lines of axum/CORS/tower-http code plus the crate's
  `tower-http` and `axum` routing dependencies exist for a path no product uses,
  and it makes the crate look like a second HTTP owner when it is not.
  Fix: delete `start`/`create_router`/`health_check`/`stats_handler` and the
  `host`/`port`/`cors_origins` fields, or keep them behind an explicit
  `standalone` feature with a real consumer.

- **F6 [P2] Two process-wide "install the sink" registries for one notification path** — `FerrisFramework/ferris-realtime/src/server.rs:314`
  Cite: the crate keeps a `static HANDLER: OnceLock<RealtimeHandler>` with
  first-install-wins (`server.rs:326-343`), and Core keeps
  `static NOTIFIER: RwLock<Option<Arc<dyn Notifier>>>` with the same semantics
  (`FerrisCore/ferris-api/src/notify.rs:52-60`). Boot installs both
  (`build.rs:319`, `:657`), so one document write traverses
  `DocStore → Notifier → notifier.rs → notify_doc_* → HANDLER → handler`. If any
  hop is missing the write silently succeeds and no event is delivered:
  `notify_doc_insert` returns `Ok(())` when no handler is installed
  (`server.rs:372-375`). Two singletons, one responsibility.
  Fix: make the crate implement `ferris_api::notify::Notifier` directly (or
  accept the trait object), drop `HANDLER`/`global_handler`/the free
  `notify_doc_*` functions, and register once.

- **F7 [P2] Presence is write-only: no producer on the wire, no consumer, no client** — `FerrisFramework/ferris-realtime/src/handler/mod.rs:140`
  Cite: presence is created at connect (`:131-145`) and updated by `set-status`,
  `set-status-message` and `activity` (`subscriptions.rs:195-233`), but no code
  ever emits `user_online` / `user_offline` / `user_away` / `user_busy` (the
  `EventType` arms exist at `events.rs:51-56` and are never constructed), no
  handler exposes another user's presence, and the only reader is
  `get_status_counts()` in the unreachable `/stats` handler (`server.rs:288`).
  `grep -rn "PresenceManager\|UserStatus\|ferris_realtime::Presence"` over
  `FerrisFramework` + `FerrisCore` minus this crate returns nothing, and the
  Desk SPA ships no socket.io client (only `EventSource`,
  `ferris-desk-web/src/lib/notifications.ts:286`). So 542 lines plus their tests
  maintain a registry that no product surface can observe.
  `PresenceConnection.rooms` is likewise frozen at the connect-time
  `vec![room_name]` (`handler/mod.rs:140`) and never updated on later joins.
  Fix: either publish presence (a `presence` method/event plus a re-check on
  every room join) or delete the subsystem and keep presence where the product
  needs it.

- **F8 [P2] Logic and an inline test module live in `handler/mod.rs`** — `FerrisFramework/ferris-realtime/src/handler/mod.rs:353`
  Cite: `#[cfg(test)] mod connection_lifecycle_tests` sits inside `mod.rs`
  together with `ConnectionAuth`, `on_connect`, `authenticate`,
  `revalidate_connections`, `drop_connection` and `connection_is_current`
  (521 lines). README §2 requires `mod.rs` to declare children and the public
  surface only, with logic in the fragment files; the inline module's own
  comment concedes the split is unfinished (`handler/mod.rs:349-351`: "a
  separate file this change does not own"). The lifecycle fragment has no file
  of its own while `authz` and `emit` do.
  Fix: `handler/connection.rs` (lifecycle + `connection_is_current`), keep
  identity in `authz`, and all tests in `handler/tests.rs`.

- **F9 [P2] Typed `EventType` vocabulary vs ad-hoc socket event names** — `FerrisFramework/ferris-realtime/src/handler/subscriptions.rs:273`
  Cite: the wire carries `"subscribed"`, `"subscribe-error"`, `"pong"`,
  `"typing"`, `"stop-typing"`
  (`subscriptions.rs:42,74,112,139,189,273,298`) and `"realtime"` (`emit.rs:15`),
  none of which exists in `EventType`; meanwhile
  `EventType::UserTyping`/`UserStoppedTyping` (`events.rs:54-55`) are declared
  and never emitted. Two naming authorities for one protocol, so a client
  cannot derive the event list from the type, and the documented sealed
  vocabulary (`events.rs:10-17`) is not actually the wire vocabulary.
  Fix: one `const`/enum for socket event names, used by both `emit` and the
  `on(...)` registrations, and either use `EventType::as_str` for the typing
  events or delete those variants.

- **F10 [P2] `RoomType` is never recorded; every room is `Custom`** — `FerrisFramework/ferris-realtime/src/rooms.rs:106`
  Cite: `join` always creates with `RoomType::Custom`; `doctype_room`/
  `list_room`/`user_room` (`rooms.rs:46-56`) are only used by tests.
  `get_stats` therefore reports `{"Custom": n}` for every room
  (`rooms.rs:239-244`), and `/stats` — when it existed — reported nothing
  useful.
  Fix: derive `RoomType` from the name prefix in one place (same table as F2's
  authorization) or drop `RoomType`/`RoomStats` and report counts only.

- **F11 [P2] Wide `pub mod` surface with dead exports** — `FerrisFramework/ferris-realtime/src/lib.rs:3`
  Cite: `pub mod events; pub mod handler; pub mod presence; pub mod rooms; pub
  mod server;` plus a parallel flat re-export list (`lib.rs:11-22`), so
  consumers can reach `ferris_realtime::handler::*` and
  `ferris_realtime::RealtimeHandler` independently. Dead items inside that
  surface: `ConnectionInfo` (`handler/mod.rs:49`, zero users),
  `start_realtime_server` (zero users), the five free
  `send_to_*`/`broadcast_event` functions (`server.rs:441-480`, zero users),
  `RealtimeServer::room_manager`/`presence_manager` (`server.rs:114-120`, zero
  users), `EventTarget::All`/`Custom` (never constructed), `with_priority`
  (never called), `UserStatus::Invisible` (never set).
  Fix: make the modules private, re-export only what `ferris-server` uses, and
  delete the unused API (this is exactly the "small, deliberate API" the target
  asks for).

- **F12 [P2] `local_route` is a second, already-divergent copy of the OAuth guard** — `FerrisFramework/ferris-realtime/src/handler/subscriptions.rs:349`
  Cite: the comment calls it "Same rule the OAuth `next` guard applies"
  (`subscriptions.rs:346`), but `safe_next` in Core
  (`FerrisCore/ferris-api/src/oauth/routes.rs:425-435`) accepts `"/a b"`,
  `"/x?y=1"` and `"/a/../b"`, while `local_route` rejects space, `?`, `#` and
  `.`/`..` segments. Two definitions of "local path", already disagreeing.
  Fix: one published `is_local_path` helper used by both (a strict superset is
  fine; two copies that disagree is not).

- **F13 [P2] A second session-authentication gate for `/stats`** — `FerrisFramework/ferris-realtime/src/server.rs:263`
  Cite: `request_is_authorized` re-derives "is this request authenticated" from
  the cookie and the session store (`server.rs:263-279`) instead of using the
  host's `require_auth` layer, and answers `401` with a bare string
  (`server.rs:284`). It only guards the unreachable `/stats` (F5), so it is dead
  today, but as written it is a third session check beside `ferris-auth`'s
  middleware and the socket handshake.
  Fix: delete with F5, or express it as a real module route so the server's auth
  layers wrap it (AGENTS.md §2: "A module never mounts its own auth or CSRF").

- **F14 [P3] `RealtimeModule` contributes nothing to the `Module` contract** — `FerrisFramework/ferris-realtime/src/module.rs:15`
  Cite: the impl only returns `"realtime"`; `routes`, `openapi`,
  `register_doctypes`, `register_methods` and both mounts keep their defaults.
  The registry therefore contains an entry that describes nothing, while the
  real mount is hand-written in `build.rs`. The contract has no variant for "a
  middleware layer on the shared listener", so this is a contract gap as much
  as a crate choice.
  Fix: either add a `Module::socket_layer()`/capability to the contract, or keep
  the realtime feature out of the route registry and gate it only by
  `features.realtime` in the server.

- **F15 [P3] `async` free functions with no `.await`** — `FerrisFramework/ferris-realtime/src/server.rs:441`
  Cite: `broadcast_event`, `send_to_user`, `send_to_room`, `send_to_doctype` and
  `send_to_list` are `pub async` but their bodies call synchronous handler
  methods (`server.rs:441-480`), which forces an `.await` on callers for
  nothing (and none exist, F5/F11). `disconnect_user`/`disconnect_session`
  (`server.rs:355-363`) carry `#[must_use]` for a result nobody reads.
  Fix: delete.

- **F16 [P3] Lookup misses reported as validation errors** — `FerrisFramework/ferris-realtime/src/presence.rs:201`
  Cite: `set_status`/`set_status_message`/`add_connection`/`remove_connection`
  return `Error::Validation(ValidationError::Invalid("User not found"))` for an
  unknown user (`presence.rs:201`, `:215`, `:288`, `:308`), and `leave` returns
  `Ok(false)` for an unknown room (`rooms.rs:162-181`). A missing record is not
  a validation failure of the caller's payload.
  Fix: a typed `NotFound` from the Core taxonomy (or `Option`), consistently.

- **F17 [P3] Core comments cite a file that no longer exists** — `FerrisCore/ferris-core/src/permissions/policy.rs:228`
  Cite: the doc bullet at line 228 names `ferris-realtime/src/handler.rs:149`;
  the same stale `handler.rs` path appears at `permissions/policy.rs:228`,
  `engine.rs:282`, `permission.rs:248`, `:401`. The module moved to
  `handler/mod.rs` / `handler/authz.rs` (and the line numbers moved too).
  Fix: update the four references when F1 moves the gate.

- **F18 [P3] Tests split across five files with a "not mine" rationale** — `FerrisFramework/ferris-realtime/src/handler/mod.rs:349`
  Cite: inline suites exist in `events.rs`, `presence.rs`, `rooms.rs`,
  `server.rs`, `handler/mod.rs`, `handler/subscriptions.rs`, plus
  `handler/tests.rs`. The lifecycle suite is duplicated in spirit with
  `handler/tests.rs` (both exercise `AuthState`, sessions and revalidation) and
  was left inline by scope, not by design.
  Fix: one `tests.rs` per module, no inline `mod tests` except for a private
  helper's unit test.

## 5. Duplication and overlapping ownership

| Concept | Owner here | Second owner |
|---|---|---|
| "Who is a superuser / may read every row" | `handler/authz.rs:75-85` | `FerrisCore/ferris-core/src/permissions/permission.rs:271-273`, `:448` |
| Authorization of a room family | `rooms.rs:124-159` (`can_join`) | `handler/subscriptions.rs:386-416` (`authorize_comment_room`, `authorize_channel_room`) |
| "A channel name is not a capability" | `handler/subscriptions.rs:372-378` | `ferris-server/src/sse.rs:179-186` |
| `RealtimeConfig` schema | `server.rs:28-36` | `FerrisCore/ferris-core/src/config/models/runtime.rs:38-47` |
| Process-wide notification sink | `server.rs:314-347` | `FerrisCore/ferris-api/src/notify.rs:52-60` |
| "Local path" validation | `handler/subscriptions.rs:349-365` | `FerrisCore/ferris-api/src/oauth/routes.rs:425-435` |
| "Is this request authenticated" | `server.rs:263-279` | `ferris-auth` middleware (used by every `/api` route) |
| Wire event names | `events.rs:18-102` | literals in `subscriptions.rs` / `emit.rs` (F9) |

Correct separations worth preserving: errors come from `ferris_core`
(`Error::Realtime`, `AuthzError`), the crate uses the **published**
`ferris_auth::middleware::session_cookie`, `install_session_revoked_hook` and
`login::DbSessionStore` instead of re-implementing session storage, and
`ferris-api` depends on nothing here (guarded by
`FerrisCore/ferris-api/tests/architecture.rs:21`). No `unsafe`, no
`#[doc(hidden)]`, no `pub(crate)` leak, no `foo.rs`+`foo/` pair (checked with
`grep -rn "unsafe\|doc(hidden)\|pub(crate)" ferris-realtime/src` → empty).

## 6. Proposed target structure

```
ferris-realtime/src/
├── lib.rs                 private `mod`s; re-export only the sink + config
├── config.rs              RealtimeConfig the engine actually reads (one schema)
├── engine.rs              RealtimeServer::new + layer handoff (no listener, no router)
├── events.rs              wire model (types only)
├── sink.rs                `impl ferris_api::notify::Notifier` for the engine
├── handler/
│   ├── mod.rs             `mod` list + public handler surface
│   ├── connection.rs      on_connect/disconnect, revalidation, revocation hook
│   ├── identity.rs        cookie → SessionIdentity (calls ferris-auth)
│   ├── rooms.rs           one `authorize(room, identity)` table incl. `channel:`
│   └── emit.rs            delivery + notify_* builders (event names in one const table)
└── tests.rs               per-module suites
```

Moves and visibility changes:

1. Delete the standalone listener (`start`, `create_router`, `/health`,
   `/stats`, `start_realtime_server`) and `host`/`port`/`cors_origins`; the
   server owns the listener and CORS (F5).
2. Replace `HANDLER` + free `notify_doc_*` with one `Notifier` implementation
   registered once by the server; keep the revocation hook (F6).
3. Move the superuser question out: call a published Core/auth helper; the
   crate stops naming a role (F1).
4. Fold `can_join` + the two `authorize_*` helpers into one prefix table that
   also covers `channel:` (F2), and export the channel-scope predicate for
   `sse.rs` to import (F3).
5. `presence.rs`: either expose presence over the socket (events + reads) or
   remove the subsystem (F7). Decision belongs to the product owner, not this
   crate.
6. `handler/mod.rs` keeps only `mod` + re-exports; lifecycle moves to
   `connection.rs`, identity to `identity.rs`, tests to `tests.rs` (F8, F18).
7. `lib.rs`: `mod` instead of `pub mod`; delete `ConnectionInfo`, the free
   senders, `with_priority`, `RoomType`/`RoomStats` or make them real (F9-F11).

## 7. Risks and open questions

- **Is socket.io a product transport at all?** The Desk ships no socket.io
  client; the widget feed is SSE (`ferris-server/src/sse.rs:5-9`,
  `ferris-desk-web/src/lib/notifications.ts:286`). If no external app consumes
  socket.io, the engine is an unexercised second transport and the honest move
  is deletion, not refactor. This cannot be decided inside the crate: it needs
  an inventory of deployed clients.
- **Presence has no consumer in either repo** (F7). Removing it would also
  remove the only reason the `connection_to_user` map and the connect-time room
  bookkeeping exist; confirm with the product owner before deleting.
- **Authorization semantics for a DocType room** (F1/F2) are a security
  decision: the "streams every row, so require `ReadScope::All`" argument in
  `authz.rs:13-33` is sound and should survive the move; the open point is who
  publishes that helper and whether per-row rooms are ever wanted.
- **Config ownership** (F4): if the CLI keeps parsing Core's `RealtimeConfig`,
  fixing the dead keys is a Core change plus a docs page, not a local edit.
  Unverified: whether any deployed `ferris.toml` sets `workers` /
  `redis_channel` — no fixture search was done for this report.
- **The `module` feature** exists only to satisfy the registry (F14). Removing
  the entry changes `host_features`/`ferris doctor` output; check the CLI's
  feature matrix before dropping it.
- Not verified: whether an external app in a bench (`sites/*/apps`) declares a
  socket.io client (the search covered `ferris-desk-web` only), and whether
  production sets `enable_cors` so the shared router layer covers the upgrade
  path.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/events.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/presence.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/rooms.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/server.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/handler/authz.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/handler/emit.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/handler/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/handler/subscriptions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-realtime/src/handler/tests.rs
