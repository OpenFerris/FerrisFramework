# Target architecture

The target is the one the owner stated: **a crate is a world**. It owns its data,
its rules and its runtime; it publishes a small API; every other crate talks to
it through that API; the server composes the worlds and initializes them.

This document defines the target in five parts: the rules, the dependency
direction, the concept→owner table, the published surface of each world, and the
initialization seam that replaces today's split composition root.

## 1. The five rules

**R1 — One concept, one owner.** A concept (a rule, a table, a wire format, a
lifecycle) has exactly one crate that defines it. Every other crate either calls
it or receives it as a trait object. "Copy with a comment saying it matches" is
forbidden; if two crates need the rule, the rule moves down to the crate both
may depend on.

**R2 — A crate publishes a surface, not its implementation.** `lib.rs` declares
`mod` by default. `pub mod` is allowed only for a module that *is* part of the
contract. Third-party types (`sqlx`, `redis`, `wasmtime`, `axum`) never appear
in a public signature. Types that cross a crate boundary are owned by the
publishing crate, not re-exported from a dependency.

**R3 — Dependencies point down.** The graph is a DAG with one direction:
`core → {db, schema, document, auth} → api → server → cli`. Verticals depend on
`core` and `api` only; **a vertical never depends on another vertical**. When
two verticals need to talk, the message goes through a port in `core`.

**R4 — The server composes; it does not implement.** `ferris-server` builds the
runtime, hands each world its handles, and mounts what the worlds publish. Boot
is a list of `Module::boot` calls over a `ModuleContext`, not a 700-line method
that knows every vertical.

**R5 — Layout follows structure.** A module with children is
`Name/mod.rs` + fragments; a leaf is `Name.rs`; `Name.rs` + `Name/` never
coexist. `mod.rs` declares children and the public surface; logic lives in the
fragments. A file that exceeds ~600 lines and holds more than one reason to
change is split along those reasons.

## 2. Dependency direction

```
                    ferris-cli
                        │
                  ferris-server ──────────┐
                   │   │   │   │          │
   ┌───────────────┘   │   │   └──────────┴───────────────┐
   │                   │   │                              │
ferris-wasm      ferris-appd │                        verticals:
   │                   │   │                    jobs, scheduler, realtime,
   │                   │   │                    email, files, print, report,
   └──────────┬────────┘   │                    script, integrations, website
              │            │                              │
        ferris-api ────────┴──────────────────────────────┘
              │
   ┌──────────┼──────────┬───────────┐
ferris-auth ferris-document ferris-schema ferris-db
   └──────────┴──────────┴───────────┘
                    │
              ferris-core  (no ferris-* dependency)
```

Forbidden edges today, to be removed in wave 3:

| Edge | Today | Target |
|---|---|---|
| `ferris-email → ferris-jobs` | `Cargo.toml:33` | `ferris-core::ports::queue` |
| `ferris-report → ferris-jobs` | `Cargo.toml:41` | `ferris-core::ports::queue` |
| `ferris-scheduler → ferris-jobs` | job enqueue | `ferris-core::ports::queue` |
| `ferris-website → ferris-web-shared` | `markdown/mod.rs:10` | Markdown moves into `ferris-website` |
| `ferris-integrations → ferris-api` | `runtime/state.rs:188` | `ferris-core::ports::notify` |
| `ferris-wasm → ferris-server` | duplicated policy | injected traits (no edge) |
| `ferris-cli → ferris-wasm` (source path) | `framework.rs:71` | WIT bytes published by `ferris-wasm` |

## 3. Concept → owner

This is the inverse of [`01-fragmentation-map.md`](01-fragmentation-map.md): one
row per concept, exactly one owner.

### ferris-core (the base world)

| Concept | Owner module | Publishes |
|---|---|---|
| Identity, roles, permission decision | `permissions/` | `check_permission`, `ReadScope`, `principals_for`, `is_superuser` |
| Ports (queue, mailer, notify, clock, scheduler, egress, job runtime) | `ports/` | the traits every vertical consumes |
| Config schema **and loader** | `config/` | `ServerSettings::load`, one loader |
| Site / tenant / app layout | `site/`, `tenant/` | `SiteManager`, one host→config resolver |
| i18n catalogues | `i18n/` | `Catalog`, `locale set` |
| Hooks registry | `hooks/` | `install`, `Point` |
| Secrets, filesystem policy | `secret/`, `site/fsx.rs` | `Secret`, `private_write` |
| UI extension vocabulary | `ui_extensions/` | specs **without** removed slots |

### ferris-db (SQL)

| Concept | Publishes |
|---|---|
| `Db`/`Tx` executor, dialect, errors, migrations | `Db`, `Tx`, `Dialect`, `DbError` |
| All SQL spelling | `sql/` — **no other crate matches on `Dialect`** |

### ferris-schema (metadata)

| Concept | Publishes |
|---|---|
| DocType/Field contract | `contract/` |
| Registry + stored metadata | `registry/` |
| Custom Field / Property Setter — **one table** | `customization/` |
| DDL for document tables | `doctype_columns::create_doc_type_statements` |
| Migrations | `migration/` (consumes `doctype_columns`) |

### ferris-document (documents)

| Concept | Publishes |
|---|---|
| Read/write/list/aggregate | `DocumentEngine` |
| Version chain **and paged read** | `versioning::VersionManager::get_versions_page` |
| Shares | `sharing::ShareAuthorizer` (with an implementation) |
| Search index | `engine/search` |
| Validation of values | `validation/` |

### ferris-auth (identity runtime)

| Concept | Publishes |
|---|---|
| Login gate (password + TOTP + lockout + step claim) | `login::Authenticate` |
| Sessions | `SessionStore` |
| OAuth client + state store | `oauth::OAuthClient`, `StateStore` |
| Password policy, API keys, invitations, recovery | `password`, `api_key`, `invitation`, `recovery` |
| HTTP middleware (session, CSRF) | `middleware::require_csrf` — the **only** CSRF gate |

### ferris-api (the HTTP contract)

| Concept | Publishes |
|---|---|
| `Module` trait, `ApiState`, route table | `module`, `service`, `router` |
| Data endpoints | `data/` (all four batch endpoints authorized) |
| DocType metadata endpoints | `app_metadata/` (delegates assembly to `ferris-schema`) |
| Desk shell endpoints | `desk/`, `panel/` |
| OpenAPI | `openapi` — generated from the mounted routes |

### The verticals (each a world)

| Crate | Owns | Publishes |
|---|---|---|
| `ferris-jobs` | job record, queue, retries, worker loop | `JobQueue`, `JobHandler`, `JobsModule` |
| `ferris-scheduler` | cron grammar, lease, tick, retention | `Scheduler`, `Schedule`, `SchedulerModule` |
| `ferris-realtime` | rooms, subscriptions, presence | `RealtimeModule`, `Broadcaster` |
| `ferris-email` | SMTP/IMAP transport, templates, accounts | `EmailModule`, `Mailer` impl |
| `ferris-files` | object storage, `file_refs` | `FilesModule`, `FileStore` |
| `ferris-print` | Typst renderer, formats | `PrintModule`, `PrintEngine` |
| `ferris-report` | report runner, export | `ReportModule`, `ReportEngine` |
| `ferris-script` | Rhai sandbox | `ScriptEngine` |
| `ferris-integrations` | provider adapters | `IntegrationsModule` |
| `ferris-website` | pages, Markdown, routes | `WebsiteModule` |

### ferris-wasm (the component host)

Owns the WIT contract, the scanner, the runtime and the capability model. It is
a **client** of the seams, never a second implementation:

```rust
// ferris-wasm/src/runtime.rs — target
pub struct HostServices {
    pub db: Arc<dyn DocumentStore>,      // ferris-core port
    pub jobs: Arc<dyn JobRuntime>,       // ferris-core port
    pub scheduler: Arc<dyn SchedulerRuntime>,
    pub notifier: Arc<dyn Notifier>,
    pub egress: Arc<dyn EgressPolicy>,
    pub clock: Arc<dyn Clock>,
}
```

`host_impl` implements the WIT imports by calling these. The server builds one
`HostServices`; `ferris dev` builds the same one. There is no
`host_impl/http/policy.rs` and no `host_impl/scheduler.rs` building its own
engine.

### ferris-appd (process runtime)

Owns the supervisor, the RPC frames and the worker protocol. Publishes
`Supervisor`, `WorkerSpec`, `HostApi` (one trait, one wire mapping generated from
it), and a typed `AppIdentity` bound at spawn time.

### ferris-server (composition root)

Owns boot, the runtime construction, role/feature gating, and the mounting of
what the worlds publish. Publishes:

```rust
pub struct Runtime { /* one handle per world */ }

impl Runtime {
    pub fn build(settings: &ServerSettings) -> Result<Self, BootError>;
    pub fn boot<M: Module>(&mut self, module: M) -> Result<(), BootError>;
    pub fn serve(self) -> Result<(), BootError>;
}
```

### ferris-cli (the operator)

Owns argument parsing, the zone model and the project scaffolds. It consumes
`Runtime`, `SiteManager`, the config loader and the WIT bytes. It does not boot
apps, migrate, or route HTTP on its own.

## 4. The initialization seam (the part that is missing today)

Today a vertical cannot be initialized by the server because the pieces it needs
are private to the server or rebuilt by the caller. The target publishes one
trait per runtime service in `ferris-core::ports`:

```rust
// ferris-core/src/ports/runtime.rs

pub trait JobRuntime: Send + Sync {
    /// A vertical registers its handler once; the runtime owns the worker loop.
    fn register(&self, handler: Arc<dyn JobHandler>) -> Result<(), PortError>;
    fn enqueue(&self, request: JobRequest) -> Result<JobId, PortError>;
    fn metrics(&self) -> JobMetrics;
}

pub trait SchedulerRuntime: Send + Sync {
    fn register(&self, schedule: Schedule) -> Result<ScheduleId, PortError>;
    fn list(&self) -> Vec<Schedule>;
}

pub trait Notifier: Send + Sync {
    fn notify(&self, notification: Notification) -> Result<(), PortError>;
}

pub trait EgressPolicy: Send + Sync {
    fn allows_host(&self, host: &str) -> bool;
    fn allows_address(&self, addr: IpAddr) -> bool;
}

pub trait Clock: Send + Sync {
    fn now(&self) -> DateTime<Utc>;
}
```

`ModuleContext` carries them:

```rust
pub struct ModuleContext<'a> {
    pub db: &'a Db,
    pub jobs: &'a dyn JobRuntime,
    pub scheduler: &'a dyn SchedulerRuntime,
    pub notifier: &'a dyn Notifier,
    pub egress: &'a dyn EgressPolicy,
    pub clock: &'a dyn Clock,
    pub settings: &'a ServerSettings,
}
```

Then:

- `ferris-jobs` initializes its workers in `JobsModule::boot(ctx)` by calling
  `ctx.jobs.register(...)`; it never reads `REDIS_URL` or builds a `redis::Client`
  from settings.
- `ferris-email` enqueues through `ctx.jobs`, never `ferris-jobs`.
- `ferris-wasm` receives the same five trait objects; its `host_impl` becomes a
  thin adapter and its duplicated policy files disappear.
- `ferris-appd` workers receive an `AppIdentity` and the same `HostServices`.
- `ferris-cli` calls `Runtime::build` + `Runtime::boot` for every configured
  module; there is no second boot path.

This is exactly the owner's requirement: *the server publishes the API so that
`ferris-jobs` initializes its workers*, and every other vertical does the same
against the same context.

## 5. What gets deleted (not migrated)

Greenfield policy (AGENTS §5): the old path is removed in the same change.

| Deleted | Replaced by |
|---|---|
| `ferris-core/src/config/load.rs` (dead loader) | one loader, used by CLI and server |
| `ferris-api/src/router/versions.rs` decoder | `ferris_document::versioning::get_versions_page` |
| `ferris-api/src/store/customization_bridge.rs` + the second table | `ferris-schema::customization` (one table) |
| `ferris-wasm/src/host_impl/http/policy.rs` | `ferris_core::ports::EgressPolicy` |
| `ferris-wasm/src/host_impl/scheduler.rs` | `SchedulerRuntime` |
| `ferris-wasm/src/store/outbox.rs` retry engine | `JobRuntime` (or a single retry primitive in Core) |
| `ferris-integrations/src/runtime/oauth.rs` second flow | `ferris_auth::oauth` |
| `ferris-integrations/src/runtime/push.rs` backoff | `ferris-jobs` `RetryPolicy` |
| `ferris-email/src/account.rs` dead manager + `Email Account` DocType | `[email.accounts]` (one source) |
| `ferris-print/src/engine/print_engine.rs` second registry | DocType rows |
| `ferris-api/src/authz` copies of `check_permission` | `ferris_core::permissions` |
| `ferris-realtime/src/handler/authz.rs` superuser rule | `ferris_core::permissions::is_superuser` |
| `ferris-website/src/website/page.rs` in-memory route table | DB resolver |
| `ferris-server/src/router/plugin_app.rs` CSRF | `ferris_auth::middleware::require_csrf` |
| `ferris-server/src/plugin_net/tls_routes.rs` second builder | one TLS builder with revocation |
| `ferris-core/src/tenant.rs` (zero callers) | `SiteManager` |
| `ShareAuthorizer` without impls | one implementation inside `ferris-document` |
| `JobHandler` inert knobs | the `Job` row |
| Inert quotas (`usize::MAX`) | real caps or delete the knob |
| `PrintEngine` dead methods, `AccountManager`, dead re-exports | — |
| `UiExtension.slot` (ADR 0007) | the `form.view` declaration |

## 6. Public surface targets

Per crate, the target is "a reader can learn the contract in one screen":

- `lib.rs` declares `mod` and re-exports **at most ~15 items**.
- A `prelude` is optional; a `pub mod` is a deliberate contract, documented.
- `#[doc(hidden)]` is not a substitute for `pub(crate)`.
- Errors: each crate publishes one error type that converts into
  `ferris_core::Error`; no crate maps errors to HTTP except `ferris-api`.
- DTOs: a type that crosses a boundary is owned by the publisher. Twins are
  generated or deleted, never hand-copied.

## 7. Enforcement (so this does not rot again)

Three checks, all cheap, added to CI:

1. **Layout check** (script): fails on `X.rs` + `X/` in any crate; lists files
   over 600 lines as a warning with a budget that can only go down.
2. **Surface check** (script + `#![deny(missing_docs)]` on the published
   modules): fails on a `pub mod` not listed in `lib.rs`'s documented surface,
   and on any `sqlx`/`redis`/`wasmtime` type in a public signature.
3. **Dependency check** (`cargo metadata`): fails on a vertical→vertical edge or
   on any edge that points up the graph in §2.

The version/crate-list facts in the docs get the same treatment: one generator,
one guard (the guard `AGENTS.md` already claims exists).
