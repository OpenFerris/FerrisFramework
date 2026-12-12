# ferris-email/all — architecture audit

## 1. Scope

`ferris-email` (21 Rust files, 7,623 LOC + 8 HTML/TXT template assets) is the
email vertical: outbound SMTP, a durable queue over the shared `email` job
queue, a template registry, an inbound IMAP client, the MIME/inbound pipeline,
the `Email` section DocTypes and the `/api/email/*` façade.

Wiring: the crate is a workspace member (`Cargo.toml:17`) but **not** a default
member (`AGENTS.md:212`). `ferris-server` depends on it with
`features = ["module"]` (`ferris-server/Cargo.toml:93`) behind its own `email`
feature (`ferris-server/Cargo.toml:48`). The composition root builds the hub,
the queue and the accounts (`ferris-server/src/background/email/mod.rs:124-190`),
installs the transport (`ferris-server/src/router/build.rs:443-444`) and pushes
the module into the router (`ferris-server/src/router/modules.rs:52`).
`ferris-cli` does not link it.

Two directions, one crate:

| Direction | Owner files | Runtime the host drives |
|---|---|---|
| outbound | `smtp.rs`, `queue.rs`, `handlers.rs`, `templates.rs` | `EmailJobHandler` on the `email` queue (`ferris-server/src/background/email/mod.rs:555`) |
| inbound | `imap/*`, `inbound/*` | one `ImapPoller` task per account (`ferris-server/src/background/email/mod.rs:187`) |
| declarations | `doctypes.rs`, `workspaces.rs` | `Module::register_doctypes/register_workspaces` |
| façade | `http.rs` (feature `module`) | nested in the authenticated API router |

Feature model: `default = []`; `module` turns on `http.rs` + `module.rs` and
pulls `ferris-api`/`ferris-auth`/`axum` (`ferris-email/Cargo.toml:14-19`).

**Answers to the questions this front exists to settle**

1. *Is it a self-contained world publishing a small API?* It **is** a world
   with one owner per direction, but the published surface is not small: every
   module is `pub` (`ferris-email/src/lib.rs:20-32`) and at least twelve
   exported items have no consumer outside the crate (§2, F10).
2. *Does it re-implement Core's mailer transport?* **No.** `ferris-core` owns
   only the interface: `ferris-core/src/ports/mailer.rs:37`
   (`pub trait MailerPort: Send + Sync {`) with `EmailMessage`; there is no
   SMTP implementation in Core (`grep -rn "lettre" --include='*.toml' FerrisCore`
   → empty). The SMTP client (`smtp.rs`, lettre) and the IMAP client
   (`imap/*`, hand-written on `tokio-rustls`) exist exactly once, here. The
   server bridges the port to this crate
   (`ferris-server/src/background/email/mod.rs:590`). Two seams exist for one
   concept (`MailerPort` in Core, `EmailTransport` here) but they are adapters
   over the same hub, not two transports (§5).
3. *A second template engine?* **No.** `grep -rn "TemplateEngine|render_str"`
   outside the crate returns only `ferris-server` uses of
   `ferris_email::TemplateEngine` (`ferris-server/src/background/email/log.rs:21`,
   `ferris-server/src/background/email/mod.rs:177,381-398`). The workspace has
   one email template engine, owned here.
4. *A second queue?* **No.** `queue.rs` enqueues on the shared
   `ferris_jobs::JobQueue` under the queue name `email`
   (`ferris-email/src/queue.rs:317`), and reads its stats from the same queue
   (`ferris-email/src/queue.rs:359`). What is duplicated is the *job name*,
   not the queue: `send_email`, `send_templated_email` and the composite
   handler's `email` (F7).
5. *Is `http.rs` (1,293 lines) a god module?* **Yes** (F1): transport trait +
   process-wide registry, OpenAPI document, four request DTOs, a rate limiter,
   an address/header validator, a composer, a second send pipeline, four
   handlers and the crate's largest test block.
6. *Layout:* `templates.rs` + `templates/` coexist (F13). `imap/` and
   `inbound/` follow the `Name/mod.rs` rule correctly; `imap/client/` nests one
   level further, also correctly.

## 2. Published API surface

`lib.rs` re-exports 30+ items and leaves all eleven modules public
(`ferris-email/src/lib.rs:20-50`). Consumers found by grep:

| Published item | Defined | Consumer (crate + file:line) |
|---|---|---|
| `EmailModule` | `src/module.rs:18` | `ferris-server/src/router/modules.rs:52` |
| `register_doctypes` / `register_workspaces` | `src/doctypes.rs:386`, `src/workspaces.rs:48` | via `Module` (`src/module.rs:26,30`); server calls `register_doctypes` directly at `ferris-server/src/background/email/log.rs:103,341,381` |
| `EmailTransport`, `install_transport`, `installed` | `src/http.rs:66,106,119` | `ferris-server/src/router/build.rs:443-444`, `ferris-server/src/router/base_methods/email.rs:29` |
| `EmailRateLimiter`, `SendRequest`, `enqueue_send`, `reference_guard`, `SendRefusal` | `src/http.rs:303,238,655,375,613` | `ferris-server/src/router/base_methods/email.rs:14-36` |
| `http::router`, `http::openapi_paths` | `src/http.rs:128,142` | `src/module.rs:34,39` |
| `EmailQueue`, `EmailJobHandler`, `QueuedEmailJob`, `EmailJob`, `MailLog` | `src/queue.rs:139,92,59`, `src/handlers.rs:192` | `ferris-server/src/background/email/mod.rs:17-25,555`; `log.rs:21,418` |
| `TemplateEngine`, `EmailTemplate`, `EmailRender` | `src/templates.rs:17,215,324` | `ferris-server/src/background/email/log.rs:380`, `mod.rs:177,377-401` |
| `EmailAccountManager`, `EmailAccount`, `EmailAccountConfig`, `SmtpConfig` | `src/queue.rs:387`, `src/account.rs:89,11`, `src/smtp.rs:13` | `ferris-server/src/background/email/mod.rs:17-25,146-157` |
| `ImapClient`, `ImapConfig`, `ImapPoller`, `InboundProcessor`, `EngineInboundStore` | `src/imap/mod.rs:49`, `src/imap/client/session.rs:188`, `src/inbound/poller.rs:81,197`, `src/inbound/store.rs:64` | `ferris-server/src/background/email/mod.rs:17-25,187` |
| `Email`, `Attachment` | `src/smtp.rs:388,459` | `ferris-server` hub methods (`mod.rs:262-536`) |

Exported with **no** consumer outside the crate (grep count 0 each):
`AccountManager` (`lib.rs:34`), `SendEmailHandler`/`SendTemplatedEmailHandler`
(`lib.rs:35`), `ImapSession`/`ImapError` (`lib.rs:38`), `InboundAttachment`/
`InboundError`/`ProcessedInbound`/`PollReport` (`lib.rs:39-42`),
`EmailQueueStats`/`AttachmentRef` (`lib.rs:45-48`), `SmtpClient` (`lib.rs:49`).

Routes (`src/http.rs:130-136`), all POST, all inside the host's
session/CSRF layers:

- `/api/email/send`
- `/api/email/inbox/{name}/reply`
- `/api/email/inbox/{name}/status`
- `/api/email/groups/{name}/send`

OpenAPI fragments are hand-built JSON at `src/http.rs:142-207`.

Errors: the shared `ferris_core::Error`/`EmailError` (`smtp.rs:3`), plus three
local enums — `SendRefusal` (`http.rs:613`), `ImapError` (`imap/mod.rs:195`),
`InboundError` (`inbound/mod.rs:119`). None leaks outside the crate.

DocTypes (`src/doctypes.rs:368-379`): `Email Account`, `Inbound Email`,
`Communication`, `Email Domain`, `Email Queue`, `Email Template`,
`Email Settings` (Single), `Email Group`. Workspace `email`
(`src/workspaces.rs:23-41`) links exactly those eight.

## 3. Internal structure map

```
src/
  lib.rs              50   re-export list + lint allow (result_large_err)
  account.rs         302   EmailAccount/EmailAccountConfig + dead AccountManager
  smtp.rs            596   SmtpConfig/Client (lettre), Email, Attachment, build_message
  queue.rs           576   EmailJob, AttachmentRef, MailLog port, EmailQueue,
                           EmailQueueStats, EmailAccountManager
  handlers.rs        319   SendEmailHandler, SendTemplatedEmailHandler, EmailJobHandler
  templates.rs       521   TemplateEngine ({{key}} single-pass), EmailTemplate,
                           EmailRender, builtin::{welcome,password_reset,
                           notification,invoice}
  templates/         8 assets  include_str! bodies (no .rs)
  imap/
    mod.rs           223   ImapConfig + validate, ImapError, module wiring
    protocol.rs      410   tokenizer, literal_marker, classify, parse_search/fetch
    client/mod.rs     11   declares session + transport
    client/session.rs 288  ImapSession/ImapClient: LOGIN/SELECT/SEARCH/FETCH/STORE
    client/transport.rs 342 socket, rustls, STARTTLS upgrade, literal reader
    tests.rs         347   scripted TCP server
  inbound/
    mod.rs           264   InboundEmail, InboundStore port, InboundProcessor, inbox_route
    mime.rs          391   mail-parser mapping + hand-written HTML sanitizer
    store.rs         389   EngineInboundStore (document engine + Notification)
    poller.rs        286   ImapPoller, PollerConfig, PollReport, backoff loop
    tests.rs         433   pipeline + poller contract tests
  http.rs           1293   trait + registry, OpenAPI, DTOs, limiter, validators,
                           compose, enqueue_send, 4 handlers, tests
  module.rs           42   Module impl
  doctypes.rs        458   8 DocType metas + registration
  workspaces.rs       82   Email workspace declaration
```

Concern count per file: `http.rs` holds seven unrelated ones (F1); `imap/` and
`inbound/` are already fragmented along the transport/pipeline seam their docs
describe (`imap/client/mod.rs:1-6`, `inbound/mod.rs:1-15`).

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P1 | fragmentation | `ferris-email/src/http.rs:1` | 1,293-line god module, 7 concerns | split into `http/{mod,transport,dto,limiter,compose,send,openapi}.rs` |
| F2 | P1 | duplication | `ferris-email/src/http.rs:741` | `send` re-implements `enqueue_send` while the doc claims one path | handler calls `enqueue_send`, maps `SendRefusal` to status |
| F3 | P1 | layering | `ferris-email/Cargo.toml:33` | depends on sibling vertical `ferris-jobs` instead of Core's `QueuePort` | `JobRequest` via `ferris_core::ports::queue`, server supplies the queue |
| F4 | P1 | duplication | `ferris-email/src/queue.rs:385` | `Email Account` DocType is a second, unwired account source | build the manager from the DocType rows and drop the config shape, or drop the DocType |
| F5 | P1 | coupling | `FerrisCore/ferris-document/src/activity.rs:139` | Core reads `tabCommunication` by raw SQL; the shape is owned here | publish a query API (or a view) instead of the physical table |
| F6 | P2 | dead-code | `ferris-email/src/account.rs:167` | `AccountManager` unused, and its `get_default` disagrees with the live manager | delete it; fix `get_default_account` to honour `config.default` |
| F7 | P2 | duplication | `ferris-email/src/handlers.rs:212` | three handlers / three names for one queue | one `EmailJobHandler` keyed on `send_email`/`send_templated_email` |
| F8 | P2 | duplication | `ferris-email/src/queue.rs:104` | `EmailJob`→`Email` rebuild with attachment decode appears three times | `into_email` reused by both handlers |
| F9 | P2 | dead-code | `ferris-email/src/queue.rs:285` | `file_id` always empty; the payload is always base64 | drop the field or resolve it |
| F10 | P2 | dead-code | `ferris-email/src/lib.rs:34` | 12 exported items have no external consumer | shrink `lib.rs` to the server's real seam |
| F11 | P2 | contract-drift | `ferris-email/src/queue.rs:168` | `send_now` bypasses the queue the crate documents as the only path | delete `send_now` |
| F12 | P2 | duplication | `ferris-email/src/inbound/mime.rs:145` | 183-line home-grown HTML sanitizer, self-declared incomplete | one sanitizer for the workspace, or render in a sandbox |
| F13 | P2 | fragmentation | `ferris-email/src/templates.rs:353` | `templates.rs` + `templates/` in one directory | move assets to `templates/` with `templates/mod.rs` |
| F14 | P2 | test-gap | `ferris-email/src/http.rs:1091` | no test of `send`/`send_group`/base-method parity | one parity test over `enqueue_send` and the route |
| F15 | P3 | duplication | `ferris-email/src/http.rs:234` | `INBOUND_EMAIL` literal instead of `doctypes::INBOUND_EMAIL` | import the constant |
| F16 | P3 | naming | `ferris-email/src/queue.rs:416` | `async fn` with no await; default picked by `HashMap` order | sync fn, explicit default |
| F17 | P3 | docs-drift | `ferris-email/src/http.rs:5` | header says the hub owns accounts/templates/log | state the crate/host split |
| F18 | P3 | error-handling | `ferris-email/src/inbound/mod.rs:119` | third local error enum beside core's taxonomy | fold into `EmailError` when Core is next touched |

- **F1 [P1] `http.rs` is a god module** — `ferris-email/src/http.rs:1`
  Quote: `//! The email API: send, reply to an inbound message, file it and mail a group.`
  Why: one file owns the `EmailTransport` trait and its `OnceLock`
  (`:66-121`), the OpenAPI document (`:142-216`), four DTOs (`:238-297`), the
  rate limiter (`:303-344`), address/header validation (`:440-540`), the
  composer (`:552-606`), a second send pipeline (`:741-860`), three more
  handlers (`:863-1089`) and the crate's second-largest test block
  (`:1091-1292`). Every change to any one of those concerns invalidates a
  1,293-line file; the module doc lists four HTTP verbs, not seven concerns.
  Fix: `http/mod.rs` (router only) plus `transport.rs`, `dto.rs`, `limiter.rs`,
  `compose.rs`, `openapi.rs`, `send.rs`.

- **F2 [P1] two request pipelines for one endpoint** — `ferris-email/src/http.rs:741`
  Quote: `pub(super) async fn send(`
  Why: the handler re-runs, step for step, what `enqueue_send` already does:
  limiter (`:763` vs `:661`), `recipients` (`:770` vs `:667`), `compose`
  (`:774` vs `:668`), `reply_to`/`in_reply_to`/`references` (`:787-806` vs
  `:679-689`), attachment cap and resolution (`:808-830` vs `:691-712`),
  reference trimming (`:835-847` vs `:717-729`) and `queue_email` (`:849` vs
  `:731`). The doc on `enqueue_send` states the opposite
  (`http.rs:646`: "This is the only place the request is validated"), and the
  base method `email.send` really does use it
  (`ferris-server/src/router/base_methods/email.rs:34`). Two copies means a fix
  to one (e.g. a new bound, a new attachment rule) silently misses the other,
  and HTTP and the base method can drift. Fix: `send` calls `enqueue_send` with
  a per-router limiter and maps `SendRefusal` to `400/403/429/503`.

- **F3 [P1] the vertical depends sideways on `ferris-jobs`** — `ferris-email/Cargo.toml:33`
  Quote: `ferris-jobs = { path = "../ferris-jobs" }`
  Why: target rule 2 says verticals do not reach for the queue themselves when
  the server can compose them, and `AGENTS.md` §2 says a module needing
  background work "consumes `ferris_core::ports` (queue, mailer)". Core publishes
  that seam for exactly this case (`ferris-core/src/ports/mod.rs:1-8`: a module
  "must be able to enqueue a job ... without depending on `ferris-jobs`"). Here
  the crate names `JobQueue`, `Job`, `JobPriority`, `JobContext` and `JobHandler`
  directly (`src/queue.rs:7`, `src/handlers.rs:8`), so the queue type, its
  stats shape and the worker trait are welded into the email vertical: a second
  queue implementation or a stats change forces a change here. Fix: `EmailQueue`
  takes `Arc<dyn QueuePort>`; the `JobHandler` impls move to `ferris-server`
  (which already owns the worker), or `JobRequest` grows the retry/timeout
  fields they set at `src/queue.rs:304-331`.

- **F4 [P1] the `Email Account` DocType is a second, unwired source of truth** — `ferris-email/src/queue.rs:385`
  Quote: `/// Accounts come from configuration and live only as long as the process; SMTP`
  Why: the crate declares a full mailbox DocType — `smtp_server`, `smtp_port`,
  `smtp_password`, `use_tls`, `imap_server`, `imap_port`, `imap_username`,
  `imap_password` (`src/doctypes.rs:46-105`) — and the workspace links it
  (`src/workspaces.rs:28`); the Desk therefore offers an editor for it. But the
  transport is built only from `[email.accounts]` in the TOML:
  `ferris-server/src/background/email/mod.rs:146-152` iterates
  `&email_cfg.accounts`, and `Email Settings.default_outgoing_account` is the
  only DocType read (`ferris-server/src/background/email/log.rs:340-359`),
  explicitly rejecting a DocType name that is not a config entry
  (`mod.rs:160-170`). So a row the operator creates is inert, and a field the
  config has (`use_starttls`) has no column while a column has no reader. Two
  shapes for one concept, one of them a lie. Fix: either make the manager load
  enabled `Email Account` rows at boot (and keep secrets as `Secret`), or delete
  the DocType and the workspace link and expose the config as read-only.

- **F5 [P1] the `Communication` table shape is a hidden cross-repo contract** — `FerrisCore/ferris-document/src/activity.rs:139`
  Quote: `.table_exists("tabCommunication")`
  Why: the crate declares `Communication` and its columns
  (`src/doctypes.rs:114-164`), and the inbound store writes it through the
  engine (`src/inbound/store.rs:111-144`); but Core's activity feed bypasses the
  metadata and selects `subject, sender, recipients, creation, owner ...
  WHERE reference_doctype = ? AND reference_name = ?`
  (`FerrisCore/ferris-document/src/activity.rs:141-155`), and its test creates
  the table by hand with the same column list (`activity.rs:348-355`). The
  column names are therefore a physical contract nobody declares: renaming a
  field in `doctypes.rs` compiles everywhere and silently empties the document
  timeline. Fix: expose a published query (or a `Communication` read method on
  the module) and have Core call it, or make the activity source a declared
  Core primitive.

- **F6 [P2] two account managers, one dead** — `ferris-email/src/account.rs:167`
  (`pub struct AccountManager {`). Nothing outside the crate names it (grep
  `AccountManager` minus `EmailAccountManager`: only `account.rs:167,171,234`
  and the `lib.rs:34` re-export). Worse, the dead one is *more* correct:
  `AccountManager::get_default` filters on `config.default && config.enabled`
  (`account.rs:189-194`), while the live
  `EmailAccountManager::get_default_account` returns `accounts.get("default")`
  or else `self.accounts.values().next()` (`queue.rs:416-427`) — arbitrary hash
  order, ignoring the `default` flag the DocType and config both carry. Fix:
  delete `AccountManager`, give `EmailAccountManager` the flag-based default.

- **F7 [P2] three handlers and three names for one queue** —
  `handlers.rs:212` (`"email"` as `job_name`), `handlers.rs:232`
  (`match ctx.job_name.as_str()`) and `queue.rs:205,250`
  (`"send_email"` / `"send_templated_email"`). `EmailJobHandler::handle`
  allocates a fresh `SendEmailHandler`/`SendTemplatedEmailHandler` per job
  (`handlers.rs:233-242`) instead of holding the logic. The server registers
  only the composite (`ferris-server/src/background/email/mod.rs:555`), so the
  two leaf handlers are dead API (F10) and the queue carries names that are not
  registered job names. Fix: one handler with two private functions.

- **F8 [P2] the queued→wire rebuild is written three times** —
  `queue.rs:104-135` (`into_email`, base64 decode, inline/content-id),
  `handlers.rs:51` (uses `into_email`) and `handlers.rs:161-180` (re-implements
  the same decode loop). `SendTemplatedEmailHandler` should call `into_email`
  and then override `html`/`text` (`handlers.rs:155-156`). Two decoders means
  two places to fix a malformed-base64 or inline-part bug.

- **F9 [P2] `AttachmentRef.file_id` is never populated** — `queue.rs:285`
  (`file_id: String::new(),`). The struct doc promises "Identifier in the file
  store, when the attachment was uploaded there" (`queue.rs:39-40`) and
  `into_email` documents that `file_id`-only attachments "cannot be resolved
  here (that needs the file store)" (`queue.rs:101-103`) — a branch that can
  never be taken because every producer leaves the field empty and always
  base64-encodes the bytes (`queue.rs:288`). The queue payload therefore always
  carries the full attachment inline. Fix: delete `file_id` or fill it and
  resolve at send time.

- **F10 [P2] published surface is not small** — `lib.rs:34`
  (`pub use account::{AccountManager, EmailAccount, EmailAccountConfig, ImapConfig};`).
  Grep count outside the crate is 0 for `AccountManager`, `SendEmailHandler`,
  `SendTemplatedEmailHandler`, `ImapSession`, `ImapError`, `InboundAttachment`,
  `InboundError`, `ProcessedInbound`, `PollReport`, `EmailQueueStats`,
  `AttachmentRef`, `SmtpClient`, `FetchedMessage`. All eleven modules are `pub`
  (`lib.rs:20-32`), so the internals (protocol parser, sanitizer, limiter
  internals) are reachable too. Fix: keep modules private, re-export only
  `EmailModule`, `EmailTransport`/`install_transport`, `Email`, `Attachment`,
  `TemplateEngine`/`EmailTemplate`, `EmailQueue`, `MailLog`, `EmailJobHandler`,
  and the account/IMAP/poller types the server actually constructs.

- **F11 [P2] `send_now` bypasses the queue** — `queue.rs:168`
  (`/// Send email immediately (bypass queue)`). The rest of the crate — and
  the `Email Queue` DocType doc (`doctypes.rs:189-195`) — treats the queue as the
  only delivery path, with the row settling to `Sent`/`Failed`. `send_now` is
  unused outside the crate (grep 0) and writes the row only through the optional
  `MailLog`. Fix: delete it; a caller that needs low latency enqueues and lets
  the worker pick it up.

- **F12 [P2] a 183-line home-grown HTML sanitizer that admits it is incomplete** —
  `mime.rs:145` (`fn sanitize_html(input: &str) -> String {`). Its own doc says
  "This is a **minimal allow-list**, not a full sanitizer" and lists what slips
  through: entity-encoded URLs, CSS `url()` tricks, browser-repaired markup
  (`mime.rs:133-144`). The Desk then renders the stored `html` field as markup
  (`doctypes.rs:329`). A security boundary maintained by hand in a vertical crate
  is exactly the duplicated responsibility the target forbids; the doc's
  advice ("the reader should still isolate it") is not enforced anywhere in this
  crate. Fix: keep the transport honest (store raw + text) and sanitise at the
  single render boundary, or adopt one vetted sanitizer as a workspace
  primitive.

- **F13 [P2] mixed module layout: `templates.rs` + `templates/`** —
  `templates.rs:353` (`.with_html(include_str!("templates/welcome.html").to_string())`).
  `src/templates/` exists (8 `.html`/`.txt` assets, no `.rs`) next to
  `src/templates.rs`. The README layout rule forbids `foo.rs` beside `foo/`
  "because it hides where a module lives"; here the directory is data, not a
  module, so the reader cannot tell whether `templates::foo` resolves to a
  submodule or an asset. Fix: `src/templates/mod.rs` + the assets in the same
  folder (no behaviour change), or move the assets to `src/assets/email/`.

- **F14 [P2] test gap on the façade** — `http.rs:1091` (`mod tests {`).
  The block covers address parsing, the limiter, `recipients`, the permission
  edge and the 404/403 split — but no test runs `send`, `reply`, `set_status`
  or `send_group`, and nothing asserts that the route and the `email.send` base
  method produce the same `Communication` link. Given F2, the untested copy is
  the one that will drift. Fix: a parity test over `enqueue_send` plus a
  handler-level test with a fake `EmailTransport`.

- **F15 [P3]** `http.rs:234` re-declares `const INBOUND_EMAIL: &str = "Inbound Email";`
  while `doctypes::INBOUND_EMAIL` exists and `inbound/store.rs:20` already
  imports it. One literal, two spellings of the same DocType name.
- **F16 [P3]** `queue.rs:406` and `:416` are `async fn` with no `await`;
  `:416` also picks an arbitrary default (F6). `use std::collections::HashMap;`
  sits at `queue.rs:391`, after the struct that uses it.
- **F17 [P3]** `http.rs:5-9` says "the hub owns the accounts, the templates and
  the delivery log"; the accounts (`queue.rs:387`) and the templates
  (`templates.rs:17`) are this crate's, the hub only holds them. The header
  should describe the split, since it is the first thing a reader trusts.
- **F18 [P3]** three local error enums (`http.rs:613`, `imap/mod.rs:195`,
  `inbound/mod.rs:119`) beside `ferris_core::EmailError`. Each is justified in
  its doc (`imap/mod.rs:188-193`: the crate is the only producer and the poller
  matches on variants), but the workspace now has four error vocabularies for
  one vertical; fold `InboundError::Store` and `SendRefusal::Core` into the core
  taxonomy when Core is next opened.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| SMTP transport | `src/smtp.rs:86-180` | — (Core has only `MailerPort`, `ferris-core/src/ports/mailer.rs:37`) | single owner, correct |
| IMAP transport | `src/imap/client/transport.rs:267-297` | — (no other IMAP impl in either repo; grep `lettre`/`AsyncSmtpTransport` outside this crate: only unrelated `tokio-rustls` uses in `ferris-wasm`/`ferris-server` websockets) | single owner, correct |
| Template rendering | `src/templates.rs:17-196` | — (`TemplateEngine`/`render_str` outside: only `ferris-server` uses of this engine) | single owner, correct |
| Queue | `src/queue.rs:139-370` on `ferris_jobs::JobQueue`, queue `"email"` | — | one queue; three job names (F7) |
| Account registry | `EmailAccountManager` (`src/queue.rs:387`) | `AccountManager` (`src/account.rs:167`) | duplicate, one dead (F6) |
| Account *source* | `[email.accounts]` config (`ferris-server/src/background/email/mod.rs:146-152`) | `Email Account` DocType (`src/doctypes.rs:46-105`) | two sources, DocType unwired (F4) |
| Send pipeline | `enqueue_send` (`src/http.rs:655`) | `send` (`src/http.rs:741`) | two copies (F2) |
| Queued→Email rebuild | `EmailJob::into_email` (`src/queue.rs:104`) | `handlers.rs:161-180` | two decoders (F8) |
| Communication log | DocType + engine write (`src/doctypes.rs:114`, `src/inbound/store.rs:111`) | raw SQL read in Core (`FerrisCore/ferris-document/src/activity.rs:139-155`) | undeclared physical contract (F5) |
| Outbound seam | `MailerPort` (`ferris-core/src/ports/mailer.rs:37`) | `EmailTransport` (`src/http.rs:66`) | two adapters over one hub; acceptable, but document which one a new module should use |
| HTML escaping | `escape_html` (`src/templates.rs:205-211`, interpolation) | `sanitize_html`/`filter_attributes` (`src/inbound/mime.rs:145-327`, inbound markup) | different jobs, both hand-rolled; keep one of each and name them for the boundary |
| `Inbound Email` name | `doctypes::INBOUND_EMAIL` (`src/doctypes.rs:21`) | literal at `src/http.rs:234` | duplicate constant (F15) |

## 6. Proposed target structure

```
ferris-email/
  src/
    lib.rs              # ~15 re-exports: EmailModule, EmailTransport +
                        # install_transport, Email, Attachment, EmailQueue,
                        # MailLog, EmailJobHandler, TemplateEngine,
                        # EmailTemplate, EmailAccount, ImapConfig, ImapPoller
    account.rs          # EmailAccount/Config + one manager (delete AccountManager)
    smtp.rs             # unchanged (single transport)
    queue.rs            # EmailQueue over Arc<dyn QueuePort>; MailLog; EmailJob
                        #   without file_id (or with it filled)
    handlers.rs         # one EmailJobHandler (server registers it)
    templates/
      mod.rs            # TemplateEngine + EmailTemplate + builtin
      assets/           # welcome/notification/invoice/password_reset
    imap/               # unchanged (mod.rs + protocol.rs + client/ + tests.rs)
    inbound/            # mod.rs + mime.rs + store.rs + poller.rs + tests.rs
    http/
      mod.rs            # router() + Module wiring only
      transport.rs      # EmailTransport trait + OnceLock + installed()
      dto.rs            # SendRequest/ReplyRequest/StatusRequest/GroupSendRequest
      limiter.rs        # EmailRateLimiter
      compose.rs        # bare_address/header_value/recipients/compose
      send.rs           # reference_guard + enqueue_send + the 4 handlers
      openapi.rs        # openapi_paths()
    module.rs           # Module impl
    doctypes.rs         # 8 metas (Email Account either wired or deleted)
    workspaces.rs       # workspace declaration
```

Moves and visibility changes:

1. Split `http.rs` (F1) and make the four handlers `fn(&ApiState, …)` thin
   wrappers over `enqueue_send` (F2).
2. `ferris-jobs` leaves the manifest (F3); `EmailQueue::new(Arc<dyn QueuePort>)`
   and the `JobHandler` impls move to `ferris-server`, which already builds the
   worker. If `get_stats` is still needed, add it to `QueuePort` in Core.
3. Decide the account source once (F4). Preferred: the DocType is the source
   (secrets stay `Secret`), the boot reads enabled rows, the TOML keeps only
   bootstrap values.
4. Replace `MailLog` + `EmailTransport` with one published trait if the split
   stops earning its keep; today `MailLog` (queue side) and `EmailTransport`
   (HTTP side) are two half-facades over the same hub, and the server implements
   both.
5. Delete the dead exports and close the modules (F10, F6, F7, F11).
6. `templates/mod.rs` (F13).
7. Keep `imap/` and `inbound/` as they are: the split is documented and the
   tests pin the delivery contract.

## 7. Risks and open questions

- **Contract drift in `AGENTS.md`.** The contract describes this crate as
  "Email vertical (declarations + host-wired mailer)" (`AGENTS.md:139`). That is
  wrong today: the crate owns SMTP, IMAP, the MIME parser, the HTML sanitizer
  and the inbound pipeline, and only the account/queue wiring lives in the host.
  The audit reports the contract as stale rather than the code as wrong
  (README §1.5).
- **Who owns the account?** F4 cannot be decided inside this front: making the
  DocType authoritative changes the boot path in `ferris-server` (secrets,
  migration of existing `[email.accounts]`), and deleting it changes the Email
  workspace the Desk documents.
- **Core's `MailerPort` vs this crate's `EmailTransport`.** A third seam would
  be worse; the question is whether the host should keep implementing both, or
  whether `EmailTransport` collapses into `MailerPort` + an optional rich
  message type. Blocked on Core (§7 of the Core audit).
- **The sanitizer (F12).** Moving it out means choosing where markup is
  sanitised (server on write, or Desk on render with a sandbox/CSP). Not
  decidable here, and the current doc already promises the reader will isolate
  it — that promise is not testable.
- **IMAP without IDLE.** Deliberate and documented (`imap/mod.rs:6-9`,
  `inbound/poller.rs:3-12`); the 60 s default (`poller.rs:52`) is the product's
  latency bound. Not a finding, but any future "instant mail" request pays for
  a connection state machine.
- **Not verified:** no build, test or clippy run (audit phase forbids it); the
  claims about `ferris-server` wiring are read from source, not exercised. The
  `Communication` claim (F5) rests on Core's `activity.rs` as read; whether a
  second Core path also writes that table was not exhaustively checked.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/account.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/doctypes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/handlers.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/http.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/queue.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/smtp.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/templates.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/workspaces.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/imap/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/imap/protocol.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/imap/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/imap/client/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/imap/client/session.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/imap/client/transport.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/inbound/mime.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/inbound/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/inbound/poller.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/inbound/store.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-email/src/inbound/tests.rs
