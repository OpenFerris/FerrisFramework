# ferris-schema/registry-customization-2 — architecture audit

Status: audit only. No production code was changed. No build, test, `git` or
`cargo` command was run.

## 1. Scope

22 files, 5,153 lines, all under `FerrisCore/ferris-schema/` (one integration
test under `tests/`). The slice is the **declaration + merge** half of the
schema crate:

- the DocType declarations for customization (`Customize Form`, `Custom Field`,
  `Property Setter`, `Custom DocPerm`, `Custom Translation`, `Navbar Settings`),
  form metadata (actions, links, permission types, tours), the `Domain` table,
  the `Workspace` family and the DocTypes the workspace links to;
- the readers that project stored `DocType Action`/`DocType Link`/`Permission
  Type` rows and the `effective_meta` merge (`registry/stored.rs`);
- the app-declaration gate (`registry/validate.rs`), the reserved-name list
  (`registry/reserved.rs`) and the link-filter grammar
  (`registry/link_filters.rs`);
- the shared physical table definition and the schema-version derivation
  (`migration/schema.rs`);
- the `FieldMeta`/`RolePermission` builders and the rule-language tests.

`ferris-schema` is `default = ["native"]`; `contract` and `fieldtype`/`rules`
compile without a database. This slice is entirely behind `native`
(`src/lib.rs:29-48`). The crate is the Core dependency of the Framework Desk,
the server, the WASM host and every vertical; `ferris-server` composes it.

The three questions this front was opened with, answered here:

1. **Is the customization merge owned once?** The *merge* is one function
   (`effective_meta`, `registry/stored.rs:499`), but its **input is split across
   two live stores** — `tab_custom_field`/`tab_property_setter` (read by the
   merge) and `tabCustomField`/`tabPropertySetter` (the DocTypes the Desk
   writes) — and a bridge in **another crate** keeps them in sync. See F1.
2. **Who owns DDL generation?** `doctype_columns.rs` generates document-table
   DDL; `migration/runner.rs` is a consumer that turns those statements into
   numbered migrations; `migration/schema.rs` owns the table name, system
   columns, system indexes and version. The two customization tables are the
   exception: their DDL is hand-written in `customization/mod.rs` and is not a
   migration. See F1/F2/F4.
3. **Layout rule.** `doctypes/`, `registry/`, `builders/`, `migration/` and
   `customization/` are compliant (`mod.rs` + children). `rules.rs` + `rules/`
   is a violation (F5); the same pattern in `doctype_columns` and
   `report_filters` is reported by the sibling front (`registry-customization-1`
   R2/R3) and confirmed here.

## 2. Published API surface

Items published by this slice and their consumers (found by `rg`):

| Item | Defined | Consumers |
|---|---|---|
| `doctype_metas`, `register_doctypes`, one `*_meta()` per DocType | `doctypes/mod.rs:37-63`, `doctypes/all.rs:20,84` | `ferris-api/src/doctypes/mod.rs:49` (host catalogue); `ferris-auth/src/workspaces.rs:78`; `ferris-report/src/http.rs:1233` (test); `tests/doctypes_registration.rs` |
| `effective_meta` | `registry/stored.rs:499` | `ferris-api/src/lib.rs:102` (re-export), `router/doctype.rs:73`, `doc_meta.rs:36` |
| `dyn_meta`, `dyn_meta_json` | `registry/stored.rs:534,555` | `ferris-api/src/doc_meta.rs:40`; `ferris-wasm/src/host_impl/docstore.rs:584` |
| `doc_actions`, `doc_links`, `permission_types`, `global_actions` | `registry/stored.rs:340,374,404,356` | `ferris-api/src/doc_meta.rs:126,228`; `ferris-api/src/action.rs:444`; `ferris-api/src/router/action.rs:33` |
| `validate_app_doctype`, `try_register_app_doctype` | `registry/validate.rs:235,245` | `ferris-api/src/app_metadata/validate.rs:144`, `.../apply.rs:170` |
| `is_reserved_doctype_name` | `registry/reserved.rs:159` | `ferris-api/src/doctype_admin.rs:38`; every vertical's `doctypes` test |
| `normalize_link_filters`, `validate_link_filters` | `registry/link_filters.rs:102,188` | `ferris-api/src/store/crud.rs:132`, `doctype_admin.rs:148` |
| `document_table`, `document_columns`, `document_indexes`, `schema_version`, `is_indexable_column` | `migration/schema.rs:14,32,91,65,106` | `doctype_columns.rs:31`; `ferris-document/src/engine/read.rs:115`; `ferris-api/src/doctype_admin.rs:102` |
| `classify_index`, `DeclaredIndex` | `migration/schema.rs:133,123` | only `runner.rs:188` (`#[cfg(test)]`) and `types.rs:294` (`json_indexed_fields`, no production caller) |
| `FieldMeta` builders | `builders/field_meta.rs` | every declaration in `ferris-schema` (e.g. `doctypes/workspace.rs:64`), the `#[doctype]` macro, the verticals |
| `RolePermission` | `builders/role_permission.rs:14` | `doctypes/workspace.rs:3`; re-exported from `lib.rs:51` |

`builders/role_permission.rs` is a single-purpose builder; `registry/mod.rs` and
`doctypes/mod.rs` declare children only (compliant roots).

## 3. Internal structure map

```
FerrisCore/ferris-schema/src/
  builders/            mod.rs 43 | field_meta 479 | role_permission 150
  customization/       mod.rs 897 | properties 334 | view_config 201 | tests/mod 518
  doctypes/            mod.rs 66 | all 88 | consts 6 | customization 205 | domain 30
                       form_meta 332 | system 50 | tests 94 | workspace 344
                       workspace_assets 194 | (geo/modules/permissions/scripting/views elsewhere)
  migration/           mod.rs 31 | schema 141 | runner 246 | tests 429
  registry/            mod.rs 33 | link_filters 289 | reserved 173 | stored 943 | validate 247
  rules/               tests.rs 210   (+ ../rules.rs 894)          <- mixed pattern
  tests/builders.rs    92
```

`customization/mod.rs` holds five process-global caches, two `Column` table
definitions, the two DTO structs and the whole store (F1/F4; the god-module
split is the sibling front's R1). `registry/stored.rs` is 943 lines but is
cohesive: four stored-metadata readers, one projection and one merge.

Logical flow of the merge:

```
DocStore write (ferris-api/store/crud.rs)
  └─ if Custom Field | Property Setter → customization_bridge::sync_after_write
                                              └─ CustomizationStore (tab_custom_field / tab_property_setter)
read: effective_meta (stored.rs:499)
  ├─ cached? (customization META_CACHE, keyed by Db::id + name + generation)
  ├─ CustomizationStore::apply      (custom fields + property setters)
  ├─ runtime_docperms               (tabDocPerm, SELECT *)
  └─ custom_docperm::apply          (tabCustomDocPerm, merge_rules)
```

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P0 | duplication | `FerrisCore/ferris-schema/src/customization/mod.rs:29` | `Custom Field`/`Property Setter` have two live storage locations, bridged in `ferris-api`. | One table per concept; delete the bridge. |
| F2 | P1 | duplication | `FerrisCore/ferris-schema/src/migration/schema.rs:106` | Declared-index classification has two owners with different verdicts. | Delete `classify_index`/`DeclaredIndex`; one rule. |
| F3 | P1 | dead-code | `FerrisCore/ferris-schema/src/doctypes/customization.rs:12` | `Customize Form` is a declared Single whose values no code consumes. | Delete it or make the customization module read it. |
| F4 | P2 | layering | `FerrisCore/ferris-schema/src/customization/mod.rs:359` | The two customization tables bypass `doctype_columns` and the migration runner. | Add them as a core migration / derive from declarations. |
| F5 | P2 | fragmentation | `FerrisCore/ferris-schema/src/rules.rs:894` | `rules.rs` + `rules/` mixed layout. | Rename to `rules/mod.rs`. |
| F6 | P2 | docs-drift | `FerrisCore/ferris-schema/src/doctypes/system.rs:9` | Doc comment says registration is pending; it is registered. | Delete the stale paragraph. |
| F7 | P2 | duplication | `FerrisCore/ferris-schema/src/registry/stored.rs:43` | Column lists hand-mirror the DocType declarations. | Derive them from the declaration; test parity. |
| F8 | P2 | test-gap | `FerrisCore/ferris-schema/src/doctypes/tests.rs:13` | No test that every declared fieldtype is canonical. | Assert `fieldtype::canonical` over `doctype_metas()`. |
| F9 | P2 | dead-code | `FerrisCore/ferris-schema/src/builders/role_permission.rs:141` | Builder cannot set two rights the rule type carries. | Add `set_user_permissions`/`apply_to_all_doctypes`. |
| F10 | P2 | error-handling | `FerrisCore/ferris-schema/src/customization/mod.rs:506` | `set_property` deletes then inserts without a transaction. | Wrap in one transaction / upsert on a unique key. |
| F11 | P2 | error-handling | `FerrisCore/ferris-schema/src/customization/mod.rs:686` | A custom field colliding with a compiled field is silently dropped. | Reject at write time with a typed error. |
| F12 | P2 | coupling | `FerrisCore/ferris-schema/src/registry/stored.rs:503` | Cache invalidation on re-registration is a caller obligation; one caller skips virtual DocTypes. | Invalidate inside `insert_meta`, or document + cover it. |
| F13 | P3 | i18n | `FerrisCore/ferris-schema/src/customization/view_config.rs:84` | User-facing error strings are Spanish; the crate is English. | Move to the catalogue or use English. |
| F14 | P3 | naming | `FerrisCore/ferris-schema/src/registry/stored.rs:32` | Table names hardcoded instead of `document_table`. | Derive from the DocType name. |
| F15 | P3 | docs-drift | `FerrisCore/ferris-schema/src/builders/field_meta.rs:407` | `unique()` documents a JSON-expression index that no longer exists. | Rewrite the doc for the column-only rule. |
| F16 | P3 | docs-drift | `FerrisCore/ferris-schema/src/doctypes/all.rs:49` | "never carries a dangling target" is false for `Country`/`Domain`. | Fix the comment (registration order is not a guarantee). |
| F17 | P3 | dead-code | `FerrisCore/ferris-schema/src/builders/field_meta.rs:479` | Builder catalogue covers ~20 of `FieldMeta`'s 45 fields. | Add the properties the merge applies, or document the gap. |

### P0 / P1 detail

- **F1 [P0] `Custom Field` and `Property Setter` are written to one table and
  read from another, bridged outside the owning crate** —
  `FerrisCore/ferris-schema/src/customization/mod.rs:29`
  Quote: `const CUSTOM_FIELD: &str = "tab_custom_field";`

  Second evidence — `FerrisCore/ferris-schema/src/doctypes/customization.rs:28`
  Quote: `    DoctypeMeta::new("Custom Field", BUILD_MODULE)`
  (`document_table("Custom Field")` is `tabCustomField`, `migration/schema.rs:14-22`.)

  Third evidence — `FerrisCore/ferris-api/src/store/customization_bridge.rs:9`
  Quote: ``//! storage locations, one of them unread.``

  Why: the two schemas do not agree. The canonical table has
  `doctype`/`fieldname` (`customization/mod.rs:226,229`), the DocType has
  `dt`/`fieldname` (`doctypes/customization.rs:35,40`); the setter has
  `doctype`/`fieldname` (`:248-250`), the DocType has
  `doc_type`/`field_name` (`:76,82`). The DocType carries columns the canonical
  table has no place for — `link_filters` (`:44`), `in_list_view` (`:57`),
  `in_standard_filter` (`:58`), `is_custom_field` (`:60`) — and the bridge
  converts three of them into property setters and drops `is_custom_field`; the
  declared `doc_name` (`:80`) has no destination at all, so a value a user can
  type is silently ignored. Both writes are separate transactions
  (`customization_bridge.rs:20-23`), so a failed mirror leaves the DocType row
  in place and the canonical row absent. Every other customization DocType shows
  the correct pattern: `Custom DocPerm` is one table and one reader
  (`custom_docperm.rs:131,257`). Two live stores for one concept is exactly the
  P0 "duplicated source of truth"; `ferris-api/src/doctype_admin/delete.rs:64-88`
  has to clean four tables because of it.
  Fix: keep one table. Preferred: make `Custom Field`/`Property Setter` the
  storage (declare the missing columns, read with `document_table`) and delete
  `tab_custom_field`/`tab_property_setter` plus
  `ferris-api/src/store/customization_bridge.rs`; alternative: make the DocTypes
  read-only projections over the canonical rows and remove them from the
  workspace. Either way, one writer, one schema.

- **F2 [P1] The published index classifier disagrees with the generator that
  actually runs** — `FerrisCore/ferris-schema/src/migration/schema.rs:106`
  Quote: `pub fn is_indexable_column(field: &str) -> bool {`
  Quote (next line): `    document_columns().iter().any(|c| c.name == field)`

  Second evidence — `FerrisCore/ferris-schema/src/doctype_columns.rs:338`
  Quote: `        if index.fields.is_empty() || !index.fields.iter().all(|field| indexable.contains(field)) {`

  Why: `is_indexable_column` only knows the eight system columns, so
  `classify_index` returns `Unsupported` for an index over a declared field.
  `doctype_columns::create_doc_type_statements` builds `indexable` from the
  system columns **and every declared column** (`doctype_columns.rs:259-260,299`)
  and does create that index. `schema.rs:3-5` claims to be the one place every
  DDL path derives "columns and indexes" from, and `migration/mod.rs:29` exports
  the classifier as public API; today its only consumers are a `#[cfg(test)]`
  builder (`runner.rs:170-188`) and `DoctypeMeta::json_indexed_fields`
  (`types.rs:290-303`), which can only ever return an empty list because
  `DeclaredIndex::JsonField` "is never returned" (`schema.rs:121-127`). So the
  documented rule, the tested rule and the applied rule are three different
  things.
  Fix: delete `classify_index`, `DeclaredIndex` and `json_indexed_fields`; move
  the "which declared index materializes" decision into one function used by
  `create_doc_type_statements`, and update `schema.rs`'s module doc to say it
  owns the table/columns/system indexes only.

- **F3 [P1] `Customize Form` is a declared, workspace-linked Single that nothing
  reads** — `FerrisCore/ferris-schema/src/doctypes/customization.rs:12`
  Quote: `    DoctypeMeta::new("Customize Form", BUILD_MODULE)`

  Why: the declaration advertises per-DocType form settings — `image_field`,
  `max_attachments`, `allow_copy`, `quick_entry`, `track_changes`
  (`:17-21`) — and `workspaces.rs:40,171` links it into the Build workspace, but
  no code consumes those values. Negative proof:
  `rg -n "Customize Form|customize_form" FerrisCore FerrisFramework -g '*.rs'`
  returns only the declaration (`doctypes/customization.rs:11-12`), the
  registration (`all.rs:7,23`; `doctypes/mod.rs:9,40`), the reserved list
  (`registry/reserved.rs:45`), the workspace link (`workspaces.rs:40,171`), the
  singles test (`doctypes/tests.rs:44`) and doc comments in
  `ferris-api/src/customization/mod.rs:1,21`. The real "Customize Form" surface
  is `/api/customization/*` (`ferris-api/src/customization/mod.rs`), which reads
  and writes `tab_custom_field`/`tab_property_setter` directly and never the
  Single. A user can fill the form, get `201`, and change nothing — the silent
  success the repository treats as a defect.
  Fix: delete the DocType (and its workspace link), or have the customization
  module read and apply `track_changes`/`allow_copy`/`quick_entry` through a
  property-setter bridge so the row has an effect.

### P2 / P3 detail

- **F4 [P2]** The two customization tables are the only DocType-shaped tables
  whose DDL is not generated by `doctype_columns` and not registered as a
  migration: `customization/mod.rs:359` —
  `        db.ensure_table(CUSTOM_FIELD, &custom_field_table()).await?;` — with
  hand-written `Column` lists (`:224-253`). Consequence: their schema has no
  checksum/version, and a fresh `ferris migrate` creates them only as a side
  effect of applying customizations or of the first read
  (`stored.rs:510`, `CustomizationStore::init`). Fix: derive the two tables from
  the DocType declarations once F1 lands, or register their creation as a
  hand-authored migration below `schema_version::BASE`.
- **F5 [P2]** `rules.rs:894` — `mod tests;` — coexists with `src/rules/`
  (which holds only `tests.rs`). The same defect exists for
  `doctype_columns.rs:505` and `report_filters.rs:442` (sibling front R2/R3).
  Fix: rename each `Name.rs` to `Name/mod.rs`; no logic moves.
- **F6 [P2]** `doctypes/system.rs:9` still says
  ``//! Registration is pending in `doctypes/all.rs`/`doctypes/mod.rs` (outside this``
  while `doctypes/all.rs:68` registers `deleted_document_meta()`. The paragraph
  (`:9-13`) is stale; delete it.
- **F7 [P2]** `registry/stored.rs:43` —
  `const ACTION_COLUMNS: &[&str] = &[` — plus `LINK_COLUMNS` (`:71`) and
  `PERMISSION_TYPE_COLUMNS` (`:80`) hand-mirror the declarations in
  `doctypes/form_meta.rs:22-174,184-212,221-241`. Adding a field to the DocType
  creates the column but the reader silently omits it (it is not selected and
  not projected), so the wire payload loses the field with no error. Fix: build
  the select list from `get_doctype("DocType Action").fields` (minus system
  columns) or add a parity test that every declared scalar field is in the list.
- **F8 [P2]** `doctypes/tests.rs:13` is the only declaration assertion — fields
  non-empty and module known. Nothing checks that a declared `fieldtype` is in
  `FIELDTYPES`; registration canonicalizes and silently leaves an unknown name
  (`registry/store.rs:75-77`), and only `create_doc_type_statements` fails, at
  migrate/boot. One `FieldMeta { fieldtype: "Dat" }` passes the unit suite. Fix:
  loop `doctype_metas()` and assert `fieldtype::canonical(&f.fieldtype)` is
  `Some` for every non-empty field.
- **F9 [P2]** `builders/role_permission.rs:141` —
  `    pub fn build(self) -> PermissionRule {` — ends the builder without
  `set_user_permissions` or `apply_to_all_doctypes`, both of which
  `PermissionRule` carries and `registry/stored.rs:477,480` reads from DocPerm
  rows. A compiled DocType therefore cannot declare a right the persisted path
  can express, and `Custom DocPerm` does not declare the two columns either. Fix:
  add both methods (or one generic `right(name)`), and the matching fields on
  `custom_docperm_meta`.
- **F10 [P2]** `customization/mod.rs:506` calls `delete_property_setter` and
  then `INSERT` at `:515` as two statements with no transaction. A failed insert
  loses the previous value; a concurrent `effective_meta` can observe the gap.
  Fix: one transaction, or a unique key on `(doctype, fieldname, property)` and
  an upsert.
- **F11 [P2]** `customization/mod.rs:686` — `                continue;` — the
  merge silently skips a `Custom Field` whose `fieldname` already exists in the
  compiled meta, and no test covers that branch. A runtime "add field" for an
  existing name returns success and does nothing (the bridge's property setters
  are the only effect). Fix: reject the duplicate at `add_custom_field` with a
  typed error, and test it.
- **F12 [P2]** `registry/stored.rs:503` reads the effective-meta cache before
  loading anything; invalidation only happens from customization writers.
  `register_doctype`/`insert_meta` (`registry/store.rs:72-105`) never invalidates,
  so a re-registration with different fields keeps serving the old payload. The
  one runtime registrar compensates for non-virtual DocTypes only —
  `ferris-api/src/app_metadata/apply.rs:178` `        if !desired.is_virtual {`
  — so a changed **virtual** DocType stays stale. Fix: invalidate in
  `insert_meta` (one line) instead of relying on each caller.
- **F13 [P3]** `customization/view_config.rs:84,97,114,138,162-165,184` return
  Spanish prose (`"«{value}» no es una vista: usa {}"`) from a server crate whose
  every other error is English; the Desk localizes through the i18n catalogue.
  Fix: move these to catalogue keys or make them English.
- **F14 [P3]** `registry/stored.rs:32-34` hardcode `tabDocTypeAction`,
  `tabDocTypeLink`, `tabPermissionType` (and `custom_docperm.rs:131`
  `tabCustomDocPerm`) instead of `document_table(...)`. A rename of the DocType
  leaves the reader on the old table. Fix: derive them.
- **F15 [P3]** `builders/field_meta.rs:407-410` documents `unique()` as
  "otherwise over a JSON expression (`json_extract(data, '$.field')` …)" — the
  `data` blob is gone (ADR 0001) and no such index is emitted. Fix: state the
  column-only rule.
- **F16 [P3]** `doctypes/all.rs:49` —
  `        // to them, so a fresh registry never carries a dangling target)` —
  is contradicted by the file itself: `Workspace Link.only_for` links `Country`
  (`workspace.rs:192`) but `country_meta()` is registered at `all.rs:72`, after
  `workspace_link_meta()` at `:57`; `Domain` (`workspace.rs:107,249`) is
  registered at `:70`. Registration never validates link targets, so the
  sentence overstates the guarantee. Fix: say that targets are registered in the
  same call, not that ordering prevents dangling links.
- **F17 [P3]** `builders/field_meta.rs` stops at `no_copy` (`:479`); the merge
  applies many more (`properties.rs:121` `"mandatory_depends_on" => field.mandatory_depends_on = none_when_empty(value),`
  and ~30 siblings). A property a runtime setter can set has no compile-time
  builder, so a declaration must construct `FieldMeta` literally. Fix: add the
  missing fluent setters or document the literal-struct escape hatch.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Bridge / drift |
|---|---|---|---|
| `Custom Field` row | `customization/mod.rs:29` (`tab_custom_field`) | `doctypes/customization.rs:28` (`tabCustomField`) | `ferris-api/src/store/customization_bridge.rs:53` |
| `Property Setter` row | `customization/mod.rs:30` (`tab_property_setter`) | `doctypes/customization.rs:70` (`tabPropertySetter`) | same, `:206` |
| "Customize form" responsibility | `doctypes/customization.rs:12` (Single) | `ferris-api/src/customization/mod.rs` (`/api/customization/*`) | none; the Single is inert (F3) |
| Columns of `DocType Action` | `doctypes/form_meta.rs:22-174` | `registry/stored.rs:43-70` | manual (F7) |
| System column names | `migration/schema.rs:32-43` | `doctype_columns.rs:37-46` (`SYSTEM_COLUMNS`) | manual; a new system column must be added twice |
| Declared-index rule | `migration/schema.rs:133` (`classify_index`) | `doctype_columns.rs:337-340` | two verdicts (F2) |
| `Custom Field` shape | `customization::CustomField` (`:262`) | `registry::FieldMeta` (`types.rs:191`) + the DocType fields | three shapes, one bridge (F1) |
| Reserved names | `doctypes/*` declarations | `registry/reserved.rs:23-142` | deliberate pre-registration defense, guarded by `registry/tests.rs:409-419` |
| Table DDL | `doctype_columns.rs` (generator) | `migration/runner.rs:170` (`#[cfg(test)] create_table_statements`, JSON-index shape) | tests exercise a generator production no longer uses; same as sibling front R4 |

Two related observations, kept out of the finding list because they sit in a
sibling front: `DoctypeMeta::json_indexed_fields` (`types.rs:290`) always
returns empty, and `registry/stored.rs:534` caches a `DynMeta` built from
whatever `meta` the caller passes under a key that does not record whether that
meta was the effective one.

## 6. Proposed target structure

```
FerrisCore/ferris-schema/src/
  doctypes/
    mod.rs                    declares children + re-exports only
    customization.rs          Custom DocPerm (+ Custom Field/Property Setter only if they own storage)
    system.rs                 Deleted Document (stale "pending" paragraph removed)
    ...
  customization/
    mod.rs                    cache statics + Store over the ONE table; no Column literals
    properties.rs             unchanged
    view_config.rs            unchanged (messages localized)
    tests/mod.rs
  doctype_columns/
    mod.rs                    (was doctype_columns.rs)
    tests.rs
  rules/
    mod.rs                    (was rules.rs)
    tests.rs
  report_filters/
    mod.rs                    (was report_filters.rs)
    tests.rs
  migration/
    mod.rs
    schema.rs                 table name + system columns + system indexes + version
    runner.rs                 one consumer of doctype_columns
  registry/
    mod.rs  stored.rs  reserved.rs  validate.rs  link_filters.rs  store.rs  types.rs  standard.rs
```

Moves and visibility changes:

1. **One customization store.** Delete the `CUSTOM_FIELD`/`PROPERTY_SETTER`
   table constants and the hand-written `Column` lists; read/write
   `document_table("Custom Field")` / `document_table("Property Setter")` with
   the fields declared in `doctypes/customization.rs` (add `link_filters`,
   `in_list_view`, `in_standard_filter`; drop `is_custom_field` or give it a
   reader; drop `doc_name`). Delete
   `ferris-api/src/store/customization_bridge.rs`, the bridge calls in
   `ferris-api/src/store/crud.rs:284,331,418`, and the duplicate clean-up in
   `doctype_admin/delete.rs:64-88`.
2. **One index rule.** Delete `classify_index`, `DeclaredIndex`,
   `is_indexable_column`'s public export and `json_indexed_fields`; move the
   "declared index over a real column" decision next to
   `create_doc_type_statements` (or into `schema.rs` with a signature that takes
   the `DoctypeMeta`). `migration/schema.rs` keeps the table name, system
   columns, system indexes and the version function.
3. **Delete `Customize Form`** and its workspace link, or make it a real Single
   the customization module reads. Do not leave a third surface.
4. **Customization DDL under `migration`**: either derive the tables from the
   unified DocTypes (preferred, falls out of 1) or register
   `create_customization_tables` as a hand-authored migration so the checksum
   guard covers it.
5. **Layout**: rename the three mixed pairs to `Name/mod.rs` + `Name/tests.rs`.
   No `pub` surface changes; the `lib.rs` re-export paths stay.
6. **Builders**: add the two missing `RolePermission` rights and the missing
   `FieldMeta` setters the merge already applies. Keep `builders/mod.rs` as the
   only public re-export.

## 7. Risks and open questions

- **Not verified by compilation or tests.** This phase is read-only; every
  claim is from source. In particular F2's two-verdict claim rests on reading
  `classify_index` and `create_doc_type_statements`, not on a failing test.
- **Migration cost of F1 is the blocker.** Removing `tab_custom_field` /
  `tab_property_setter` touches `ferris-api` (bridge, CRUD, delete, fixtures,
  export), the CLI (`plugin_world.rs:609`), the Desk's `Custom Field` list and
  `FerrisDocs` (`configuracion/apps.md`, `cli/migrate.md`). Ferris is greenfield
  `0.x`, so the target structure moves the rows into the DocType tables and
  drops the shadow tables in the same change; the owner must confirm whether a
  deployed bench has rows worth exporting first.
- **`Custom Field` "add a field to an existing DocType" semantics.** The DocType
  path can target a field name that already exists; the merge ignores it (F11).
  Frappe uses that case to override a standard field. If that is intended, the
  bridge's property setters are the feature and the duplicate-skip must be
  documented, not "fixed" into an error.
- **Native vs virtual DocTypes and the cache (F12).** The invalidation contract
  is documented for customization writes only. If `register_doctype` is ever
  called after a read in the same process for a *compiled* DocType (the
  `#[doctype]` macro's `OnceLock` makes this unlikely), the stale entry is a
  correctness bug, not just a virtual-DocType edge.
- **Who reads `global_actions` / the stored tables in the WASM host?** The host
  projects `DynMeta` through `dyn_meta_json`; the stored readers assume the
  `document_type` column filter. A plugin that writes `DocType Action` rows with
  an empty `document_type` is served by `global_actions` (tested in
  `stored.rs:799-818`), so the contract is clear, but the pairing of "a row with
  no type" and "a global action" is not stated in `AGENTS.md` §2.
- **Severity of F3.** Kept at P1 because the inert Single is workspace-linked and
  user-visible; if the owner treats the `/api/customization` surface as the only
  "Customize Form" and the DocType as documentation, it is a P2 dead declaration.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/builders/field_meta.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/builders/role_permission.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/customization/properties.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/customization/view_config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/customization/tests/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/all.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/consts.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/customization.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/domain.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/form_meta.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/system.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/workspace.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctypes/workspace_assets.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/migration/schema.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/link_filters.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/reserved.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/stored.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/registry/validate.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/rules/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/tests/builders.rs
