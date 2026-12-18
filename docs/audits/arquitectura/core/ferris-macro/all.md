# ferris-macro/all — architecture audit

## 1. Scope

`FerrisCore/ferris-macro` is the proc-macro crate of the base workspace: four
attribute macros (`#[doctype]`, `#[workflow]`, `#[permission]`, `#[job]`) that
turn a Rust struct into (a) the struct itself, (b) a `ferris_schema::DoctypeMeta`
literal registered in the global registry, (c) a `ferris_document::Document`
impl, and (d) registration helpers.

- 18 files, 2872 lines (matches the front manifest).
- Dependencies: `syn`, `quote`, `proc-macro2` only
  (`/home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/Cargo.toml:17-20`).
  The crate has **no compile-time edge** to `ferris-core`, `ferris-schema` or
  `ferris-document`; every such type is named only inside `quote!` output.
- Consumers: `ferris-document` (dev-dependency,
  `.../ferris-document/Cargo.toml:33-34`), `ferris-jobs`
  (`.../ferris-jobs/Cargo.toml:36`), `ferris-cli`
  (`.../ferris-cli/Cargo.toml:105`). All three are `[dev-dependencies]`, and
  every use site is a test:
  `ferris-document/tests/doctype_macro.rs:12,269,301` (`#[doctype]`),
  `:224` (`#[permission]`), `ferris-cli/src/main.rs:180` inside
  `#[cfg(test)] mod workflow_macro_tests` (`#[workflow]`),
  `ferris-jobs/tests/macro_job.rs:15,25` (`#[job]`).
- `grep -rn "#\[doctype" /home/stvll/environments/rust/ferris/FerrisFramework`
  → no matches. No production DocType in either workspace is declared with the
  macro; the shipped doctypes are built with `DoctypeMetaBuilder`
  (`ferris-schema/src/doctypes/*.rs`).

Answer to the front's question, in one line: the expansion is **thin on shape**
(it emits `ferris_schema::DoctypeMeta` / `FieldMeta` / `IndexMeta` and
`ferris_core::PermissionRule` struct literals, so field *names and types* are
compiler-checked), but it carries **four hand-maintained vocabularies and one
duplicate ruleset** that are not derived from the enums they mirror; two of the
vocabularies have already drifted.

## 2. Published API surface

The crate exports nothing but the four entry points (a proc-macro crate cannot;
`lib.rs:9-12`). Everything each macro injects is public API of the *user's*
module:

| Macro | Generated items | Consumer (grep) |
|---|---|---|
| `doctype` (`lib.rs:31`) | the struct with `#[field]`/`#[key]` stripped; `fn __ferris_doctype_meta_<T>()`; `impl T { fn ferris_register_doctype() -> &'static DoctypeMeta }`; `impl Document for T`; `impl ChildDocument for T` | `FerrisCore/ferris-document/tests/doctype_macro.rs:12,269,301` |
| `workflow` (`lib.rs:41`) | `fn register_<snake>_workflow()`; `impl T { fn register_workflow() }` | `FerrisFramework/ferris-cli/src/main.rs:180` (test module) |
| `permission` (`lib.rs:51`) | `fn register_<snake>_permission() -> ferris_core::Result<()>`; `impl T { fn register_permission() }` | `FerrisCore/ferris-document/tests/doctype_macro.rs:224` |
| `job` (`lib.rs:61`) | `impl T { fn job(payload: ferris_core::Value) -> ferris_jobs::Job }` | `FerrisFramework/ferris-jobs/tests/macro_job.rs:15,25` |

The generated code names `ferris_core`, `ferris_schema` and `ferris_document`
by absolute path (`doctype.rs:402,461,474`; `permission.rs:102-107`;
`workflow.rs:124-132`). `ferris-document` re-exports `async_trait`, `chrono`,
`serde_json` and `Db` for this purpose (`ferris-document/src/lib.rs:23-28`) but
**not** `ferris_core`/`ferris_schema`, so every consuming crate must declare
those two dependencies itself.

## 3. Internal structure map

```
lib.rs                    66   four entry points; expands + maps Err to compile_error
args.rs                   26   re-exports the parsed attribute types
  args/doctype.rs        259   DoctypeArgs, IndexDef, IndexType, naming_type parser
  args/in_flags.rs        78   macro_rules! doctype_in_flags! — 9 DocType in_* flags
  args/job.rs             43   JobArgs
  args/permission.rs     156   PermissionRule (shared with #[doctype]) + PermissionArgs
  args/workflow.rs       198   WorkflowArgs, WorkflowState, WorkflowTransition
doctype.rs               581   #[doctype] expansion: metas, Document/ChildDocument impls
  doctype/permissions.rs  60   PermissionRule -> ferris_core::PermissionRule literal
  doctype/validation.rs  114   Document::validate body (reqd, Select, Email, Phone, URL)
field.rs                 488   FieldDef (38 props), #[field] parsing, Rust-type inference
  field/field_type.rs    177   FieldType enum + from_name/as_str (46 names)
  field/tests.rs         113   round-trip list (46 names, hard-coded again)
job.rs                    48   #[job] expansion
permission.rs            142   #[permission] expansion + PERMISSION_ACTIONS (14 names)
util.rs                  111   parse_condition, to_snake_case
  util/tests.rs           55   grammar + snake_case tests
workflow.rs              157   #[workflow] expansion, StateStyle mapping
```

What is already single-sourced and must not be disturbed: `InFlags`
(`args/in_flags.rs:19-66`) generates the parser and the `DoctypeMeta`
initialiser from one list; `perm_consts` is computed once and reused by both
`DoctypeMeta.permissions` and `Document::permissions()`
(`doctype.rs:189,400,492`); `parse_condition` has one implementation shared by
`#[workflow]` and `#[permission]` (`util.rs:28`, called at
`workflow.rs:89` and `permission.rs:87`).

## 4. Findings

| ID | Sev | Type | Evidence | Problem | Fix |
|---|---|---|---|---|---|
| F1 | P1 | duplication | `ferris-macro/src/field/field_type.rs:121` | A second fieldtype vocabulary, missing `Widget` | Derive the list from `ferris_schema::fieldtype`, or add a parity test |
| F2 | P1 | duplication | `ferris-macro/src/permission.rs:27` | A second permission-action list, missing `Select`/`SetUserPermissions` | Validate against `ferris_core::permissions::Permission` |
| F3 | P1 | duplication | `ferris-macro/src/doctype.rs:504` | Generated `validate()` duplicates and diverges from the real validator, and is never called | Delete the body; delegate to `ferris_document::validation` |
| F4 | P1 | layering | `ferris-macro/src/permission.rs:106` | `#[permission]` is a second writer of the global engine, bypassing `doc_type_policy` caps | Emit a `PermissionRule` and translate with `doc_type_policy` |
| F5 | P2 | duplication | `ferris-macro/src/field.rs:475` | `FieldDef` mirrors 38 of `FieldMeta`'s 51 properties; 12 are unreachable | Generate from a property table, or document the subset as a feature |
| F6 | P2 | coupling | `ferris-macro/src/doctype.rs:402` | Expansion names three crates the macro has no edge to, no `__private` bridge | Add a `ferris_document::__private` re-export module |
| F7 | P2 | dead-code | `ferris-macro/src/doctype.rs:218` | `IndexType` is cast to `i32` that nothing reads | Delete `IndexType`/`type =` or make the runner honour it |
| F8 | P2 | error-handling | `ferris-macro/src/field.rs:316` | Explicit `type = "Data"` is silently replaced by inference | Track "type was declared" separately |
| F9 | P2 | layering | `ferris-macro/src/job.rs:39` | A Core macro emits a Framework type; priority ladder re-encodes the enum | Move `#[job]` to `ferris-jobs` |
| F10 | P2 | error-handling | `ferris-macro/src/workflow.rs:49` | Unknown `doc_status`/`style` degrade silently | Reject at expansion time |
| F11 | P2 | fragmentation | `ferris-macro/src/lib.rs:22` | All four modules with children exist as both `X.rs` and `X/` | Rename to `X/mod.rs` |
| F12 | P2 | test-gap | `ferris-document/tests/doctype_macro.rs:12` | No production consumer, so drift is invisible | Declare at least one shipped doctype with the macro, or deprecate it |
| F13 | P3 | docs-drift | `ferris-macro/src/field/tests.rs:7` | Empty "(ampliado en , F1)" reference; dangling `///.` | Rewrite the comments |
| F14 | P3 | dead-code | `ferris-macro/src/doctype.rs:510` | `get_field` re-serialises the whole document per field | Read one property per call |
| F15 | P3 | naming | `ferris-macro/src/doctype.rs:71` | `module` defaults to `"core"`; default series is the first 3 letters | Require `module`; derive a longer series |

- **F1 [P1] The fieldtype vocabulary is a second definition and has already drifted** — `/home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/field/field_type.rs:121`
  Quote: `            _ => return None,`
  `ferris-schema` owns the canonical list and resolves it directly from the array
  (`.../ferris-schema/src/fieldtype.rs:156`), so a name is legal everywhere else as
  soon as it is added there. The macro instead repeats the names in an enum, in
  `from_name` (72-123), in `as_str` (127-176) and again in
  `field/tests.rs:11-63`, and the list stops one short of the canonical one:
  `/home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/fieldtype.rs:86`
  Quote: `    "Widget",`
  Consequence: `#[field(type = "Widget")]` is a compile error although the
  registry accepts it (`registry/validate.rs:174` points callers at
  `FIELDTYPES`), the builder catalogue offers it (`fieldtype.rs:134-143`) and
  the Desk renders it. A legitimate declaration cannot be expressed through the
  macro, and the duplicated test list locks the gap in.

- **F2 [P1] The permission-action list is a second definition and has already drifted** — `/home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/permission.rs:27`
  Quote: `    "Report", "Import", "Export", "Manage",`
  `Permission` has sixteen variants and the engine's row translator iterates
  fifteen of them (`ferris-core/src/permissions/policy.rs:120-136`), including
  `/home/stvll/environments/rust/ferris/FerrisCore/ferris-core/src/permissions/permission.rs:32`
  Quote: `    Select,`
  and `SetUserPermissions` (`:36`). `PERMISSION_ACTIONS`
  (`permission.rs:25-28`) omits both, so `#[permission(actions = ["Select"])]`
  and `[..., "SetUserPermissions"]` are rejected at compile time while the same
  rights are expressible through `#[doctype(permissions = [{ select = true }])]`
  (`args/permission.rs:30,83`). The list also *adds* `Manage`, the one action
  `doc_type_policy` deliberately never emits (`policy.rs:115-119`).

- **F3 [P1] The generated `validate()` is a second validation ruleset, it diverges, and nothing calls it** — `/home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/doctype.rs:504`
  Quote: `            fn validate(&self) -> ferris_core::Result<()> {`
  The write path serialises the document and goes straight to the engine
  (`.../ferris-document/src/crud.rs:50` Quote: `    let stored = DocumentEngine::new(db.clone())`),
  and the engine validates through the canonical dispatcher
  (`engine/write/insert.rs:662`, `update.rs:333`, `docstatus.rs:156` →
  `validation/mod.rs:17`). `Document::validate` has a no-op default
  (`document/mod.rs:45`); the macro's body is exercised only by
  `tests/doctype_macro.rs:111,114`. It has already diverged from the canonical
  rules in both directions:
  - a required field holding `""` passes the macro
    (`doctype/validation.rs:28` Quote:
    `                if __ferris_fields.get(#field_name).map_or(true, |value| {`)
    and fails the engine
    (`validation/mod.rs:24` Quote:
    `    if field_meta.reqd && (value.is_null() || value.as_str().is_some_and(str::is_empty)) {`);
  - a `Select` with no `options` rejects every value in the macro
    (`doctype/validation.rs:61` Quote:
    `                                let valid = [#(#valid_values),*];`)
    and accepts every value in the engine
    (`validation/rules.rs:92` Quote:
    `            if !valid_options.is_empty() && !valid_options.iter().any(|o| o == select_value) {`).
  The macro body also ignores `max_length`, `min_value`/`max_value`, `Link`,
  `Currency`, `Int`, `Percent`, `Rating`, `Duration`, date and attachment
  rules. Two implementations of "what is valid" is exactly the split the
  target architecture forbids; the dead one is the narrower one.

- **F4 [P1] `#[permission]` is a second permission translator that bypasses the capability gate** — `/home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/permission.rs:106`
  Quote: `                ferris_core::permissions::Resource::new(#resource, "*"),`
  The canonical translation is `doc_type_policy` (`ferris-core/src/permissions/policy.rs:235`),
  the only place that drops `Submit`/`Import`/`Export` when the DocType disallows
  them (`policy.rs:271` Quote: `        if !caps.submittable {`), skips
  `permlevel != 0` rows and reinterprets `if_owner`. The macro builds the
  `PolicyStatement` by hand, installs it into the process-global engine
  (`permission.rs:127-130`) — the same cell the API's boot install overwrites
  wholesale (`ferris-api/src/authz/install.rs:180` Quote:
  `    set_global_engine(engine);`, after building the statements with
  `doc_type_policy` at `install.rs:85`). A `#[permission]` grant therefore lives
  in a cell with two writers and no reconciliation: installed before the authz
  install it is discarded, installed after it dodges the capability gate.
  Concretely, `#[permission(actions = ["Submit"])]` on a non-submittable doctype
  installs a grant the row translator would have stripped
  (`policy.rs:271-273`), while the same declaration made before boot installs
  nothing at all. A permission rule has two owners and they answer differently,
  depending on ordering.

- **F5 [P2] `FieldDef` is a mirror struct, and the mirror is silent on new properties** — `ferris-macro/src/field.rs:16-55` vs `ferris-schema/src/registry/types.rs:191-264`. The literal is compile-checked for the 38 properties it names, but `..Default::default()` (`field.rs:480`) means a property added to `FieldMeta` is silently unsupported by `#[field]`. Twelve are already unreachable, and four of them are enforced by the engine today: `link_filters` (`types.rs:200`), `set_only_once` (`:224`), `mandatory_depends_on` (`:243`, enforced at `validation/mod.rs:158`), `mask` (`:263`). `r#virtual` is not defaulted but hard-coded: `field.rs:475` Quote: `                r#virtual: false,` — a `#[doctype]` field can never be a Frappe virtual DocField.
- **F6 [P2] Expansions require three direct dependencies and the crate offers no private bridge** — `ferris-macro/src/doctype.rs:402` Quote: `                let meta = ferris_schema::DoctypeMeta {`. `ferris-document` re-exports `chrono`/`serde_json`/`async_trait` for generated code (`lib.rs:23-28`) but not `ferris_core`/`ferris_schema`, so a downstream crate that depends only on `ferris-document` cannot compile the expansion. The conventional fix is a `#[doc(hidden)] pub mod __private` in `ferris-document` re-exporting the three crates.
- **F7 [P2] `IndexType` is dead metadata** — `ferris-macro/src/doctype.rs:218` Quote: `            let index_type = idx.index_type as i32;`. `IndexMeta.index_type` (`registry/types.rs:276`) is written by the macro and by tests only; no reader exists in either workspace (`grep -rn "\.index_type"` → writers and test fixtures only), and `classify_index` reads `fields`/`unique` only (`migration/schema.rs:133-140`). The attribute advertises six index kinds (`args/doctype.rs:199-207,239-247`) that nothing creates.
- **F8 [P2] An explicit `type = "Data"` cannot be expressed** — `ferris-macro/src/field.rs:316` Quote: `        if def.fieldtype == FieldType::Data {`. `Data` is both the enum's zero and the "not declared" marker, so `#[field(type = "Data")] pub enabled: bool` is re-inferred as `Check` against the author's explicit declaration.
- **F9 [P2] A Core proc-macro emits a Framework type** — `ferris-macro/src/job.rs:39` Quote: `            pub fn job(payload: ferris_core::Value) -> ferris_jobs::Job {`. `ferris-jobs` lives in FerrisFramework; the expansion can only compile in a crate that depends on it, and the tier thresholds (`job.rs:25-30`: 20/10/-10) re-encode `JobPriority`'s discriminants (`ferris-jobs/src/job.rs:14-17`). A fifth tier added there is invisible here.
- **F10 [P2] Silent enum fallbacks in `#[workflow]`** — `ferris-macro/src/workflow.rs:49` Quote: `                _ => quote!(ferris_core::DocStatus::Draft),`. A typo (`doc_status = "Sumitted"`) silently produces a Draft state and `style = "warn"` silently becomes Default (`workflow.rs:153`), while the same crate rejects an unknown fieldtype (`field.rs:123`), action (`permission.rs:56`) and naming type (`doctype.rs:112`) with a hard error.
- **F11 [P2] Every module with children violates the layout rule** — `ferris-macro/src/lib.rs:22` Quote: `pub(crate) mod args;` while `src/args.rs` and `src/args/` both exist; likewise `doctype.rs:9-10` + `doctype/`, `field.rs:11` + `field/`, `util.rs:110-111` + `util/`. Four of the seven modules hide their location; the fix is `args/mod.rs`, `doctype/mod.rs`, `field/mod.rs`, `util/mod.rs` with no content change.
- **F12 [P2] The whole crate is exercised only by tests** — `ferris-document/tests/doctype_macro.rs:12` Quote: `#[doctype(` is the only `#[doctype]` in either workspace; `#[permission]` and `#[workflow]` appear only in test modules and `#[job]` only in `ferris-jobs/tests/macro_job.rs`. Nothing in the shipped product proves the expansion against a real DocType, which is why F1/F2/F3 survived.
- **F13 [P3] Doc-comment rot** — `ferris-macro/src/field/tests.rs:7` (`/// (ampliado en , F1): the field type is validated at parse`), `util/tests.rs:37` (same empty parenthetical), `doctype/validation.rs:18` (a `///.` line left by a reflow).
- **F14 [P3] `get_field` serialises the document per call** — `doctype.rs:510-515`, the exact cost the validation generator removed (`doctype/validation.rs:14-18`).
- **F15 [P3] Defaults that guess** — `doctype.rs:71` registers an undeclared module as `"core"`, and `doctype.rs:77-86` derives the naming series from the first three letters of the DocType name.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| Legal fieldtype names | `ferris-schema/src/fieldtype.rs:42-90` (`FIELDTYPES`) + `:151` (`canonical`) | `ferris-macro/src/field/field_type.rs:72-123` | Drifted (Widget) |
| Permission action names | `ferris-core/src/permissions/permission.rs:13-38` | `ferris-macro/src/permission.rs:25-28` | Drifted (Select, SetUserPermissions) |
| Permission translation | `ferris-core/src/permissions/policy.rs:235-307` | `ferris-macro/src/permission.rs:101-110` | Diverges on caps/permlevel |
| Field validation | `ferris-document/src/validation/mod.rs:17-99` (called by the engine) | `ferris-macro/src/doctype/validation.rs:19-89` (called by nobody) | Duplicated, divergent |
| Field property set | `ferris-schema/src/registry/types.rs:191-264` | `ferris-macro/src/field.rs:16-55` | Subset, silent on additions |
| Index kinds | `ferris-schema/src/migration/schema.rs:121-140` (classification) | `ferris-macro/src/args/doctype.rs:199-247` | Macro's `index_type` is unread |
| Naming strategy names | `ferris-schema/src/contract/meta/naming.rs:31-67` | `ferris-macro/src/doctype.rs:96-121` | In sync (10/10), untied |
| Workflow doc status / style | `ferris-core` `DocStatus`, `ferris-document/src/workflow/mod.rs:16-25` | `ferris-macro/src/workflow.rs:46-50,145-154` | In sync, silent fallback |

The two "in sync" rows are still single-edit hazards: nothing forces them to
stay in sync, and the first two rows prove that the hazard is real.

## 6. Proposed target structure

```
ferris-macro/
  lib.rs                 four entry points, no logic
  args/
    mod.rs               re-exports only
    doctype.rs  in_flags.rs  job.rs  permission.rs  workflow.rs
  expand/
    mod.rs
    doctype.rs           meta + Document/ChildDocument impls only
    doctype/permissions.rs
    workflow.rs
    permission.rs
    job.rs               (or moved to FerrisFramework/ferris-jobs)
  util.rs                parse_condition, to_snake_case
```

Changes, in order of value:

1. **Delete `field/field_type.rs`.** Validate `type = "…"` with
   `ferris_schema::fieldtype::canonical` (add `ferris-schema` as a
   `[dev-dependencies]` entry and a parity test if a build-time dependency from
   a proc-macro crate is unwanted). Carry the canonical `&'static str` straight
   into `FieldMeta.fieldtype`; `as_str` disappears with the enum.
2. **Validate actions against `Permission`.** Same mechanism: a dev-dependency
   parity test over `Permission::all()`
   (`ferris-core/src/permissions/permission.rs:52`) or a direct match.
3. **Delete the generated `validate()` body.** Keep the trait default, let the
   engine's `validate_field` be the only validator. If a controller hook is
   wanted, it must *call* `validate_field` for every field of the registered
   meta, not re-implement five rules.
4. **Re-express `#[permission]` as data.** Emit a `ferris_core::PermissionRule`
   literal and translate it with `doc_type_policy` at registration time, so
   caps, `permlevel` and `if_owner` keep one implementation.
5. **Move `#[job]` to `ferris-jobs`,** or emit through
   `ferris_document::__private::ferris_jobs`; either way Core stops naming a
   Framework crate. Add `#[doc(hidden)] pub mod __private` to `ferris-document`
   re-exporting `ferris_core`, `ferris_schema` and `ferris_jobs`.
6. **Mechanical layout pass:** `args/mod.rs`, `doctype/mod.rs`, `field` removed,
   `util/mod.rs`.

## 7. Risks and open questions

- Whether the macro should exist at all is outside this slice: no shipped
  DocType uses it, while `DoctypeMetaBuilder` covers the same metadata with a
  smaller surface. A decision to deprecate would make findings F1-F15 moot;
  a decision to keep it should come with the parity tests above.
- Making `ferris-macro` depend on `ferris-schema`/`ferris-core` (host build) is
  the cheapest way to kill the vocabularies, but it enlarges every macro build
  and pulls `serde` into the proc-macro graph. The parity-test alternative keeps
  the graph small but reintroduces the "two lists" shape with a guard.
- `Document::validate` may be an intended public controller hook for typed
  users; the trait doc (`document/mod.rs:44`) does not say who calls it. If it
  is a hook, the macro must delegate to the canonical validator and the engine
  should call it on the typed path.
- `#[permission]`'s two failure modes (F4) are latent today (test-only use): the
  grant either disappears when the authz install replaces the engine or
  bypasses the caps gate when it is installed afterwards. If the macro is kept,
  this is the finding to fix first: it is an authorization divergence, not a
  cosmetic one.
- Not verified: no build, test or clippy run was performed (audit rules), so
  every "would not compile / would compile" statement is a reading of the
  source, not a compiler result.

## Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/args.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/doctype.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/field.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/job.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/permission.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/util.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/workflow.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/args/doctype.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/args/in_flags.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/args/job.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/args/permission.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/args/workflow.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/doctype/permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/doctype/validation.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/field/field_type.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/field/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-macro/src/util/tests.rs
