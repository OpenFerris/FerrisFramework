# ferris-print/all — architecture audit

Paths are repo-relative from `/home/stvll/environments/rust/`. Every primary
finding cites the full `FerrisFramework/...` or `FerrisCore/...` path; shorthand
such as `ferris-print/src/http/render.rs` in secondary clauses means
`FerrisFramework/ferris-print/src/http/render.rs`.

**Verdict.** Yes, `ferris-print` is close to a self-contained world: one renderer
(Typst), one template vocabulary (`Print Format` + `Print Settings`), one route
table, no SQL of its own and no dependency on `ferris-server`, `ferris-report` or
`ferris-script`. The engine is pure and synchronous and the HTTP layer is the
only place that reads rows, checks permissions and offloads work
(`ferris-print/src/lib.rs:3-10`). Two real breaks remain, both *inside* the
crate: it re-implements a Core permission rule for previews and format listings
(F1), and it publishes a second format registry beside the DocType rows the
documentation claims is the only one (F2). No P0.

There is **no** `Name.rs` + `Name/` Rust-module conflict. `src/templates.rs` does
sit next to `src/templates/`, but that directory holds six `.typ` assets, not a
module (no `templates/mod.rs`); the cost is a naming trap, not a layout
violation (F8).

## 1. Scope

`ferris-print` is the print vertical: it turns a `Print Format` row plus a
document into PDF/SVG/PNG/HTML bytes with Typst, and exposes the three native
endpoints AGENTS.md §2 fixes: `GET /api/print/formats/{doctype}`,
`POST /api/print/preview/{doctype}`, `POST /api/print/{doctype}/{name}`
(`FerrisFramework/ferris-print/src/http/mod.rs:153-161`). It owns the `Print
Format` / `Print Settings` DocTypes, the `printing` Desk workspace, five base
API methods, the Typst world and a Jinja→Typst preprocessor. It owns no
scheduler, queue, storage or file concept, and no builder: the documentation
says so explicitly (`ferris-print/src/doctypes.rs:8-10`,
`ferris-print/src/lib.rs:12-15`).

Ownership inside the crate is single and easy to state: `engine/` owns the
template language and the renderer (`config.rs` the types, `template/` the
Jinja→Typst step, `world.rs`/`export.rs` the Typst compile); `http/mod.rs` owns
the endpoint set and the module contract; `doctypes.rs` + `workspaces.rs` own
the declarations; `templates.rs` owns the seed layouts. Nothing outside the
crate claims any of those.

23 files, 4 935 lines; the manifest matches `wc -l` (largest:
`http/tests.rs` 540, `engine/tests.rs` 499, `http/methods.rs` 477,
`engine/config.rs` 409 — no file reaches 600). Workspace member
(`FerrisFramework/Cargo.toml:18`), outside `default-members`. Dependencies are
Core-only and the HTTP half is feature-gated:
`ferris-core`, `ferris-schema` (always), optional `ferris-api`, `ferris-auth`,
`ferris-document`, `axum`, `async-trait`, `base64`, `tokio`
(`FerrisFramework/ferris-print/Cargo.toml:24-38`), plus `typst 0.13`,
`typst-{pdf,render,svg,html,assets}`, `minijinja`, `chrono`, `parking_lot`.
`#![allow(clippy::result_large_err)]` at crate level is deliberate and
explained (`ferris-print/src/lib.rs:17-20`). No `unsafe`; every `unwrap`/
`expect` in the tree is inside a `#[cfg(test)]` module (grep below).

Wiring: `ferris-server` pushes `PrintModule` when the `print` feature is on
(`FerrisFramework/ferris-server/src/router/modules.rs:41-44`) and mounts module
routes through `ferris_api::api_router_with_modules`
(`FerrisFramework/ferris-server/src/router/build.rs:589`). `ferris-cli` builds
the engine for `ferris benchmark` and reads `BUILTIN_TEMPLATES` for
`ferris generate templates` (`FerrisFramework/ferris-cli/src/commands/
benchmark/scenarios.rs:243-274`,
`FerrisFramework/ferris-cli/src/commands/generate.rs:292-302`). The Desk calls
the three endpoints (`FerrisFramework/ferris-desk-web/src/lib/print.ts:202,229,
241`; out of scope, listed as the consumer).

Negative greps used in this report:

```
$ grep -rn --include='*.rs' -E "check_permission|Resource::new" ferris-print/src
(no output)
$ grep -rn --include='*.rs' -E "register_format|get_format\(|list_formats|render_html|render_image" \
    ferris-print ferris-cli ferris-server
ferris-print/src/engine/print_engine.rs:72:    pub fn register_format(&self, format: PrintFormatDef) {
ferris-print/src/engine/print_engine.rs:77:    pub fn get_format(&self, name: &str) -> Option<PrintFormatDef> {
ferris-print/src/engine/print_engine.rs:82:    pub fn list_formats(&self) -> Vec<PrintFormatDef> {
ferris-print/src/engine/print_engine.rs:186:    pub fn render_html(
ferris-print/src/engine/print_engine.rs:207:    pub fn render_image(
ferris-print/src/engine/tests.rs:121:fn test_render_html() {
ferris-print/src/engine/tests.rs:414:fn a_jinja_format_can_render_html() {
ferris-cli/src/commands/benchmark/scenarios.rs:244:        engine.register_format(ferris_print::PrintFormatDef::new(
$ grep -rn --include='*.rs' "unsafe" ferris-print/src
ferris-print/src/engine/template/root.rs:73:            "print format `{}` has an unsafe template folder `{relative}`; use a relative path without `..`",
ferris-print/src/engine/tests.rs:495:        error.to_string().contains("unsafe template folder"),
$ grep -rn -E "\.unwrap\(|\.expect\(" --include='*.rs' ferris-print/src | grep -v tests.rs
ferris-print/src/http/methods.rs:467:        validate_relative_dir("invoice/parts").unwrap();
ferris-print/src/engine/template/filters.rs:178:        assert_eq!(date_filter(&value, None).unwrap(), "2026-11-21");
ferris-print/src/engine/template/filters.rs:181:            date_filter(&value, Some("%d/%m/%Y %H:%M".to_string())).unwrap(),
ferris-print/src/engine/template/filters.rs:189:            money_filter(&Value::from(1_234_567.5), None, Some("€".to_string())).unwrap(),
ferris-print/src/engine/template/filters.rs:192:        assert_eq!(number_filter(&Value::from(42), Some(0)).unwrap(), "42");
ferris-print/src/doctypes.rs:198:            let got = get_doctype(&meta.name).expect("registered");
```

`grep -rn --include='*.rs' -E "ferris_print|ferris-print" --exclude-dir=target .`
outside the crate returns nine hits in four files:
`ferris-cli/src/commands/generate.rs:292`,
`ferris-cli/src/commands/benchmark/scenarios.rs:231,234,243,244,274`,
`ferris-server/src/router/modules.rs:42`,
`ferris-server/src/router/base_methods/mod.rs:111` (a comment) and
`ferris-server/src/router/tests/modules.rs:3` (a comment). Nothing else reaches
in.

## 2. Published API surface

`lib.rs` publishes five modules and a short re-export list
(`ferris-print/src/lib.rs:22-35`).

| Item | Declared | Consumers (grep) |
|---|---|---|
| `PrintEngine` (`new`, `config`, `render_format`, `render_source`) | `engine/print_engine.rs:23-178` | `http/host.rs:35-50` (process-wide instance); `ferris-cli/src/commands/benchmark/scenarios.rs:243` |
| `PrintEngine` registry API (`register_format`, `get_format`, `list_formats`, `render`, `render_html`, `render_image`) | `engine/print_engine.rs:72-119,186-216` | only `benchmark/scenarios.rs:244,274` (`register_format`/`render`); `get_format`, `list_formats`, `render_html`, `render_image` have **no** caller (F2/F7) |
| `PrintFormatDef`, `PrintOptions`, `PrintSettings`, `PrintConfig`, `TemplateLimits` | `engine/config.rs:16-40,244-409` | `http/formats.rs:202-212`, `http/preview.rs:53-64`, `http/render.rs:61-63`; CLI benchmark |
| `PrintFormat`, `FormatEngine`, `PaperSize`, `Margins`, `Orientation` | `engine/config.rs:54-238` | wire parsing `http/request.rs:45-69`, formatting `http/formats.rs:175-211`, methods `http/methods.rs:322-361` |
| `BUILTIN_TEMPLATES`, `GENERIC_TEMPLATE` | `templates.rs:12,25` | `ferris-cli/src/commands/generate.rs:292`, `ferris-cli/src/commands/benchmark/scenarios.rs:231`, `http/formats.rs:235` |
| `doctypes::register_doctypes`, `doctype_metas`, `print_format_meta`, `print_settings_meta` | `doctypes.rs:42,142,162,171` | `register_doctypes` via `http/mod.rs:117`; the three `*_meta`/`doctype_metas` functions are consumed only by in-crate tests (F7) |
| `workspaces::register_workspaces`, `printing_workspace` | `workspaces.rs:20,34` | `register_workspaces` via `http/mod.rs:121`; `printing_workspace` only by tests (F7) |
| `PrintModule` (implements `ferris_api::Module`) | `http/mod.rs:106-251` | `ferris-server/src/router/modules.rs:42` |
| `PrintRequest`, `PreviewRequest`, `PrintOutput` | `http/request.rs:17,78,97` (re-exported `http/mod.rs:45`) | Desk wire shape `ferris-desk-web/src/lib/print.ts:160-241`; `methods.rs:119-129` flattens `PrintRequest` |
| Three routes | `http/mod.rs:153-161` + OpenAPI `:166-250` | mounted by `ferris_api::api_router_with_modules` (`ferris-server/src/router/build.rs:589`) |
| Five base methods `print.render`, `print.preview`, `print.formats.list`, `print.formats`, `print.format.save` | `http/methods.rs:33-38`, installed `:55-88` | `MethodHandler` registry; reachable from apps through `data.call-method`, no in-tree caller outside tests |

Errors: the crate defines none of its own. It maps everything onto
`ferris_core::Error` (`Validation`, `Authz`, `Document(NotFound)`,
`File/Storage`, `Serialization`), which the API renders
(`http/render.rs:96-105`, `http/request.rs:167-171`). That is the intended
seam and it holds.

## 3. Internal structure map

```
ferris-print/src/                          4 935
├── lib.rs                            35   crate docs, module list, re-exports
├── doctypes.rs                      256   Print Format + Print Settings metas, registration, tests
├── workspaces.rs                     68   the `printing` workspace declaration, tests
├── templates.rs                      72   GENERIC_TEMPLATE + BUILTIN_TEMPLATES (include_str!), tests
├── templates/                         6   .typ assets (invoice, purchase_order, standard_letter,
│                                           delivery_note, payment_receipt, salary_slip)
├── engine/
│   ├── mod.rs                        23   private modules + re-export list
│   ├── config.rs                    409   wire/domain types, FromStr parsers, PrintSettings::from_value
│   ├── options.rs                   196   ResolvedPrint: merge + validate + Typst page prelude
│   ├── print_engine.rs              250   PrintEngine façade + in-memory format registry
│   ├── world.rs                     246   TypstResources (fonts), TypstWorld, data.json, read() sandbox
│   ├── export.rs                    113   compile + pdf/svg/png/html serialisation
│   ├── template/
│   │   ├── mod.rs                   158   MiniJinja env, context, limits
│   │   ├── root.rs                   94   template-root resolution and traversal refusal
│   │   ├── filters.rs               200   typst/typst_str/typst_value/date/money/number/percent/json
│   │   └── escape.rs                154   Typst markup/string/value escaping
│   └── tests.rs                     499   engine, world, escaping, limits, includes
└── http/
    ├── mod.rs                       254   handlers, PrintModule (routes, OpenAPI, boot, methods)
    ├── request.rs                   171   PrintRequest/PreviewRequest/PrintOutput + response
    ├── formats.rs                   310   Print Format rows → PrintFormatDef, builtin fallback
    ├── render.rs                    222   permission gate, slots/deadline, settings, user context
    ├── preview.rs                   100   inline/stored format preview through the same bounds
    ├── methods.rs                   477   five base methods + save_format validation
    ├── host.rs                       88   PrintHost, process-wide engine, env config
    └── tests.rs                     540   endpoints, permissions, formats, methods, escaping
```

Layout is otherwise exemplary for the README rule: `engine/`, `engine/template/`
and `http/` are folders with `mod.rs` that only declare children;
`config.rs`, `options.rs`, `world.rs`, `export.rs` are leaves. Only
`templates.rs` has a same-named sibling (F8).

## 4. Findings

| ID | Sev | Type | Evidence | Problem |
|---|---|---|---|---|
| F1 | P1 | layering/duplication | `ferris-print/src/http/render.rs:167` | Preview/format-list re-implement a Core permission rule |
| F2 | P1 | duplication | `ferris-print/src/engine/print_engine.rs:25` | A second format registry beside the DocType rows |
| F3 | P2 | contract-drift | `ferris-print/src/templates/invoice.typ:1` | The shipped seeds override the row's page geometry |
| F4 | P2 | duplication | `ferris-print/src/http/methods.rs:364` | The same option rule is validated in three places |
| F5 | P2 | coupling | `ferris-print/src/http/host.rs:61` | Configuration and one process-wide engine live in the vertical |
| F6 | P2 | contract-drift | `ferris-print/src/engine/config.rs:108` | Legacy engine alias + four answers for one field |
| F7 | P2 | dead-code | `ferris-print/src/engine/print_engine.rs:186` | Dead and over-broad public surface |
| F8 | P3 | naming | `ferris-print/src/templates.rs:12` | `templates.rs` + `templates/` coexist |
| F9 | P3 | naming | `ferris-print/src/engine/config.rs:56` | `PrintFormat` means output format, not `Print Format` |
| F10 | P2 | test-gap | `ferris-print/src/templates.rs:65` | Only one of six seeds is ever compiled |
| F11 | P3 | duplication | `ferris-print/src/http/mod.rs:166` | Route table and OpenAPI table are parallel literals |

- **F1 [P1] layering/duplication — the doctype-level print gate is re-implemented
  outside the permission engine** — `FerrisFramework/ferris-print/src/http/render.rs:167`
  Quote: `pub fn can_print_doctype(user: &User, meta: &DoctypeMeta) -> bool {`
  Problem: the function scans `meta.permissions` itself
  (`render.rs:167-174`) instead of asking Core. Core's one entry point is
  `check_permission` (`FerrisCore/ferris-core/src/permissions/permission.rs:448`),
  which starts with `is_superuser` — **both** `System Manager` and
  `Administrator` (`permission.rs:271-273`) — then applies `User Permission`
  narrowing and the Cedar policy engine (`permission.rs:453-484`). The crate's
  copy honours only `SYSTEM_MANAGER_ROLE` and the raw `rule.print` flag. So a
  caller holding `Administrator` (but not `System Manager`) can print a document
  through `DocumentEngine::get_for(..., Permission::Print)`
  (`render.rs:136-140`, which does use Core) yet gets `403` from
  `POST /api/print/preview/{doctype}` and `GET /api/print/formats/{doctype}`
  and from `print.preview` / `print.formats*` (`http/preview.rs:32-34`,
  `http/methods.rs:231-233`). A `User Permission` that narrows the DocType is
  likewise ignored by those two gates. The sibling vertical already does it
  correctly: `ferris-report` gates on
  `check_permission(&caller, &Resource::new(doctype, ""), Permission::Report)`
  (`FerrisFramework/ferris-report/src/http.rs:620`).
  Why: "two crates must not both own the same concept (a permission check)"
  (README §1.3). Two print gates inside one crate disagree with each other and
  with Core; the preview path is the one that drifts silently.
  Fix: delete `can_print_doctype`/`deny_print` and gate preview and
  `print.formats*` with `ferris_core::permissions::{check_permission,
  Permission::Print, Resource}` — no new dependency, `ferris-core` is already
  required. Add a test with an `Administrator`-only user and one with a
  `User Permission` narrowing.

- **F2 [P1] duplication — `PrintEngine` carries a second format registry beside
  the `Print Format` rows** — `FerrisFramework/ferris-print/src/engine/print_engine.rs:25`
  Quote: `formats: Arc<RwLock<HashMap<String, PrintFormatDef>>>,`
  Problem: the engine owns `register_format`/`get_format`/`list_formats` and a
  `render(name, …)` that resolves a format by name (`print_engine.rs:72-119`),
  while the product resolves formats from rows in `http/formats.rs:99-156`.
  Both models are public. The crate docs state the opposite in two places:
  `lib.rs:15` — "There is no second registry: the database row is the format" —
  and `http/mod.rs:15` — "There is no second registry and no visual builder".
  The registry has exactly one consumer, the CLI benchmark
  (`ferris-cli/src/commands/benchmark/scenarios.rs:244,274`); no production path
  populates it, and `get_format`/`list_formats` have no caller at all (F7). It
  is also the only reason the engine needs interior mutability at all
  (`Arc<RwLock<…>>`), since `config` and the fonts are read-only.
  Why: two owners for "which formats exist", which is the crate's central
  concept; the registry can only drift (no `enabled`, no `doc_type` filter, no
  `Print Settings` fallback) and it contradicts the documented single source of
  truth.
  Fix: drop the map and `render`/`get_format`/`list_formats`/`render_html`/
  `render_image`; the CLI keeps its `PrintFormatDef` and calls
  `render_format(&format, …)`. Then `PrintEngine` is immutable, `Arc<PrintEngine>`
  needs no lock, and the docs become true.

- **F3 [P2] contract-drift — every shipped seed overrides the row's page
  geometry** — `FerrisFramework/ferris-print/src/templates/invoice.typ:1`
  Quote: `#set page(paper: "a4", margin: 20mm)`
  Problem: all six seeds start with that exact statement (the same line at
  `delivery_note.typ:1`, `payment_receipt.typ:1`, `purchase_order.typ:1`,
  `salary_slip.typ:1`, `standard_letter.typ:1`). The engine prepends the resolved
  page prelude (`engine/options.rs:110-137`) and then appends the template
  (`engine/world.rs:146-164`); Typst applies the last setting, which
  `engine/options.rs:107-109` documents. A user who copies a seed into a
  `Print Format` row and changes `paper_size` or a margin therefore gets A4 /
  20 mm and no error — the exact silent no-op the module promises never to
  happen (`http/mod.rs:16-18`: "Every option is honoured or rejected").
  Why: the shipped content defeats a documented engine guarantee, and the
  failure mode is invisible (a correctly rendered, wrongly sized page).
  Fix: remove `#set page` from the seeds (the prelude already sets paper,
  margins and orientation) or make the seeds read the prelude values; add a test
  that renders a seed with a non-A4 paper and asserts the page size.

- **F4 [P2] duplication — the same option rule is validated in three places** —
  `FerrisFramework/ferris-print/src/http/methods.rs:364`
  Quote: `if !scale.is_finite() || scale <= 0.0 {`
  Problem: `scale` positivity is checked in `methods.rs:363-368`, again against
  the real range in `http/formats.rs:186-193`, and a third time (canonically) in
  `engine/options.rs:69-73` with `MIN_SCALE..=MAX_SCALE`; the PNG pixel ceiling
  exists only in the third (`options.rs:81-95`), so the save method accepts a
  `scale` of `100` that no render will honour. Margins repeat the pattern
  (`methods.rs:369-381` non-negative only; `options.rs:59-66` finite and
  non-negative) and `template_dir` safety is validated at save
  (`methods.rs:434-447`) and again at render
  (`engine/template/root.rs:63-88`). Ranges live as constants in a private
  module (`options.rs:11-19`) that neither caller can import.
  Why: three copies of one rule that already differ; the honest one is the
  engine's, and the save path only pretends to enforce it.
  Fix: expose `ResolvedPrint::validate_options` (or a small `PrintLimits`
  validator) and call it from `save_format` and `formats::format_from_doc`;
  keep the range constants in `engine/config.rs`.

- **F5 [P2] coupling — the vertical reads process environment and owns a
  process-wide engine, so the host cannot configure it** —
  `FerrisFramework/ferris-print/src/http/host.rs:61`
  Quote: `let template_dir = std::env::var("FERRIS_PRINT_TEMPLATE_DIR")`
  Problem: `print_config()` reads `FERRIS_PRINT_TEMPLATE_DIR` and
  `FERRIS_PRINT_FONT_DIR` and guesses `./templates/print`
  (`host.rs:60-79`); `print_engine()` stores the first successful instance in a
  `OnceLock` (`host.rs:35-50`), which `PrintModule::boot` also calls
  (`http/mod.rs:127-135`). There is no seam by which `ferris-server` — the
  composition root — passes a configuration, and a bench that serves two sites
  in one process shares one font set, one template root and one set of
  `TemplateLimits`. The `ApiState` is captured the same way, in a `OnceLock`
  filled at boot (`http/mod.rs:106-135`).
  Why: README §1.2 makes the server the place that initialises verticals; a
  vertical that discovers its own configuration cannot be composed twice and
  cannot be tested without mutating process env (only `PrintConfig` is
  injectable, `host.rs:35`).
  Fix: add a `PrintModule::with_config(PrintConfig)` (or read the section from
  `ServiceContext` at `boot`) and keep the `OnceLock` for the default
  single-site case; a `PrintHost` should carry the `Arc<PrintEngine>` the module
  built.

- **F6 [P2] contract-drift — a legacy engine alias plus four answers for the
  same field** — `FerrisFramework/ferris-print/src/engine/config.rs:108`
  Quote: `"" | "typst" | "server" => Ok(Self::Typst),`
  Problem: the parser keeps the historical `"Server"` spelling "so existing rows
  keep working" (`config.rs:100-103`) and accepts `jinja2`/`minijinja` too
  (`config.rs:109`). AGENTS.md §5 forbids compatibility shims in a 0.x
  greenfield tree. Meanwhile the field has three defaults: the DocType select
  defaults a new row to `Jinja` (`doctypes.rs:65-69`), `FormatEngine` defaults to
  `Typst` (`config.rs:89-94`), and an empty stored value is sniffed from `{{`
  / `{%` (`http/formats.rs:218-228`). `print.format.save` writes the
  capitalised spelling the DocType declares (`methods.rs:321-330`) while the
  list endpoint reports the lowercase one (`formats.rs:61-64`).
  Why: one field, four ways to decide it; the sniffing branch exists only
  because the row can be empty, which the select's default already prevents.
  Fix: delete the `"server"`/`jinja2`/`minijinja` aliases and the sniffer; make
  the DocType default and `FormatEngine::default` the same value, and require
  it (`required()` on the field). One spelling on the wire.

- **F7 [P2] dead-code — dead and over-broad public surface** —
  `FerrisFramework/ferris-print/src/engine/print_engine.rs:186`
  Quote: `pub fn render_html(`
  Problem: `render_html` (`:186-200`), `render_image` (`:207-216`),
  `get_format` (`:76-79`), `list_formats` (`:81-84`) and `render_source`
  (`:132-139`, used only by `engine/tests.rs:333,348,365,466`) have no caller
  outside tests — see the negative grep in §1. `doctypes::print_format_meta`
  (`doctypes.rs:42`), `print_settings_meta` (`:142`), `doctype_metas` (`:162`)
  and `workspaces::printing_workspace` (`workspaces.rs:20`) are `pub` but only
  reachable from in-crate tests. `doctypes` and `workspaces` are compiled even
  when `http` is off, where nothing registers them.
  Why: the target is a small deliberate API; every unused `pub fn` is a promise,
  and `render_html`/`render_image` are a second and third way to reach
  `render_format` that only work for a *registered* format — the rows a real
  deployment uses are invisible to them.
  Fix: keep `new`, `config`, `render_format`, `render_source` (or make it
  `pub(crate)` and test through the engine); make the DocType/workspace
  builders `pub(crate)` and keep only `register_doctypes`/`register_workspaces`
  public; gate module declarations like the rest.

- **F8 [P3] naming — `templates.rs` and `templates/` sit side by side** —
  `FerrisFramework/ferris-print/src/templates.rs:12`
  Quote: `pub const GENERIC_TEMPLATE: &str = r#"#set text(size: 9pt)`
  Problem: the README layout rule (§2) says "never both `foo.rs` and `foo/` in
  the same parent directory". Here `templates/` holds six `.typ` files included
  with `include_str!` (`templates.rs:26-51`) and has **no** `mod.rs`, so there is
  no Rust-module ambiguity — the pattern is forbidden by the letter of the rule,
  not by its reason (`include_str!` does track the files, so a change rebuilds).
  Why: a reader looking for "the templates module" finds a directory that is not
  a module; the assets belong with the code that owns them but not under the
  module's name.
  Fix: move the files to `ferris-print/assets/typst/` (or `src/typst/` with an
  explicit `include_str!` path) and rename `templates.rs` → `builtin.rs`.

- **F9 [P3] naming — `PrintFormat` is the output format, not the `Print Format`
  row** — `FerrisFramework/ferris-print/src/engine/config.rs:56`
  Quote: `pub enum PrintFormat {`
  Problem: `PrintFormat { Pdf, Html, Png, Svg }` is the output, `PrintFormatDef`
  is the layout, and `Print Format` is the DocType holding it
  (`doctypes.rs:43`). The wire body calls the output `format` and the layout
  `print_format` (`http/request.rs:18-24`), then the base method remaps `format`
  to mean the layout when `output` is present (`methods.rs:139-150`) — the same
  key means two things depending on a sibling key.
  Why: the crate's core nouns collide; the remapping in `methods.rs` is the
  symptom.
  Fix: rename the enum to `PrintOutputFormat` (or `Output`) and keep `format`
  for the output everywhere; the method alias can then be deleted.

- **F10 [P2] test-gap — only one of the six shipped seeds is ever compiled** —
  `FerrisFramework/ferris-print/src/templates.rs:65`
  Quote: `fn every_builtin_layout_has_a_stem_and_source() {`
  Problem: the test asserts the stem, the name and that the source is not
  blank; nothing renders `purchase_order`, `standard_letter`, `delivery_note`,
  `payment_receipt` or `salary_slip`. The only seed compiled in the tree is
  `invoice` (`ferris-cli/src/commands/benchmark/scenarios.rs:231`), and the
  HTML target is exercised only for `GENERIC_TEMPLATE` (`engine/tests.rs:247-277`)
  and inline test templates — never for another seed. `salary_slip.typ` and
  `payment_receipt.typ` use
  top-level bindings (`#customer`, `#amount`) while `invoice.typ` reads
  `_ferris_data.at(...)` defensively (`invoice.typ:3-10`), so an empty document
  compiles for one style and fails for the other — untested.
  Why: these files are shipped as the framework's examples; a broken seed is a
  broken `ferris generate templates` and a broken first print.
  Fix: one table-driven test that compiles each `BUILTIN_TEMPLATES` entry in PDF
  and HTML with the engine's prelude and a minimal document, plus the same test
  for the malformed-row branch of `available_formats`
  (`http/formats.rs:34-45`) and the queue-timeout branch (`http/render.rs:82-85`),
  neither of which has a test.

- **F11 [P3] duplication — the route table and the OpenAPI table are parallel
  literals** — `FerrisFramework/ferris-print/src/http/mod.rs:166`
  Quote: `fn openapi(&self) -> OpenApiFragment {`
  Problem: the three paths are spelled once in `routes()` (`:153-161`) and again
  as strings in `openapi()` (`:168-248`), with a `#[allow(clippy::too_many_lines)]`
  (`:165`). The only test in the tree checks duplicate paths across modules
  (`FerrisFramework/ferris-server/src/router/tests/modules.rs:167-173`), not
  that a module's own two lists agree.
  Why: adding a route means editing two lists in the same file with no gate;
  a missing OpenAPI entry is invisible.
  Fix: derive the fragment from a `const ROUTES: &[(&str, Method)]` that
  `routes()` also iterates, or add one test comparing
  `router` paths to `openapi().paths`.

## 5. Duplication and overlapping ownership

- **Format resolution:** `http/formats.rs:99-156` (`load_format`: a named row,
  the first enabled row, or the builtin) and
  `engine/print_engine.rs:72-119` (`register_format` + `render(name)`) both own
  "which format applies". The single production owner is the first; the second
  is exercised only by the CLI benchmark (F2).
- **Print gate:** `http/render.rs:167-174` (`can_print_doctype`) vs
  `FerrisCore/ferris-core/src/permissions/permission.rs:448`
  (`check_permission`), the latter already used by the sibling
  `FerrisFramework/ferris-report/src/http.rs:620`. Two implementations that
  already disagree on `Administrator` and `User Permission` (F1).
- **Page geometry:** the engine owns the resolution (`engine/options.rs:50-137`)
  and the seeds own it again (`templates/*.typ:1`) (F3).
- **Option validation:** `http/methods.rs:363-381`, `http/formats.rs:178-200`
  and `engine/options.rs:50-95` (F4).
- **Wire decoding:** `PrintRequest` (`http/request.rs:17-36`) is flattened into
  `RenderParams` (`http/methods.rs:118-129`), which then re-interprets the same
  keys (`methods.rs:139-150`: `format` → layout when `output` exists). One
  payload, two decoders, and `format` means the layout in one of them.
- **DocType name literals:** `"Print Format"` / `"Print Settings"` are constants
  in `http/formats.rs:13,15` but re-spelled as literals in `doctypes.rs:43,143`,
  `workspaces.rs:25-26` and `engine/print_engine.rs:109`. One name, five literal
  sites (harmless today; a rename touches four files).
- **Template rendering, deliberately separate:** `ferris-print` runs MiniJinja
  to Typst (`engine/template/mod.rs:47-75`), `ferris-email` hand-rolls `{{ }}`
  substitution (`FerrisFramework/ferris-email/src/templates.rs:120-150`), and
  `ferris-report` writes its own HTML table export
  (`FerrisFramework/ferris-report/src/export.rs:115-135`). Different output
  domains and no shared code, so this is fragmentation of the *word*
  "template", not a duplicated implementation; no finding, but worth knowing
  when someone proposes a "framework template engine".
- **Not duplicated:** document reads go through `ferris_document::DocumentEngine`
  (`http/render.rs:132-140`, `http/formats.rs:152-155`) and settings through
  `ferris_api::DocStore::get_single_system` (`http/render.rs:158`). The crate
  issues no SQL of its own (`grep -rn -E "sqlx|SELECT |query_as|\.execute\("
  ferris-print` → no output) and declares no route outside its three.

## 6. Proposed target structure

```
ferris-print/src/
├── lib.rs                     docs, `allow(result_large_err)`, module list, re-exports (~40)
├── builtin.rs                 GENERIC_TEMPLATE + BUILTIN_TEMPLATES (renamed from templates.rs)
├── metadata/
│   ├── mod.rs                 register_doctypes / register_workspaces (the only public items)
│   ├── doctypes.rs            Print Format, Print Settings
│   └── workspaces.rs          the `printing` workspace
├── engine/
│   ├── mod.rs                 private modules + re-exports
│   ├── config.rs              types, FromStr (no legacy aliases), PrintSettings::from_value
│   ├── limits.rs              MIN/MAX scale, MAX_PIXELS, one `validate_options` used by every caller
│   ├── options.rs             ResolvedPrint (merge + validate + prelude)
│   ├── print_engine.rs        PrintEngine { config, resources }: new/config/render_format (immutable)
│   ├── world.rs
│   ├── export.rs
│   ├── template/
│   │   ├── mod.rs
│   │   ├── root.rs
│   │   ├── filters.rs
│   │   └── escape.rs
│   └── tests.rs
├── http/
│   ├── mod.rs                 handlers + PrintModule(routes, openapi, boot, methods), one ROUTES table
│   ├── request.rs
│   ├── formats.rs             rows → PrintFormatDef (calls engine::limits)
│   ├── render.rs              check_permission gate, slots/deadline, settings, user context
│   ├── preview.rs
│   ├── methods.rs             five base methods, no validation copy
│   ├── host.rs                PrintHost + PrintModule::with_config; env only as a default
│   └── tests.rs
└── assets/typst/*.typ         the six seeds, outside the module namespace
```

Moves and visibility changes, in order:

1. Delete `PrintEngine`'s registry (`print_engine.rs:25,72-84,96-119,186-216`);
   the CLI benchmark holds a `PrintFormatDef` and calls `render_format`.
   `PrintEngine` becomes immutable, `Arc<PrintEngine>` drops the inner `RwLock`.
2. Delete `can_print_doctype`/`deny_print` (`http/render.rs:162-181`) and gate
   with Core's `check_permission`; delete the now-unused `meta` scan import.
3. Move the scale/margin/pixel rules into `engine/limits.rs` and call them from
   `save_format` and `format_from_doc`.
4. Add `PrintModule::with_config` (or read it from `ServiceContext` in `boot`)
   and let `PrintHost` carry the engine the module built.
5. Rename `PrintFormat` → `PrintOutputFormat`; make `PrintRequest.format` the
   output only, and delete the `output` alias remap.
6. Drop the `"server"`/`jinja2`/`minijinja` aliases and the `{{` sniffer;
   require `engine` on the DocType.
7. Rename `templates.rs` → `builtin.rs`; move the `.typ` files to
   `ferris-print/assets/typst/`; remove `#set page` from every seed.
8. Make the DocType/workspace builders `pub(crate)`; keep only the two
   `register_*` functions public.
9. One `const ROUTES` feeding both `routes()` and `openapi()`.

## 7. Risks and open questions

- **Is the `Administrator` divergence intentional?** `can_print_doctype` names
  only `SYSTEM_MANAGER_ROLE` (`render.rs:168`) while Core's `is_superuser`
  admits both roles (`permission.rs:271-273`). If previews were meant to be
  narrower than prints, the narrower rule needs its own name and a comment; as
  written it looks like a copy that missed a case.
- **Where should print configuration live?** `FERRIS_PRINT_TEMPLATE_DIR` is
  documented to the operator (`host.rs:53-58`) and a site can only have one
  value per process. Moving it into `config/ferris.toml` / `ServiceContext` is a
  Core+CLI change, not a one-crate edit.
- **Inline preview vs "no builder".** `PreviewRequest.template` + `engine`
  (`http/request.rs:82-89`) render source that is not stored anywhere. That is
  the Desk dialog's live preview, not a persisted builder, but it does let any
  caller with `Print` run arbitrary Typst. The module is honest about the cost
  (slot + 30 s deadline, `http/render.rs:39-50`) and the pixel cap
  (`engine/options.rs:26`); whether an app may build a visual editor on top of
  it is a product decision, not an audit finding.
- **Removing the registry touches `ferris-cli`.** The benchmark
  (`scenarios.rs:243-274`) is the only consumer; the change is mechanical but it
  is a second crate, so it must ship in the same commit.
- **Not verified:** no build or test was run in this phase (audit rules), so
  the `Administrator` 403 and the seed-geometry override are established by
  reading the code paths, not by executing them. The Desk side of the three
  endpoints (`ferris-desk-web/src/lib/print.ts`) is out of scope and was only
  read for the consumer map.

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/doctypes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/templates.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/workspaces.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/config.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/export.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/options.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/print_engine.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/tests.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/world.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/template/escape.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/template/filters.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/template/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/engine/template/root.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/http/formats.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/http/host.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/http/methods.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/http/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/http/preview.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/http/render.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/http/request.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-print/src/http/tests.rs
