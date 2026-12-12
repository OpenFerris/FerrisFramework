# ferris-api/metadata — architecture audit

Status: **fresh audit** (read-only; replaces the previous report of this path,
whose claims were not trusted). Every `file:line` below was read in the current
tree; P0/P1 quotes were re-read line by line before writing.

## 1. Scope

This front is the **metadata plane** of `ferris-api`: everything that turns a
declaration or a customization row into the metadata the rest of the server
serves.

- `app_metadata/` (6 files, 2 849 LOC) parses a plugin world
  (`plugins/<app>/{doctypes,fixtures,hooks.json,reports,print_formats,
  server_scripts,client_scripts,actions}`), validates it against the live
  registry and applies it to a database.
- `customization/` (3 files, 1 213 LOC) is the "Customize Form" surface: the
  HTTP endpoints plus the policy for reading/writing `Custom Field` and
  `Property Setter`, and an export into a plugin's world.
- `doctype_admin/delete.rs` + `doctype_admin/delete/tests.rs` (793 LOC) delete a
  runtime `DocType`, its table and every metadata row that names it.
- `doctypes/` (9 files, 799 LOC) declares the DocTypes `ferris-api` itself owns
  (notification/event feeds, desk layout, desired state, dashboard storage,
  naming rules, ToDo, Tag) and fixes their registration order.

Total: **20 files, 5 654 lines**. Wired into the workspace through
`ferris-api/src/lib.rs:7,13,22,23`; consumed by `ferris-server`
(`src/router/build.rs:222`, `src/app_hooks.rs:48`, `src/app_schedules.rs:47`)
and `ferris-cli` (`src/commands/plugin_world.rs:164,165,258`,
`plugin_boot.rs:17`, `new/metadata.rs:22`).

The question this report answers: **who owns DocType metadata assembly and the
customization merge across `ferris-api`, `ferris-schema` and `ferris-core`?**

Short answer: `ferris-schema` owns the data model, the registry and the merge;
`ferris-document` owns the persisted mirror; `ferris-api` owns the HTTP surface,
the app-file bundle and the runtime lifecycle — and re-implements pieces of the
first two. `ferris-core` owns **none** of the metadata assembly: it contributes
only the error taxonomy (`Error`, `SchemaError`, `ValidationError`), the hook
vocabulary (`HookPoint`), the permission engine and `plugins::is_valid_app_name`.
There is no single owner; there are four partial ones with three duplicated
rules (declaration normalization, schema-write authorization, customization
storage).

## 2. Published API surface

| Item | Defined | Consumer(s) found by grep |
|---|---|---|
| `app_metadata::load` / `validate` / `apply` | `app_metadata/mod.rs:43-44`, `apply.rs:43` | `ferris-cli/src/commands/plugin_world.rs:164,165,258`; `ferris-server/src/router/build.rs:222` |
| `MetadataBundle`, `HooksFile`, `parse_hook_point` | `app_metadata/types.rs:150,139`, `validate.rs:676` | `ferris-cli/src/commands/plugin_boot.rs:17,567`; `ferris-server/src/app_hooks.rs:48`, `app_schedules.rs:47` |
| `MetadataError`, `MetadataErrorKind`, `ApplyReport` | `types.rs:246,193,308` | internal to the three consumers above; the CLI prints `Display` (`types.rs:271-281`) |
| `customization::read_customization` / `save_custom_field` / `save_property_setter` / `remove_*` | `customization/mod.rs:184,207,271,240,329` | only `ferris-api/src/router/routes.rs` in this tree; the doc-comment names an SSR bridge in `ferris-web`, a crate that no longer exists (see F10) |
| `customization::export_customization{,_at}`, `ExportRequest` | `customization/export.rs:61,88,31` | only `ferris-api/src/router/routes.rs` |
| `doctype_admin::create` / `update` / `delete`, `DeletionReport` | `doctype_admin.rs:157,181`; `doctype_admin/delete.rs:316,30` | `ferris-api/src/router/doctype_admin.rs:35,50,69` |
| `doctypes::register_doctypes`, `doctype_metas`, `*_meta()` builders | `doctypes/registry.rs:61,23,37,50` | `ferris-server/src/catalog.rs:31`; `ferris-api/src/panel/*` through the `core_doctypes` alias |
| Constants (`NOTIFICATION`, `EVENT`, …) | `doctypes/constants.rs:8-19` | `ferris-api/src/panel/{events,layout,settings,notifications}.rs` |

Error contract: `MetadataError { path, kind, message }` is the only error type
this plane publishes, and it deliberately restates the `ferris-core` taxonomy
(`types.rs:193-220`) so an operator gets the file that has to change. The
`Error` → `MetadataErrorKind` translation exists **twice** (`validate.rs:735`,
`apply.rs:578`) and disagrees; see F9.

## 3. Internal structure map

```
ferris-api/src/
├── app_metadata/
│   ├── mod.rs        52  module docs + re-exports; the contract in prose
│   ├── types.rs     345  MetadataBundle, MetadataError(Kind), ApplyReport, SYSTEM_FIELDS
│   ├── load.rs      353  filesystem → bundle (no side effects)
│   ├── validate.rs  745  bundle + live-registry validation; HookPoint parsing; action enums
│   ├── apply.rs     593  validate again → register → refresh_table → DoctypeStore::sync → rows
│   └── tests.rs     761  11 tests incl. idempotency, create-vs-upsert, actions reconciliation
├── customization/
│   ├── mod.rs       592  permission gate, fieldtype/permlevel policy, 5 axum handlers, inline test module
│   ├── export.rs    220  world export + ExportScope narrowing + file_stem
│   └── tests.rs     401  gate, effective-meta round trip, export scopes
├── doctype_admin/
│   ├── delete.rs    416  CLEANUP table list, reference checks, DROP + row cleanup
│   └── delete/tests.rs 377
└── doctypes/
    ├── mod.rs        53   re-exports + module docs
    ├── constants.rs  20   name/label constants
    ├── registry.rs   72   the one registration-order list
    ├── system.rs    191   Notification, Event, Notification Settings, Desk Layout, Desired State
    ├── dashboards.rs 88   Dashboard Layout, Dashboard Settings
    ├── data.rs       99   naming rules/settings (+ child condition table)
    ├── desk.rs       81   ToDo, Tag
    ├── support.rs    68   shared field/permission builders (re-exported from ferris-schema)
    └── tests.rs     127  visibility, reserved-name, tags, desired-state grants
```

`doctype_admin.rs` (446 lines, not in this front) is the module root for
`delete.rs`. The two mixed-layout pairs live here: `doctype_admin.rs` +
`doctype_admin/` and `doctype_admin/delete.rs` + `doctype_admin/delete/`.

The **actual** metadata pipeline, across crates:

1. Producers build `DoctypeMeta` (this crate's `doctypes/*`, `ferris-schema`'s
   `doctypes/*`, the `#[doctype]` macro, the WASM `schema::declare-doctype`).
2. `ferris_schema::register_doctype` → `SchemaRegistry::insert_meta`
   (`ferris-schema/src/registry/store.rs:66-78`) adds standard fields and
   canonical fieldtypes: the one insert choke point.
3. `ferris-document::DoctypeStore` mirrors the registry into `tabDocType` +
   `tabDocField` (`ferris-document/src/doctypes/store.rs:227,323`), and reads
   stored rows back into the registry at boot (`store.rs:272`).
4. `ferris_schema::effective_meta` (`registry/stored.rs:499`) merges custom
   fields/setters (`customization/mod.rs:677`), runtime `DocPerm` rows and
   `Custom DocPerm`, then caches by `(Db::id, doctype)`.
5. `ferris_schema::dyn_meta` (`registry/stored.rs:534`) projects the wire
   payload; `ferris-api` localizes it (`doc_meta.rs:56`).
6. `ferris-api/app_metadata::apply` is the writer for plugin bundles; it
   registers through `try_register_app_doctype`, materializes the table with
   `refresh_table`, then calls step 3 for the mirror.

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P0 | duplication | `ferris-schema/src/customization/mod.rs:29` | Two persisted representations of the same customization concept |
| F2 | P1 | layering | `ferris-api/src/doctype_admin/delete.rs:56` | DocType deletion hard-codes every other subsystem's tables |
| F3 | P1 | duplication | `ferris-api/src/customization/mod.rs:63` | The "who may change schema" gate has two implementations |
| F4 | P1 | coupling | `ferris-document/src/doctypes/store.rs:315` | Provenance (framework vs app) is decided by boot order |
| F5 | P2 | duplication | `ferris-api/src/app_metadata/apply.rs:215` | App apply duplicates the registry's normalization |
| F6 | P2 | fragmentation | `ferris-api/src/doctype_admin.rs:16` | Mixed `Name.rs` + `Name/` layout, twice |
| F7 | P2 | fragmentation | `ferris-api/src/customization/mod.rs:476` | `mod.rs` holds the logic; children declared 475 lines in |
| F8 | P2 | contract-drift | `ferris-api/src/core_doctypes.rs:1` | Compatibility alias forbidden by `AGENTS.md` §5 |
| F9 | P2 | error-handling | `ferris-api/src/app_metadata/validate.rs:740` | Same `Error` maps to different kinds on two paths |
| F10 | P2 | docs-drift | `ferris-api/src/customization/mod.rs:13` | Justification cites a crate that no longer exists |
| F11 | P2 | duplication | `ferris-api/src/app_metadata/validate.rs:144` | App validation runs twice per bundle |
| F12 | P3 | naming | `ferris-api/src/doctypes/registry.rs:67` | `doctype_metas()` is not "every DocType" |
| F13 | P3 | duplication | `ferris-api/src/app_metadata/types.rs:50` | `SYSTEM_FIELDS` vs the engine's `SYSTEM_COLUMNS` |
| F14 | P3 | dead-code | `ferris-api/src/store/meta.rs:11` | Same-named `effective_meta` facade inside `ferris-api` |
| F15 | P3 | duplication | `ferris-api/src/doctypes/tests.rs:31` | Reserved-name list is a hand-maintained mirror |

### P0

- **F1 [P0] One concept, two persisted stores, joined by a best-effort bridge** — `ferris-schema/src/customization/mod.rs:29`
  Quote: `const CUSTOM_FIELD: &str = "tab_custom_field";`
  The merge in `CustomizationStore::apply` (`customization/mod.rs:677-738`) and
  `effective_meta` (`registry/stored.rs:512`) read only
  `tab_custom_field`/`tab_property_setter`. But the same crate declares the
  `Custom Field`/`Property Setter` DocTypes
  (`ferris-schema/src/doctypes/customization.rs:28,70`) over different tables
  and different column names (`dt`, `doc_type`, `field_name`). `ferris-api`
  then bridges the two with `store/customization_bridge.rs:53-239`, mapping
  `dt`→`doctype`, `field_name`→`fieldname` and turning
  `in_list_view`/`in_standard_filter`/`link_filters` into property setters.
  `doctype_admin/delete.rs:64` states it outright: two storage shapes.
  Why it breaks the target: a core concept has two editable sources of truth in
  two crates, so "a custom field exists" is answered by where you look. The
  bridge is one-directional: `DELETE /api/customization/{doctype}/fields/{name}`
  removes only the canonical row (`customization/mod.rs:262`), leaving the
  `tabCustomField` document behind and still listed by the Desk; conversely a
  direct SQL/fixture write to `tabCustomField` bypasses the bridge and never
  reaches `effective_meta`. Any change to a custom-field property touches four
  files in two crates plus the delete cleanup list.
  Fix: pick one representation. Declare `Custom Field`/`Property Setter` as
  thin projections over `tab_custom_field`/`tab_property_setter` (one table,
  two names for the columns is acceptable only as a view), or drop the DocType
  declarations and expose the `/api/customization/*` surface alone. Delete the
  bridge with whichever path loses.

### P1

- **F2 [P1] DocType deletion owns a hard-coded list of every other subsystem's tables** — `ferris-api/src/doctype_admin/delete.rs:56`
  Quote: `const CLEANUP: &[Cleanup] = &[`
  The 25-entry array deletes rows from tables this crate does not define:
  `tab_custom_field`/`tab_property_setter` (schema's merge store, line 69),
  `tabCustomField`/`tabPropertySetter` (schema's DocTypes, lines 74/79),
  `tabDocPerm`/`tabCustomDocPerm` (auth), `tabWorkspace*`,
  `tabReport`, `tabKanbanBoard`, `tabCalendarView` (framework verticals),
  `tab_version`. The comment above it is explicit that a table added elsewhere
  "does not get cleaned until someone adds it here" (lines 52-55).
  Why it breaks the target: adding a metadata table in any crate silently
  creates an orphan on deletion, and the API layer must know other crates'
  storage. This is cross-crate reach-in by table name — raw SQL, no trait.
  Fix: each subsystem publishes its own `MetadataRef { table, column }` list
  (a `ferris-schema`/`ferris-document` registry), and deletion iterates the
  registry. Until then the list belongs in `ferris-document` beside the DDL
  generator, not in the HTTP layer.

- **F3 [P1] The schema-write authorization has two owners** — `ferris-api/src/customization/mod.rs:63`
  Quote: `    if check_permission(user, &resource, Permission::Manage) {`
  Customizing a DocType asks the permission engine for `Manage` on the
  DocType-level resource (lines 61-70), so a policy that grants `Manage` to a
  role other than System Manager opens it. Creating/editing/deleting a DocType
  bypasses that engine and checks the role directly:
  `doctype_admin.rs:41-49` and `doctype_admin/delete.rs:200-208` each define
  their own `require_admin` with `user.has_role(SYSTEM_MANAGER_ROLE)` (the
  function is literally duplicated in the same crate). The same capability
  ("change schema metadata") therefore has two definitions that can disagree
  for a non-System-Manager grant.
  Why it breaks the target: one responsibility, two owners; the CLI/server
  policy install cannot change one without the other silently diverging.
  Fix: one `ensure_can_manage_schema(user, doctype, action)` in the schema/auth
  seam, used by customization, create, update and delete.

- **F4 [P1] Provenance is decided by boot order, and the boot loader claims `Framework` origin for stored rows** — `ferris-document/src/doctypes/store.rs:315`
  Quote: `            ferris_schema::register_doctype(stored.clone());`
  `register_doctype` inserts with `Origin::Framework`
  (`ferris-schema/src/registry/store.rs:66-67`), whose documented meaning is
  "trusted, never replaceable by an app" (`store.rs:23-25`). The stored-row
  loader uses that entry point for rows it just read from `tabDocType` and
  marked `custom = true` (lines 298-315). Consequently, after a reboot a
  DocType that exists in the database is a framework name: any app bundle
  declaring it is rejected as reserved. The app metadata module documents the
  required ordering in prose instead of enforcing it — "call this (and apply)
  before `ferris_document::DoctypeStore::load_into_registry` … loading first
  would make every app bundle look reserved on the next boot"
  (`app_metadata/validate.rs:9-13`).
  Why it breaks the target: ownership of a name depends on which of two crates
  ran first at boot, and the invariant lives only in a comment. A host that
  reorders two calls changes the security answer.
  Fix: give stored rows their own `Origin::Stored` (replaceable by the operator,
  not by another app) and make the boot sequence a single documented function
  in one crate (e.g. `ferris-server`'s catalogue) instead of two independently
  callable loaders.

### P2

- **F5 [P2] App apply duplicates the registry's insertion normalization** —
  `ferris-api/src/app_metadata/apply.rs:215`. `normalized_meta` trims the name,
  sets `module = app`, calls `ferris_schema::add_standard_fields` and
  canonicalizes every fieldtype (lines 211-222); `insert_meta` does the same
  three things (`registry/store.rs:72-78`), and `try_register_app_doctype`
  overwrites `module` again (`registry/validate.rs:128`). Harmless today
  (idempotent), but the doc-comment's "one choke point" claim at
  `registry/store.rs:41-45` is no longer true: the app path normalizes before
  the choke point and `DoctypeStore::load_into_registry` normalizes after it
  (`store.rs:306-314`).
- **F6 [P2] Mixed module layout, twice** — `ferris-api/src/doctype_admin.rs:16`
  (`mod delete;`) with the child at `doctype_admin/delete.rs`, and
  `doctype_admin/delete.rs:415-416` (`#[cfg(test)] mod tests;`) with the child
  at `doctype_admin/delete/tests.rs`. Rule §2 forbids `foo.rs` + `foo/`.
  Proposed move: `doctype_admin/mod.rs` + `doctype_admin/delete/mod.rs` +
  `doctype_admin/delete/tests.rs`, or flatten `delete` to a leaf and keep its
  tests inline in that leaf.
- **F7 [P2] `customization/mod.rs` is the wrong kind of `mod.rs`** —
  `ferris-api/src/customization/mod.rs:476` (`mod export;`). The file is 592
  lines: permission gate, fieldtype/permlevel policy, five axum handlers, two
  mapping helpers and an inline `fieldtype_tests` module (lines 482-591) —
  logic, not declaration. Module §2 says `mod.rs` declares children and the
  public surface only. Proposed split: `policy.rs` (gate + fieldtype rules),
  `handlers.rs` (axum), keep `mod.rs` as re-exports.
- **F8 [P2] Compatibility alias contradicts the greenfield rule** —
  `ferris-api/src/core_doctypes.rs:1`
  Quote: ``//! Compatibility alias for [`crate::doctypes`].``
  `AGENTS.md` §5: "Rename,
  move, split or delete freely. No aliases … do not carry compatibility code."
  The alias is not dead: six modules import it
  (`panel/{events,layout,settings,notifications}.rs`,
  `panel/tests.rs`, `router/base_methods/tests.rs:56`). Proposed fix: update the
  six call sites to `crate::doctypes` and delete the file.
- **F9 [P2] The same core error becomes a different metadata error on each path** —
  `ferris-api/src/app_metadata/validate.rs:740`
  (`        Error::Validation(ValidationError::Required(_)) => MetadataErrorKind::MissingField,`)
  versus `ferris-api/src/app_metadata/apply.rs:589`
  (`        Error::Validation(_) => MetadataErrorKind::InvalidFormat,`). A
  `ValidationError::Required` reported by `validate_app_doctype` during
  validation is `MissingField`; the same error surfacing during apply is
  `InvalidFormat`. Two copies of `core_error` (735 and 578) with different
  mappings and no test pinning either. Fix: one mapping function in
  `app_metadata/types.rs`, used by both.
- **F10 [P2] Doc-comments justify a public surface with a crate that no longer exists** —
  `ferris-api/src/customization/mod.rs:13`
  Quote: ``//! `DocStoreApi`) calls the same functions in-process, so SSR and hydrate cannot``
  The module claims the `read_*`/`save_*`/`remove_*` functions are `pub` so
  `ferris-web`'s `DocStoreApi` can call them in-process; the tree has
  `ferris-web-shared`/`ferris-web-ui` only, and no `DocStoreApi` exists
  (`grep -rn "DocStoreApi"` finds only this comment and
  `store/meta.rs:63`). The only consumer is `ferris-api/src/router/routes.rs`.
  Either restore the seam or lower the visibility and delete the rationale.
- **F11 [P2] App validation runs twice, in two crates** —
  `ferris-api/src/app_metadata/validate.rs:144` calls
  `ferris_schema::validate_app_doctype` per declaration, then `apply.rs:170`
  calls `try_register_app_doctype`, which re-runs the same checks
  (`registry/validate.rs:35-111,122-131`). The second run is a deliberate
  TOCTOU defense (documented at `registry/validate.rs:30-34`), but the first
  run is not free: it also validates link filters against the registry
  (`registry/validate.rs:190-226`) and reports them with the file path, which
  the register-time run cannot do. Keep both, but name the second
  "revalidate under the lock" so the duplication is not mistaken for dead code.

### P3

- **F12 [P3] `doctype_metas()` does not return every DocType** —
  `ferris-api/src/doctypes/registry.rs:67` registers
  `Document Naming Rule Condition` outside the list, and line 71 registers
  `Tag Link`; the test compensates by pushing both names by hand
  (`doctypes/tests.rs:27-28`). The name promises the full catalogue. Rename to
  `visible_doctype_metas()` or return the full set and mark hidden entries.
- **F13 [P3] `SYSTEM_FIELDS` and `SYSTEM_COLUMNS` are independent lists** —
  `app_metadata/types.rs:50` lists five fields a fixture may not set;
  `ferris-schema/src/doctype_columns.rs:37` lists the eight physical system
  columns. They answer different questions, but nothing links them, so
  `amended_from`/`workflow_state`/`name` are silently writable by a fixture
  until the engine rejects them. Add a comment pointing at the engine list, or
  derive the fixture list from it.
- **F14 [P3] A same-named `effective_meta` facade inside `ferris-api`** —
  `store/meta.rs:11` forwards to `ferris_schema::effective_meta`,
  `lib.rs:102` re-exports it, and `app_metadata/apply.rs:390` calls
  `crate::effective_meta`. It adds nothing and makes it ambiguous, when reading
  the apply path, whether the merge is local or schema's.
- **F15 [P3] The reserved-name catalogue is a hand-maintained mirror** —
  `doctypes/tests.rs:31` asserts every declaration is in
  `RESERVED_DOCTYPE_NAMES` (`ferris-schema/src/registry/reserved.rs:23`). The
  test is the right guard, but the list duplicates the declarations and has to
  be edited in a different crate for each new framework DocType. Generate it
  from a manifest, or keep the test as the only contract and say so in
  `reserved.rs`.

### What is already correct and must not be disturbed

- `SchemaRegistry::insert_meta` (`registry/store.rs:72-105`) is a real single
  choke point: standard fields and canonical fieldtypes land together with the
  three indexes, with a documented lock order.
- `effective_meta` (`registry/stored.rs:499-521`) is the **one** merge of
  custom fields, setters, runtime `DocPerm` and `Custom DocPerm`, and the cache
  generation/invalidations (`customization/mod.rs:310-341`) are careful.
- `app_metadata::apply` validates the whole bundle before the first write and
  reports every problem with its file; the `create`-by-default fixture rule and
  its tests (`app_metadata/tests.rs:377-413`) are load-bearing behavior.
- `doctype_admin::delete` refuses a referenced DocType and a non-empty table
  without `force` (`delete.rs:328-352`); the tests pin both.
- `doctypes/tests.rs` reads the **global** registry, not the builders, so a
  builder that never registers fails the suite.

## 5. Duplication and overlapping ownership

Concrete pairs, all read:

| Concept | Owner A | Owner B | Owner C |
|---|---|---|---|
| Custom field storage | `ferris-schema/src/customization/mod.rs:29` (`tab_custom_field`) | `ferris-schema/src/doctypes/customization.rs:28` (`tabCustomField`) | `ferris-api/src/store/customization_bridge.rs:53` (the mirror) |
| Property setter storage | `customization/mod.rs:30` (`tab_property_setter`) | `doctypes/customization.rs:70` (`tabPropertySetter`) | same bridge, `:206` |
| Declaration normalization | `ferris-schema/src/registry/store.rs:72-78` | `ferris-api/src/app_metadata/apply.rs:211-222` | `ferris-document/src/doctypes/store.rs:306-314` |
| Schema-write authorization | `ferris-api/src/customization/mod.rs:61` (engine) | `ferris-api/src/doctype_admin.rs:41` (role) | `doctype_admin/delete.rs:200` (role, copy) |
| DocType name catalogue | the builders (`doctypes/*`, `ferris-schema/doctypes/*`, macros) | `ferris-schema/src/registry/reserved.rs:23` | runtime `Origin` (`registry/store.rs:17`) |
| `Error` → metadata kind | `app_metadata/validate.rs:735` | `app_metadata/apply.rs:578` | — |
| Metadata rows that name a DocType | `doctype_admin/delete.rs:56` (cleanup) | the crate that defines the table | — |

The pattern: `ferris-schema` defines the concept twice (store + DocType), and
`ferris-api` adds a bridge and a second set of rules on top. That is the
fragmentation this front exists to report.

## 6. Proposed target structure

1. **One customization representation.** Keep
   `tab_custom_field`/`tab_property_setter` as the only persisted rows. Make
   `Custom Field`/`Property Setter` DocTypes either (a) declared with the same
   physical table and column names, so no bridge is needed, or (b) removed from
   the DocType catalogue and served only by `/api/customization/*`. Delete
   `store/customization_bridge.rs` in the same change.
2. **One normalization function.** `ferris_schema` publishes
   `prepare_app_doctype(app, meta) -> Result<DoctypeMeta>` (trim, module,
   standard fields, canonical fieldtypes, field validation). `app_metadata`
   calls it; `normalized_meta` disappears; `DoctypeStore::load_into_registry`
   calls it too.
3. **One authorization seam.** A single `ensure_can_manage_schema` living next
   to the permission engine; `ensure_can_customize`, `doctype_admin::create`,
   `update` and `delete` all call it. The duplicated `require_admin` goes away.
4. **Metadata references are published, not hard-coded.** Each subsystem
   exports the `(table, column)` pairs that name a DocType;
   `doctype_admin::delete` iterates the registry. Move the function itself
   beside the DDL generator in `ferris-document`; `ferris-api` keeps only the
   route.
5. **Provenance.** Add `Origin::Stored` and one boot entry point in the
   composition root that (1) registers compiled declarations, (2) applies app
   bundles, (3) mirrors/reads stored rows — in that order, in one function.
6. **Layout.** `doctype_admin/mod.rs` + `doctype_admin/delete/mod.rs` +
   `doctype_admin/delete/tests.rs`; split `customization/mod.rs` into
   `policy.rs`, `handlers.rs` and a declaration-only `mod.rs`; delete
   `core_doctypes.rs` and update its six callers.
7. **Wire projection stays where it is**: `effective_meta` + `dyn_meta` in
   `ferris-schema`, localization in `ferris-api/src/doc_meta.rs`. Do not add a
   third projection.

Expected effect: this front publishes one metadata pipeline instead of three
partial ones, and a future metadata table no longer requires editing the HTTP
layer.

## 7. Risks and open questions

- **Product decision needed for F1:** does the Desk's generic `Custom Field`
  form have to stay? The bridge exists only because it did. Removing it is a
  UI-visible change, not just a refactor.
- **`Origin::Stored`** changes the answer for an app that redeclares an
  operator-created DocType. That is a policy decision (operator wins, or app
  wins) that cannot be settled inside this slice.
- **The `CLEANUP` list may contain tables that no longer exist** (Kanban,
  Calendar, Report). `delete_where` tolerates a missing table
  (`delete.rs:401-404`), so the list can rot silently; a registry makes the
  staleness visible.
- **App bundle validation depends on the live registry**, which is
  process-global. Running two tests or two hosts in one process needs the
  `test_support::process_lock` the tests already use
  (`app_metadata/tests.rs:106`); this is not verified outside tests.
- **Not verified:** whether the host applies every enabled plugin world's
  bundle on every boot before `sync_registry` (the ordering F4 depends on).
  That call site is in `ferris-server`/`ferris-cli`, outside this front; I did
  not trace it beyond `router/build.rs:222` and `plugin_world.rs:258`.
- **Not run:** no build, test or `cargo check`; the compile-level claims are
  read, not measured. Line counts are `wc -l` results from this audit.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/app_metadata/apply.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/app_metadata/load.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/app_metadata/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/app_metadata/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/app_metadata/types.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/app_metadata/validate.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/customization/export.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/customization/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/customization/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctype_admin/delete.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctype_admin/delete/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/constants.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/dashboards.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/data.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/desk.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/registry.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/support.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/system.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-api/src/doctypes/tests.rs
