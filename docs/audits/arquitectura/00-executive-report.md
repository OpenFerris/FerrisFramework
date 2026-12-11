# Architecture audit — executive report

Date: 2026-12-11
Scope: FerrisFramework + FerrisCore + FerrisDocs (Desk world excluded, see
[`README.md`](README.md) §0).
Status: **audit and plan only. No production code was changed.**

## 1. Verdict

The codebase is **not** a set of crates that are their own worlds. It is a
layered monolith that was cut into crates: the cut follows the *history* of the
project (what used to live in the Leptos Desk, what used to be one server file),
not the *ownership* of each concept.

Concretely, four structural facts dominate every finding:

1. **One concept has several owners.** The same rule is implemented in two to
   five places, often in different crates, and the copies have already drifted:
   the egress allow-list, the job backend choice, the scheduler engine, the
   notification producer, custom-field storage, the config loader, the login
   gate, the `tab_version` decoder, `tabAppConfig`, the permission decision,
   CSRF, `constant_time_eq`, DDL generation, and the release version itself.
2. **The composition root is split three ways.** `ferris-server::server::run`
   is a 704-line method, `router/build.rs` is a second head, and app boot lives
   in the CLI (`plugin_boot.rs`), so the crate declared as the composition root
   cannot start an app.
3. **Verticals reach sideways and downward.** `ferris-email`, `ferris-report`
   and `ferris-scheduler` depend on `ferris-jobs`; `ferris-website` depends on
   the retired Desk's `ferris-web-shared`; the wasm host re-implements server
   policy instead of receiving it.
4. **The published surface is the implementation.** Crates expose 50+ `pub mod`
   and leak `sqlx`, `redis` and `wasmtime` types; internals are reachable, so
   nothing can move without touching three crates.

The target the owner asked for — *each crate is a world, talking through
published APIs, with the server initializing the verticals* — is achievable,
but it requires deleting duplicated owners, not just moving files. Moving
files first would make the duplication harder to see.

## 2. Numbers

| Metric | Value |
|---|---|
| Rust files in scope | **1,073** |
| Rust lines in scope | **286,311** |
| Fronts (audit slices) | **60** |
| Fronts with a complete, coverage-checked report | **60 / 60** |
| Files assigned to exactly one front | **1,073 / 1,073** (0 gaps, 0 overlaps) |
| Docs pages audited | **233** (124 current + 109 archived) |
| Findings (P0/P1/P2/P3) | **17 / 193 / 442 / 246** |
| Machine-checked `file:line` citations | **567** |
| Files over 600 lines | **~40** |
| `Name.rs` + `Name/` layout violations | **~25** |

Findings per crate are in [`04-coverage.md`](04-coverage.md).

## 3. The seventeen P0 findings

A P0 is an architectural break: a concept with two owners, a layering inversion,
or a composition root that cannot do its job. Security-relevant ones are marked
**(security)**.

| # | Area | Finding | Evidence |
|---|---|---|---|
| 1 | Customization | `Custom Field`/`Property Setter` have **two live storage tables** (`tab_custom_field` and `tabCustomField`) with different schemas, bridged in a third crate (`ferris-api/store/customization_bridge.rs`). | `core/ferris-schema/registry-customization-2.md` F1 |
| 2 | Customization | The same duplication seen from the API side: metadata assembly has four partial owners (schema, document, api, server). | `core/ferris-api/metadata.md` F1 |
| 3 | Deletion | One constant in `doctype_admin/delete.rs` enumerates the storage of ~20 tables owned by other subsystems and deletes them with raw SQL. A new referring table forces an edit there. | `core/ferris-api/src-root-1a.md` F1 |
| 4 | Database | `ferris-db` claims to be "the single authority" for SQL dialect, but **five crates** spell backend SQL themselves. | `core/ferris-db/all.md` F1 |
| 5 | Auth | The complete login gate (password + TOTP + step claim) exists in `ferris-auth::login::backend`, but the **live** gate is re-implemented in `ferris-api::session`. | `core/ferris-auth/all-1.md` F1 |
| 6 | Docs | 11 pages hardcode contract `0.4.0`; the workspace, WIT and `project.json` are `0.4.5`. | `docs/current-apps-cli-config-2.md` F1 |
| 7 | Docs | A current guide teaches the **retired Leptos Desk** (`view!`, `ButtonSpec`, `field_renderer`) as the way to build forms. | `docs/current-guides-concepts-2.md` F1 |
| 8 | Docs | The version has four copies and no cross-repo guard, while `AGENTS.md` claims one exists. | `docs/site-and-agents.md` F1 |
| 9 | Docs | Same version drift from the frontend/getting-started pages. | `docs/current-guides-concepts-1.md` F1 |
| 10 | Integrations | The OAuth authorization-code flow is implemented a second time (own pending-state object, own `state` re-append) beside `ferris-auth::oauth`. | `framework/ferris-integrations/all.md` F1 |
| 11 | WASM | `ferris-wasm/src/lib.rs` publishes 15 `pub mod` plus the generated bindings: there is no deliberate API. | `framework/ferris-wasm/root-descriptor-sandbox.md` F1 |
| 12 | Realtime | Superuser and DocType-read authorization re-implemented inside the crate; it hardcodes `System Manager` and **denies `Administrator`**. **(security)** | `framework/ferris-realtime/all.md` F1 |
| 13 | App runtime | `HostApi` has three hand-maintained owners (trait, `remote.rs`, `host_rpc.rs`); a missing method silently degrades to `unsupported`. | `framework/ferris-appd/all.md` F1 |
| 14 | CLI | `tabAppConfig`'s name and schema are owned by **four** crates (`ferris-wasm`, `ferris-cli`, `ferris-server` ×2). | `framework/ferris-cli/apps-plugins.md` F1 |
| 15 | CLI | Two loaders for one config file: Core's `config::load` (figment, **zero Framework callers**) and the CLI's own. | `framework/ferris-cli/root-config.md` F1 |
| 16 | Server | Boot is one 704-line method; no published initializer sequence exists for verticals that need a lifecycle. | `framework/ferris-server/root-1.md` F1 |
| 17 | Egress | The outbound allow-list and private-address rule are implemented in **two crates** and have drifted (TEST-NET refused on HTTP, allowed on streams). **(security)** | `framework/ferris-server/network-background-1.md` F1 |

### 3.1 P0s found after re-reading (severity disagreement)

Three findings were rated below P0 by the slice auditor but are P0 in this
report, because they are authorization or isolation breaks:

| Finding | Where | Why P0 |
|---|---|---|
| `POST /api/data/bulk-delete/{doctype}` has **no permission check at all** (no `AuthenticatedUser`, no `authorize_data_action`), while its three siblings have one. | `FerrisCore/ferris-api/src/data/mod.rs:820-829` | Any authenticated user can delete documents of any DocType. **(security)** |
| `POST /api/resource/{doctype}/restore/{token}` inserts a document with no authz, no validation and no hooks. | `FerrisCore/ferris-document/src/engine/write/delete_trash.rs:404` | Write path that bypasses the engine's own contract. **(security)** |
| `dns-serve` binds `0.0.0.0`/`::` without the wildcard admission that `udp-listen`/`raw-open` enforce. | `FerrisFramework/ferris-server/src/plugin_net/streams/dns/service.rs:44` | Inconsistent admission policy on a listening socket. **(security)** |

## 4. The five recurring patterns (full map in `01-fragmentation-map.md`)

1. **Duplicated owner** (≈60 findings). Two implementations of one rule, usually
   one in the "server" path and one in the "wasm/CLI" path, with a comment
   claiming parity and a silent divergence.
2. **Split composition root** (≈15). Boot sequence, router build, app boot,
   migration, install, and feature gating each have 2–4 heads.
3. **God file / god method** (≈40 files, ≈10 methods). Largest: `ferris-report/http.rs`
   (2,388), `ferris-api/workspace_store.rs` (1,806), `ferris-cli/plugin_boot.rs`
   (1,449), `ferris-wasm/plugin/pool.rs` (1,198), `ferris-server/router/build.rs` (1,125).
4. **Leaky published surface** (≈30). `pub mod` internals, third-party types in
   public signatures (`sqlx`, `redis`, `wasmtime`), twin DTOs hand-copied across
   a crate boundary, dead re-exports.
5. **Dead code that still looks authoritative** (≈35). Core's config loader,
   `VersionManager`, `ShareAuthorizer`, the tenant resolvers, `JobHandler`'s four
   knobs, `PrintEngine`'s second format registry, `AccountManager`, inert quotas
   (`usize::MAX`), the JSON-blob index subsystem.

## 5. What is already correct and must not be disturbed

- `ferris-core` depends on no other `ferris-*` crate. It is the only clean world.
- `ferris-document` is the single owner of document reads/writes; no other crate
  writes `tab*` document tables (the two P0 exceptions above are inside it).
- The columnar storage rule holds: no JSON `data` column survives in production
  code.
- `ferris-print` and `ferris-script` are genuinely self-contained; `ferris-script`
  has no P0 and no layout violation.
- `host_features` is still the single `cfg!` matrix; only its name vocabulary is
  restated elsewhere.
- The module layout rule is respected in most crates; the violations are
  concentrated in `ferris-api`, `ferris-schema`, `ferris-auth`, `ferris-db`,
  `ferris-wasm`, `ferris-server`, `ferris-cli` and `ferris-email`.

## 6. How this audit was produced (and its limits)

- 60 slices, each with an authoritative file list generated from a per-file
  manifest; each report ends with a `## Coverage` checklist.
- The orchestrator verified: every file appears in exactly one checklist
  (1,073/1,073, no gaps, no overlaps), and every cited `file:line` exists and is
  in range.
- P0/P1 findings carry a verbatim quote; 567 quotes were machine-checked against
  the cited line. 26 did not match the exact line: each was re-checked by hand
  and the quoted text exists in the tree (they are citation-precision errors,
  not fabrications). The reports were corrected where the claim itself was
  wrong.
- **A first pass used a weaker model that fabricated claims** (an invalid
  `shutdown.rs`, a non-existent `data/query.rs`, duplicate tests that do not
  exist, and a "deliberate sentinel" version of `security.rs` that is not on
  disk). All slices produced in that pass were **re-audited from scratch** with
  a different model; the rejected claims are listed in each report's §7.
- Not verified: no build, test, clippy, npm or runtime execution was performed
  (audit-only phase). Every claim is a reading of the source. Runtime claims
  (deadlocks, races) are marked "static only" in the reports.
- Not in scope: the Desk world (`ferris-desk-web`, `-core`, `-ports`, `-wasm`,
  `ferris-web-ui`, `ferris-web-shared`), `vendor/`, `benchmarks/`, generated
  assets. Findings that *touch* those crates from in-scope code are reported.

## 7. Next step

[`02-target-architecture.md`](02-target-architecture.md) defines the target and
the concept→owner table. [`03-refactor-plan.md`](03-refactor-plan.md) turns it
into six waves with contracts, order and gates. Nothing in wave 1 depends on a
decision that is still open.
