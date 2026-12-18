# ferris-auth/all-1 — architecture audit

Fresh audit of the first half of `FerrisCore/ferris-auth` (28 files, 6,991
lines). The sibling front `core-auth-all-2` owns the other 34 files of the same
crate (`api_key/tests.rs`, `docperm.rs`, `invitation.rs`, `login/backend.rs`,
`login/keys.rs`, `login/mod.rs`, `login/tests.rs`, `login/user.rs`,
`oauth/state_store.rs`, `password.rs`, `totp.rs`, `user_store/mod.rs`,
`user_store/login_support.rs`, `doctypes/*` remainder, …). Findings that cross
that boundary are reported here when the evidence is in this slice, and marked
as overlapping.

## 1. Scope

`ferris-auth` is the Core crate that owns the framework's identity
infrastructure: the `tower-sessions`/`axum-login` session stack, the `User`
store facade, password/MFA/API-key/recovery primitives, invitations, OAuth
clients, `DocPerm`/`User Permission` storage, and the Users-section DocType
declarations. It sits below `ferris-api` and `ferris-server` and above
`ferris-core`, `ferris-db`, `ferris-document` and `ferris-schema`
(`FerrisCore/ferris-auth/Cargo.toml`).

This half of the front contains:

- the session stack's configuration, wiring and `tower-sessions` store;
- the login rate limiter and persisted lockout surface;
- MFA primitives (`MfaManager`, TOTP config, backup codes);
- API-key manager and its DocType;
- password-reset / email-verification services;
- `User Permission` store, snapshot and hooks;
- the `User`/`permissions`/`middleware` re-export facades;
- the OAuth client and manager (the `state_store`, `cookie` and `mod` fragments
  belong to the sibling front);
- the `User`, `API Key`, `User Permission`, `Has Role` and registration-metas
  DocType declarations;
- five test modules.

Consumers found by grep (all paths relative to `/home/stvll/environments/rust/ferris`):
`ferris-api` (the HTTP surface and the live login/MFA orchestration),
`ferris-server` (composition root and boot registration), `ferris-realtime`
(session-identity handshake), `ferris-cli`, `ferris-report`,
`ferris-integrations` and `ferris-schema`/`ferris-core` (doc references).
`ferris-auth` is a Core crate, so the "a crate is a world" yardstick applies
both to how the Framework consumes it and to how it cuts its own modules.

## 2. Published API surface

`src/lib.rs` is the whole contract: 16 of its 18 modules are `pub` and 60 names
are re-exported at the root (`src/lib.rs:3-50`). Principal items and their
consumers:

| Surface | Declared at | Consumers (crate + file:line) |
|---|---|---|
| `User`, `UserType`, `UserRole`, `CreateUserInput`, `UpdateUserInput`, `UserFilters` | re-export of `ferris_core::user` (`src/user.rs:10-12`) | `ferris-api/src/dashboard_settings.rs:70`, `ferris-server/src/server/run.rs:26` |
| `AuthState`, `AuthenticatedUser`, `OptionalUser`, `UserValidator`, `require_auth`, `require_csrf`, `resolve_principal`, `CSRF_HEADER` | `src/middleware.rs:19-25` (re-exported from `middleware/{csrf,lockout,state}.rs`) | `ferris-api/src/api_keys.rs:30`, `ferris-api/src/activity.rs:16`, `ferris-report/src/http.rs:1363` |
| `SessionRevokedHook`, `install_session_revoked_hook`, `notify_session_revoked` | `src/middleware.rs:33-53` | `ferris-realtime/src/server.rs:331` |
| `Backend`, `Credentials`, `SessionUser`, `DbSessionStore`, `SessionConfig`, `ExternalLogin*` | `src/lib.rs:26-29` + `src/login/{config,wiring}.rs` | `ferris-api/src/session.rs:96`, `ferris-server/src/server/run.rs:205` |
| `SessionIdentity`, `SessionSummary`, `session_handle`, `session_layer`, `auth_layer`, `stamp_session`, `PendingMfa` | `src/login/session_store.rs:50-86`, `src/login/wiring.rs:31-219` | `ferris-api/src/auth_sessions.rs:121`, `ferris-realtime/src/handler/mod.rs:335` |
| `MfaManager`, `MfaConfig`, `TotpConfig`, `TotpAlgorithm`, `MAX_TOTP_DIGITS` | `src/mfa.rs:6-368` | `ferris-api/src/session.rs:96,132`, `ferris-api/src/router/state.rs:3` |
| `ApiKey`, `ApiKeyManager` | `src/api_key.rs:54-521` | `ferris-api/src/api_keys.rs:31,58`, `ferris-server/src/server/run.rs:190` |
| `PasswordResetService`, `EmailVerificationService`, `ResetToken`, `VerificationToken` | `src/recovery.rs:66-321` | `ferris-api/src/recovery.rs:44,174,215` |
| `Invitation`, `InvitationStore` | `src/lib.rs:25` (`invitation.rs` is sibling front) | `ferris-api/src/invitation.rs:33,164` |
| `UserPermissionStore`, `rules_for`, `refresh`, `install`, `validate_rule_values` | `src/user_permission.rs:121-532` | `ferris-api/src/router/user_permissions.rs:35`, `ferris-api/src/authz/install.rs` |
| `DocPermStore`, `DocPermRow` | `src/lib.rs:24` (`docperm.rs` is sibling front) | `ferris-api/src/authz/install.rs:218` |
| `PermissionEngine`, `Permission`, `Principal`, `check_permission`, `read_scope`, … | re-export of `ferris_core::permissions` (`src/permissions.rs:10-15`) | `ferris-api/src/data/mod.rs:100`, `ferris-api/src/router/doctype.rs:30` |
| `OAuthManager`, `OAuthClient`, `OAuthConfig`, `StateStoreConfig`, `PkceMethod` | `src/lib.rs:35-39`, `src/oauth/{client,manager}.rs` | `ferris-server/src/router/build.rs:352,375`, `ferris-api/src/oauth/routes.rs` |
| `doctypes::register_doctypes`, `doctypes::*_meta` | `src/doctypes/mod.rs:43-74` | `ferris-server/src/catalog.rs:36`, `ferris-cli/src/commands/lifecycle.rs:54` |
| `workspaces::register_workspaces` | `src/lib.rs:21` (`workspaces.rs` is sibling front) | `ferris-server/src/catalog.rs:79` |
| `crypto::sha256_hex`, `crypto::constant_time_eq` | `src/crypto.rs:21,35` | `ferris-api/src/session.rs:574`, `ferris-server/src/router/pages.rs:514` |
| `login::keys::*` (session record constants) | `src/login/mod.rs:70` | `ferris-api/src/session.rs:796`, `ferris-api/src/session/support.rs:120` |

Error type: everything returns `ferris_core::Error` (the crate-wide taxonomy);
`LoginError` is the one local wrapper (`login/backend.rs:70-89`). There is no
auth-local error enum, which is correct.

## 3. Internal structure map

```
src/
  lib.rs                    50   module list + root re-exports
  api_key.rs               582   API Key manager, SHA-256 secret, legacy Argon2 upgrade
    api_key/tests.rs       308   (sibling front)
  crypto.rs                 80   sha256_hex + constant_time_eq (public)
  docperm.rs               500   (sibling front)
  mfa.rs                   368   TOTP generation/verification, backup codes
  middleware.rs             53   re-export facade + process-wide revocation hook
    middleware/csrf.rs     201   (sibling front)
    middleware/lockout.rs  322   RateLimiter + AccountLockout + persisted free functions
    middleware/state.rs    389   (sibling front)
  permissions.rs            43   re-export of ferris_core::permissions
  recovery.rs              441   reset/verification services over UserStore
    recovery/tests.rs      411
  user.rs                   12   re-export of ferris_core::user
  user_permission.rs       535   store, process-wide snapshot, hooks, tree expansion
    user_permission/cache.rs 164  (sibling front)
    user_permission/tests.rs 200
  doctypes/                 74+  mod.rs, common, metas, api_key, user, user_permission, has_role
  invitation/tests.rs      278   (invitation.rs itself is sibling front)
  login/
    config.rs              221   SessionConfig, cookie names, clear_cookie
    session_store.rs       700   tab_session_store DDL + trait adapter + account queries
    wiring.rs              219   layers, stamp helpers, PendingMfa
  oauth/
    client.rs              226   per-provider client, PKCE, token exchange
    manager.rs             264   clients + pending state store
    tests.rs               422
  user_store/
    mfa.rs                 224   mfa_secret, claim_totp_step, backup codes
    preferences.rs         282   theme + five JSON preference columns
    tests.rs               575
```

Layout facts: `api_key.rs`, `middleware.rs`, `recovery.rs` and
`user_permission.rs` are file modules **with** sibling directories, the
`Name.rs` + `Name/` pattern the README forbids; `login/`, `oauth/`, `doctypes/`
and `user_store/` correctly use `mod.rs` + fragments. `session_store.rs` is a
700-line leaf inside `login/`, which is structurally legal but over the
600-line cap.

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P0 | duplication | `FerrisCore/ferris-auth/src/login/backend.rs:290` | The complete login gate (password + TOTP + step claim) exists in `Backend::authenticate`; the live gate is re-implemented in `ferris-api` | Two sources of truth for the crate's core concept; they already disagree on TOTP parameters and only one is exercised | Move the gate into one place (auth) and make `ferris-api` call it |
| F2 | P1 | layering | `FerrisCore/ferris-auth/src/lib.rs:4` | Generic crypto primitives are exported and used as a utility by two Framework crates | A "shared helper module" used across crates; auth is not a crypto crate | Move to `ferris-core`, keep `crate::crypto` private |
| F3 | P1 | fragmentation | `FerrisCore/ferris-auth/src/login/session_store.rs:158` | 700-line file mixing DDL/migrations, the `tower-sessions` adapter, account-session admin and the cleanup task | Over the 600-line cap; three audiences in one leaf | Split into `session_store/{mod,schema,rows}.rs` |
| F4 | P1 | duplication | `FerrisCore/ferris-core/src/user.rs:229` | The failed-login/lockout rule is declared on `User` in Core and implemented again in SQL in auth; the Core copy is test-only | Two owners of a security rule kept aligned by a comment | Delete the Core copy or make the store use it |
| F5 | P2 | coupling | `FerrisCore/ferris-auth/src/login/mod.rs:70` | The session record's raw key names are published; `ferris-api` reads the map directly | Cross-crate reach-in into the session schema, bypassing the typed helpers | Make `keys` private and expose typed accessors |
| F6 | P2 | fragmentation | `FerrisCore/ferris-auth/src/api_key.rs:524` | Four modules use `Name.rs` + `Name/` (api_key, middleware, recovery, user_permission) | Forbidden layout: module location is ambiguous | Convert each to `Name/mod.rs` + fragments |
| F7 | P2 | contract-drift | `FerrisCore/ferris-auth/src/user.rs:8` | Three façade modules exist to "keep their historical path" | AGENTS §5 forbids compatibility aliases in 0.x | Delete the wrappers, update callers to the Core paths |
| F8 | P2 | dead-code | `FerrisCore/ferris-auth/src/doctypes/user.rs:129` | `User.api_key` / `User.api_secret` remain declared beside the `API Key` DocType, with no reader | Second, unread representation of the same credential | Delete both fields and their test assertions |
| F9 | P2 | duplication | `FerrisCore/ferris-auth/src/api_key.rs:500` | Eight hand-written statements in five files rebuild table/column quoting; only the datetime placeholder is shared | Duplicated storage plumbing with no single owner | Extract one `store_sql` helper for the atomic gates |
| F10 | P3 | docs-drift | `FerrisCore/ferris-auth/src/mfa.rs:207` | Comment at 193-195 says "there is no `unwrap()`", the code uses `unwrap_or('0')` | Misleading claim in a security-sensitive path | Reword the comment |
| F11 | P3 | docs-drift | `FerrisCore/ferris-auth/src/login/session_store.rs:88` | The "largest id" comment sits above `fn columns()`, not above a constant | Stale comment after a refactor | Move it to the `id` column entry |
| F12 | P3 | docs-drift | `FerrisCore/ferris-auth/src/doctypes/has_role.rs:22` | Meta description calls it "One role grant" while the same file says it is not a grant | Two contradictory statements about the same table | Say "role reference for `Workspace.roles`" |
| F13 | P3 | docs-drift | `FerrisCore/ferris-auth/src/store_support.rs:1` | `ferris-document` documents `ferris_auth::store_support::system_context`, but the module is private (`lib.rs:16`) | Documented seam that cannot be called | Either publish it or fix the reference |

### F1 [P0] The login gate exists twice, and the copies have drifted

- **F1 [P0] The login gate exists twice, and the copies have drifted** — `FerrisCore/ferris-auth/src/login/backend.rs:290`
  Quote: `match crate::totp::verify(secret, code, 6, 30, 1, totp_rs::Algorithm::SHA1) {`
  Why: `impl AuthnBackend for Backend` performs the full policy — unknown-account
  timing equaliser, password verify, MFA decision, TOTP check and the persisted
  step claim (`login/backend.rs:263-313`) — and `lib.rs:27` publishes `Backend`
  as the session backend. The server never calls it: `ferris-api`'s
  `/api/auth/login` resolves the record itself, applies its own rate limiter and
  persisted lockout (`ferris-api/src/session.rs:371-400`), calls
  `authenticate_record` (password only, :469/:489) and then re-implements TOTP
  and the step claim in `verify_mfa` (`ferris-api/src/session.rs:617-654`) using
  the **configured** digits/period (`ferris-api/src/session.rs:622`), while the
  auth copy hardcodes `6, 30`. The two implementations therefore disagree for
  any deployment that configures a non-default digit count (MfaManager clamps
  6–8). Negative check: `grep -rn "\.authenticate(credentials" FerrisCore
  FerrisFramework` returns only `ferris-auth/src/login/tests.rs` call sites; no
  production caller of `Backend::authenticate` exists. One of the two must go,
  and the survivor belongs in the crate that claims to own login.

### F2 [P1] `ferris-auth` is also the framework's crypto utility crate

- **F2 [P1] `ferris-auth` is also the framework's crypto utility crate** — `FerrisCore/ferris-auth/src/lib.rs:4`
  Quote: `pub mod crypto;`
  Why: `crypto.rs` is a generic `sha256_hex`/`constant_time_eq` module
  (`crypto.rs:21,35`), and two other crates import it as a helper:
  `ferris-api/src/session.rs:574`, `ferris-api/src/oauth/routes.rs:239`,
  `ferris-server/src/router/plugin_app.rs:133`,
  `ferris-server/src/router/pages.rs:514`. It is not auth-specific (CSRF token
  comparison, OAuth state comparison), so the dependency edge `server → auth`
  is being used to reach a base primitive. The README target is explicit: a
  crate publishes its own API, not "utility modules used across crates". Move
  the two functions to `ferris-core` (the crate every one of these already
  depends on) and make `crate::crypto` private.

### F3 [P1] `login/session_store.rs` is a 700-line god file

- **F3 [P1] `login/session_store.rs` is a 700-line god file** — `FerrisCore/ferris-auth/src/login/session_store.rs:158`
  Quote: `pub async fn ensure_table(&self) -> session_store::Result<()> {`
  Why: the file holds four separable layers: (a) schema and idempotent upgrades
  (`columns()` :90, `ensure_table` :158-207); (b) the `tower_sessions::SessionStore`
  + `ExpiredDeletion` adapter (`:562-692`); (c) account-facing session
  administration (`delete_user_sessions` :218, `session_identity` :259,
  `count_user_sessions` :319, `list_user_sessions` :350, `delete_user_session`
  :394, `delete_other_user_sessions` :443, `is_active` :500); (d) the sweeper
  task (`:543-559`). It also owns the `session_handle` digest (:84). The domain
  is one (session persistence), so this is not "unrelated concerns", but it is
  over the documented cap, and (a) and (c) change for different reasons
  (storage migration vs. the Security screen). Split into
  `session_store/mod.rs` (adapter), `schema.rs` (columns/upgrades) and
  `account.rs` (the admin queries), leaving `session_handle` with the handle
  type.

### F4 [P1] The failed-login/lockout rule has two implementations

- **F4 [P1] The failed-login/lockout rule has two implementations** — `FerrisCore/ferris-core/src/user.rs:229`
  Quote: `pub fn record_failed_login(`
  Why: Core's `User::record_failed_login` increments and sets
  `locked_until` when the budget is spent (`ferris-core/src/user.rs:229-240`),
  and `User::is_locked` reads it (:205-207). The persisted rule lives in
  `ferris-auth/src/user_store/login_support.rs:198` as one atomic `UPDATE`
  (`locked_until = CASE WHEN attempts + 1 >= ? THEN …`), and the auth lockout
  surface only wraps it (`middleware/lockout.rs:166`). The auth doc says the two
  "cannot disagree" (`middleware/lockout.rs:160`), i.e. they are kept aligned by
  comment. Negative check: `grep -rn "record_failed_login(" FerrisCore
  FerrisFramework` outside `ferris-auth` returns only `ferris-core/src/user.rs`
  tests — the Core method has no production caller. Two representations also
  exist for the state (`ferris_core::User` fields, `AccountLockout`,
  `StoredUser` drops both fields). Pick one owner: either the store calls a
  pure `User` rule, or the dead Core copy is deleted.

### F5 [P2] `login::keys` publishes the session-record schema

- **F5 [P2] `login::keys` publishes the session-record schema** — `FerrisCore/ferris-auth/src/login/mod.rs:70`
  Quote: `pub mod keys;`
  Why: `ferris-api` reads the raw session map with
  `ferris_auth::login::keys::ABSOLUTE_EXPIRY_KEY`
  (`ferris-api/src/session.rs:796`) and `WELCOME_KEY`
  (`ferris-api/src/session/support.rs:120,181`), and `ferris-server` relies on
  `DbSessionStore::session_csrf` instead of the map. `ferris-realtime` writes
  `USER_ID_KEY`/`EMAIL_KEY`/`ROLES_KEY` into a hand-built record, but only from
  `#[cfg(test)]` modules (`ferris-realtime/src/handler/mod.rs:352-391`,
  `handler/tests.rs:313-373`), so the production leak is the two `ferris-api`
  constants. The session record is an internal serialization detail; exposing
  the names lets any crate mint a "session" the auth layer will trust. Add
  accessors on the `Session` extension (`absolute_expiry()`, `welcome()`,
  `set_welcome()`) and keep `keys` `pub(crate)`.

### F6 [P2] Mixed `Name.rs` + `Name/` layout in four modules

- **F6 [P2] Mixed `Name.rs` + `Name/` layout in four modules** — `FerrisCore/ferris-auth/src/api_key.rs:524`
  Quote: `mod tests;`
  Why: `src/api_key.rs` declares a child in `src/api_key/tests.rs`;
  `src/middleware.rs:15` (`mod csrf;`) does the same with
  `middleware/{csrf,lockout,state}.rs`; `src/recovery.rs:441` and
  `src/user_permission.rs:51,535` likewise. The README §2 rule is "`foo/mod.rs`
  + `foo/bar.rs` when `foo` has submodules … never both". These four are the
  exact pattern the rule forbids. Convert each file module to a directory
  module (`api_key/mod.rs` holding the manager, `api_key/tests.rs` beside it)
  so the location of every fragment is unambiguous.

### F7 [P2] The public surface is a compatibility façade

- **F7 [P2] The public surface is a compatibility façade** — `FerrisCore/ferris-auth/src/user.rs:8`
  Quote: ``//! `CreateUserInput`/`UpdateUserInput`/`UserFilters` DTOs keep their historical``
  Why: `user.rs` (12 lines) exists only to re-export `ferris_core::user::*` so
  `ferris_auth::User` keeps its old path (`user.rs:7-9`); `permissions.rs`
  (43 lines) does the same for `ferris_core::permissions` ("re-exported here so
  `ferris_auth::permissions::check_permission` … keep working",
  `permissions.rs:7-8`); `middleware.rs` re-exports so "every previous path
  … keeps resolving" (`middleware.rs:3-5`). The types are owned elsewhere and
  the façade has no logic (only the revocation hook). AGENTS.md §5 is greenfield:
  "No aliases, `deprecated` wrappers … or 'keep the old name' comments", and a
  breaking change must update every caller in the same change. Delete the three
  façades, move the hook into `middleware/state`, and update the ~39
  `ferris_auth::permissions::check_permission` references and the
  `ferris_auth::User` imports to the Core paths.

### F8 [P2] `User.api_key` / `User.api_secret` are a dead second credential model

- **F8 [P2] `User.api_key` / `User.api_secret` are a dead second credential model** — `FerrisCore/ferris-auth/src/doctypes/user.rs:129`
  Quote: `FieldMeta::data("api_key")`
  Why: `ApiKeyManager` stores many hashed keys per user in the `API Key` DocType
  (`api_key.rs:295-328`, `doctypes/api_key.rs:67` unique index), while `User`
  still declares the single Frappe-style `api_key` (`:129`) and `api_secret`
  (`:135`). Nothing reads either column: `grep -rn "api_secret\|\.api_key"
  FerrisCore FerrisFramework` finds only the declaration, the declaration test
  (`doctypes/tests.rs:65-81`) and unrelated fixtures/CLI redaction lists.
  Keeping the columns documents a credential path that does not exist and
  invites an operator to write a secret nothing verifies. Delete both fields,
  their test assertions, and the `doctypes/common` reference if any remains.

### F9 [P2] Eight ad-hoc SQL statements in five files

- **F9 [P2] Eight ad-hoc SQL statements in five files** — `FerrisCore/ferris-auth/src/api_key.rs:500`
  Quote: `format!("SELECT name FROM {table} WHERE {column} = ? LIMIT 1"),`
  Why: the atomic gates cannot go through the engine and each builds its own
  statement: `api_key.rs:500` (key lookup), `recovery.rs:430` (single-use token
  clear), `user_store/mod.rs:610` (`oauth_subject` claim) and `:682`
  (`last_login`/`login_count`), `user_store/mfa.rs:65` (raw secret read) and
  `:103` (`mfa_last_step` claim), `user_store/login_support.rs:212` (lockout)
  and `:247` (clear lockout). Each re-derives quoting from
  `user_table`/`user_column`/`Ident`; only `datetime_placeholder` is shared
  (`login_support.rs:256`). That is duplicated plumbing on security paths with
  no single place to review dialect behaviour (the live-DB test only covers the
  session table, `tests/session_store_live.rs:72`). Extract one internal
  `store_sql` helper for quoted identifiers plus the per-dialect timestamp
  placeholder, and keep the statements next to the helper.

### F10–F13 (P3, cosmetic/doc drift)

- **F10 [P3]** `FerrisCore/ferris-auth/src/mfa.rs:207` — `.unwrap_or('0')` sits
  under a comment promising "there is no `unwrap()`" (`mfa.rs:193-195`). The
  fallback is unreachable (`char::from_digit(0..36, 36)` is always `Some`), but
  the comment is the thing a reviewer will trust. Reword.
- **F11 [P3]** `FerrisCore/ferris-auth/src/login/session_store.rs:88` — the doc
  "The largest `id` … (22 bytes)" describes a constant that no longer exists;
  it now sits above `fn columns()`. Move it onto the `id` `Column`.
- **F12 [P3]** `FerrisCore/ferris-auth/src/doctypes/has_role.rs:22` —
  `.description("One role grant, embedded in a parent document.")` contradicts
  the module doc four lines earlier: "**Not** a grant and not a second copy of
  `User.roles`" (`has_role.rs:12-13`). Describe it as the target of
  `Workspace.roles`.
- **F13 [P3]** `FerrisCore/ferris-auth/src/store_support.rs:1` — the module is
  private (`lib.rs:16`), yet `ferris-document/src/engine/mod.rs:285` documents
  `ferris_auth::store_support::system_context` as the only caller allowed to set
  `reveal_password_hash`. Either publish the seam or change the reference to
  "the auth stores".

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| Login gate (password + MFA + step claim) | `ferris-auth/src/login/backend.rs:263` | `ferris-api/src/session.rs:351` (`login` + `verify_mfa`) | Two implementations, divergent TOTP params (F1) |
| Failed-login/lockout rule | `ferris-auth/src/user_store/login_support.rs:198` (live SQL) | `ferris-core/src/user.rs:229` (test-only method) | Two owners; one dead (F4) |
| Identity type `User` | `ferris-core/src/user.rs` | re-exported at `ferris-auth/src/user.rs:10` | Two public paths (F7) |
| Permission engine | `ferris-core/src/permissions` | re-exported at `ferris-auth/src/permissions.rs:10` | Two public paths (F7) |
| API credentials | `ferris-auth/src/api_key.rs:295` (`API Key` DocType) | `ferris-auth/src/doctypes/user.rs:129` (`User.api_key`) | One live, one dead (F8) |
| Session record schema | `ferris-auth/src/login/keys.rs:17` | `ferris-api/src/session.rs:796` + `session/support.rs:120` | Schema leaked through constants (F5) |
| Session persistence | `ferris-auth/src/login/session_store.rs:131` | — | **Not duplicated**: exactly one `SessionStore` impl and one `tab_session_store` |
| MFA primitives | `ferris-auth/src/mfa.rs` (TOTP, backup codes) | `ferris-api/src/mfa.rs` (HTTP flow) + `ferris-api/src/session.rs:267` (`TOTP_WINDOW`), `MFA_GRACE_SECONDS` | Accepted split (transport vs. primitive), but the window/lifetime constants could move down with F1 |
| Recovery | `ferris-auth/src/recovery.rs` | `ferris-api/src/recovery.rs` (mail + HTTP) | Correct split: auth returns the token, API sends mail |

## 6. Proposed target structure

```
ferris-auth/src/
  lib.rs                    # 6-8 re-exports, modules pub(crate)
  session/
    mod.rs                  # SessionConfig, DbSessionStore re-export
    config.rs               # (today login/config.rs)
    store.rs                # tower-sessions adapter only
    schema.rs               # columns(), ensure_table(), upgrades
    account.rs              # SessionSummary/Identity, list/delete/count, handle
    wiring.rs               # layers, stamp helpers, PendingMfa
    keys.rs                 # pub(crate); typed accessors instead
  login/
    mod.rs                  # the one gate (Backend + policy)
    backend.rs              # password/TOTP/step claim, used by ferris-api
    external.rs
    tests.rs
  credentials/
    api_key.rs              # manager + doctype reference
    invitation.rs
  recovery/
    mod.rs                  # reset + verification, token mint/consume
  mfa.rs                    # TOTP + backup codes (unchanged, <600)
  access/
    permissions.rs          # re-export only if it survives; else delete
    docperm.rs
    user_permission/{mod.rs,cache.rs,tests.rs}
  user/
    mod.rs                  # UserStore facade
    mfa.rs, preferences.rs, login_support.rs, lockout.rs
  oauth/{mod,client,manager,state_store,cookie}.rs
  doctypes/...
  crypto.rs                 # deleted; move to ferris-core
```

Moves, in order: (1) delete the three re-export façades (F7); (2) move
`crypto` to `ferris-core` (F2); (3) collapse the two login gates into
`login/backend.rs` and have `ferris-api::session` call it (F1); (4) delete
`ferris_core::User::record_failed_login` or make the store use it (F4);
(5) split `session_store` (F3) and fix the four mixed layouts (F6);
(6) make `keys` private behind accessors (F5); (7) delete `User.api_key`/
`api_secret` (F8). Visibility: everything not in the §2 table becomes
`pub(crate)`, and `lib.rs` stops being the module list of the implementation.

## 7. Risks and open questions

- **F1 is a two-repository change.** The live gate is in `ferris-api`; moving
  it into auth touches `ferris-api/src/session.rs`, `ferris-api/src/mfa.rs`,
  `ferris-api/src/router/tests/session.rs` and the OAuth/external flows. It also
  has to preserve the ordering the API documents (external provider first,
  lockout before Argon2, email-verified before session) — not verified here
  beyond reading `session.rs:351-500`.
- **F1's dead-code claim is grep-based.** `AuthnBackend::authenticate` could be
  called by a consumer outside `FerrisCore`/`FerrisFramework` (none in this
  workspace). The `axum-login` trait requires the impl, but a gate can be
  implemented once and exposed as `authenticate`.
- **`crypto` may belong in `ferris-core` or a new crate.** I did not audit
  `ferris-core`'s existing secret helpers (`ferris_core::secret`) to decide
  whether `constant_time_eq` should live beside them; that is a `core-core-all`
  question.
- **`login::keys` has a test-only consumer in realtime.** Making it private
  requires either a test helper (`DbSessionStore::test_seed`) or keeping the
  keys `#[doc(hidden)]`; I did not verify how the realtime tests would be
  rewritten.
- **`UserPermission` snapshot is process-global.** `SNAPSHOT` +
  `set_user_permission_source` (`user_permission.rs:64,319`) is the engine's
  synchronous port by design; whether process-wide state in a library is
  acceptable is a Core decision, not this slice's.
- **No build, test or clippy run.** All findings are read/grep evidence; the
  compile-level claim in F1 (that the two TOTP paths accept different digit
  counts) follows from the literals at `backend.rs:290` vs
  `ferris-api/session.rs:622`, not from executing them.
- **Overlap with `core-auth-all-2`.** `login/mod.rs`, `login/keys.rs`,
  `user_store/mod.rs`, `user_store/login_support.rs`, `crypto.rs`,
  `invitation.rs` and `docperm.rs` are read here for context but belong to the
  sibling front; if it reports F1/F4/F5 too, the orchestrator should merge the
  duplicate.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/api_key.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/mfa.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/middleware.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/recovery.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_permission.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/api_key.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/common.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/has_role.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/metas.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/user.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/user_permission.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/invitation/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/session_store.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/wiring.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/middleware/lockout.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/oauth/client.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/oauth/manager.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/oauth/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/recovery/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_permission/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_store/mfa.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_store/preferences.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_store/tests.rs
