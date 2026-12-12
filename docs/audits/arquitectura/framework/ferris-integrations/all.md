# framework/ferris-integrations — architecture audit

## 1. Scope

`ferris-integrations` is the framework's "integrations" vertical: the DocTypes
that describe how an install talks to the outside world, the Desk workspace that
lists them, and a runtime that executes them.

- **46 files, 8,729 lines** (`src/lib.rs` + `doctypes/` + `runtime/` +
  `runtime/google/` + `runtime/hooks/` + `runtime/ldap/` + `runtime/push/`).
- Workspace: `default-members` (cheap subset), edition 2024, version 0.4.0.
- Feature split (`ferris-integrations/Cargo.toml`): default = declarations only;
  `module` = `ferris-api` + `axum`, contributes DocTypes + workspace with
  `routes()`/`openapi()` empty; `runtime` = document hooks, jobs, push, OAuth,
  Google, LDAP config (adds `ferris-auth`, `ferris-db`, `ferris-document`,
  `ferris-jobs`, `reqwest`, `hmac`, `sha2`); `ldap` = `runtime` + `ldap3`.
- One consumer: `ferris-server` (`ferris-server/Cargo.toml:52` maps its own
  `integrations` feature to `ferris-integrations/ldap`; `Cargo.toml:96` requests
  `runtime,module`). Nothing in Core depends on it.

**Verdict on the front's question: this is a bag, not one world.** Three
unrelated runtimes share a crate and a feature flag:

| Sub-world | Files | Depends on |
|---|---|---|
| Document-event automation (hooks, webhook, automation, assignment, milestone) | 6 | `ferris-document`, `ferris-db`, `ferris-schema` |
| Scheduled delivery (auto repeat, reminder, auto email report, push, jobs) | 6 | `ferris-document`, `ferris-jobs`, chrono |
| External identity/connectors (oauth, google, ldap) | 11 | `ferris-auth`, `ldap3`, `reqwest` |

The other 23 files are the declarations (14: `lib.rs`, `module.rs`,
`workspaces.rs`, `doctypes/*`) and the shared spine (9:
`runtime/{mod,state,store,names,http,condition,template,testing,flows_tests}.rs`).

The three do not call each other except through `IntegrationsContext`
(`state.rs`) and the notification sink. The connector half is half-wired: the
OAuth helpers are unused, and the whole Google connector has no caller at all
(F10). The DocType declaration half is coherent and well tested.

## 2. Published API surface

What is actually consumed from outside the crate (grep over
`FerrisFramework` + `FerrisCore`, results below), and what is not.

| Item | Path | Consumer |
|---|---|---|
| `IntegrationsModule` | `src/module.rs:18` | `FerrisFramework/ferris-server/src/router/modules.rs:56` |
| `doctypes::register_doctypes` | `src/doctypes/metas.rs:42` | via `Module::register_doctypes` (`src/module.rs:26`) |
| `workspaces::register_workspaces` | `src/workspaces.rs:97` | via `Module::register_workspaces` (`src/module.rs:30`) |
| `runtime::install` (= `hooks::install`) | `src/runtime/mod.rs:66` | `ferris-server/src/server/run.rs:503` |
| `runtime::register_handlers` | `src/runtime/mod.rs:67` | `ferris-server/src/background.rs:153` |
| `runtime::jobs::JOB_{AUTO_REPEAT,REMINDER,AUTO_EMAIL_REPORT,PUSH_DELIVERY}` | `src/runtime/jobs.rs:28-34` | `ferris-server/src/background.rs:527,531,535,539` |
| `runtime::push::deliver_pending` | `src/runtime/push.rs:199` | `ferris-server/src/background.rs:229` |
| `runtime::{IntegrationsContext, Mailer, EmailMessage, NullMailer}` | `src/runtime/state.rs:30-70,97` | `ferris-server/src/background/email/mod.rs:637,640,666,672`; `run.rs:301,484,493`; `router/build.rs:156` |
| `runtime::ldap::provider::LdapLoginProvider` | `src/runtime/ldap/provider.rs:23` | `ferris-server/src/server/run.rs:303` |
| `runtime::oauth::{load_social_login_keys, load_connected_apps}` | `src/runtime/oauth.rs:245,256` | `ferris-server/src/router/build.rs:158,160` |

Published but **unreferenced** anywhere in either repository:

```
$ grep -rn "sync_contacts\|sync_calendars\|oauth::start\|oauth::exchange_code\|oauth::user_info\|AuthorizeState" \
    --include="*.rs" FerrisFramework FerrisCore | grep -v "ferris-integrations/src/runtime/google/\|ferris-integrations/src/runtime/oauth.rs"
(no output)
```

That is `oauth::{AuthorizeState, start, exchange_code, user_info, load_provider,
provider_config, connected_app_config}` (`src/runtime/oauth.rs:47,185,194,209,225,286,311,330`),
the whole `google` module surface `{sync_contacts, sync_calendars, fetch_contacts,
refresh_access_token, settings}` (`src/runtime/google/mod.rs:29-32`), plus
`runtime::template::render`, `runtime::condition::evaluate` (re-exported as
`evaluate_condition`, `src/runtime/mod.rs:65`), `runtime::store::*` and
`runtime::names::*` — all `pub` (F9).

## 3. Internal structure map

```
src/
  lib.rs                31   crate docs; declares doctypes, workspaces, module, runtime
  module.rs             40   IntegrationsModule: no routes, no openapi (honest projection)
  workspaces.rs        129   one Desk workspace, 17 links in 3 groups + tests
  doctypes/            869   17 DocType metas, grouped by vertical
    mod.rs              47     declares fragments + re-exports every *_meta
    common.rs           26     MODULE const + the two permission helpers
    oauth.rs           144     Connected App, Social Login Key, OAuth Client, OAuth Provider
    google.rs           71     Google Contacts, Google Calendar, Google Settings (Single)
    ldap.rs             68     LDAP Settings (Single)
    webhook.rs          51     Webhook
    push.rs             48     Push Notification
    scheduling.rs      114     Auto Repeat, Auto Email Report, Reminder
    automation.rs      153     Automation Flow, Automation Trigger Queue, Assignment Rule, Milestone
    metas.rs            46     registration order
    tests.rs           101     registry, reserved-name, Single and Secret invariants
  runtime/            7,660   the feature-gated half
    mod.rs              68     "what lives where"; 19 `pub mod`s; re-exports install/register_handlers
    state.rs           227     IntegrationsContext, Mailer/NullMailer, notify()
    store.rs           142     authorized engine access + secret readers
    names.rs            65     DocType/event name constants
    http.rs             27     the one reqwest client (10 s / 5 s / 5 redirects)
    template.rs        131     `{{ doc.x }}` interpolation
    condition.rs       513     a complete expression tokenizer/parser/evaluator
    hooks.rs           495  +  hooks/tests.rs      install + guards + negative cache + raw SQL probe
    webhook.rs         401     spec parsing, HMAC-SHA256, dispatch, run_for_event
    automation.rs      358     flow parse, queue rows, run actions
    assignment.rs      137     highest-priority rule → notify (+ToDo)
    milestone.rs       127     field-equality tracking
    auto_repeat.rs     261     date math + clone
    reminder.rs        235     due sweep, email + in-app
    auto_email_report.rs 203    period math, render, send
    push.rs            238  +  push/tests.rs        retry policy + sweep
    jobs.rs            155     four JobHandlers + names
    testing.rs         292     test HTTP server + test_context (cfg(test))
    flows_tests.rs     450     end-to-end flows (cfg(test))
    oauth.rs           601     DocType→OAuthProviderConfig, start/complete/exchange/userinfo
    google/
      mod.rs            32     declares api/config/settings/sync
      api.rs           220     refresh grant + People/Calendar HTTP
      config.rs         23     3 endpoint constants + 2 field accessors
      settings.rs       37     the Single + decrypted credentials
      sync.rs          141     upsert contacts/calendars
      tests.rs         223
    ldap.rs            505  +  ldap/{provider,transport,tests}.rs
                                config + error + identity + connector trait + RFC 4515 escape
```

Health notes: `doctypes/` and `google/` follow the layout rule exactly
(`Name/mod.rs` + leaf fragments). `hooks.rs`, `ldap.rs` and `push.rs` violate it
(F6). `ldap.rs` is a 505-line leaf holding five unrelated types and a nested
`ldap_esc` module.

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | **P0** | layering / duplication | `FerrisFramework/ferris-integrations/src/runtime/oauth.rs:295` | The OAuth authorization-code flow is implemented a second time here, with its own pending-state object, instead of using `ferris_auth::OAuthManager`/`StateStore`, which ferris-auth owns | Delete `AuthorizeState`/`start`/`complete`/`constant_time_eq`; keep only the DocType→`OAuthProviderConfig` mapping and hand it to the manager |
| F2 | **P1** | duplication | `FerrisFramework/ferris-integrations/src/runtime/state.rs:188` | `IntegrationsContext::notify` duplicates `ferris_api::panel::notifications::push_notification` (same six fields, same `create_owned_by` + publish), kept in sync by a comment | Publish one producer next to `ferris_core::notifications::publish` and call it from both |
| F3 | **P1** | duplication | `FerrisFramework/ferris-integrations/src/runtime/google/api.rs:47` | A second OAuth token client (hand-rolled refresh grant + `AuthError` mapping) inside the crate that already wraps `OAuthClient` | Use `OAuthClient::refresh_token`, or move the Google connector out of the framework |
| F4 | **P1** | duplication | `FerrisFramework/ferris-integrations/src/runtime/push.rs:72` | A second bounded-retry/backoff engine, beside `ferris-jobs`' `RetryPolicy`/`ExponentialBackoff`, on work that already runs as a `ferris-jobs` handler | One retry policy for all outbound delivery (job retry, or a crate-level policy shared by push and webhook) |
| F5 | P2 | coupling | `FerrisFramework/ferris-integrations/src/runtime/hooks.rs:82` | Foreign DocType names hardcoded as a hook-exclusion list | Mark the meta (`no_hooks`) or pass the exclusion set to `install()` |
| F6 | P2 | fragmentation | `FerrisFramework/ferris-integrations/src/runtime/ldap.rs:483` | `Name.rs` + `Name/` in three places (`hooks`, `ldap`, `push`); `ldap.rs` is a 505-line leaf with five concerns | `hooks/mod.rs`, `ldap/mod.rs` + fragments, `push/mod.rs` + fragments |
| F7 | P2 | duplication | `FerrisFramework/ferris-integrations/src/runtime/assignment.rs:22` | `str_field` ×11, `bool_field` ×9, `int_field` ×2 (different signedness), `datetime_field` ×2 (divergent parsing) | One `runtime::fields` module |
| F8 | P2 | error-handling | `FerrisFramework/ferris-integrations/src/runtime/store.rs:21` | The crate documents that a stored Check may arrive as `true` or `"1"`, yet 9 of 11 readers use `Value::as_bool`, which accepts only `Bool`; only `oauth::flag` defends | One boolean reader, used everywhere |
| F9 | P2 | dead-code | `FerrisFramework/ferris-integrations/src/runtime/mod.rs:32` | 19 `pub mod`s and `pub` items; the crate publishes its whole implementation, ~60 % of it unreachable from outside | `pub(crate)` everything but the ten consumed items in §2 |
| F10 | P2 | dead-code | `FerrisFramework/ferris-integrations/src/runtime/google/mod.rs:32` | The Google connector is unreachable: no job, route or scheduler entry calls `sync_contacts`/`sync_calendars` | Wire a sweep job, or delete the vertical |
| F11 | P2 | contract-drift | `FerrisFramework/ferris-integrations/Cargo.toml:44` | The `ldap` feature exists so non-LDAP installs don't pay `ldap3`, but the only consumer enables it unconditionally | Split at the server, or drop the feature |
| F12 | P2 | duplication | `FerrisFramework/ferris-integrations/src/runtime/testing.rs:229` | A private copy of `Notification`'s meta for tests, while the `module` feature already links `ferris-api`'s real one | Import `ferris_api::doctypes::notification_meta` in tests |
| F13 | P2 | fragmentation | `FerrisFramework/ferris-integrations/src/runtime/oauth.rs:3` | Three DocTypes describe one OAuth client; two builders differ only in which field holds the name; the server unions them | One `OAuth Client` DocType with a `role` select |
| F14 | P2 | duplication | `FerrisFramework/ferris-integrations/src/runtime/automation.rs:145` | The "assign → notify + ToDo" block exists twice (assignment, automation), and `ToDo` is registered by no crate, so both branches are dead | One `assign()` helper; drop the ToDo branch or declare the DocType |
| F15 | P3 | test-gap | `FerrisFramework/ferris-integrations/src/runtime/testing.rs:216` | Private `TEST_LOCK` instead of the crate's `test_scope::lock()` convention (AGENTS §4) | Rename/move to a `test_scope` module |
| F16 | P3 | docs-drift | `FerrisFramework/ferris-integrations/src/lib.rs:9` | `//!.` typo, and `runtime/names.rs:46-47` has a mangled sentence | Fix the comments |
| F17 | P3 | docs-drift | `FerrisFramework/ferris-integrations/src/runtime/ldap.rs:485` | The escape helper's doc claims the transport reuses it; `transport.rs` never imports it | Correct the comment, or move `ldap_esc` out |
| F18 | P3 | naming | `FerrisFramework/ferris-integrations/src/runtime/push.rs:10` | `Push Notification` carries no device transport; it is the in-app feed with a retry column | Rename the DocType, or document it as "notification delivery queue" |
| F19 | P3 | dead-code | `FerrisFramework/ferris-integrations/src/runtime/google/settings.rs:30` | The Single is read twice (probe, then read) | Read once |

Every P0/P1 finding, with its verbatim quote:

- **F1 [P0] The OAuth flow has two owners: `ferris-auth` and this crate** — `FerrisFramework/ferris-integrations/src/runtime/oauth.rs:295`
  Quote: `    url.query_pairs_mut().append_pair("state", &state);`
  Why: `ferris_auth::OAuthClient::authorize_url` already appends `state` to the
  URL (`FerrisCore/ferris-auth/src/oauth/client.rs:72`), and the pending
  state is owned by `OAuthManager` + `StateStore`: minted and persisted before
  the redirect, single-use on `take` (removed before validation), TTL-checked,
  provider-bound, optionally DB-backed across replicas
  (`FerrisCore/ferris-auth/src/oauth/manager.rs:119-214`). `ferris-api` uses exactly that
  pair for the real login (`FerrisCore/ferris-api/src/oauth/routes.rs:239`). This module
  instead hands the host a struct to persist itself ("a host can store it
  server-side … never trust a `state`/verifier supplied by the client",
  `oauth.rs:40-51`), re-appends the parameter under a stale comment
  ("`ferris-auth` hands the state back out of band, the browser must carry it",
  `oauth.rs:293-294`), and re-implements the timing-safe compare
  (`oauth.rs:82-91`) that is already public as
  `ferris_auth::crypto::constant_time_eq` (`FerrisCore/ferris-auth/src/crypto.rs:35`).
  A provider that echoes the *first* `state` and one that echoes the *last* now
  disagree; nothing in the crate forces the host to store the verifier
  single-use. Two implementations of one security-critical mechanism, and the
  weaker one is the published one.
  Blast radius today: none — no consumer (`grep` in §2). That is what makes the
  fix a deletion: keep `provider_config`/`connected_app_config` and the
  `load_*` readers, feed the resulting `OAuthProviderConfig`s into
  `OAuthManager` in `ferris-server`, and delete `AuthorizeState`, `start`,
  `complete`, `exchange_code`, `user_info` and the private `constant_time_eq`.
- **F2 [P1] In-app notifications have two producers in two crates** — `FerrisFramework/ferris-integrations/src/runtime/state.rs:188`
  Quote: ``    /// Mirrors `ferris-api`'s panel producer (same payload shape), so a Desk``
  Why: `ferris_api::panel::notifications::push_notification(pool, user, title,
  description, route)` (`FerrisCore/ferris-api/src/panel/notifications.rs:56-82`,
  re-exported at `FerrisCore/ferris-api/src/panel/mod.rs:28`) does the same six-field `create_owned_by`
  plus `notifications::publish`. The integrations copy builds the SSE payload by
  hand (`state.rs:216-223`) where the API serializes the stored row through
  `to_notif` (`FerrisCore/ferris-api/src/panel/notifications.rs:79`). The two must agree on field names,
  on the boolean shape of `is_read`, and on `created_at`/`creation` for the Desk
  panel to render identically — enforced only by that comment. The root cause is
  structural: `runtime` deliberately does not depend on `ferris-api`
  (`ferris-integrations/Cargo.toml:26-45`), so the one crate that owns the
  `Notification` DocType cannot be called. Every producer in this crate
  (automation, assignment, reminder, push) funnels through it.
  Fix: put one producer beside the fan-out seam in Core
  (`FerrisCore/ferris-core/src/notifications.rs` already exists and is the shared contract
  for exactly this reason: "two crates that cannot share a transport"), and have
  `ferris-api` and this crate call it.
- **F3 [P1] Two OAuth token clients inside one workspace, one of them in a crate that already wraps the other** — `FerrisFramework/ferris-integrations/src/runtime/google/api.rs:47`
  Quote: `            ("grant_type", "refresh_token"),`
  Why: `OAuthClient::refresh_token` is the RFC 6749 §6 implementation
  (`FerrisCore/ferris-auth/src/oauth/client.rs:142-168`), with its own error taxonomy
  (`AuthError::OAuthTokenRefresh`). `google/api.rs:23-78` re-posts the form with
  a raw `reqwest` request, maps everything to `AuthError::OAuthError`, and
  re-implements the "no `access_token` in the body" check. This crate's own
  `oauth.rs` wraps `OAuthClient` for the code exchange, so the same file tree
  contains both the adapter and a parallel client. Google's refresh token then
  has no place in the token-store story: it lives in a `Secret` field on a
  Single, read by `google/settings.rs:34`, with no rotation and no expiry.
- **F4 [P1] Retry/backoff is owned twice: `ferris-jobs` and `push.rs`** — `FerrisFramework/ferris-integrations/src/runtime/push.rs:72`
  Quote: `            .saturating_mul(1_u64 << shift)`
  Why: `ferris-jobs` owns the retry contract — `RetryPolicy`/`ExponentialBackoff`
  with per-job `max_retries`, `retries`, dead-lettering and a configurable base
  (`FerrisFramework/ferris-jobs/src/queue/core/mod.rs:19-45,339-420`). `PushRetryPolicy`
  (`push.rs:49-75`) adds a second one on the DocType row
  (`attempts`/`next_attempt_at` columns, `doctypes/push.rs:34-46`), and the sweep
  that uses it is itself a `ferris-jobs` handler (`jobs.rs:121-141`) that can
  also be retried by the queue. So one delivery can be retried by two
  mechanisms with different limits. Webhooks get a third answer: no retry at all
  (`webhook.rs:285-287` logs and continues). Three delivery guarantees for one
  class of work.

P2/P3 notes not repeated here:

- F5: the excluded names are `Path Log`, `API Request Log`, `View Log`,
  `Error Log`, `Audit Event` (`hooks.rs:82-97`) — four owned by
  `ferris-server`'s observability and one by `ferris-api`'s audit. A new log
  DocType in either crate silently starts costing four engine probes per write
  until someone edits this list.
- F6: `hooks.rs:495 mod tests;`, `push.rs:238 mod tests;`, `ldap.rs:483
  mod tests;` plus `ldap.rs:32-35 pub mod provider; pub mod transport;`.
- F7: `str_field` at `assignment.rs:22`, `auto_email_report.rs:24`,
  `automation.rs:44`, `auto_repeat.rs:42`, `google/config.rs:14`, `ldap.rs:37`,
  `milestone.rs:24`, `oauth.rs:33`, `push.rs:37`, `reminder.rs:17`,
  `webhook.rs:51`. `int_field` is `u64` in `ldap.rs:59` and `i64` in
  `push.rs:44`. `datetime_field` parses RFC 3339 only in
  `auto_email_report.rs:35-40` but also `"%Y-%m-%d %H:%M:%S"` in
  `reminder.rs:28-38`.
- F8: `webhook.rs:59` `doc.get(key).and_then(Value::as_bool).unwrap_or(default)`
  returns the *default* for `"0"`; `Value::as_bool` is `Bool`-only
  (`FerrisCore/ferris-core/src/value.rs:77-82`); `oauth.rs:95-106` `flag()` handles
  `"1"/"true"/"yes"`. The engine normalizes a Check on read
  (`FerrisCore/ferris-document/src/engine/support/shape.rs:407`), so this bites Values that
  did not come from a read (test fixtures, hook snapshots, plugin-written JSON) —
  i.e. exactly the case `store.rs:21` warns about.
- F9: `runtime/mod.rs:32-50` declares `assignment, auto_email_report,
  auto_repeat, automation, condition, google, hooks, http, jobs, ldap, milestone,
  names, oauth, push, reminder, state, store, template, webhook` — all `pub`.
- F10: `google/mod.rs:31-32` re-exports `settings`, `sync_calendars`,
  `sync_contacts`; no job name exists for them (`jobs.rs:38-45`), and
  `ferris doctor`/the scheduler entries in `background.rs:527-539` list only the
  other four.
- F11: crate comment says the directory client is "only paid for by an install
  that authenticates against LDAP" (`Cargo.toml:41-43`); the server feature is
  `integrations = ["dep:ferris-integrations", "ferris-integrations/ldap"]`
  (`ferris-server/Cargo.toml:52`), and `gating.rs:188` confirms integrations has
  no `[features]` switch.
- F12: `testing.rs:229-260` vs `FerrisCore/ferris-api/src/doctypes/system.rs:23`.
- F13: `oauth.rs:3-9` states it; `provider_config` (`oauth.rs:185`) and
  `connected_app_config` (`oauth.rs:194`) differ only in the name field;
  `router/build.rs:157-161` concatenates two lists.
- F14: `assignment.rs:87-102` vs `automation.rs:142-154`; `names.rs:45-48`
  admits `ToDo` is "declared by a later crate" (`grep '"ToDo"'` finds only
  `FerrisFramework/ferris-realtime/src/handler/tests.rs` fixtures).
- F16: `lib.rs:9` is `//!. This is all that compiles by default.`;
  `names.rs:46-47` reads `///; when it is registered, the\n/// runtime starts
  creating rows for it.` with no first clause.

## 5. Duplication and overlapping ownership

Concrete pairs (owner vs the second owner). In the last column, paths are
relative to `ferris-integrations/src/`:

| Concept | Canonical owner | Duplicate here |
|---|---|---|
| OAuth authorization-code flow + pending state | `FerrisCore/ferris-auth/src/oauth/{manager,state_store}.rs` (`OAuthManager::authorize/take_pending`, single-use + TTL + provider binding) | `runtime/oauth.rs:47-80,286-337` (`AuthorizeState`, caller-persisted) |
| Constant-time byte compare | `FerrisCore/ferris-auth/src/crypto.rs:35` | `runtime/oauth.rs:82-91` |
| Token refresh (RFC 6749 §6) | `FerrisCore/ferris-auth/src/oauth/client.rs:142` | `runtime/google/api.rs:23-78` |
| In-app `Notification` producer | `FerrisCore/ferris-api/src/panel/notifications.rs:56` | `runtime/state.rs:196-226` |
| `Notification` DocType meta | `FerrisCore/ferris-api/src/doctypes/system.rs:23` | `runtime/testing.rs:229` (tests) |
| Bounded retry with exponential backoff | `FerrisFramework/ferris-jobs/src/queue/core/mod.rs:42-45` (`RetryPolicy`) | `runtime/push.rs:49-75` |
| DocType name registry (for the reserved-name guard) | `FerrisCore/ferris-schema/src/registry/reserved.rs:23` (static list, Core) | `doctypes/*.rs` metas (17 names), parity enforced only by `doctypes/tests.rs:19-27` |
| Assign → notify + ToDo | `runtime/assignment.rs:87-102` | `runtime/automation.rs:142-154` |
| Field accessors | none (`runtime/assignment.rs:22` as first copy) | 11 × `str_field`, 9 × `bool_field` |
| Outbound retry-less dispatch | `runtime/webhook.rs:285-287` (log and drop) | `runtime/push.rs` (retries), `runtime/google/sync.rs:105` (log per row) |

Not duplicated, and worth keeping: the HMAC-SHA256 webhook signature
(`runtime/webhook.rs:130-138`) is the only signer in either repository (`grep`
for `Hmac|hmac` over `ferris-server`, `ferris-wasm`, `ferris-api`, `ferris-auth`
and `ferris-core` sources returns nothing); the `LdapConnector` trait
(`runtime/ldap.rs:363-378`) is the only LDAP transport; the `Mailer` port
(`runtime/state.rs:58-67`) is implemented once by the server
(`ferris-server/src/background/email/mod.rs:637`).

## 6. Proposed target structure

Split the bag into three crates along the dependency edges that already exist,
then shrink the published surface.

```
ferris-integrations/            # declarations only (default features)
  src/lib.rs                    DocTypes + workspace + IntegrationsModule
  src/doctypes/…                unchanged shape; merge the three OAuth DocTypes (F13)
  src/workspaces.rs             unchanged
  src/runtime.rs                (thin) re-export of the crates below when features on

ferris-integrations-events/     # was runtime/{hooks,webhook,automation,assignment,
                                # milestone,condition,template,store,state,names}
  src/lib.rs                    install(), IntegrationsContext, failure policy
  src/hooks/mod.rs              install + tag + guards
  src/hooks/install.rs          point→event mapping
  src/hooks/probe.rs            has_integration_config + negative cache
  src/hooks/guard.rs            task-local depth
  src/names.rs, src/fields.rs   (F7)

ferris-integrations-jobs/       # was runtime/{auto_repeat,reminder,auto_email_report,
                                # push,jobs}
  src/jobs.rs                   handlers; retry delegated to ferris-jobs (F4)
  src/push/mod.rs + delivery.rs (F6)
  src/schedule/{mod,repeat,reminder,report}.rs

ferris-integrations-connect/    # was runtime/{oauth,google,ldap}
  src/oauth.rs                  DocType → OAuthProviderConfig **only** (F1);
                                flow = ferris-auth's OAuthManager
  src/google/mod.rs+api.rs+sync.rs   or delete the vertical (F10)
  src/ldap/mod.rs               config + error + identity
  src/ldap/{escape,provider,transport}.rs   (F6)
```

Visibility changes, in order of value:

1. `runtime::*` → keep public only `IntegrationsContext`, `Mailer`,
   `EmailMessage`, `NullMailer`, `install`, `register_handlers`,
   `jobs::JOB_*`, `push::deliver_pending` (the ten items in §2). Everything else
   `pub(crate)` (F9).
2. Delete `AuthorizeState`/`start`/`complete`/`exchange_code`/`user_info`/
   `constant_time_eq`; `ferris-server` builds an `OAuthConfig` from
   `load_social_login_keys` + `load_connected_apps` and lets `OAuthManager` own
   the flow (F1).
3. Move the notification producer to the Core seam and delete
   `IntegrationsContext::notify`'s body (F2).
4. One `fields` module, one boolean reader, one `assign()` helper, one retry
   policy (§5, F7, F8, F14).
5. `hooks::install` takes the exclusion set from the host, or reads a meta flag
   (F5).

## 7. Risks and open questions

- **F1's fix is a Core-first change.** `OAuthManager::new` refuses
  `oidc = true` and requires at least one `redirect_uris`
  (`FerrisCore/ferris-auth/src/oauth/manager.rs:61-72`,
  `FerrisCore/ferris-auth/src/oauth/client.rs:43-50`); the DocTypes carry one `redirect_uri` each and no `oidc`
  field, so the mapping is mechanical — but whether `OAuth Client` should be the
  only SSO source is a product decision (F13).
- **F2 depends on where the producer belongs.** Putting it in `ferris-core`
  means Core gains a `Document`-shaped write; the alternative is having
  `runtime` depend on `ferris-api`, which would drag the API crate (and axum)
  into every scheduler/worker build. Not decidable inside this slice.
- **F4 needs a decision on delivery semantics**: at-least-once is documented for
  push (`push.rs:20-22`) and not for webhooks. Moving push to job retry changes
  the observable behaviour of `Push Notification.status`/`attempts`, which the
  Desk may already display.
- **F8's real impact is unverified.** Whether a Check ever arrives as `"1"` from
  a *read* was not traced end-to-end; `shape.rs:407` suggests it does not, so the
  finding rests on the crate's own warning (`store.rs:21`) plus the two
  divergent readers.
- **F10**: whether a Google connector belongs in the framework at all is open.
  AGENTS §2 keeps native surfaces minimal and pushes builders into apps; by that
  rule the connector is an app, and its DocTypes should be app-declared.
- **Not verified**: no build, clippy or test was run (audit phase). `Cargo.toml`
  feature combinations (`runtime` without `module`, `ldap` alone) were read, not
  compiled.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/workspaces.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/automation.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/common.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/google.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/ldap.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/metas.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/oauth.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/push.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/scheduling.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/doctypes/webhook.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/assignment.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/auto_email_report.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/auto_repeat.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/automation.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/condition.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/flows_tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/hooks.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/http.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/jobs.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/ldap.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/milestone.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/names.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/oauth.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/push.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/reminder.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/state.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/store.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/template.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/testing.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/webhook.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/google/api.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/google/config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/google/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/google/settings.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/google/sync.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/google/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/hooks/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/ldap/provider.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/ldap/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/ldap/transport.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-integrations/src/runtime/push/tests.rs
