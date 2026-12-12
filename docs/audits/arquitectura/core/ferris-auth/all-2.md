# ferris-auth/all-2 — architecture audit

## 1. Scope

This slice is the part of `FerrisCore/ferris-auth` that all-1 does not cover:
the session-login backend and its support files, the OAuth cookie/state backend,
the auth middleware pieces (CSRF and the shared `AuthState`), the user store
root/login surface, the password policy and hashing helper, the `DocPerm` store,
invitations, the audit-log DocType declarations, the `User Permission` cache, and
the shared crypto/TOTP/workspace plumbing. It also carries the crate's two
support test files.

- 34 files, 7,118 lines (`wc -l` over the front list).
- Workspace position: `ferris-auth` depends on `ferris-core`, `ferris-db`,
  `ferris-document` and `ferris-schema` (`ferris-auth/Cargo.toml:15-18`); it is
  consumed by `ferris-api` (routes, session, MFA, recovery, role permissions)
  and by `ferris-server`/`ferris-cli` at boot. `oauth` is a default-on crate
  feature (`Cargo.toml:50-52`).
- The slice deliberately owns both the *mechanism* (Argon2, TOTP, cookies,
  session keys) and the *policy surface* (which roles may see a DocPerm, which
  cookie name is used, what a password may be).

## 2. Published API surface

| Item | Declared at | Consumed by |
|---|---|---|
| `UserStore`, `StoredUser` | `src/user_store/mod.rs:48,216` | `ferris-api/src/session.rs`, `mfa.rs`, `recovery.rs`; `ferris-server/src/server/run.rs:200` |
| `LoginRecord` (raw hash + TOTP seed) | `src/user_store/login_support.rs:25`, re-exported at `src/user_store/mod.rs:24` | `ferris-api/src/session.rs:94` |
| `Backend`, `Credentials`, `DbSessionStore`, `SessionConfig`, `auth_layer` | `src/login/mod.rs:78-89` | `ferris-server/src/server/run.rs:25`, `src/router/build.rs:34`; `ferris-api/src/session.rs:90`; `ferris-realtime` via `AuthState` |
| `AuthState`, `resolve_principal`, `require_auth`, `UserValidator` | `src/middleware/state.rs:25-292` | `ferris-server/src/router/build.rs`; `ferris-realtime/src/handler/mod.rs:333`, `src/server.rs:267` |
| `cookie_value`, `session_cookie`, `CSRF_HEADER`, `require_csrf` | `src/middleware/csrf.rs:24-49` | `ferris-api/src/session/support.rs:353`; `ferris-server/src/router/pages.rs:508`; `ferris-realtime` |
| `OAuthManager`, `OAuthClient`, `OAuthProviderConfig`, `flow_cookie`/`clear_cookie` | `src/oauth/mod.rs:23-25`, `src/oauth/cookie.rs:25-62` | `ferris-api/src/oauth/routes.rs:78-79`; `ferris-server/src/router/build.rs:36`; `ferris-integrations/src/runtime/oauth.rs:24` |
| `ApiKeyManager` | `src/api_key.rs:237` (consumed here) | `ferris-server/src/server/run.rs:190`; `src/middleware/state.rs:48` |
| `DocPermStore`, `DocPermRow` | `src/docperm.rs:62,205` | `ferris-api/src/router/role_permissions.rs:9`; `ferris-api/src/authz/*` |
| `InvitationStore`, `Invitation` | `src/invitation.rs:55,76` | `ferris-api/src/invitation.rs:33`; `ferris-server/src/server/run.rs:194` |
| `PasswordConfig`, `hash_password`, `hash_secret`, `needs_rehash` | `src/password.rs:18-21,80-323` | `ferris-server/src/server/run.rs:175`; `ferris-api/src/password_policy.rs:18` |
| `UserPermissionStore` / cache | `src/user_permission/cache.rs:23-121` | `ferris-api/src/doc_meta.rs:275`, `src/router/user_permissions.rs:37` |
| `register_workspaces` | `src/workspaces.rs:50` | `ferris-server/src/catalog.rs:79` |
| `crypto::constant_time_eq` / `sha256_hex` | `src/crypto.rs:21,35` | `src/api_key.rs:40`, `src/invitation.rs:43`; `ferris-server/src/router/pages.rs:514` |
| `UserStore::oauth_subject` / `bind_oauth_subject` | `src/user_store/mod.rs:576,600` | `ferris-api/src/oauth/routes.rs:357` |

## 3. Internal structure map

```
src/
  crypto.rs                 80   constant-time compare, SHA-256 hex
  docperm.rs               500   DocPerm row/store over the document engine
  invitation.rs            466   invitation token claim/accept (leaf + invitation/tests.rs)
  password.rs              397   Argon2 hash/verify/rehash + inline tests
  password/config.rs       473   policy, validation, strength score
  store_support.rs          45   System Manager engine context
  totp.rs                  102   single TOTP wrapper
  workspaces.rs            116   Users workspace declaration
  api_key/tests.rs         308   API-key security tests
  doctypes/
    access_log.rs           36   Access Log declaration
    activity_log.rs         68   Activity Log declaration
    audit_event.rs          39   Audit Event declaration
    docperm.rs             114   DocPerm declaration
    role.rs                 34   Role declaration
    tests.rs               224   declaration invariants
    user_group.rs           23   User Group declaration
    user_invitation.rs      70   User Invitation declaration
    user_type.rs            28   User Type declaration
  login/
    backend.rs             346   axum-login backend: password, TOTP, rehash
    external.rs             65   ExternalLoginProvider seam
    keys.rs                 67   session key constants
    mod.rs                  89   fragment declarations + re-exports
    tests.rs               624   backend/session-store suite
    user.rs                147   SessionUser + session fingerprint
  middleware/
    csrf.rs                201   CSRF gate + cookie reader
    state.rs               389   AuthState, extractors, credential resolution
  oauth/
    cookie.rs               97   flow cookies
    mod.rs                 146   wire types, PKCE helper, re-exports
    state_store.rs         310   memory/DB `tab_oauth_state`
  user_permission/cache.rs 164   periodic snapshot refresh
  user_store/
    login_support.rs       283   LoginRecord, lockout, set_password
    mod.rs                 718   row type, mapping, CRUD, OAuth binding, login stats
    preferences/tests.rs   216   preference envelope tests
tests/session_store_live.rs 133  live PostgreSQL/MySQL session DDL
```

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | layering/coupling | `src/user_store/login_support.rs:29` | `LoginRecord` is public with public `password_hash` and `mfa_secret`, and `UserStore::login_record` is public | The crate publishes raw credentials; `ferris-api` verifies TOTP itself, so the "credential decision" is split across crates | Make `LoginRecord` `pub(crate)`; expose narrow checks (`verify_stepup`, opaque session stamp) or a sealed handle |
| F2 | P1 | fragmentation | `src/user_store/mod.rs:1` | 718-line `mod.rs` holds row mapping, SQL, OAuth binding, login telemetry and the store façade | 600+ line god file; unrelated concerns change together | Split into `row.rs`, `credentials.rs`, `oauth_subject.rs`, `login_stats.rs`; `mod.rs` declares only |
| F3 | P2 | duplication | `src/user_store/mod.rs:247` | The default Argon2 hasher is installed here and again in `doctypes/metas.rs:49`, while `ferris-server/src/server/run.rs:179` installs the configured one | Boot order decides which hasher wins (first-install-wins); a pre-boot registry call silently discards the operator policy, with only a warning | One installer at process boot; remove the two defaults from the store/registration |
| F4 | P2 | duplication | `src/middleware/csrf.rs:33` vs `ferris-server/src/router/pages.rs:518` | A second cookie parser in the server duplicates the auth-owned reader | Two parsers can disagree on `name=`/empty values; a security-sensitive parse drifts | Call `ferris_auth::middleware::cookie_value` from `pages.rs` |
| F5 | P2 | duplication | `src/user_store/login_support.rs:261`, `src/invitation.rs:457` | `datetime_placeholder` is defined twice; the `Ident` quote helpers are also repeated (`user_store/mod.rs:259-267` vs `invitation.rs:372-381` vs `oauth/state_store.rs:192`) | A dialect fix must be applied in three files | Promote one helper set to `store_support` |
| F6 | P2 | fragmentation | `src/password.rs:16`, `src/middleware.rs:15`, `src/invitation.rs:466` | Mixed `Name.rs` + `Name/` layout in four modules (`password/`, `middleware/`, `invitation/`, `api_key/`) | Violates README §2; hides where a module lives | Rename to `password/mod.rs`, `middleware/mod.rs`, `invitation/mod.rs`, `api_key/mod.rs` |
| F7 | P2 | duplication | `src/docperm.rs:91` | `DocPermRow::to_rule` manually copies 19 rights fields into `PermissionRule` | Adding a right means editing the declaration, the row and the copy; a miss silently drops a permission | Derive/transcode once (macro or `From` over a shared rights struct) |
| F8 | P2 | duplication | `src/user_store/mod.rs:692` vs `src/login/backend.rs:263` | Two public password-verification entry points; only the backend equalises unknown-account timing and rehashes | A policy change (timing, lockout, rehash) applies to one path; step-up can drift from login | One verifier returning a typed credential outcome; backend and step-up call it |
| F9 | P2 | dead-code/duplication | `src/doctypes/tests.rs:68` | The suite pins `User.api_key`/`User.api_secret` as live credentials, but the live path is the `API Key` DocType (`src/api_key.rs:44`) | Two representations of one credential; nothing reads the User columns, and a form can still write them | Delete the two `User` fields and their assertions |
| F10 | P2 | error-handling/security | `src/middleware/state.rs:118` | With `api_keys` set but no `user_validator`, `resolve_user` fabricates an enabled, roleless `User` | `require_auth` succeeds on a principal nobody verified; roles/enabled are only enforced when the embedder remembers the validator | Refuse to build `AuthState` with API keys and no validator, or fail closed |
| F11 | P3 | contract-drift | `src/user_store/mod.rs:145` | `document_to_stored` accepts a legacy JSON-as-string shape for `allow_modules` | Greenfield policy (`AGENTS.md` §5) forbids compatibility shims | Accept only the declared `JSON` shape; drop the string branch |
| F12 | P3 | docs-drift | `src/crypto.rs:4` | Comment still names `session.rs`, which no longer exists (it is `login/session_store.rs`) | Misleads the next reader | Rename the module in the comment |
| F13 | P3 | duplication | `src/doctypes/access_log.rs:10`, `activity_log.rs:16`, `audit_event.rs:15` | Three identical `audit_read()` helpers | Three copies of one rule | Move to `doctypes/common.rs` |
| F14 | P3 | security-note | `src/oauth/state_store.rs:307` | The PKCE verifier is stored in clear text in `tab_oauth_state` | A database reader can redeem an intercepted code during the TTL | Seal the verifier or document the accepted risk |
| F15 | P3 | dead-code/coupling | `src/oauth/mod.rs:23` | The low-level `OAuthClient` is public; `ferris-integrations` uses it to build a parallel authorize/exchange flow (`runtime/oauth.rs:286-337`) with its own `constant_time_eq` (`:82`) | The tree has a second flow implementation whose only production use is loading provider rows (`server/router/build.rs:158`) | Keep `OAuthClient` `pub(crate)`; expose only `OAuthManager` and the flow cookies |

**Finding detail (P0/P1, verbatim evidence).**

- **F1 [P1] Credential material is a published type** — `FerrisCore/ferris-auth/src/user_store/login_support.rs:29`
  Quote: `pub password_hash: String,`
  The struct is declared `pub struct LoginRecord {` (`:25`), carries `pub mfa_secret: Option<String>,` (`:34`), is re-exported by `src/user_store/mod.rs:24` and returned by `pub async fn login_record(...)` (`:107`). `ferris-api/src/session.rs:94` imports it and reads `record.mfa_secret` (`:618`); its tests read `.password_hash`. Anyone who depends on `ferris-auth` can therefore obtain a user's Argon2 hash and TOTP seed, and the second-factor decision is re-implemented on the API side. Fix: keep the record crate-private and publish typed verification/step-up operations.

- **F2 [P1] `user_store/mod.rs` is a 718-line god file** — `FerrisCore/ferris-auth/src/user_store/mod.rs:1`
  Quote: `//! Engine-backed user store used by the session login flow.`
  `wc -l` reports 718 lines covering five concerns: row mapping (`document_to_stored`, :136), crude SQL/identifier quoting (:259-267, :658-685), OAuth subject binding (:576-642), password verification (:692-717) and the account façade. `login_support.rs`, `mfa.rs` and `preferences/` already prove the split pattern; this file did not follow it.

## 5. Duplication and overlapping ownership

- **OAuth.** The OAuth engine (client, state store, cookies, manager) is owned
  once by `ferris-auth`: `src/oauth/mod.rs:18-25` declares `client`, `cookie`,
  `manager`, `state_store`, and `ferris-api/src/oauth/routes.rs:78-79` consumes
  only that. `ferris-integrations` does **not** own a second OAuth client: its
  `runtime/oauth.rs:24` imports `ferris_auth::oauth::*`, and the server feeds its
  `Social Login Key`/`Connected App` rows into `ferris_auth::OAuthConfig`
  (`server/src/router/build.rs:158-167`). The overlap is narrower: integrations
  also ships a second flow orchestration (`start`/`exchange_code`/
  `AuthorizeState::complete`, :286-337) with a private `constant_time_eq` (:82)
  that duplicates `src/crypto.rs:35`; grep shows no production caller of those
  functions outside integrations' own tests. Treat that flow as dead surface,
  not as a second owner of login.
- **Session cookie.** One writer: `tower-sessions` configured from
  `SessionConfig` (`src/login/config.rs`, not in this slice); the realtime
  handshake reads it through `ferris_auth::middleware::session_cookie`
  (`ferris-realtime/src/handler/mod.rs:333`, `src/server.rs:267`), and
  `ferris-api` re-exports the parser
  (`ferris-api/src/session/support.rs:351-353`). One reader is duplicated:
  `ferris-server/src/router/pages.rs:518` defines its own `cookie_value` instead
  of using the auth one.
- **Argon2.** One implementation (`src/password.rs:80-172`) but three installers
  of the process-wide hook: `src/user_store/mod.rs:247`,
  `src/doctypes/metas.rs:49`, `ferris-server/src/server/run.rs:179`. The core
  hook keeps the first function pointer (`ferris-core/src/password.rs:35-45`), so
  the effective hasher is boot-order dependent.
- **API keys.** The live owner is the `API Key` DocType + `ApiKeyManager`
  (`src/api_key.rs:44`, `src/doctypes/api_key.rs`). `User.api_key` and
  `User.api_secret` (`src/doctypes/user.rs:128-139`) are a second representation
  that no code reads; `src/doctypes/tests.rs:68-84` keeps them alive.
- **TOTP.** One algorithm (`src/totp.rs`); parameters are re-stated at each call
  site (`src/login/backend.rs:290` uses `6, 30, 1`, while
  `ferris-api/src/session.rs:267` declares `TOTP_WINDOW`). One implementation,
  three constants.
- **Invitations/recovery tokens.** `src/invitation.rs:392-403` and
  `recovery.rs` (`sha256_hex` + single-use claim) use the same token shape; only
  the column names differ. The duplicated `datetime_placeholder` (F5) is the
  concrete drift already visible.
- **DocPerm.** Three layers, one concept: the DocType declaration
  (`src/doctypes/docperm.rs`), the storage row (`src/docperm.rs:62`), and the
  core `PermissionRule` translation. This is a deliberate layered model, but the
  manual field copy in `to_rule` (F7) is where it drifts.

## 6. Proposed target structure

```
ferris-auth/src/
  lib.rs                     # re-exports only; no logic
  crypto.rs                  # sha256_hex, constant_time_eq
  store_support.rs           # system_context + datetime/ident helpers (F5)
  totp.rs
  workspaces.rs
  password/
    mod.rs                   # hash/verify/rehash
    config.rs                # policy/validation/score
  login/
    mod.rs
    backend.rs               # calls the single credential verifier
    external.rs
    keys.rs
    user.rs
    config.rs
    session_store.rs
    wiring.rs
  oauth/
    mod.rs                   # wire types only; OAuthClient pub(crate) (F15)
    client.rs
    manager.rs
    state_store.rs
    cookie.rs
  middleware/
    mod.rs
    state.rs
    csrf.rs
    lockout.rs
  user_store/
    mod.rs                   # façade + re-exports only (<300 lines)
    row.rs                   # StoredUser + document_to_stored
    credentials.rs           # LoginRecord pub(crate), login_record pub(crate) (F1)
    oauth_subject.rs         # oauth_subject/bind/set (F2)
    login_stats.rs           # record_login, account lockout SQL (F2)
    login_support.rs
    mfa.rs
    preferences.rs
  docperm/
    mod.rs
    row.rs
    store.rs
  invitation/
    mod.rs
    store.rs
    token.rs
  doctypes/                  # unchanged: one file per DocType + metas/common/tests
  user_permission/
    mod.rs
    cache.rs
```

Visibility changes: `user_store::LoginRecord`, `UserStore::login_record`,
`UserStore::verify_login` and `oauth::OAuthClient` become `pub(crate)`; the only
public credential API is `Backend`/`SessionUser` plus a step-up method. The
server is the sole installer of the Argon2 hasher.

## 7. Risks and open questions

- The boot-order hazard in F3 was reasoned from `server/run.rs:169-189` (policy
  installed before `Backend::init`) and `catalog.rs:36` (`register_doctypes`
  running from router build). I did **not** run a build or boot, so an unusual
  embedder sequence (CLI audit command followed by an in-process serve) is
  unverified.
- `User.api_key`/`api_secret` might be consumed by an out-of-tree app or a WASM
  guest through the generic document form; the repository grep is clean, but
  plugin code was not enumerated.
- Whether step-up verification should live in `ferris-auth` or `ferris-api` is a
  boundary decision: the current split is why `LoginRecord` had to be public.
- F14 (clear-text PKCE verifier) may be an accepted trade-off for a short TTL;
  the audit only records it.
- Tests were not executed in this phase (per the audit rules); no runtime
  behaviour claim is made beyond what the source states.
- No P0 finding: the slice has no concept duplicated across three crates that
  cannot be changed without a coordinated release.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/crypto.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/docperm.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/invitation.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/password.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/store_support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/totp.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/workspaces.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/api_key/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/access_log.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/activity_log.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/audit_event.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/docperm.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/role.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/user_group.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/user_invitation.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/doctypes/user_type.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/backend.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/external.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/keys.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/login/user.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/middleware/csrf.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/middleware/state.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/oauth/cookie.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/oauth/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/oauth/state_store.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/password/config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_permission/cache.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_store/login_support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_store/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/src/user_store/preferences/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-auth/tests/session_store_live.rs
