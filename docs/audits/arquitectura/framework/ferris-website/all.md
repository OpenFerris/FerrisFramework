# ferris-website/all — architecture audit

## 1. Scope

`ferris-website` (14 Rust files, 3,099 LOC) is the CMS/public-site vertical: the
`Website` `DocType`s, their Desk workspace, the `Web Page`/`Web Form` models, the
stored-route resolver, the settings chrome, a Markdown renderer and two
in-memory stores (`Blog`, `Discussion`). The crate is server-side only: no
Leptos, no `web-sys`, no wasm target, `#![forbid(unsafe_code)]`
(`FerrisFramework/ferris-website/src/lib.rs:8`).

Wiring:

| Fact | Evidence |
|---|---|
| Workspace member, **not** a default member | `Cargo.toml:12`; `AGENTS.md` §2; `FerrisDocs/src/content/docs/arquitectura/crates.md:100` |
| Pulled only by `ferris-server`'s `cms` feature (`web` implies `cms`) | `ferris-server/Cargo.toml:41,44,90` |
| Registered as a declarations-only `Module` | `ferris-server/src/router/modules.rs:61` |
| Its data/routes are mounted by the **host**, not the module | `ferris-server/src/router/build.rs:725-730` |
| `ferris-cli` and `ferris-appd` do not link it | `grep -rn 'ferris_website' FerrisFramework --include='*.rs'` → only `ferris-server/src/router/{pages,modules,build}.rs` |

Dependencies (`ferris-website/Cargo.toml:17-25`): `ferris-core`, `ferris-db`,
`ferris-schema`, `ferris-api`, `ferris-document`, **`ferris-web-shared`**,
`chrono`, `uuid`, `serde`.

**Answers to the questions this front exists to settle**

1. *A self-contained world publishing a small API?* It is a world over its own
   data (five DocTypes, one workspace, one route model, one chrome), but not a
   small published surface: all five modules are `pub` and `lib.rs` re-exports
   twenty items (`lib.rs:10-20`) while the server names **eight** of them. It
   also carries a second, unused route table (F3) and two unused in-memory
   stores (F9).
2. *Is the `ferris-web-shared` edge a legitimate seam or a UI-type leak?* At the
   **item** level it is legitimate: only platform-neutral helpers cross —
   `html::{escape_html, sanitize_html}` (`website/page.rs:19`,
   `website/settings.rs:29`, `markdown/renderer.rs:4`) and
   `markdown::{FrontMatter, parse_front_matter}` (`markdown/mod.rs:10`). No UI
   DTO, no `Column`, no `ViewState` reaches this crate, and nothing here is
   compiled into the browser bundle. At the **crate** level it is a layering
   inversion: a server vertical depends on the wire contract of the *retired*
   Desk (`FerrisCore/ferris-web-shared/src/lib.rs:1-7`;
   `FerrisDocs/src/content/docs/arquitectura/crates.md:85-89`), and the audit
   itself declares that crate out of scope as Desk world
   (`docs/audits/arquitectura/README.md:16-17`). The leak materialises in the
   published API: `pub mod markdown` re-exports a foreign module as
   `ferris_website::markdown::front_matter` (F1).
3. *Does it duplicate Markdown rendering, page resolution or routing owned by
   `ferris-server`?* Markdown: **no**, this is the only renderer in the
   repository (`grep -rn 'pulldown\|comrak\|markdown'` in both `Cargo.toml`s →
   empty; no second renderer). Page resolution: **no**, the server delegates
   (`ferris-server/src/router/pages.rs:94,207,208`) and the crate owns the
   publication rule in one place (`website/page.rs:113-151`,
   `website/form.rs:79-109`). Routing: **split on purpose** — the host owns the
   catch-all, the SPA terminal and the form `POST` because they share
   server-only state (`website/module.rs:3-6`); what is duplicated is the
   *sitemap writer* (F12) and what is dead is the crate-side route table (F3).
4. *Layout:* the rule holds. `markdown/` and `website/` have `mod.rs` and
   children, `doctypes.rs`/`module.rs`/`workspaces.rs` are leaves, no
   `foo.rs` + `foo/` pair exists, and no file reaches 600 lines (largest:
   `website/page.rs`, 469).

## 2. Published API surface

`lib.rs` leaves every module public (`lib.rs:10-14`) and re-exports twenty items
(`lib.rs:16-20`). What the only consumer actually uses:

| Published item | Defined | Consumer (crate + file:line) |
|---|---|---|
| `WebsiteModule` | `ferris-website/src/module.rs:13` | `ferris-server/src/router/modules.rs:61` |
| `website::PublicRoute` | `website/portal.rs:47` | `ferris-server/src/router/pages.rs:64,95-120,208` |
| `website::resolve_public_route` | `website/portal.rs:81` | `pages.rs:94,208` |
| `website::site_settings` | `website/portal.rs:214` | `pages.rs:367` |
| `website::published_routes` | `website/portal.rs:228` | `pages.rs:403` |
| `website::WebPage` | `website/page.rs:25` | `pages.rs:64,165,585` (test) |
| `website::SiteSettings` | `website/settings.rs:36` | `pages.rs:64,366-371,614` (test) |
| `website::normalize_route` | `website/page.rs:305` | `pages.rs:64,207` |
| `website::WebsiteRouter` (only `render_page_with`) | `website/page.rs:186,259` | `pages.rs:168,592,613` (last two are tests) |

Published with **zero** consumer outside the crate (`grep -rn <item>
FerrisFramework --exclude-dir=ferris-website`, count 0):

- the whole `markdown` module (`render`, `render_page`, `RenderedMarkdown`,
  `FrontMatter`, `parse_front_matter`, `front_matter`);
- `doctypes::{web_page_meta, web_form_meta, website_settings_meta,
  website_script_meta, website_theme_meta, doctype_metas,
  register_doctypes, MODULE}` — reached only through `Module`
  (`module.rs:21`), never from the server directly;
- `workspaces::{OWNER, website_workspace, register_workspaces}` — reached only
  through `Module` (`module.rs:25`);
- `Blog`, `BlogPost`, `Discussion`, `Comment`, `PUBLIC_SUBMISSION_DOCTYPES`,
  `RenderedPage`, `render_raw_document`,
  `WebsiteRouter::{new, register, get, published_routes, render, render_page,
  sitemap}`, `settings::{sanitize_head_html, safe_resource_url,
  is_measurement_id}`.

Routes: the module contributes **none** (`module.rs:15-26` implements only
`name`, `register_doctypes`, `register_workspaces`). The host mounts the CMS
surface and calls into the crate:

| Method | Path | Handler | Owner |
|---|---|---|---|
| GET | `/robots.txt` | `pages.rs:382` | server, reads `SiteSettings` |
| GET | `/sitemap.xml` | `pages.rs:402` | server, reads `published_routes` |
| GET/HEAD | `/{*rest}` | `pages.rs:86` guard → `pages.rs:181` terminal | server, renders `WebPage`/`WebForm` |
| POST | `/{*rest}` | `pages.rs:203` | server, calls `WebForm::submit` |

(`/` is deliberately not a CMS route: `build.rs:720-722`.)

DocTypes (`doctypes.rs:239-249`): `Web Page`, `Web Form`, `Website Settings`
(Single), `Website Script`, `Website Theme`. Workspace `website`
(`workspaces.rs:27-42`) links exactly those five, with a `Customize` group.

Errors: the crate defines no local error enum; it returns
`ferris_core::{Error, ValidationError, DocumentError, AuthError}` throughout
(`website/page.rs:18`, `website/form.rs:18`, `website/blog.rs:7`). This is the
right shape.

## 3. Internal structure map

```
ferris-website/src/
  lib.rs                 20  module list, 20-item re-export, forbid(unsafe_code)
  module.rs              27  WebsiteModule: declarations only, no routes
  doctypes.rs           363  five DoctypeMeta builders + registration + 6 tests
  workspaces.rs          83  website_workspace() and owner registration + 2 tests
  markdown/
    mod.rs               11  declarations + re-export of the foreign front-matter module
    renderer.rs         340  hand-written block/inline renderer, href allow-list, 6 tests
  website/
    mod.rs               28  child list and re-export surface
    page.rs             469  WebPage model, in-memory registry, raw-document renderer,
                             sitemap, normalize_route, stored_flag
    portal.rs           398  DB-backed PublicRoute resolver, 30 s process cache,
                             settings read, published routes, 4 tests
    settings.rs         411  SiteSettings projection, document chrome,
                             sanitize_head_html, safe_resource_url, 5 tests
    form.rs             466  WebForm model, submission gate, guest context, 9 tests
    blog.rs             144  in-memory BlogPost store (unused outside tests)
    discussion.rs       126  in-memory threaded Comment store (unused outside tests)
    tests.rs            213  route/registry/render/blog/discussion tests
```

Concerns per fragment are stated in `website/mod.rs:7-11` and match the files,
with one mismatch: `page.rs` also owns the sitemap and the dead registry
(F3/F12).

## 4. Findings

| ID | Sev | Type | Evidence (file:line) | Problem | Why it breaks the target | Fix |
|---|---|---|---|---|---|---|
| F1 | P1 | layering | `FerrisFramework/ferris-website/src/markdown/mod.rs:10` | a server vertical depends on, and republishes, the retired Desk's shared crate | the published API contains a foreign module and types; the edge runs from product server code into a crate the audit declares Desk world | import `ferris_web_shared::markdown` directly in `renderer.rs`, drop `pub mod markdown`, or move the two helpers to Core's server-side surface |
| F2 | P1 | duplication | `FerrisFramework/ferris-website/src/doctypes.rs:86` | one `Web Page` carries two page bodies (`html` vs `main_section`+`content_type`), one explicitly legacy | two render pipelines and two authoring models for one concept; `AGENTS.md` §5 forbids compatibility paths | delete `main_section`/`content_type` (and its render branch) and keep the raw document only |
| F3 | P1 | duplication | `FerrisFramework/ferris-website/src/website/page.rs:187` | a second route table beside the DB resolver; never populated in production | two answers to "which page is at this route?"; the server builds an empty registry per request just to call a method that ignores `self` | delete the registry; make rendering a free fn or `WebPage::render_with` |
| F4 | P2 | dead-code | `FerrisFramework/ferris-website/src/doctypes.rs:172` | declared, Desk-editable fields with no reader: `Website Settings.home_page`, `brand_html`, `Web Page.published_on`, `Web Page.meta_image` | the form offers an editor for inert data; `home_page` is the field that would decide `/` | wire them or delete the declarations |
| F5 | P2 | duplication | `FerrisFramework/ferris-website/src/website/page.rs:306` | resolution is case-insensitive while `route` is a case-sensitive unique column | `/About` and `/about` can both exist; which one wins is DB order | normalise on write (engine hook) or unique on the normalised value |
| F6 | P2 | test-gap | `FerrisFramework/ferris-website/src/website/portal.rs:158` | unordered `LIKE %needle% LIMIT 25` can omit the exact row | a busy site silently 404s a published page past 25 substring matches; no test covers it | order by exact match first, or filter on the prefixed+unprefixed forms |
| F7 | P2 | layering | `FerrisFramework/ferris-website/src/website/page.rs:167` | `stored_flag` re-implements the engine's `Check` coercion in a vertical | the stored-value rule leaves Core and is shared three ways inside the crate | one Core coercion helper; delete the local copy |
| F8 | P2 | contract-drift | `FerrisFramework/ferris-website/src/website/form.rs:232` | engine-owned columns re-derived from two divergent Core constants | Core has two `SYSTEM_FIELDS` lists (5 and 10 entries, one without `docstatus`); a new column drifts silently | publish one `is_system_field` in `ferris-document` |
| F9 | P2 | dead-code | `FerrisFramework/ferris-website/src/website/blog.rs:61` | in-memory `Blog` and `Discussion` stores for documents no DocType declares | a second persistence concept with no schema, no route and no caller; error paths name nonexistent DocTypes | delete both, or declare `Blog Post`/`Comment` and use the engine |
| F10 | P2 | dead-code | `FerrisFramework/ferris-website/src/lib.rs:10` | five `pub mod`s and 20 re-exports for an 8-item seam | a crate is not a world when its internals are the API | modules private; root re-exports only what the server uses |
| F11 | P2 | duplication | `FerrisFramework/ferris-website/src/markdown/renderer.rs:256` | local `escape_html_char` duplicates the imported `escape_html` | two escapers in one file; a change to one diverges the Markdown text path | use `escape_html(&c.to_string())` or a Core char-level helper |
| F12 | P2 | duplication | `FerrisFramework/ferris-website/src/website/page.rs:286` | sitemap XML is written here and again in `ferris-server/src/router/pages.rs:455` | two emitters (and two `escape_xml`) for one document type | keep one; the crate's copy is unreachable today |
| F13 | P2 | coupling | `FerrisFramework/ferris-website/src/website/form.rs:28` | the guest-writable `DocType` set is a hardcoded CRM pair | an authorization policy about `Lead`/`Contact` lives in the CMS crate, not in metadata/permissions | express it as a DocType flag the engine checks |
| F14 | P2 | test-gap | `FerrisFramework/ferris-website/src/website/portal.rs:286` | cache TTL/cap branches and the common `"/about"`-stored lookup are untested | the eviction path and the leading-slash prefilter are exactly where a regression hides | add tests for TTL expiry, cap clear and a slash-prefixed stored route |
| F15 | P3 | naming | `FerrisFramework/ferris-website/src/website/mod.rs:3` | doc claims `Website Route` routing that exists nowhere | a reader looks for a type that was never ported | say "stored-route resolution" |
| F16 | P3 | docs-drift | `FerrisFramework/ferris-website/src/website/settings.rs:1` | claims it is "the HTML every page and form renders" | `WebForm::render_raw` never takes `SiteSettings` (`form.rs:113`) | state "pages, not forms" |
| F17 | P3 | dead-code | `FerrisFramework/ferris-website/src/website/page.rs:38` | `template` is declared (`doctypes.rs:95`), stored and never applied; `from_value` never reads it | a column and a struct field with no effect | delete, or implement template lookup |
| F18 | P3 | duplication | `FerrisFramework/ferris-website/src/website/page.rs:137` | stored HTML is sanitised here and again at `:277` | a redundant pass; Markdown output is sanitised only by the second | sanitise once, at the model boundary |
| F19 | P3 | naming | `FerrisFramework/ferris-website/src/website/page.rs:278` | locale is the literal `"en"`; `inline_style` is always `""` | `render_document`'s `lang`/`inline_style` parameters are constants in production (`settings.rs:95`) | drop the parameters or thread the request locale |
| F20 | P3 | fragmentation | `FerrisFramework/ferris-website/src/website/tests.rs:1` | tests live both here and inline in `portal.rs:301`, `settings.rs:325`, `form.rs:235` | two conventions in one module tree | one place per module |

- **F1 [P1] a server vertical sits on the retired Desk's shared crate** — `FerrisFramework/ferris-website/src/markdown/mod.rs:10`
  Quote: `pub use ferris_web_shared::markdown::{FrontMatter, front_matter, parse_front_matter};`
  Why: `lib.rs:11` makes this module `pub`, so the crate's published API
  contains `ferris_website::markdown::front_matter` — a module that lives in
  `FerrisCore/ferris-web-shared`, the crate the audit lists as Desk world and
  out of scope (`docs/audits/arquitectura/README.md:16-17`, whose target §1
  forbids "re-exported third-party types"). The edge itself is narrow and
  platform-neutral (`Cargo.toml:22`; only `escape_html`, `sanitize_html` and
  front matter cross), so there is **no UI-type leak**: no `meta::Column`,
  no `ViewState`, no `types::*` DTO is used. The cost is directional — the CMS
  can never shed the Desk's wire crate, and the renderer does not even import
  from it directly: `markdown/renderer.rs:3` reaches the types through the
  re-export.
  Fix: import `ferris_web_shared::markdown` in `renderer.rs`, drop the
  re-export and `pub mod markdown` (expose at most `render_page` at the root).
  If `ferris-web-shared` is to be dissolved, `html::{escape_html,
  sanitize_html}` and `markdown::front_matter` need a server-side home in Core
  first; that is a cross-repo decision (§7).

- **F2 [P1] one `Web Page`, two page bodies, one of them legacy** — `FerrisFramework/ferris-website/src/doctypes.rs:86`
  Quote: `.description("Legacy fallback body used only when HTML is empty."),`
  Why: the DocType declares `html` (raw document), `main_section` (rich-text
  body), `content_type` (`HTML`/`Markdown`), `template` and `meta_description`
  (`doctypes.rs:73-97`), and the renderer keeps two divergent pipelines:
  `render_page_with` returns the raw document untouched for `is_raw()`
  (`page.rs:265-270`) but builds chrome plus `sanitize_html` around the legacy
  body otherwise (`page.rs:271-282`). `from_value` decides between Markdown and
  sanitised HTML (`page.rs:134-138`). An author therefore edits one of two
  content models depending on a column, and `AGENTS.md` §5 ("no compatibility
  code for 0.x", "delete the old path") is contradicted by the code's own doc
  word "Legacy". The tests encode both (`website/tests.rs:156-168`,
  `ferris-server/src/router/pages.rs:572-590`), so the split is now load-bearing.
  Fix: keep `html`/`css`/`javascript` only; migrate existing `main_section`
  rows into `html` and delete `main_section`, `content_type` and the legacy
  branch of `render_page_with`.

- **F3 [P1] two route tables for one concept** — `FerrisFramework/ferris-website/src/website/page.rs:187`
  Quote: `pages: RwLock<HashMap<String, WebPage>>,`
  Why: the crate resolves a public path twice. `WebsiteRouter` holds an
  in-process `HashMap` with `register`/`get`/`published_routes`/`sitemap`
  (`page.rs:196-299`), while `resolve_public_route` reads the
  `Web Page`/`Web Form` tables from the engine through a 30-second cache
  (`portal.rs:81-90`). Only the second is wired: the server's guard calls it
  (`ferris-server/src/router/pages.rs:94`), and the only production use of the
  first is `WebsiteRouter::new().render_page_with(...)`
  (`pages.rs:168`) — a method that never touches `self` (`page.rs:259-283`), so
  an empty registry is allocated per request. The dead table drags two more
  dead things with it: `WebsiteRouter::published_routes` (`page.rs:226`) is a
  second name for the async `published_routes` (`portal.rs:228`), and
  `WebsiteRouter::sitemap` (`page.rs:286`) is a second sitemap emitter (F12).
  Fix: delete the registry; keep `WebPage`/`WebForm` + `portal` as the single
  route truth and expose rendering as `WebPage::render_with(settings, nonce)`.

P2 findings, with the line that carries the claim:

- **F4 [P2] four declared fields have no reader** — `ferris-website/src/doctypes.rs:172`
  Quote: `.field(FieldMeta::data("home_page").label("Home Page"))`
  `grep -rn -E 'home_page|brand_html|published_on' FerrisFramework` (excluding
  generated bundles) returns only `doctypes.rs:94,172,174` and a CHANGELOG
  entry; `SiteSettings::from_value` (`settings.rs:54-75`) has no `home_page`
  or `brand_html` field, and `WebPage::from_value` (`page.rs:113-151`) never
  reads `published_on` or the page-level `meta_image` (`doctypes.rs:97`; only
  the install-wide one is emitted, `settings.rs:110-116`). The generic Desk
  form therefore edits four inert fields, and `home_page` cannot do its job
  because `/` is excluded from the CMS surface (`build.rs:720-722`).

- **F5 [P2] case-insensitive resolution over a case-sensitive unique key** —
  `ferris-website/src/doctypes.rs:70` (`.unique()`) against
  `website/page.rs:306` (`let trimmed = route.trim().to_lowercase();`).
  `normalize_route` lowercases for lookup, but the uniqueness enforcement in
  the engine sees the authored string, so `/About` and `/about` are two rows
  and the resolver takes whichever the `LIKE` scan returns first
  (`portal.rs:183-194`). Fix: store the normalised route (or add a normalised
  unique column).

- **F6 [P2] the 25-row `LIKE` prefilter can miss the exact match** —
  `ferris-website/src/website/portal.rs:158`
  (`limit: Some(ROUTE_MATCH_LIMIT),`). The prefilter is
  `%<needle>%` (`FerrisCore/ferris-document/src/list_sql/render.rs:57`) with no
  `order_by`, and the exact check runs in Rust afterwards (`portal.rs:183-193`).
  On a table where more than 25 rows contain the needle (`/a`, `/a/x`, …), the
  real row may not be in the page and a published page 404s. No test builds
  more than one candidate (`portal.rs:305-397`).

- **F7 [P2] `stored_flag` re-implements the engine's coercion** —
  `ferris-website/src/website/page.rs:167`
  (`pub(super) fn stored_flag(value: Option<&Value>) -> bool {`). Its doc
  explains that "a SQLite row that skipped the engine's coercion arrives as
  `0`/`1`" (`page.rs:162-166`), then re-implements bool/number/decimal/string
  handling locally. Three files depend on it (`page.rs:115`, `form.rs:80,105,
  106`, `settings.rs:73`), so the engine's value contract is now asserted in a
  vertical.

- **F8 [P2] the engine-owned column set exists three times** —
  `ferris-website/src/website/form.rs:232`
  (`matches!(fieldname, "name" | "docstatus") || ferris_document::SYSTEM_FIELDS.contains(&fieldname)`).
  Core publishes two lists with different memberships:
  `FerrisCore/ferris-api/src/app_metadata/types.rs:50` (5 entries, includes
  `docstatus`) and `FerrisCore/ferris-document/src/engine/support/perm.rs:477`
  (10 entries, no `docstatus`). The crate compensates by hand; adding a system
  column to Core leaves a public form able to write it.

- **F9 [P2] two in-memory document stores nobody uses** —
  `ferris-website/src/website/blog.rs:61` (`pub struct Blog {`) and
  `website/discussion.rs:31` (`pub struct Discussion {`). Neither `Blog Post`
  nor `Comment` is declared as a DocType anywhere
  (`grep -rn 'DoctypeMeta::new("Blog Post"\|DoctypeMeta::new("Comment"'`
  → empty; the only `"Blog Post"`/`"Comment"` strings are the error payloads at
  `blog.rs:121` and `discussion.rs:58,121`), yet both stores enforce rules the
  engine already owns (slug validation, publish filter, parent-must-exist,
  parent-on-same-route) and expose them in the crate API (`lib.rs:17-18`).
  Their only callers are `website/tests.rs:111-126,180-213`. `ferris-realtime`
  already models a comment stream (`ferris-realtime/src/events.rs:47`), which
  is where the concept actually lives.

- **F10 [P2] published surface much wider than the seam** —
  `ferris-website/src/lib.rs:10` (`pub mod doctypes;`). All five modules are
  public (`lib.rs:10-14`) and twenty items are re-exported (`lib.rs:17-20`);
  the server names eight (§2). Every `*_meta` builder, `MODULE`, `OWNER`,
  `website_workspace`, the Markdown internals, `safe_resource_url` and
  `is_measurement_id` are reachable API with no consumer.

- **F11 [P2] two HTML escapers in one renderer** —
  `ferris-website/src/markdown/renderer.rs:256`
  (`fn escape_html_char(c: char) -> String {`) while `escape_html` is imported
  at `renderer.rs:4`. The local version escapes the same four characters
  (`:257-263`) and is used for every literal character of inline text (`:218`).
  A change to the shared escaper (e.g. adding `'`) leaves Markdown text behind.

- **F12 [P2] the sitemap has two writers** — `ferris-website/src/website/page.rs:286`
  (`pub fn sitemap(&self, base_url: &str) -> String {`) and
  `ferris-server/src/router/pages.rs:455`
  (`fn sitemap_body(routes: &[String], base_url: &str) -> String {`). Both emit
  the same `urlset` document, each with its own `escape_xml`
  (`page.rs:467`, `pages.rs:468`). The crate's copy is unreachable because the
  server reads routes from `portal.rs:228` and formats them itself.

- **F13 [P2] a cross-vertical authorization policy in the CMS crate** —
  `ferris-website/src/website/form.rs:28`
  (`pub const PUBLIC_SUBMISSION_DOCTYPES: [&str; 2] = ["Lead", "Contact"];`).
  Whether anonymous writes are acceptable is a property of the target DocType
  and of the permission engine, not of the form; two CRM names are hardcoded in
  a crate that declares no CRM DocType. The test at `form.rs:425-449` registers
  a fake `Lead` meta to exercise it.

- **F14 [P2] cache and prefilter branches untested** —
  `ferris-website/src/website/portal.rs:286`
  (`if cache.len() >= ROUTE_CACHE_MAX {`). Nothing exercises TTL expiry
  (`portal.rs:278`), the cap-then-clear path (`:286-291`), or a stored route
  authored with a leading slash (the two resolver tests store
  `portal-precedence` and `portal-about-without-slash`, `:335,:382`), which is
  the common production shape and the one that only the `%needle%` part of F6
  makes work.

P3 findings (file:line, no quote needed):

- **F15 [P3] stale module doc** — `website/mod.rs:3` says the module mirrors
  "`Website Route` routing"; no such DocType, type or table exists in the crate
  or in Core (`grep -rn 'Website Route'` → only this line).
- **F16 [P3] settings-chrome doc overstates its reach** —
  `website/settings.rs:1` and `:86` describe chrome for "every page and form"
  and a "standalone form's system-colour sheet"; `WebForm::render_raw`
  (`form.rs:113`) never takes `SiteSettings`, and the only `render_document`
  call is `page.rs:278` with `inline_style = ""`.
- **F17 [P3] `template` is a declared column with no effect** —
  `page.rs:38`/`:56`, declared at `doctypes.rs:95`; `from_value` never reads it
  and no renderer applies it; only `from_markdown` (`page.rs:89`) and the test
  at `tests.rs:102` touch it.
- **F18 [P3] double sanitisation** — `page.rs:137` sanitises `main_section` at
  model construction and `page.rs:277` sanitises `page.content` again at render
  time (needed for the Markdown branch, redundant for HTML). One boundary would
  do.
- **F19 [P3] constants as parameters** — `page.rs:278` passes `"en"` and `""`;
  `render_document`'s `lang` (`settings.rs:90-97`) never sees a request locale,
  so the `lang` attribute is always `en` even though the workspace, DocTypes
  and error catalogue are translated.
- **F20 [P3] two test conventions in one module** — `website/tests.rs:1` holds
  route/registry/render/blog/discussion tests while `portal.rs:301`,
  `settings.rs:325` and `form.rs:235` keep their own inline blocks; `blog.rs`
  and `discussion.rs` have no tests beside them.

## 5. Duplication and overlapping ownership

| Concept | Owner A | Owner B | Verdict |
|---|---|---|---|
| public route table | `website/page.rs:186-299` (in-memory, dead) | `website/portal.rs:81-119` (DB, live) | F3 — delete A |
| sitemap document | `website/page.rs:286-299` + `:467` | `ferris-server/src/router/pages.rs:455-475` | F12 — delete A |
| published route list | `website/page.rs:226-237` | `website/portal.rs:228-243` | F3 — one async fn |
| page body | `Web Page.html` (`page.rs:33`) | `Web Page.main_section` + `content_type` (`page.rs:31`, `:134-138`) | F2 — delete the legacy pair |
| HTML text escaping | `FerrisCore/ferris-web-shared/src/html.rs:37` | `website/markdown/renderer.rs:256` | F11 — one helper |
| XML escaping | `website/page.rs:467` | `ferris-server/src/router/pages.rs:468` | F12 — one helper |
| Check-value coercion | engine (Core) | `website/page.rs:167` | F7 — Core helper |
| engine-owned columns | `ferris-api/.../types.rs:50` (5) | `ferris-document/.../perm.rs:477` (10) + `website/form.rs:231` | F8 — Core helper |
| page field list | `doctypes.rs:59-99` | `page.rs:113-151` (hand-written projection) | F4/F17 — every new field must be added twice |
| comment/blog persistence | `website/blog.rs:61`, `website/discussion.rs:31` (memory) | engine document store (declared comment stream in `ferris-realtime/src/events.rs:47`) | F9 — no DocType on either side |
| i18n of the module's own messages | `discussion.rs:12-16` (`tr`) | `blog.rs:135-140` (inline `translate_with`) | two idioms, both `Locale::default()` |

Not duplicated (verified, must not be disturbed): the Markdown renderer exists
once in the repository; `normalize_route` (`page.rs:305`) is called by the
server rather than re-implemented (`pages.rs:207`); the publication rule lives
only in `WebPage::from_value`/`WebForm::from_value`; the guest submission gate
is `WebForm::allows_guest` + `can_submit` (`form.rs:124-140`) and the server
only *orders* the gates (`pages.rs:195-269`), it does not re-decide them.

## 6. Proposed target structure

```text
ferris-website/src/
  lib.rs              WebsiteModule + exactly the seam the server names:
                      PublicRoute, WebPage, WebForm, SiteSettings,
                      resolve_public_route, site_settings, published_routes,
                      normalize_route, WebsiteRouter::render_page_with
                      (or WebPage::render_with)
  module.rs           unchanged (declarations-only Module)
  doctypes/
    mod.rs            doctype_metas() + register_doctypes() only
    page.rs           Web Page meta (minus main_section/content_type/template)
    form.rs           Web Form meta
    settings.rs       Website Settings meta (minus home_page/brand_html, or wired)
    customize.rs      Website Script + Website Theme
  workspaces.rs       unchanged
  markdown/
    mod.rs            declarations only (no foreign re-export)
    renderer.rs       render/render_page; imports escape_html from its real home
  website/
    mod.rs            child list + re-exports
    page.rs           WebPage (+ render_with), render_raw_document, normalize_route
    render.rs         raw-document assembly, nonce stamping, css/js injection
    portal.rs         resolve_public_route, published_routes, site_settings, cache
    settings.rs       SiteSettings + document chrome
    settings/
      sanitize.rs     sanitize_head_html, safe_resource_url, is_measurement_id
    form.rs           WebForm + submission gate
                      (blog.rs and discussion.rs deleted)
```

Moves and visibility changes:

1. Delete `WebsiteRouter` and its registry; keep one render entry point
   (`WebPage::render_with(&self, settings, nonce)`), which also removes the
   empty allocation in `ferris-server/src/router/pages.rs:168`.
2. Delete `Blog`, `BlogPost`, `Discussion`, `Comment` and their tests; if
   comments are wanted, declare `Comment` as a DocType and let the engine own
   it (the realtime stream already exists).
3. Delete the second sitemap emitter and its `escape_xml`; the server formats
   the routes it already has.
4. Delete `main_section`, `content_type` and the legacy render branch; migrate
   any stored body to `html` (data migration, not a shim).
5. Delete `template` (or implement lookup), `published_on`, page `meta_image`,
   `home_page` and `brand_html` — whichever set is not wired in the same change.
6. Make `doctypes`, `workspaces` and `markdown` private; root re-exports cover
   the §2 table only. `website` may stay public until the server imports move to
   the root names.
7. One `stored_flag`/`is_system_field` in Core; the crate calls it.
8. Split `doctypes.rs` (363 lines, five unrelated declarations) along
   `doctypes/` as above; `page.rs` (469) into model + render. This is
   hygiene, not a finding — the file is under 600 and reads linearly today.

## 7. Risks and open questions

- **No build, test or clippy was run** (audit rules, `README.md:180-189`).
  Everything above is read from source; the two behavioural claims that a test
  would settle quickly are F6 (25-row prefilter) and F14 (cache eviction). They
  are reported as **unverified by execution**.
- **`ferris-web-shared`'s future belongs to the Core front.** If Core dissolves
  the crate (`FerrisDocs/src/content/docs/arquitectura/crates.md:85-89` calls it
  a leftover of the retired Desk), `escape_html`, `sanitize_html` and
  `front_matter` need a home before `ferris-website` can drop the edge. Whether
  that home is `ferris-core` or a new `ferris-markup` is outside this front.
- **The `Home Page` behaviour cannot be judged here.** The Desk SPA is out of
  scope; if the client treats `Website Settings.home_page` as a redirect
  target, F4 softens to docs-drift. No Rust or TypeScript source reads it, but
  only the SPA author knows the intent.
- **`Web Page` also exists as a test fixture in Core**
  (`FerrisCore/ferris-api/src/desk/tests.rs:524` builds a `Web Page` meta by
  hand). It is the Core front's call whether that fixture is a second source of
  truth; it does not affect this crate's runtime.
- **Cross-front findings owned elsewhere.** The duplicated sitemap writer and
  the form `POST` gate order are `ferris-server` findings (front
  `fw-server-router`); they are cited here only as the other half of a
  duplication that this crate can fix on its side.
- **`DoctypeMeta`-vs-model drift is structural, not local.** F4/F17 are one
  instance of "declaration and hand-written projection are two lists". A
  generated projection (or a compile-time check that every declared field name
  appears in the model) would prevent the class; that is a Core/engine change.
- Not verified: whether any deployment stores `main_section` rows (the legacy
  removal in §6 assumes a data migration is possible), and whether
  `maybe_missing` site settings are acceptable to the server's boot checks
  (`SiteSettings::default()` is used on read failure, `pages.rs:366-373`).

## 8. Coverage

- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/doctypes.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/lib.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/module.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/workspaces.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/markdown/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/markdown/renderer.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/website/blog.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/website/discussion.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/website/form.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/website/mod.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/website/page.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/website/portal.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/website/settings.rs
- [x] /home/stvll/environments/rust/ferris/FerrisFramework/ferris-website/src/website/tests.rs
