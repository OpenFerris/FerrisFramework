# Fragmentation map — where each responsibility actually lives

This is the index of duplicated and scattered ownership found by the 60 slices.
Each row names the concept, the places that implement it today, and the report
with the full evidence.

Read it as the "before" picture: the target structure in
[`02-target-architecture.md`](02-target-architecture.md) is derived by giving
every row exactly one owner.

## 1. Security and policy

| Concept | Implemented in | Drift | Report |
|---|---|---|---|
| Outbound egress allow-list + private ranges | `ferris-server/src/plugin_net/egress.rs` and `ferris-wasm/src/host_impl/http/policy.rs` | TEST-NET refused on HTTP, allowed on streams; two wildcard matchers | `framework/ferris-server/network-background-1.md` F1 |
| `allow_private` semantics | `streams/service.rs` (grant ∧ guest bit) vs `datagrams/policy.rs` (grant only) | comment claims parity, code does not | `framework/ferris-server/network-background-2.md` F3 |
| Capability grant enforcement | `ferris-wasm/src/host/grants.rs` (fail-closed) and `ferris-server/src/plugin_process.rs:690` (fail-open) | opposite defaults; `grants.toml` read at 4 sites with 3 absence policies | `framework/ferris-wasm/host.md` F4/F5 |
| CSRF | `ferris-auth/src/middleware/csrf.rs` (canonical), `ferris-server/src/router/plugin_app.rs:108`, `ferris-server/src/router/pages.rs:497` | the app copy is weaker (cookie-less branch) | `framework/ferris-server/router-2.md` F1, `router-1.md` F5 |
| `constant_time_eq` / `sha256_hex` | `ferris-auth/src/crypto.rs`, `ferris-server/src/router/plugin_routes/mount.rs:344`, `plugin_app.rs:171`, `ferris-files/store/schema.rs:105`, `ferris-server/src/tls.rs:71`, `ferris-wasm/src/trust.rs:735`, `ferris-db/src/exec.rs:765` | five+ copies of SHA-256, three of the comparator | `core/ferris-db/all.md` F5, `framework/ferris-server/router-2.md` F2 |
| Superuser rule | `ferris-core/permissions/permission.rs:271` (`System Manager ∥ Administrator`), `ferris-realtime/src/handler/authz.rs:75` (`System Manager` only), `ferris-api/router/role_permissions.rs:27` (both), `permission_admin.rs:29` (one) | **Administrator denied realtime rooms and the DocType matrix** | `framework/ferris-realtime/all.md` F1 |
| DocType read decision | `ferris-core/permissions/permission.rs:448`, `ferris-document/src/engine/shares.rs:388`, `ferris-api/src/authz/**`, `ferris-realtime/src/handler/authz.rs:70` | four entry points; one returns `Allow` before Core is consulted | `core/ferris-core/all-3.md` F1, `core/ferris-document/engine-write.md` F3 |
| Login gate (password + TOTP + step claim) | `ferris-auth/src/login/backend.rs:290` (complete, **no production caller**) and `ferris-api/src/session.rs:618` (live) | MFA digits/period come from different config sources | `core/ferris-auth/all-1.md` F1 |
| Restore path authorization | `ferris-document/src/engine/write/delete_trash.rs:404` (none) vs `delete.rs` (full) | restore writes without permission check | `core/ferris-document/engine-write.md` F1 |
| Bulk endpoints authorization | `import` (Import), `bulk_update` (Import — wrong), `bulk_delete` (**none**), `export` (Export) | one endpoint missing, one wrong right | `core/ferris-api/data-store-authz.md` F3/F7 |
| DNS wildcard bind admission | `datagrams/policy.rs:57` (enforced) vs `dns/service.rs:44` (skipped) | listening socket without the policy | `framework/ferris-server/network-background-2.md` F2 |

## 2. Runtime services the verticals need

| Concept | Implemented in | Drift | Report |
|---|---|---|---|
| "Which job backend" (Redis vs DB) | `ferris-server/src/background.rs:64` (settings) and `ferris-wasm/src/host_impl/real.rs:88` (env + `QueueConfig::default()`) | `[jobs]`/`[redis]` ignored by the host | `framework/ferris-jobs/all.md` F2, `host-impl.md` F2 |
| Scheduler engine | `ferris-server/src/background.rs:351` (role-gated) and `ferris-wasm/src/host_impl/scheduler.rs:36` (second engine, default config, same lease) | two leaders over one lease; rows on the loser never fire | `framework/ferris-scheduler/all.md` F1 |
| Notification producer | `ferris-api/src/panel/notifications.rs:56`, `ferris-integrations/src/runtime/state.rs:188`, `ferris-wasm/src/host_impl/context.rs:184` | metadata dropped in the copies | `framework/ferris-integrations/all.md` F2, `host-impl.md` F5 |
| Durable retry / backoff | `ferris-jobs/src/queue/core/mod.rs:383`, `ferris-wasm/src/store/outbox.rs:36`, `ferris-integrations/src/runtime/push.rs:72` | three engines, three policies | `framework/ferris-wasm/store-plugin-1.md` F4, `framework/ferris-integrations/all.md` F4 |
| Outbox durability | `ferris-wasm/src/store/outbox.rs:291` | row written after commit, outside the transaction | `framework/ferris-wasm/store-plugin-1.md` F1 |
| Job record knobs | `ferris-jobs/src/job.rs:234` (`JobHandler` queue/priority/retries/timeout) vs the `Job` row | handler values never used | `framework/ferris-jobs/all.md` F4 |
| Queue port contract | `ferris-jobs/src/ports.rs:62` always returns `Ok` | contradicts Core's `QueuePort` | `framework/ferris-jobs/all.md` F3 |
| OAuth authorization-code flow | `ferris-auth/src/oauth/{client,manager}.rs` and `ferris-integrations/src/runtime/oauth.rs:295` | second flow re-appends `state`, bypasses single-use TTL store | `framework/ferris-integrations/all.md` F1 |
| OAuth token refresh | `ferris-auth/src/oauth/client.rs` and `ferris-integrations/src/runtime/google/api.rs:47` | hand-rolled refresh grant | `framework/ferris-integrations/all.md` F3 |

## 3. Metadata and schema

| Concept | Implemented in | Drift | Report |
|---|---|---|---|
| Custom Field / Property Setter storage | `ferris-schema/src/customization/mod.rs:29` (`tab_custom_field`) and `ferris-schema/src/doctypes/customization.rs:28` (`tabCustomField`) | different columns; bridged in `ferris-api/store/customization_bridge.rs:53` | `core/ferris-schema/registry-customization-2.md` F1 |
| DocType metadata assembly | `ferris-schema/registry`, `ferris-schema/contract`, `ferris-document/doctypes/store.rs`, `ferris-api/app_metadata`, `ferris-server/router/build.rs` | four partial owners; cache invalidation is a hand-maintained contract across ~10 call sites | `core/ferris-api/metadata.md` F1, `core/ferris-schema/registry-customization-1.md` F1 |
| DDL generation | `ferris-schema/doctype_columns.rs`, `ferris-schema/migration/{schema,runner}.rs`, `ferris-schema/customization/mod.rs:359` | `is_indexable_column` sees system columns only in one path; customization tables hand-roll DDL | `core/ferris-schema/registry-customization-2.md` F2/F4 |
| DocType ownership registry | `ferris-schema` (`Origin::App`) and `ferris-wasm/src/store/doctypes.rs:217` | second registry, read by the store | `framework/ferris-wasm/store-plugin-1.md` F3 |
| `tabAppConfig` name + schema | `ferris-wasm/src/host_impl/config.rs:64`, `ferris-cli/src/commands/plugin_boot.rs:32`, `ferris-server/src/router/process_routes.rs:48`, `plugin_routes/mount.rs:32` | four constants, one DDL issued by the CLI | `framework/ferris-cli/apps-plugins.md` F1 |
| `tab_version` decoder | `ferris-document/src/versioning.rs:121` and `ferris-api/src/router/versions.rs:244` ("mirrors ferris_document's private decoder") | paging never published, so the API re-owns the storage contract | `core/ferris-document/root-listsql-validation-1.md` F1 |
| Permission-action vocabulary | `ferris-core/permissions/permission.rs:32` (9 actions) and `ferris-macro/src/permission.rs:27` (7) | `Select`/`SetUserPermissions` missing in the macro | `core/ferris-macro/all.md` F2 |
| Fieldtype vocabulary | `ferris-schema/src/fieldtype.rs:86` (47) and `ferris-macro/src/field/field_type.rs:121` (46) | `Widget` rejected by the macro | `core/ferris-macro/all.md` F1 |
| System columns | `ferris-schema/doctype_columns.rs`, `ferris-document/engine/support/shape.rs:26`, `ferris-schema/contract` | three declarations | `core/ferris-document/engine-support-tests-1.md` |
| Cadence grammar | `ferris-scheduler/src/schedule.rs:227` (real parser) and `ferris-api/.../validate.rs:731` (token count) | weaker validator runs first | `framework/ferris-scheduler/all.md` F4 |

## 4. Configuration and features

| Concept | Implemented in | Drift | Report |
|---|---|---|---|
| `ferris.toml` loader | `ferris-core/src/config/load.rs:32` (**zero Framework callers**) and `ferris-cli/src/config/load.rs:14` | two parsers, two env policies | `framework/ferris-cli/root-config.md` F1 |
| Config schema | `ferris-core/src/config/models/**` and `ferris-cli/src/config/{server,auth}.rs`, joined by a 57-field hand map in `serve.rs:208-265` | Core keys unreachable (`trusted_proxies` hardcoded empty) | `core/ferris-core/all-2.md`, `framework/ferris-cli/root-config.md` F2 |
| Feature mismatch rule | `ferris-cli/src/features.rs:164` and `ferris-server/src/server/gating.rs:86` | two wordings, mapping unpinned | `framework/ferris-cli/root-config.md` F3 |
| Compiled-vertical set | `ferris-server/src/host_features.rs` (canonical) and `ferris-server/src/router/modules.rs:25` (per-vertical `cfg` ladder) | registry restates the matrix | `framework/ferris-server/router-2.md` F4 |
| `plugin.toml` manifest | `ferris-core/src/site/manifest.rs:47` and `ferris-wasm/src/trust.rs:176` | two `ManifestFile` types | `core/ferris-core/all-2.md` |
| Locale set | `ferris-core/i18n/mod.rs:279`, `ferris-core/site/config.rs:47`, `ferris-cli/config/i18n.rs:23` | three declarations | `core/ferris-core/all-2.md` |
| Reserved route prefixes | `ferris-core/ui_extensions/specs.rs:11`, `ferris-server/router/process_routes.rs:32`, `plugin_routes/table.rs:25` | three lists, already divergent | `core/ferris-core/all-1.md` F4, `framework/ferris-server/router-1.md` F3 |

## 5. Composition and lifecycle

| Concept | Implemented in | Drift | Report |
|---|---|---|---|
| Server boot | `ferris-server/src/server/run.rs:62` (704-line method) and `router/build.rs:324` (second head) | `Module::boot` is a no-op for jobs/email/scheduler | `framework/ferris-server/root-1.md` F1/F2 |
| App boot | `ferris-cli/src/commands/plugin_boot.rs:716` and `ferris-cli/src/commands/dev/run.rs:109` | the server cannot start an app; `dev` lacks dependency ordering | `framework/ferris-cli/apps-plugins.md` F2, `site-dev-ops.md` F1 |
| App installation | `ferris-cli/src/commands/app/mod.rs:497` (two installers) | flat installer drops `locales/`, `docperm.toml`, `assets/` | `framework/ferris-cli/apps-plugins.md` F4 |
| Migration sequence | `ferris-cli/src/commands/site/mod.rs:566`, `migrate.rs:25`, `tenant.rs:356` | only one has `--force`/`--dry-run` | `framework/ferris-cli/site-dev-ops.md` F2 |
| Process supervisor policy | `ferris-server/src/plugin_process.rs:95` (`usize::MAX`) and `ferris-appd` cgroups | advertised quota is dead | `framework/ferris-server/root-1.md` F5 |
| Host RPC contract | `ferris-appd/src/{host_rpc,remote}.rs` + the trait | three hand-maintained owners; `process_spawn` sends `args`, host reads `argv` | `framework/ferris-appd/all.md` F1/F2 |
| Worker identity | `ferris-appd/src/host_rpc.rs:29,35` | self-declared `app` in frames; one process-global ambient user | `framework/ferris-appd/all.md` F3/F4 |
| Install-once globals | `ferris-server/src/server/run.rs:137` | four different policies: fatal, keep-first+warn, ignored, replace | `framework/ferris-server/root-1.md` F3 |
| TLS server config | `ferris-server/src/tls.rs:200` and `plugin_net/tls_routes.rs:181` | two builders; the app path has no revocation gate | `framework/ferris-server/network-background-1.md` F2 |

## 6. HTTP surface

| Concept | Implemented in | Drift | Report |
|---|---|---|---|
| Public origin (`public_base_url`) | `ferris-server/src/router/oauth.rs:63` and `pages.rs:436` | two owners, different fallbacks | `framework/ferris-server/router-1.md` F2 |
| Capability token authorization | `plugin_routes/mount.rs:284` and `process_routes.rs:304` | two SQL reads, two comparators, 403 vs 401 | `framework/ferris-server/router-1.md` F4 |
| Error → HTTP status | `ferris-core` taxonomy, `ferris-api/router/error.rs:73`, `ferris-report/http.rs:909`, `ferris-wasm/store/hooks.rs:47`, `virtual_provider.rs:496` | four maps, three answers for one guest error | `core/ferris-api/router-1.md`, `framework/ferris-wasm/store-plugin-1.md` F2 |
| Auth routes | `ferris-api` (4 of 21), `ferris-server/router/build.rs:486` (the rest) | the crate's own router cannot log in | `core/ferris-api/src-root-1a.md` F2 |
| Report/print authorization | `ferris-report/http.rs:406` (three gates), `ferris-print/http/render.rs:167` (re-implements Core, ignores Administrator) | two hand-rolled gates | `framework/ferris-report/all.md` F2, `framework/ferris-print/all.md` F1 |
| HTTP front ends | `ferris-server` and `ferris-cli/src/commands/multi_site.rs:311` | CLI parses `Host` and routes | `framework/ferris-cli/site-dev-ops.md` F4 |

## 7. Frontend-adjacent contracts (in scope because they live in Rust)

| Concept | Implemented in | Drift | Report |
|---|---|---|---|
| Theme palette | `ferris-schema/contract/theme.rs:44` and `ferris-desk-web/src/styles/tokens.css` (mirror) | built-in palette discarded by the SPA | `core/ferris-schema/contract.md` |
| Layout rules | `ferris-schema/contract/layout.rs:13` and `ferris-desk-web/src/grid.ts:20` | hand port | `core/ferris-schema/contract.md` |
| UI extension slots | `ferris-schema/contract/ui/feed.rs:31` publishes slots ADR 0007 removed | dead contract advertised | `core/ferris-schema/contract.md` |
| Markdown | `ferris-website/src/markdown/mod.rs:10` republishes `ferris-web-shared::markdown` | server vertical depends on the retired Desk crate | `framework/ferris-website/all.md` F1 |
| Web Page body | `ferris-website/src/doctypes.rs:86` | two page bodies, one legacy | `framework/ferris-website/all.md` F2 |

## 8. Documentation

| Concept | Implemented in | Drift | Report |
|---|---|---|---|
| Release version | `Cargo.toml` ×2, `ferris.wit` ×2, `project.json`, 30+ docs pages, both `AGENTS.md` | `0.4.0` in docs, `0.4.5` in code | `docs/site-and-agents.md` F1, `docs/current-*` F1 |
| Crate list | `project.json:3` (25), `Cargo.toml` members (26), `README.md:12` (16-name list), docs pages | three numbers | `docs/site-and-agents.md` F1 |
| Crate responsibility contract | `FerrisFramework/AGENTS.md` §2 and `FerrisDocs/.../arquitectura/crates.md` | already divergent | `docs/current-api-architecture.md` F2 |
| Definition of Done | `AGENTS.md` §4 and `FerrisDocs/.../contribuir/index.md:52` | two rows dropped, `ferris-appd` missing | `docs/current-guides-concepts-1.md` F3 |
| Desk API | 3 current pages + 1 current guide teaching Leptos | one teaches a retired stack | `docs/current-guides-concepts-2.md` F1 |
| Toolchain pin | `project.json:4` (1.100.0) vs `FerrisCore/rust-toolchain.toml:6` (1.98.1) | two pins | `docs/site-and-agents.md` |
