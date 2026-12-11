# ferris-schema/contract + crate root — architecture audit

## 1. Scope

`FerrisCore/ferris-schema` is the schema crate: the DocType registry, the DDL
generator, the migration engine, the conditional-expression language and — the
subject of this front — the **canonical wire contract** plus the root modules
that decide what is compiled when.

Front `core-schema-meta`: **35 files, 8 319 lines** (27 of them under
`src/contract/`). The crate has two compile tiers (`Cargo.toml:17-32`):

| Tier | Members | Consumers |
|---|---|---|
| always | `contract`, `fieldtype`, `rules` | `ferris-desk-core` and every wasm build (`default-features = false`), `ferris-web-shared` |
| `native` (default on) | `builders`, `custom_docperm`, `customization`, `doctype_columns`, `doctypes`, `migration`, `registry`, `report_filters`, `search`, `workspaces` | `ferris-api`, `ferris-document`, `ferris-auth`, and nine framework crates |

Dependency edges into the crate (from `Cargo.toml` files): `ferris-api`,
`ferris-document`, `ferris-auth`, `ferris-web-shared` (no default features),
`ferris-desk-core` (no default features), and in the framework `ferris-server`,
`ferris-cli`, `ferris-wasm`, `ferris-appd`, `ferris-report`, `ferris-print`,
`ferris-email`, `ferris-files`, `ferris-website`, `ferris-integrations`.

The front asks three questions: (a) is `contract` the single published surface
or do internals leak through it, (b) is each of the style / theme / layout / desk
contracts owned once, (c) is `rules.rs` (894 lines) a leaf that must be split.

Short answers: **(a) no** — the contract is one of *three* maintained copies of
the same wire shapes, and for two feeds the server writes hand-built JSON that
never touches the contract types; **(b) no** — style, theme and layout each have
a second owner, and desk is the only one that is genuinely single-owner;
**(c) it is not a leaf at all** (it has `rules/tests.rs`), so by the layout rule
it must become `rules/mod.rs`.

## 2. Published API surface

### 2.1 Flat re-exports (`contract/mod.rs:41-74`)

| Published item | Kind | Consumer (grep) |
|---|---|---|
| `DynMeta`, `DynField`, `DynIndex`, `DocView`, `DashboardView`, `DocumentFormat`, `PermissionMatrix`, `Connections` | metadata wire | `ferris-api/src/router/doctype.rs:13`, `ferris-api/src/doc_meta.rs` |
| `Meta::from_serde_meta` (native) | projection | `ferris-schema/src/registry/stored.rs:541` |
| `ListRequest`, `ApiResponse`, `Filter`, `FilterOp`, `or_groups` | list wire + one shared grouping rule | `ferris-document/src/filters.rs:107` (`or_groups`) |
| `StyleSpec`, `DashboardStyle`, `DashboardConfig`, `DashboardSettings*`, `MAX_*` | appearance/geometry | `ferris-api/src/ui.rs:180-182`, `ferris-api/src/dashboard_settings.rs` |
| `Placement`, `Sizing`, `GridSize`, `normalize`, `placement_of` (via `layout`) | grid rules | `ferris-api/src/dashboard_layout/layout.rs:91` (the only Rust call site of `normalize`) |
| `DeskModule`, `DeskIcon`, `DeskLayout`, `NotificationFeed`, `DeskSearchHit`, `WorkspaceBlocks` | desk feeds | `ferris-api/src/panel/*`, `ferris-api/src/desk/*`; `DeskSearchHit` has **no Rust consumer** (see F8) |
| `ThemeSpec`, `builtin_themes`, `light_theme`, `dark_theme` | theme feed + palette data | `ferris-api/src/themes.rs:25,61`; `ferris-core/src/themes.rs` composes the extras |
| `SiteSettings` | install presentation | `ferris-api/src/site.rs:19` |
| `WebUser` | session identity | **none in-tree** (see F2) |
| `ActivityEntry`, `Assignment`, `Attachment`, `Share`, `EngagementPage`, `LikeState`, `Customization`, `ExportScope` | document side feeds | `ferris-document`, `ferris-api/src/collab.rs`, `ferris-api/src/customization/*` |
| `AppUi`, `Dashboard`, `DashboardLayout`, `WidgetDef`, `WidgetInstance`, `Website`, `UiExtension` | UI-extension feed | `ferris-api/src/ui.rs`; the Desk reads the same feed through a hand-written mirror (F1) |

### 2.2 Root modules (`lib.rs`)

| Item | Gate | Consumer |
|---|---|---|
| `rules::{evaluate, evaluate_with, rule_value, RuleContext, RuleError, RuleValue}` | always | `ferris-api/src/app_metadata/validate.rs:514`, `form_tours.rs:195`, `ferris-document/src/validation/mod.rs:14`, `ferris-desk-core/src/rules.rs:58` |
| `fieldtype::{FIELDTYPES, NON_STORED_FIELDTYPES, canonical, is_known, is_layout, describe}` | always | `ferris-api/src/aggregate.rs:857`, `app_metadata/apply.rs:217`, `ferris-document/src/doctypes/store.rs:307`, `engine/support/shape.rs:327` |
| `registry::*` re-exports (`lib.rs:63-69`: `register_doctype`, `get_doctype`, `effective_meta`, `DoctypeMeta`, `FieldMeta`, …) | native | 152 × `register_doctype`, 91 × `get_doctype`, 78 × `DoctypeMeta` across both repos |
| `doctype_columns::{field_column, child_table_columns, create_doc_type_statements, alter_add_columns}` | native | `ferris-document`, `ferris-api/src/data/*` |
| `search::{ensure_statements, upsert, remove, search}` | native | document engine (`TABLE = "_ferris_search"`) |
| `report_filters::{parse_declarative_filters, validate_filter_values}` | native | `ferris-report`, `ferris-api` |
| `custom_docperm::{has_custom_permission, has_custom_permission_on, apply, merge_rules}` | native | `ferris-api/src/authz`, metadata resolution |
| `workspaces::{build_workspace, geo_workspace, register_workspaces}` | native | host boot (`register_workspace_catalog`) |

`lib.rs` publishes a small, deliberate surface: everything except `contract`,
`fieldtype` and `rules` is `#[cfg(feature = "native")]`, and the native types are
re-exported at the root so callers never write `ferris_schema::registry::…`. That
part of the target architecture holds.

## 3. Internal structure map

```
src/
  lib.rs                        69   feature gate + root re-exports
  fieldtype.rs                 302   vocabulary + catalogue (leaf, inline tests)
  rules.rs                     894   expression language; HAS child `rules/tests.rs`
  custom_docperm.rs            301   Custom DocPerm fold-in
  doctype_columns.rs           505   FieldMeta -> Column; HAS child `doctype_columns/tests.rs`
  report_filters.rs            442   Report.filters parser; HAS child `report_filters/tests.rs`
  search.rs                    215   `_ferris_search` DDL/DML per dialect
  workspaces.rs                222   Build + GEO workspace declarations
  contract/
    mod.rs                     107   module list, flat re-exports, pretty_identifier
    activity.rs                108   timeline
    collaboration.rs           125   assignment/attachment/share
    customization.rs           165   custom fields + property setters (+ WorldCustomization)
    desk.rs                    657   sidebar, layout, workspace blocks, notifications, events
    engagement.rs              108   likes, counts, DocComment
    identity.rs                 90   WebUser
    layout.rs                  437   grid constants, Placement/Sizing, placement_of, normalize
    list.rs                    307   ListRequest/ApiResponse/Filter/FilterOp/or_groups/filters_json
    routes.rs                   81   DeskRoute + slugify + desk_routes_for
    site.rs                     36   SiteSettings
    style.rs                   473   StyleSpec/DashboardStyle/DashboardConfig + overlay/clamped
    theme.rs                   257   ThemeSpec + built-in palettes
    meta/
      mod.rs                    36   module list + re-exports
      dyn_meta.rs              305   DynMeta + from_serde_meta + offers_create
      field.rs                 144   DynField, DynIndex
      naming.rs                 95   NamingType + resolve/is_engine_owned
      permissions.rs           102   DynPermissionRule, CustomPermissionGrant, PermissionMatrix
      relations.rs             163   DynDocAction, DynDocLink, Connections
      view.rs                  343   CollectionView, DocView, DashboardBinding, DashboardView
      tests.rs                 459   wire-level tests
    ui/
      mod.rs                    27   module list + re-exports
      dashboard.rs              74   Dashboard, DashboardLayout(+Payload)
      feed.rs                   99   UiFeed, AppUi, UiExtension, revision_of, NATIVE_DASHBOARD_OWNER
      website.rs                21   Website, WebsiteRoute
      widget.rs                233   WidgetDef, WidgetInstance, WidgetParam, GridSize, widget_instances
      tests.rs                 317   wire-level tests
```

Layout compliance inside the front: `contract/meta` and `contract/ui` correctly
use `Name/mod.rs` + fragments; every other contract file is a leaf with inline
tests. The `Name.rs` + `Name/` mixing is limited to the three root files in F7.

Wiring: `contract` is pure `serde` + `std` and compiles with
`default-features = false`; the only `ferris-*` type in the tier is
`rules::rule_value`, behind `#[cfg(feature = "native")]` (`rules.rs:107-121`).
That purity is real and must not be disturbed — it is what keeps `sqlx` out of
the wasm hydrate graph. The weakness is not internal leakage but *external*
duplication (below).

What is already correct (do not disturb): the wire-name tests pin `"read"`,
`"items"`, `"type"`, `"value-type"`, snake_case `DocView`/`ActivityKind` and the
`ExportScope` spelling; `DynMeta::from_serde_meta` goes through serde rather than
a field-by-field copy so the endpoint and the SSR path cannot take different
code paths; `DashboardStyle::gap` is the single place the gap default is written
(`style.rs:217`); `NamingType::resolve` is the single place "undeclared" is
decided (`naming.rs:76`); `or_groups` is shared with `ferris-document`
(`filters.rs:107`); `pretty_identifier` is shared with `ferris-api`.

## 4. Findings

### 4.1 P1

- **F1 [P1] The Desk consumes a hand-written TypeScript mirror, so the contract's compile-error guarantee covers only the Rust pair** — `FerrisCore/ferris-schema/src/contract/mod.rs:6`
  Quote: `//! deserializes them) cannot drift: a field rename becomes a compile error on`
  Why: the "both sides" in that sentence are `ferris-api` and `ferris-web`. `ferris-web` no longer exists, and the shipped client does not consume these types at all: `ferris-desk-web/src/app/types.ts:2` says `Wire shapes of the Desk feeds, mirrored from the Core contract.`, and `types.ts:15` explains `They live here, and not in \`bindings/\`, because ts-rs does not export`. So a rename of e.g. `WidgetInstance::span` is a four-place edit (`contract/ui/widget.rs`, `ferris-api`, `ferris-core/src/ui_extensions/specs.rs`, `types.ts` + `grid.ts`) with nothing tying the non-Rust copies together. AGENTS.md §3 says types come from `bindings/` generated by `ts-rs`; they do not.
  Fix: derive `ts-rs` on every contract struct and import `@bindings/*`; delete the `types.ts` mirror and its `parse*` shims (keeping the tolerant parse policy as a `bindings`-level helper).

- **F2 [P1] `WebUser` is not the identity the server writes; the session body is a JSON literal and nothing consumes the contract type** — `FerrisCore/ferris-schema/src/contract/identity.rs:2`
  Quote: `//! \`GET /api/auth/session\` (\`ferris_auth::UserStore::public_json\`).`
  Why: `ferris-api/src/session/support.rs:161` defines `pub(super) fn public_user(user: &ferris_core::User) -> Value` and builds the body with `Value::from(serde_json::json!({ "id": user.id, "email": …, }))` (`:162`), duplicating the field list a second time at `support.rs:189-201` for the welcome variant. `grep -rn "WebUser" --include='*.rs' FerrisCore FerrisFramework` outside this crate returns **nothing**, so `identity.rs` is a picture of the wire, not the wire. The same shape is then re-declared again in `types.ts:23`. A field renamed here has no effect anywhere.
  Fix: make `public_user` return `contract::WebUser` (or serialize it from a `Value` built once), and let the welcome variant be `#[serde(flatten)]` + an extra key; add a decode test on the server side.

- **F3 [P1] The built-in theme palette has two owners and the contract's copy is the stale one the Desk must discard** — `FerrisCore/ferris-schema/src/contract/theme.rs:44`
  Quote: `//! offline fallback — so there is no second copy to drift.`
  Why: there is a second copy and it already drifted. `contract/theme.rs:58` declares light `--background` as `oklch(1 0 0)`; the Desk's real palette is `ferris-desk-web/src/styles/tokens.css:36` `--background: oklch(0.981 0.004 85)` (porcelain/copper, ADR 0010), and `--primary` differs the same way (`theme.rs:64` `oklch(0.228 0.013 107.4)` vs `tokens.css:42` `oklch(0.545 0.155 38)`). The client confirms it: `ferris-desk-web/src/app/theme.tsx:85` — `reference Leptos palette for \`ferris-web\`; injecting it here would repaint` — and skips built-in vars. The guard the doc relies on (`theme.rs:18`, "`ferris-web/tests/design_system.rs` fails if either side drifts") points at a deleted crate and test; `find . -name 'design_system*'` outside `node_modules` finds nothing. `GET /api/themes` therefore serves a palette the only shipped client throws away, and any third-party consumer applying it paints the retired colours.
  Fix: one owner. Either generate `tokens.css` from the contract and keep a real guard test, or make the built-ins carry ids/labels only and let the stylesheet own the values; delete the dangling `design_system` reference either way.

- **F4 [P1] The grid rules are owned twice: `contract/layout.rs` and a hand port in the SPA** — `FerrisCore/ferris-schema/src/contract/layout.rs:13`
  Quote: `//! compile against, instead of being mirrored per side. A clamp that only one`
  Why: the mirror is exactly what happened. `ferris-desk-web/src/components/dashboard/grid.ts:20` is `/* Grid math (port of contract::layout)                                       */`, carrying its own `COLUMN = 48` (`layout.ts:15`), `MAX_COLUMNS`, `MAX_ITEMS`, `MAX_ROWS`, `DEFAULT_ROWS`, `GRID_SCALE`, plus `gridSizeForKind`, `resolveSizing`, `placementOf`, `normalizeWidgets` and `firstFreeSlot` — a re-implementation of `for_kind`/`resolve`/`placement_of`/`normalize`/`first_free_slot`. The only Rust consumer of `normalize` is `ferris-api/src/dashboard_layout/layout.rs:91`, so the "both sides compile against it" premise does not hold for the product UI.
  Fix: one implementation. Either export layout through the Desk's wasm handle and delete `grid.ts`'s math, or declare the server the only normalizer and make the client render-only.

- **F5 [P1] Style precedence and the style ceilings are owned twice (contract/style.rs + the `ferris-core` spec twin)** — `FerrisCore/ferris-schema/src/contract/style.rs:94`
  Quote: `    /// This is the *one* place the precedence between a widget instance, its`
  Why: `ferris-core/src/ui_extensions/specs.rs:127` implements the same `overlay` over the same seven fields, `specs.rs:148` the same `clamped`, and the module carries its own ceilings named as mirrors: `MAX_BORDER_WIDTH_SPEC = 8`, `MAX_RADIUS_SPEC = 32`, `MAX_PADDING_SPEC = 64`, `MAX_GAP_SPEC = 64` (`specs.rs:162-166,245`). Its own doc calls it "the spec-side twin of the contract's rule" (`specs.rs:123-125`). Two precedence rules that must agree by hand: changing a fallback or a ceiling in one silently grants a different appearance for the same declaration, which is the exact failure the contract doc says it exists to prevent.
  Fix: the registry should store `contract::StyleSpec`; if `ferris-core` may not depend upward, move the shared structs down into `ferris-core` and re-export them from `contract`, and delete the twin.

- **F6 [P1] `UiExtension.slot` publishes a slot mechanism the product Desk does not implement (contradicts ADR 0007)** — `FerrisCore/ferris-schema/src/contract/ui/feed.rs:31`
  Quote: `    /// The host slot this extension binds to, e.g. \`form.toolbar.right\`,`
  Why: `AppUi.extensions` (`feed.rs:72`) is serialized by `ferris-api/src/ui.rs` and duplicated in `ferris-core/src/ui_extensions/specs.rs:28-33`, but the Desk's feed has no `extensions` member (`grep -rn "extensions" ferris-desk-web/src/app/types.ts` is empty) and no slot mount exists (`grep -rn "form.toolbar\|shell.sidebar\|list.before_table" ferris-desk-web/src` is empty). AGENTS.md §3 states the slot anchors are "deliberately not ported (ADR 0007)" and forbids reintroducing `shell.*` / `form.toolbar.*` / `form.*` / `list.*`. The contract therefore instructs app authors to declare an extension no shipped client mounts — a published API that lies, which is worse than a missing one.
  Fix: drop `extensions`/`UiExtension` from the feed and the descriptor (the supported surfaces are app pages, dashboards/code widgets and the declared `form.view`, as `view.rs:79-85` already says), or mark it reserved and stop emitting it.

### 4.2 P2

| ID | Type | Evidence | Problem | Fix |
|---|---|---|---|---|
| F7 | fragmentation | `rules.rs:894`, `report_filters.rs:442`, `doctype_columns.rs:505` | All three declare `#[cfg(test)] mod tests;` while living as `Name.rs`, with sibling dirs `src/{rules,report_filters,doctype_columns}/tests.rs`. README §2 forbids `foo.rs` + `foo/`. `rules.rs` is **not** a leaf and cannot stay a flat file. | Rename each to `Name/mod.rs`; for `rules`, split into `rules/{mod,value,lexer,parser,tests}.rs` (lexer `tokenize`, parser `Parser`, value model `RuleValue`, policy in `mod.rs`). The 894 lines are one concern — the split is for the rule and for legibility, not because it is a god file. |
| F8 | dead-code | `contract/desk.rs:285` (`pub struct DeskSearchHit`), `desk/search.rs:117` (`ferris_core::Result<Vec<Value>>`) | The search endpoint returns raw `Value`s, never `DeskSearchHit`; `grep -rn DeskSearchHit` outside this crate finds only `types.ts:198`. Same pattern as F2: the contract type documents a shape the server does not construct. | Serialize `Vec<DeskSearchHit>` from the handler, or delete the type. |
| F9 | contract-drift | `contract/mod.rs:16` | The module's rule 2 says `Pure data. No rendering, no transport, no I/O. Behaviour lives with the crate that owns the effect`, but the module ships behaviour: `offers_create` (a permission affordance, `meta/dyn_meta.rs:268`), `desk_routes_for` (`routes.rs:40`), `normalize`/`placement_of` (`layout.rs:150,184`), `revision_of` (`feed.rs:90`), `filters_json` (`list.rs:214`), `binding_for` (`meta/view.rs:319`), `overlay`/`clamped`. | Restate the rule as "wire shape + the twin rules both sides must share, nothing else", and move `offers_create` to the authz owner (the affordance is a permission decision, not a shape). |
| F10 | dead-code | `contract/layout.rs:47` | `CELL_HEIGHT_PX` is documented as `Retained for callers that still read it` (`layout.rs:44-46`) and re-exported (`mod.rs:52`), but the only references in both repos are its own definition, that re-export and a doc link (`ui/widget.rs:16`). AGENTS.md §5 forbids compatibility shims; the board uses square cells derived from width. | Delete the constant, the re-export and the doc link. |
| F11 | duplication | `doctype_columns.rs:37` vs `migration/schema.rs:32` | `SYSTEM_COLUMNS: [&str; 8]` hardcodes the same eight names `document_columns()` returns, and the module uses both (`doctype_columns.rs:265` the array, `:486` the function). Add a ninth system column and `create_doc_type_statements` treats a declared field with that name as a duplicate and fails the DDL with "declares column twice or shadows a system column" (`:294-297`). | Derive the set once from `document_columns()` and use it in all three places. |
| F12 | dead surface / two truths | `contract/layout.rs:31`, `contract/style.rs:206` | The contract says `The board is always this wide; \`DashboardStyle::columns\` no longer widens it.` yet `DashboardStyle` still carries `columns`, `gap_px`, `row_height_px`, `max_rows`, clamps them (`style.rs:205-208`), the API copies them (`ferris-api/src/ui.rs:180-182`) and the client deletes them on save: `ferris-desk-web/src/components/dashboard/use-layout.ts:77-78` calls them `the retired \`columns\`/\`gap_px\`/\`row_height_px\`/\`max_rows\`` and drops them. `DashboardStyle::gap()` and `DEFAULT_GAP_PX` have no production caller (only `style.rs:393,400` tests). A user who sets a gap saves nothing. | Remove the four fields and the `gap()`/`DEFAULT_GAP_PX` plumbing, or make the board read them; also reconcile `max_rows` (1..=200) with `layout::MAX_ROWS` (64), two limits for one idea. |
| F13 | docs-drift | `contract/ui/widget.rs:14,116,172-175` | The widget docs describe a 12-column grid (`Grid columns (1..12) in a \`grid-12\` layout`, `Columns (1..=12)`) while `layout.rs:33` fixes `COLUMN = 48` and `placement_of` clamps a span up to 48 (tests assert spans 40 and 48, `layout.rs:350-363`). `WidgetDef::size` doc says `stat`→3, `table`→12, other→6, but `for_kind` returns 12/48/24 rendered cells. One module, two grids. | Document the two units once (declared 12 ↔ rendered 48, `GRID_SCALE`) in `layout.rs` and link from each field with the real range. |
| F14 | dead-code / contradiction | `contract/routes.rs:44` | `desk_routes_for` builds `/desk/<slugified>` while `DeskSidebarEntry::doctype_link` (`desk.rs:57-66`) builds `/desk/<module>/<DocType>` verbatim and explains why (`desk.rs:54-56`: the router declares `/desk/:module/:doctype`, "so the segment has to be the real name"). `grep -rn "DeskRoute\|slugify\|desk_routes_for"` outside this file finds no consumer (the CLI's `slugify` at `ferris-cli/src/commands/tenant.rs:186` is private and unrelated). Two incompatible route builders, and the dead one is the stale one. | Delete `routes.rs` and its re-exports, or make it the single builder and have the sidebar call it. |
| F15 | fragmentation | `contract/mod.rs:58-74` | The flat re-export list is incomplete, so the "single published surface" has two levels: `DocComment` (`engagement.rs:65`), `CollectionView` (`meta/view.rs:16`), `WorldCustomization` (`customization.rs:89`), `filters_json` (`list.rs:214`), `widget_instances` (`ui/widget.rs:213`), `desk_routes_for`, `MAX_COLUMNS`/`MAX_ROWS`/`MAX_ITEMS` are reachable only by deep path, while their siblings are flat. | Re-export every public item from the submodules, or make the submodules private and publish only `contract::*`. |
| F16 | contract-drift | `contract/meta/dyn_meta.rs:289-292` | The projection doc says going through JSON `is what guarantees the SSR path and the hydrate path agree: if the mirror drifts from the endpoint's shape, this is where it fails`, but almost every `DynMeta`/`DynField` member carries `#[serde(default)]` (`dyn_meta.rs:60-230`, `field.rs:103-131`), so a renamed server field deserializes to `false`/`None` instead of failing. The safety net only catches the handful of fields without `default` (`field.rs:9-21`). | Add a field-parity test (the pattern of `meta/tests.rs:303`) that asserts every registry field name appears in the mirror JSON, and keep `default` only for fields with a documented old payload. |

### 4.3 P3

| ID | Type | Evidence | Problem |
|---|---|---|---|
| F17 | docs-drift | `contract/mod.rs:5`, `theme.rs:12,18`, `site.rs:6`, `routes.rs:3` | The contract still names `ferris-web` as the deserializer and `ferris-web::generated` as the route builder; the crate no longer exists (only `ferris-web-ui` and `ferris-web-shared`). Every "the Desk does X" sentence needs to say which Desk. |
| F18 | docs-drift | `meta/dyn_meta.rs:67`, `workspaces.rs:7-8` | Two doc comments lost their first line: `dyn_meta.rs:67` begins `/// properties). Child documents have …` and `workspaces.rs:7` ends `/// … after the DocType catalog` followed by a lone `//!.`. |
| F19 | naming | `contract/layout.rs:33,35` | `MAX_COLUMNS = 48` and `COLUMN = 48` are two names for one bound; `MAX_COLUMNS` is also not flat-exported while `COLUMN` is. |
| F20 | test-gap | `report_filters.rs:36` | `FILTER_FIELDTYPES` is a hand-written subset of `fieldtype::FIELDTYPES` with no test that each entry is a canonical spelling; a typo would be caught only by a report author at run time. |
| F21 | compat-shim | `contract/desk.rs:158` | `#[serde(default, rename = "type", alias = "kind")]` exists so in-process fixtures can use `kind` while the wire uses `type` (doc at `desk.rs:147-153`). The shape is greenfield and versioned with the client; one spelling is enough. |

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B (and C) | Verdict |
|---|---|---|---|
| Wire shapes of every feed | `contract/*.rs` | `ferris-desk-web/src/app/types.ts` (hand mirror, `types.ts:2`) | F1 — no compiler between them |
| Identity body | `contract/identity.rs:18` | `ferris-api/src/session/support.rs:161` (json literal) + `:189` (second literal) | F2 — contract unused |
| Built-in theme palette | `contract/theme.rs:52,110` | `ferris-desk-web/src/styles/tokens.css:24` | F3 — values already differ |
| Widget/board style + precedence + ceilings | `contract/style.rs:98,119` | `ferris-core/src/ui_extensions/specs.rs:127,148` (+ `MAX_*_SPEC`) | F5 — two rules |
| Grid geometry and normalization | `contract/layout.rs:91-270` | `ferris-desk-web/src/components/dashboard/grid.ts:20-231` | F4 — hand port |
| Search-hit shape | `contract/desk.rs:285` | `ferris-api/src/desk/search.rs:122` returns `Vec<Value>`; TS `types.ts:198` | F8 |
| System columns | `migration/schema.rs:32` | `doctype_columns.rs:37` | F11 |
| Desk route spelling | `contract/routes.rs:44` (slugified) | `contract/desk.rs:57` (verbatim) | F14 |
| Doctype metadata | `registry::DoctypeMeta` | `contract::meta::DynMeta` via serde | **Deliberate and correct** — one-way projection, documented, tested (`meta/tests.rs:303`) |
| Permission rules | `ferris-core::permissions::PermissionRule` | `contract::DynPermissionRule` (affordance only) | Deliberate mirror; but `offers_create` inside the mirror (F9) makes the contract a decision-maker |
| Dashboard saved arrangement vs rendered grid | `DeskIconPlacement` (`desk.rs:255`) | `DeskIcon` (`desk.rs:203`) | Deliberate pair (flat write shape vs recursive read tree), documented at `desk.rs:249-254` |

Answer to the ownership question, per concept: **style** — no (two);
**theme** — no (two, drifted); **layout** — no (two); **desk** — yes
(`contract/desk.rs` is the only definition of `DeskModule`/`WorkspaceBlocks`,
and `ferris-api/src/workspace_store.rs` rebuilds `Workspace.content` instead of
declaring a second shape). That is the one of the four that meets the target.

## 6. Proposed target structure

```
ferris-schema/src/
  lib.rs
  contract/
    mod.rs                 # re-exports only, no helpers, no data
    meta/{mod,dyn_meta,field,naming,permissions,relations,view,tests}.rs
    ui/{mod,dashboard,feed,website,widget,tests}.rs
    activity.rs collaboration.rs customization.rs desk.rs engagement.rs
    identity.rs list.rs site.rs
    style.rs               # StyleSpec/DashboardStyle + overlay/clamped  (single owner)
    layout.rs              # constants, Placement/Sizing, placement_of, normalize
    theme.rs               # ThemeSpec only; ids/labels; palette generated from tokens.css
  fieldtype.rs
  rules/{mod,value,lexer,parser,tests}.rs
  doctype_columns/{mod,column,statements,tests}.rs
  report_filters/{mod,parse,validate,tests}.rs
```

Moves and visibility changes, in order:

1. **One wire surface.** Keep `contract` as the only place a shape is declared.
   Derive `ts-rs` on every public contract struct, generate `bindings/`, and
   delete `ferris-desk-web/src/app/types.ts` as a shape mirror (keep its
   tolerant `parse*` policy as a helper over the generated types). This is the
   change that makes the crate's own promise true, and it removes the
   hand-maintained fourth copy.
2. **One style owner.** Delete the `ferris-core` spec twin. Preferred: move
   `StyleSpec`/`DashboardStyle`/`WidgetParamSpec` *down* into `ferris-core`
   (it already sits below), keep the serde derives, and `pub use` them from
   `contract`. The registry then stores the wire type directly.
3. **One layout owner.** Decide whether the SPA computes geometry (export
   `layout` through the wasm handle and delete `grid.ts`'s math) or the server
   does (delete `normalize`/`placement_of` from the client render path). Do not
   keep both.
4. **Theme.** Delete the palette values from `contract/theme.rs` or generate
   `tokens.css` from them; either way add the guard test the doc already
   claims, replacing the dead `design_system` reference.
5. **Feeds that are documented but not produced.** `WebUser` and `DeskSearchHit`
   must be constructed by their handlers or deleted; `UiExtension` goes with
   the descriptor if ADR 0007 stands.
6. **Layout rule.** `rules.rs`, `doctype_columns.rs` and `report_filters.rs`
   become folders; `rules` splits lexer/parser/value.
7. **Root housekeeping.** Delete `CELL_HEIGHT_PX`, `routes.rs`, the retired
   `DashboardStyle` knobs and the `SYSTEM_COLUMNS` copy; complete the flat
   re-export list so each public type has exactly one path.

## 7. Risks and open questions

- **The style/theme twins are a layering consequence, not sloppiness.** 
  `ferris-core` sits *below* `ferris-schema` and cannot depend on it, so the
  twin exists because the shared structs live too high. Fixing it is a
  workspace-wide decision (move the structs down, or introduce a `ferris-wire`
  crate below both). It cannot be settled inside this front.
- **The TS mirror is guarded only by an `M1` comment** (`types.ts:15-19`). Until
  ts-rs covers these structs, any contract change is unverifiable from Rust; I
  did not run the SPA or its type-check, so how far the mirror has already
  drifted beyond `ThemeSpec` is **not verified**.
- **Removing the retired `DashboardStyle` fields is a wire break.** It is the
  correct greenfield move, but it changes `PUT /api/dashboard-settings`, the
  `Dashboard` doctype's stored JSON and the API's clamp tests
  (`ferris-api/src/dashboard_layout/tests.rs:215-225`), so it needs its own
  change and its own gate.
- **ADR 0007 vs `UiExtension`.** Whether the extension feed is retired or merely
  waiting for a future client is an ADR question. The code today is the worst of
  both: declared in the contract, registered in core, ignored by the client.
- **`rules.rs` size is not the finding.** It implements one language
  (value model → lexer → parser) and the module is coherent; the mandatory
  action is the folder rename that its sibling `tests.rs` already forces. If a
  400-line parser is later judged too large, `rules/parser.rs` is the split, not
  an arbitrary one.
- **Not verified / not run:** no `cargo check`, no tests, no SPA build (audit
  rules). Claims about `ferris-desk-web` come from reading its source, which is
  outside this front's scope; claims about `ferris-api` and `ferris-core` are
  read-only corroboration and belong to those fronts for remediation.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/custom_docperm.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/doctype_columns.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/fieldtype.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/report_filters.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/rules.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/search.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/workspaces.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/activity.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/collaboration.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/customization.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/desk.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/engagement.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/identity.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/layout.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/list.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/routes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/site.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/style.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/theme.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/meta/dyn_meta.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/meta/field.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/meta/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/meta/naming.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/meta/permissions.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/meta/relations.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/meta/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/meta/view.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/ui/dashboard.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/ui/feed.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/ui/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/ui/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/ui/website.rs
- [x] /home/stvll/environments/rust/ferris/FerrisCore/ferris-schema/src/contract/ui/widget.rs
