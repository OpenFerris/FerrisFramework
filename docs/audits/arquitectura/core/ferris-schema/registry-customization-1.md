# ferris-schema/registry + customization — architecture audit

## 1. Scope

This front covers the DocType registry proper (`registry/types.rs`,
`registry/store.rs`, `registry/standard.rs`, `registry/tests.rs`) plus the
satellites that give it a lifecycle: the fluent builders
(`builders/{mod,doctype_meta,grants,index_meta}.rs`), runtime customization
(`customization/mod.rs`, `customization/tests/view_config.rs`), the schema
crate's own DocType catalogue (`doctypes/{mod,geo,modules,permissions,scripting,views}.rs`),
the DDL/migration entry point (`migration/{mod,runner,tests}.rs`), the column
generator's tests (`doctype_columns/tests.rs`), the report-filter tests
(`report_filters/tests.rs`) and the integration registration test
(`tests/doctypes_registration.rs`): **22 files, 5,106 lines**.

The sibling front `core-schema-reg-2` owns the registry's policy fragments
(`registry/{mod,validate,reserved,link_filters,stored}.rs`), `customization/{properties,view_config}.rs`
and `migration/schema.rs`. I read them because the front's question
("who owns the registry, the stored rows, validation, link filters, reserved
names?") cannot be answered without them; findings whose evidence lives there
are marked *cross-front* and are not repeated as if they were this front's.

Wiring: every crate in both workspaces depends on `ferris-schema` (Core) for
metadata. `ferris-document` consumes the column/DDL definitions, `ferris-api`
consumes the registry, validation and the stored-metadata projection,
`ferris-wasm`/`ferris-server` register plugin DocTypes, and `ferris-macro`
generates the registration call for `#[derive(DocType)]`. The registry is a
single process-global static with a public instance type used by tests and the
API's runtime DocType builder.

## 2. Published API surface

### Types

| Type | Defined | Consumed by (grep) |
|---|---|---|
| `DoctypeMeta`, `FieldMeta`, `IndexMeta` | `registry/types.rs:20,191,272` | every crate; e.g. `FerrisCore/ferris-document/src/validation/rules.rs:15`, `FerrisCore/ferris-document/src/doctypes/store.rs:25`, `FerrisCore/ferris-api/src/doctype_admin.rs:27` |
| `PermissionRule` (re-export of `ferris_core`) | `registry/types.rs:268` | `DoctypeMeta.permissions`; `ferris-auth` |
| `SchemaRegistry` | `registry/store.rs:9` | tests (`registry/tests.rs:19`), `contract/meta/tests.rs:83`; no production caller outside the crate (the API uses the free functions) |
| `CustomField`, `PropertySetter`, `CustomizationStore` | `customization/mod.rs:262,285,296` | `FerrisCore/ferris-api/src/customization/mod.rs:45`, `FerrisCore/ferris-api/src/store/customization_bridge.rs:29`, `FerrisFramework/ferris-cli/src/commands/plugin_world.rs:36` |
| `MigrationRunner`, `PendingMigration` | `migration/runner.rs:13,157` | `ferris-cli` (migrate), `ferris-server` boot |
| `DeclaredIndex` | `migration/mod.rs:28` (from `schema.rs`) | `registry/types.rs:294`, `migration/runner.rs:188` |

The crate root re-exports the registry twice: as `ferris_schema::X` and as
`ferris_schema::registry::X`. Both are public, and the macro emits the module
path (`FerrisCore/ferris-macro/src/doctype.rs:461`), so the module path is frozen by
generated code.

### Functions (the actual "registry API")

| Function | Owner | Callers |
|---|---|---|
| `register_doctype` | `registry/store.rs:204` | 379 matching lines in 15 crate directories; `ferris-macro` generates one per `#[doctype]`; `FerrisCore/ferris-document/src/doctypes/store.rs:315` loads stored rows back in |
| `try_register_app_doctype` | `registry/validate.rs:245` | `FerrisCore/ferris-api/src/app_metadata/apply.rs:170`, `FerrisFramework/ferris-wasm/src/store/doctypes.rs:209` |
| `validate_app_doctype` | `registry/validate.rs:235` | `FerrisCore/ferris-api/src/app_metadata/validate.rs:144`, `FerrisFramework/ferris-wasm/src/store/doctypes.rs:40` |
| `unregister_doctype` | `registry/store.rs:218` | `FerrisCore/ferris-api/src/doctype_admin/delete.rs:382` |
| `get_doctype`, `list_doctypes`, `list_doctypes_metas`, `list_doctypes_by_module` | `registry/store.rs:208–234` | `ferris-document` (all engine reads), `ferris-api`, `ferris-cli` |
| `effective_meta`, `dyn_meta`, `dyn_meta_json`, `doc_actions`, `doc_links`, `permission_types`, `global_actions` | `registry/stored.rs:340–559` | `FerrisCore/ferris-api/src/doc_meta.rs:40,45`, `FerrisCore/ferris-api/src/router/action.rs:33`; `effective_meta` is wrapped by `FerrisCore/ferris-api/src/store` (155 references workspace-wide) |
| `normalize_link_filters`, `validate_link_filters` | `registry/link_filters.rs:102,188` | `customization/mod.rs:762,791`, `customization/properties.rs:75`, `FerrisCore/ferris-api/src/store/crud.rs:132`, `FerrisCore/ferris-api/src/doctype_admin.rs:148` |
| `is_reserved_doctype_name` | `registry/reserved.rs:159` | `FerrisCore/ferris-api/src/doctype_admin.rs:37` (plus two engine names), `registry/validate.rs:59` |
| `create_doc_type_statements`, `alter_add_columns`, `field_column`, `child_table_columns` | `doctype_columns.rs:256,480,173,205` | `FerrisCore/ferris-document/src/engine/read.rs:115` and the migration runner; `alter_add_columns` has **no** production caller |
| `MigrationRunner::add_schema_migrations/run/pending` | `migration/runner.rs:60,122,141` | `ferris-cli`, `ferris-server` |

### Errors

Everything returns the `ferris_core` taxonomy (`Error::{Validation,Schema,...}`).
Registry-specific variants: `SchemaError::ReservedDocType`,
`DocTypeOwnedBy`, `DocTypeTableCollision`, `InvalidFieldType` (raised by
`registry/validate.rs` and `customization/mod.rs:389,465`).

### Answers to the front's questions

* **Who owns the DocType registry?** `ferris-schema::registry` owns the store
  type and the metadata model, but not its contents: `ferris-schema` (compiled
  catalogue + macro), `ferris-document` (`sync_registry` loading `tabDocType`
  rows), `ferris-api` (`doctype_admin` runtime builder) and `ferris-wasm`
  (plugin descriptors) all write it through the published free functions.
  Internals are closed (`pub(super)` fields in `registry/store.rs:10–17`), so
  callers cannot mutate the maps directly.
* **Stored rows?** Three owners. `registry/stored.rs` reads
  `tabDocTypeAction`/`tabDocTypeLink`/`tabPermissionType`, `tabDocPerm` and the
  customization tables; `FerrisCore/ferris-document/src/doctypes/store.rs` mirrors/loads
  `tabDocType`; `FerrisCore/ferris-api/src/store/customization_bridge.rs` mirrors the
  `Custom Field`/`Property Setter` DocType rows into `tab_custom_field`/
  `tab_property_setter`.
* **Validation?** `registry/validate.rs` owns the untrusted-app gate; the
  compiled catalogue and the macro path bypass it (only fieldtype
  canonicalization runs, `registry/store.rs:72–78`); `FerrisCore/ferris-api/src/doctype_admin.rs`
  re-implements the runtime-DocType gate (reserved names, `_` prefix,
  identifier check) on top of it.
* **Link filters?** One grammar and one canonicalizer, correctly owned by
  `registry/link_filters.rs`; four call sites, each resolving the target itself.
* **Reserved names?** Single-sourced in `registry/reserved.rs` and shared by
  the app path and the runtime builder; the API appends two engine-only names.

**Verdict:** the registry is a world with a *closed* state and a *wide but
published* API (~20 free functions plus the `SchemaRegistry` methods). It is
not an injectable world:
every production entry point binds the process-global `REGISTRY`
(`registry/store.rs:202`), and the `SchemaRegistry` instance is effectively a
test type. It is also not a single world: `registry` and `customization` are two
mutually dependent halves of one metadata runtime (R1).

## 3. Internal structure map

```
ferris-schema/src/
├── registry/
│   ├── mod.rs          33   re-exports only; declares 6 children + tests
│   ├── types.rs       347   DoctypeMeta (187 lines, ~150 fields), FieldMeta, IndexMeta
│   ├── store.rs       234   SchemaRegistry, global REGISTRY, insert/unregister/list
│   ├── standard.rs     64   the `tags` standard field
│   ├── validate.rs    247   app-identity/name/field/table validation  (cross-front)
│   ├── reserved.rs    173   static reserved-name list + normalizer          (cross-front)
│   ├── link_filters.rs 289  link-filter grammar, normalize + validate       (cross-front)
│   ├── stored.rs      943   tabDocTypeAction/Link/PermissionType/DocPerm reads,
│   │                        effective_meta merge, dyn_meta projection, caches(cross-front)
│   └── tests.rs       579   instance store, validation, reserved, link filters
├── builders/
│   ├── mod.rs          43   declares 5 children; re-exports grants + RolePermission
│   ├── doctype_meta.rs 423  the fluent DoctypeMeta chain (one method per field)
│   ├── grants.rs       28   System Manager CRUD / Single policy
│   └── index_meta.rs   24   IndexMeta::new/unique
├── customization/
│   ├── mod.rs         897   META_CACHE/DYN_META_CACHE/META_VERSIONS/epoch,
│   │                        DDL init, CustomizationStore CRUD, apply(), setter
│   │                        link-filter normalization, cache tests
│   ├── properties.rs        (cross-front) doctype/field property application
│   ├── view_config.rs       (cross-front) collection-view validation
│   └── tests/view_config.rs 240  view-setting validation tests
├── doctypes/            five declaration files in this front (geo, modules,
│                        permissions, scripting, views) + mod.rs re-export hub
├── migration/
│   ├── mod.rs          31   module split note + re-exports
│   ├── runner.rs      246   version-per-name migration generation
│   ├── schema.rs            (cross-front) document_table/columns/indexes
│   └── tests.rs       429   name derivation, index DDL, version stability
├── doctype_columns/tests.rs 429  (parent doctype_columns.rs is cross-front)
├── report_filters/tests.rs 267   (parent report_filters.rs is cross-front)
└── tests/doctypes_registration.rs 33  integration: registration visible/idempotent
```

`registry/mod.rs:1–7` states the intended split ("types holds the metadata,
store the maps, validate the policy, standard the fields"); `stored.rs` is not
in that list even though it is the module that reads the database, merges site
customizations and builds the wire payload. That is the structural origin of
R1/R2.

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| R1 | P1 | coupling/layering | `customization/mod.rs:759`, `registry/stored.rs:512` | `registry` and `customization` call each other | one concept split in two, no acyclic direction | introduce a one-way overlay seam |
| R2 | P1 | coupling | `customization/mod.rs:310` + 15 external callers | cache invalidation is a cross-crate manual contract | correctness invariant owned outside the world | make invalidation part of the write funnel |
| R3 | P1 | fragmentation | `customization/mod.rs:49,184,355,677` | 897-line file, five concerns | violates the 600-line rule; children exist but the parent kept the bulk | split cache/store/merge/ddl |
| R4 | P1 | duplication | `customization/mod.rs:29`, `FerrisCore/ferris-api/src/store/customization_bridge.rs:8–11` | custom fields live in two tables | duplicated source of truth for a core concept | one table, or make the DocType the only storage |
| R5 | P2 | dead-code | `registry/types.rs:143–186` | 51 `in_*` flags have no reader | dead public surface on every payload | delete the block |
| R6 | P2 | dead-code/docs-drift | `registry/types.rs:290` | `json_indexed_fields()` has no production caller | a public method promises a pushdown that no longer exists | delete it with the test |
| R7 | P2 | contract-drift | `registry/types.rs:18,65`, `builders/doctype_meta.rs:17` | three different defaults for the same flags | `Default` silently changes link labels/search | hand-write `Default` to match the wire |
| R8 | P2 | duplication/test-gap | `migration/runner.rs:171,78` | a `cfg(test)` DDL generator duplicates the real one | tests validate dead code, not the migration | delete it; test `add_schema_migrations` |
| R9 | P2 | layering | `registry/store.rs:218`, `FerrisCore/ferris-api/src/doctype_admin/delete.rs:212` | `unregister_doctype` has no origin guard | framework policy lives at the HTTP layer | refuse `Origin::Framework` in the registry |
| R10 | P2 | global-state | `registry/validate.rs:217` | instance validation reads the global registry | two registries can disagree | pass `self` into link-filter validation |
| R11 | P2 | validation split | `registry/store.rs:53–56` | compiled declarations bypass validation | a typo becomes a boot/DDL failure | `register_checked` + `debug_assert` |
| R12 | P2 | fragmentation | `doctype_columns.rs:505`, `report_filters.rs:442`, `rules.rs:894` | `foo.rs` + `foo/tests.rs` | forbidden layout pattern | move to `foo/mod.rs` |
| R13 | P2 | error-handling | `customization/mod.rs:506` | DELETE then INSERT, no transaction | a failure loses the setter; races | upsert on the natural key |
| R14 | P2 | duplication | `customization/mod.rs:431,619` | in-memory copy written but never read with a DB | two storage paths, dead state | split `InMemoryStore` or drop it |
| R15 | P2 | test-gap | `doctypes/geo.rs:14,18` | field cross-references are unchecked strings | a typo silently degrades a view | one catalogue test walking the relations |
| R16 | P2 | test-gap | `registry/tests.rs:523,573`, `doctype_columns/tests.rs:14` | tests mutate the global registry without a lock | AGENTS §4 requires shared locking | test-scoped registry or `test_scope` |
| R17 | P2 | dead-code | `doctype_columns.rs:480` (exported `lib.rs:58`) | `alter_add_columns` has no caller | public ALTER path that nothing uses | delete, or make the engine use it |
| R18 | P2 | API-hygiene | `registry/mod.rs:21`, `FerrisCore/ferris-macro/src/doctype.rs:461` | two public paths for the same items | the module path is frozen by generated code | re-export only, migrate the macro |
| R19 | P3 | docs-drift | `registry/store.rs:157` | "registration order … sort by name" | contradictory doc | reword |
| R20 | P3 | docs-drift | `doctypes/mod.rs:7` | truncated sentence | unreadable module doc | finish it |
| R21 | P3 | docs-drift | `migration/runner.rs:200`, `migration/tests.rs:151`, `doctype_columns/tests.rs:277,351` | comments/tests still describe a `data` blob | contradicts ADR 0001 | delete the blob vocabulary |
| R22 | P3 | duplication | `registry/reserved.rs:112`, `FerrisCore/ferris-api/src/doctype_admin.rs:34` | `Session` reserved twice | harmless drift risk | keep the engine list empty or disjoint |

### P1 detail

- **R1 [P1] `registry` and `customization` are mutually dependent halves of one metadata runtime** — `FerrisCore/ferris-schema/src/customization/mod.rs:759`
  Quote: `    let Some(base) = crate::get_doctype(&setter.doctype) else {`
  and — `FerrisCore/ferris-schema/src/registry/stored.rs:512`
  Quote: `    let mut meta = store.apply(&meta).await?;`
  Why: the customization store resolves the base declaration from the registry
  (also `customization/mod.rs:492,787`), while the registry's
  `effective_meta`/`dyn_meta` call the store, its cache and its invalidation.
  Neither module can be explained without the other, the merge order
  ("runtime DocPerm first, then site overrides", `stored.rs:513–518`) is an
  implicit contract, and the public surface exports both halves of the cycle.
  Fix: make `registry` a pure metadata world (types, store, validation,
  reserved names, link-filter grammar — no `Db`, no cache). Move
  `effective_meta`/`dyn_meta`/`doc_actions` into a `metadata` service (or into
  `customization`) that depends on `registry` only; `customization` keeps the
  overlay but receives the base meta as an argument instead of calling
  `get_doctype`.

- **R2 [P1] The effective-metadata cache is invalidated by hand from three crates** — `FerrisCore/ferris-schema/src/customization/mod.rs:310`
  Quote: `    pub fn invalidate_meta(doctype: &str) {`
  with ~10 production call sites outside the crate (and more in tests):
  `FerrisCore/ferris-api/src/store/crud.rs:47`,
  `FerrisCore/ferris-api/src/doctype_admin/delete.rs:383–384`,
  `FerrisCore/ferris-api/src/app_metadata/apply.rs:179`,
  `FerrisCore/ferris-auth/src/docperm.rs:306,327,360`,
  `FerrisFramework/ferris-cli/src/commands/plugin_world.rs` (store writes),
  `FerrisCore/ferris-api/src/permission_admin.rs:283`. The doc itself says
  "Called by every customization writer" (`customization/mod.rs:305`).
  Why: a process-global cache whose correctness depends on every writer in
  three crates remembering a call is not a world invariant. A fixture import, a
  new vertical, or a direct `tabCustomDocPerm` writer that forgets it serves a
  stale merge until restart — including stale permission levels. The write
  funnel that does get it right (`FerrisCore/ferris-api/src/store/crud.rs:22–48`) is a
  list of doctype names maintained outside the schema crate. Fix: make the
  cache a subscriber of one internal write funnel (or move it to the
  composition root, keyed by `Db`), so invalidation is not a caller duty; at
  minimum expose a `MetadataWrite` guard that wraps the write and cannot be
  forgotten.

- **R3 [P1] `customization/mod.rs` is an 897-line file with five unrelated concerns** — `FerrisCore/ferris-schema/src/customization/mod.rs:49`
  Quote: `static META_CACHE: OnceLock<RwLock<HashMap<(u64, String), CachedMeta>>> = OnceLock::new();`
  (also `:184` `INIT_LOCK`, `:355` `init` DDL, `:381` `add_custom_field`,
  `:677` `apply`, `:748` setter link-filter normalization).
  Why: the file owns (a) two process-global caches and their generation
  protocol, (b) DDL for `tab_custom_field`/`tab_property_setter`, (c) CRUD for
  both, (d) the merge into `DoctypeMeta`, (e) validation policy for setters,
  plus 80 lines of cache tests. The 600-line gate in `AGENTS.md` §9 is
  exceeded, and the two fragments already extracted (`properties`,
  `view_config`) prove the split is possible. Fix: `customization/cache.rs`
  (the three statics + generation), `customization/store.rs` (the struct and
  CRUD), `customization/merge.rs` (`apply` + setter normalization),
  `customization/ddl.rs`; `mod.rs` re-exports.

- **R4 [P1] Custom fields are stored twice, in two tables, kept in sync by a bridge in another crate** — `FerrisCore/ferris-schema/src/customization/mod.rs:29`
  Quote: `const CUSTOM_FIELD: &str = "tab_custom_field";`
  and — `FerrisCore/ferris-api/src/store/customization_bridge.rs:9`
  Quote: `//! storage locations, one of them unread.`
  and — `FerrisCore/ferris-api/src/doctype_admin/delete.rs:258`
  Quote: `    for (table, doctype_column) in [("tab_custom_field", "doctype"), ("tabCustomField", "dt")] {`
  Why: the same concept has a canonical table (`tab_custom_field`, written by
  `/api/customization/*`, `ferris migrate` and the bridge) and a DocType table
  (`tabCustomField`, written by the generic document store). `effective_meta`
  reads only the canonical one, so the second is correct only as long as every
  writer goes through `sync_after_write`. That mirror is a call in one crate's
  store path, not a constraint of the table: a fixture import, a direct SQL
  path or a new endpoint can leave the two divergent, and delete/export code
  must already know both (`delete.rs:253–274`). Fix: make the `Custom Field`/
  `Property Setter` DocTypes the only storage and teach `effective_meta` to
  read them (they are ordinary validated documents), or keep the canonical
  tables and drop the DocType tables; a bridge in a third crate is the one
  option that should not survive.

### P2 detail (quotes only where the claim is surprising)

- **R5 [P2] 51 `in_*` flags on `DoctypeMeta` have no reader** — `FerrisCore/ferris-schema/src/registry/types.rs:143`
  Quote: `    pub in_image_view: bool,`
  …through `:186` `pub in_offline_log: bool;`. A workspace grep for
  `.in_<name>` finds readers only for `in_create`, `in_list_view`, `in_dialog`,
  `in_preview`, `in_global_search`, `in_sidebar`, `in_dashboard`,
  `in_calendar`, `in_kanban`, `in_gantt`, `in_tree_view`, `in_report_view`
  (12 of the 63 flags). The remaining 51 (the view toggles plus the whole
  `*_log` block) are serialized on every metadata payload and dropped by
  `DynMeta`. They are dead public surface at scale.

- **R6 [P2] `json_indexed_fields()` is dead and its doc promises a removed mechanism** — `FerrisCore/ferris-schema/src/registry/types.rs:290`
  Quote: `    pub fn json_indexed_fields(&self) -> Vec<String> {`
  Its doc (`:285–289`) claims "the lazy engine and the migration runner create
  these indexes from `meta.indexes`, and `list` pushes `=`/`in` filters over the
  very same fields". `grep -rn 'json_indexed_fields'` over both workspaces
  returns only the definition and its own test
  (`registry/tests.rs:189,221`, which asserts it is always empty). Nothing
  pushes filters through it.

- **R7 [P2] `Default`, serde and `new()` disagree about the same metadata flags** — `FerrisCore/ferris-schema/src/registry/types.rs:18`
  Quote: `#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]`
  and — `FerrisCore/ferris-schema/src/registry/types.rs:65`
  Quote: `    #[serde(default = "default_show_title_field_in_link")]`
  and — `FerrisCore/ferris-schema/src/builders/doctype_meta.rs:17`
  Quote: `            show_title_field_in_link: true,`
  Derived `Default` yields `show_title_field_in_link = false` and
  `in_global_search = false`; a deserialized declaration yields `true`/`true`
  (field-level `serde(default = …)` wins, verified in
  `serde_derive-1.0.229/src/de.rs::expr_is_missing`); `DoctypeMeta::new` yields
  `true`/`false`. Every `DoctypeMeta { name, ..Default::default() }` in the
  tests therefore gets link labels from `name`, not `title_field` — the exact
  behaviour the field's doc says must never happen by accident.

- **R8 [P2] A `cfg(test)` DDL generator duplicates the real one and still models a `data` blob** — `FerrisCore/ferris-schema/src/migration/runner.rs:171`
  Quote: `pub(super) fn create_table_statements(`
  declared `#[cfg(test)]` at `:170`, while the real migration at `:78` uses
  `crate::doctype_columns::create_doc_type_statements(&meta, self.dialect)?`.
  The helper emits `ensure_json_index` over `"data"` (`:199–211,236–243`) and
  `migration/tests.rs:151` still asserts it ("a unique field lives in the
  `data` blob"), but `document_columns()` has no `data` column (proved by
  `migration/tests.rs:34–36`). The test named
  `a_migration_creates_exactly_the_engines_table` (`:299`) calls the helper,
  not `MigrationRunner::add_schema_migrations`, so the path that actually
  runs is untested for the property it names.

- **R9 [P2] `unregister_doctype` trusts the caller to have checked ownership** — `FerrisCore/ferris-schema/src/registry/store.rs:218`
  Quote: `pub fn unregister_doctype(name: &str) -> Option<Arc<DoctypeMeta>> {`
  The doc (`:216–217`) says compiled declarations "are refused before reaching
  here", but the refusal is `is_reserved` in
  `FerrisCore/ferris-api/src/doctype_admin/delete.rs:212`. The registry can remove an
  `Origin::Framework` entry if any other caller ever calls it; nothing in
  `store.rs` inspects `origin`.

- **R10 [P2] Instance validation silently uses the global registry** — `FerrisCore/ferris-schema/src/registry/validate.rs:217`
  Quote: `        registered = options.and_then(super::store::get_doctype);`
  `SchemaRegistry::validate_app_doctype` is a method, but the Link-target
  lookup inside `validate_fields → validate_field_link_filters` resolves the
  target from `REGISTRY` (`store.rs:202`). An isolated registry (tests,
  embedders, the runtime builder) validates against a different set than it
  stores. The self-reference case is special-cased (`:214`), which hides the
  inconsistency for the common case.

- **R11 [P2] Compiled declarations get no validation** — `FerrisCore/ferris-schema/src/registry/store.rs:53`
  Quote: `    /// panic), so the entry points that accept *untrusted* metadata — the`
  `register` only canonicalizes fieldtypes (`:74–78`) and appends `tags`.
  `validate_app_doctype` is not called by `register_doctype`, the macro, or
  `doctypes::register_doctypes`. An unknown fieldtype, duplicate fieldname or
  `Table` without `options` in a Rust declaration surfaces at DDL time
  (`doctype_columns.rs:138–141,274–279`), not at declaration time. A
  `register_checked` used by the catalogue (and `debug_assert` in `register`)
  would keep the trusted path fast without a second gate.

- **R12 [P2] Three modules use the forbidden `foo.rs` + `foo/` layout** —
  `FerrisCore/ferris-schema/src/doctype_columns.rs:505` Quote: `mod tests;`
  with `src/doctype_columns/tests.rs`; same for `report_filters.rs:442` +
  `src/report_filters/tests.rs`, and `rules.rs:894` + `src/rules/tests.rs`.
  The audit rule (§2) says never both; the tests file is in this front for the
  first two. Fix: `foo/mod.rs` + `foo/tests.rs` (or inline the tests).

- **R13 [P2] `set_property` replaces a row with DELETE + INSERT outside a transaction** — `FerrisCore/ferris-schema/src/customization/mod.rs:506`
  Quote: `        self.delete_property_setter(`
  followed by a separate `INSERT` (`:515–527`). A failure between them loses
  the setter; two concurrent setters for the same key both delete and both
  insert, leaving an arbitrary last row. `add_custom_field` uses `upsert`
  (`:404`) for the same problem, so the store is internally inconsistent.

- **R14 [P2] `CustomizationStore` writes a second, unread-in-DB copy** — `FerrisCore/ferris-schema/src/customization/mod.rs:431`
  Quote: `        let mut fields = self`
  The `RwLock<Vec<…>>` is appended even when `self.db` is `Some`
  (`:431–437`, `:529–532`), but every read prefers the DB (`:619–640`,
  `:644–674`). The Vec is only the in-memory store for tests. Two storage
  paths in one type make it easy to "fix" one and not the other; a separate
  `InMemoryStore` (or `#[cfg(test)]`) would say what the code means.

- **R15 [P2] Declaration cross-references are unchecked strings** —
  `FerrisCore/ferris-schema/src/doctypes/geo.rs:14` Quote: `        .title_field("country_name")`
  and `:18` declares `FieldMeta::data("country_name")`. The same pattern holds
  for `tree_parent_field`, `gantt_*_field`, `calendar_*_field`,
  `kanban_group_field` across this front. `doctypes/tests.rs` (cross-front)
  validates nothing about them, so a typo is only visible when the view
  degrades. One test that walks every `doctype_metas()` and asserts each
  referenced field exists with the right fieldtype would close it.

- **R16 [P2] Unit tests mutate the process-global registry without a shared
  lock** — `registry/tests.rs:523` (`crate::register_doctype(...)`),
  `customization/tests/view_config.rs:63,113,141,168,194,208,228`,
  `doctype_columns/tests.rs:14`, `migration/tests.rs:241,261`. `AGENTS.md` §4
  requires any test touching the process-wide registry to take its crate's
  shared `test_scope::lock()`; `ferris-schema` has no such lock (grep finds
  only `INIT_LOCK`, `customization/mod.rs:184`). The tests do not currently
  assert counts over the global set, so they pass, but the isolation is
  accidental.

- **R17 [P2] `alter_add_columns` is a dead public ALTER path** —
  `FerrisCore/ferris-schema/src/doctype_columns.rs:480`, re-exported at
  `lib.rs:58`. `grep -rn alter_add_columns` over both workspaces finds only
  the definition, its doc references and its own test. The engine does its own
  `ensure_column` in `FerrisCore/ferris-document/src/engine/read.rs:99–115`, so the
  documented path is not the used one.

- **R18 [P2] The same items are published through two paths** —
  `FerrisCore/ferris-schema/src/registry/mod.rs:21` Quote: `pub use store::{`
  plus the crate-root re-export in `lib.rs:52–63`. Every consumer is free to
  write `ferris_schema::X` or `ferris_schema::registry::X`; both are in use
  (`ferris-document`, `FerrisCore/ferris-api/src/doc_meta.rs:40,45`, and the macro at
  `FerrisCore/ferris-macro/src/doctype.rs:461`). The module path in generated code means
  `registry` can never stop being a public module, so §6's split is a
  breaking change for every compiled DocType unless the macro emits the root
  path first.

### P3

- **R19** `registry/store.rs:157` — "stable-ordered by registration order
  (insertion order is preserved by the underlying `HashMap` only in practice;
  sort by name…)" describes two different orders; the code sorts by name.
- **R20** `doctypes/mod.rs:7` — the module doc ends mid-sentence:
  ``//! (section **GEO**) — in line with ``.
- **R21** The `data` blob vocabulary survives in `migration/runner.rs:200`,
  `migration/tests.rs:151`, `doctype_columns/tests.rs:277`
  (`a_missing_child_doctype_keeps_its_rows_in_the_blob`), `:351–352` ("`data`
  is a column but holds the whole document")
  and `:413` (`existing` contains `"data"`), contradicting ADR 0001.
- **R22** `Session` is listed both in `registry/reserved.rs:112` and in
  `FerrisCore/ferris-api/src/doctype_admin.rs:34` (`RESERVED_ENGINE_NAMES`); harmless but
  the second list should be disjoint from the first.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Consequence |
|---|---|---|---|
| `Link` label fallback | `registry/types.rs:333 DoctypeMeta::link_label_field` | `contract/meta/dyn_meta.rs:249 DynMeta::link_label_field` | Two copies of the same 5-line rule, each documented as "the one place the fallback lives"; a change to one drifts the SSR and Desk paths. |
| Custom-field storage | `customization/mod.rs:29 tab_custom_field` canonical | `doctypes/customization.rs:27` `Custom Field` DocType + `FerrisCore/ferris-api/src/store/customization_bridge.rs:53` | R4. |
| DDL for `tab<DocType>` | `doctype_columns.rs:256 create_doc_type_statements` (real) | `migration/runner.rs:171 create_table_statements` (`cfg(test)`) | R8: two generators, the tested one dead. |
| Metadata model | `registry/types.rs:20 DoctypeMeta` | `contract/meta/dyn_meta.rs:19 DynMeta` | ~150 vs ~80 fields, converted by serializing to JSON and dropping the rest (`from_serde_meta`, `:293`). Its doc says drift "fails here"; unknown fields are silently ignored, so drift does not fail. |
| Stored-metadata projection | `registry/stored.rs:534 dyn_meta` | `FerrisCore/ferris-api/src/doc_meta.rs:36 effective_dyn_meta` | The API wrapper adds localization/caching; acceptable, but two cache generations (`customization/mod.rs:49,66`) must be invalidated together. |
| Physical-name key | `migration/schema.rs document_table` (strip whitespace + validate) | `registry/reserved.rs:168 normalize_doctype_name` (strip whitespace + lowercase) | Two normalizations that must agree for `ToDo`/`To Do`/`todo`; reserved.rs comments claim "the registry's own" comparison. |
| DocType-name policy | `registry/reserved.rs:159` | `FerrisCore/ferris-api/src/doctype_admin.rs:37 is_reserved` | The API adds `Session`/`Singles`; `Session` is already reserved. |
| Link-filter target resolution | `registry/validate.rs:190` (app path) | `customization/mod.rs:748` (setter path), `FerrisCore/ferris-api/src/store/crud.rs:132` (document path) | One grammar, three target lookups; only the app path handles the self-reference case. |
| `System Manager` grant | `builders/grants.rs:12,26` | `doctypes/permissions.rs:8` re-export | Correctly single-sourced (no finding). |

## 6. Proposed target structure

Goal: one acyclic metadata world plus a persistence service.

```
registry/                  pure metadata: no ferris-db, no async, no cache
├── mod.rs                 re-exports only
├── types/
│   ├── mod.rs             DoctypeMeta, FieldMeta, IndexMeta (or split by family:
│   │                      identity.rs, fields.rs, views.rs, flags.rs)
├── store.rs               global + instance store; register/unregister/list
├── validate.rs            app gate; takes &SchemaRegistry, never the global
├── reserved.rs            static names + one normalizer
├── link_filters.rs        grammar + canonicalizer (takes Option<&DoctypeMeta>)
└── tests.rs

metadata/                  new service: registry + site rows
├── mod.rs
├── effective.rs           effective_meta (move from registry/stored.rs)
├── projection.rs          doc_actions / doc_links / permission_types / dyn_meta
└── cache.rs               generation + caches (move from customization/mod.rs)

customization/             overlay + persistence
├── mod.rs                 CustomizationStore (one storage path)
├── ddl.rs                 tab_custom_field / tab_property_setter init
├── merge.rs               apply(), setter normalization
├── properties.rs
├── view_config.rs
└── tests.rs
```

Moves and visibility changes:

1. `registry` stops importing `ferris_db` and `crate::customization`; the
   dependency becomes `metadata/customization → registry` only (fixes R1).
2. `effective_meta`/`dyn_meta`/`doc_actions`/`doc_links`/`permission_types`
   leave `registry/stored.rs` for `metadata/` (or `customization/`). The
   re-exports at `lib.rs:52–63` keep the old names during the change; because
   the macro emits `registry::register_doctype`, keep that one alias until the
   macro is migrated to `ferris_schema::register_doctype` (R18).
3. `CustomizationStore` loses the `RwLock<Vec<…>>` branch or moves it to a
   `#[cfg(test)] InMemoryStore`; `set_property` becomes an upsert (R13/R14).
4. One table for custom fields: `effective_meta` reads the `Custom Field` /
   `Property Setter` documents (validated by the same `validate_app_doctype`
   rules) and `tab_custom_field` is deleted, or the DocType is a read-only
   projection generated from the canonical table (R4). The bridge disappears.
5. `registry::types` gets no UI toggles without a reader: delete the 51 flags
   (R5) and `json_indexed_fields` (R6).
6. `Default` is written by hand to equal the wire defaults, or removed in
   favour of `DoctypeMeta::new` (R7).
7. `migration/runner.rs` keeps only `add_schema_migrations`/`run`/`pending`;
   the `cfg(test)` DDL generator is deleted and the tests call the real path
   (R8).
8. `unregister` checks `Origin::Framework`; `validate` takes the registry
   instance (R9/R10).
9. Layout: `doctype_columns/`, `report_filters/`, `rules/` become `mod.rs` +
   `tests.rs` (R12).
10. One place publishes the API: crate-root re-exports; `pub mod registry`
    becomes `#[doc(hidden)]` only if generated code is migrated first (R18).

## 7. Risks and open questions

- **The stored-row loader is the least checked writer.** `FerrisCore/ferris-document/src/doctypes/store.rs:296–317`
  skips a row whose name is already registered and validates fieldtypes, but
  it never calls `is_reserved_doctype_name` or checks `document_table`
  collisions. A `tabDocType` row left from a build where a feature was on
  (e.g. `Email Queue`) loads into a build where that feature is off and takes
  the framework name; enabling the feature later meets an app-owned entry.
  This front cannot decide whether that is a supported upgrade path; if it is
  not, the loader needs the same reserved-name gate.
- **Whether the 51 `in_*` flags are a Desk contract.** They are absent from
  `DynMeta`, so no current consumer reads them; if a future "log views" feature
  is planned, deleting them is a WIT/JSON contract decision, not just cleanup.
- **Whether two custom-field tables are a deliberate migration step.** R4's
  fix depends on whether exported plugin worlds (`customizations/*.json`) and
  `ferris migrate` are allowed to change shape in this `0.x` window.
- **Multi-bench processes.** `META_CACHE` is keyed by `(Db::id, doctype)` and
  the registry by name only. If one process ever serves two benches, the
  registry (compiled metadata) is shared while the caches are not; the design
  assumes one registry per process. Not verified: no such deployment was
  found in the tree.
- **`Db::id` reuse.** The cache assumes `Db::id` is never recycled (the
  `META_INITIALISED` set also keys on it, `customization/mod.rs:78`). If a
  re-opened database reuses an id, both the DDL readiness set and the metadata
  cache are stale. Not verified: `Db::id` allocation lives in `ferris-db`,
  outside this front.
- **`DynMeta` drift detection does not exist.** `from_serde_meta` claims a
  shape drift fails at conversion (`contract/meta/dyn_meta.rs:288–292`), but
  `DynMeta` has no `deny_unknown_fields`; a renamed `DoctypeMeta` field is
  simply defaulted. Deciding where to enforce the mirror belongs to
  `core-schema-meta`, but this front's R7 and the two-model duplication are
  the same root cause.
- **Not verified:** no build or test was run (read-only audit), so the
  "no caller" claims are grep-based, not compiler-based.

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/builders/doctype_meta.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/builders/grants.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/builders/index_meta.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/builders/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/customization/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/customization/tests/view_config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctype_columns/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/geo.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/modules.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/scripting.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/views.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/migration/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/migration/runner.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/migration/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/standard.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/store.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/types.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/report_filters/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/tests/doctypes_registration.rs
