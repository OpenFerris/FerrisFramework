# ferris-desk-web

The SolidJS 2 CSR shell for the new Desk. It is **not** a Cargo workspace member:
it consumes the core through two wasm artifacts and the TypeScript DTOs the core
generates, and it talks to the REST API for data.

Runtime: `solid-js` 2.0 / `@solidjs/web`, `@solidjs/router` 2 (routes are config
objects and links are plain `<a>`), and `@solidjs/vite-plugin`. See
`docs/adr/0004-solid-2.md` for the migration and the remaining
`createTrackedEffect` bridge. The list virtualizer is local
(`src/lib/virtual.ts`): TanStack's Solid adapter still targets 1.x.

```
ferris-desk-web/
  src/lib/wasm.ts       loadDesk("form" | "list") + typed JSON wrappers
  src/lib/effects.ts    the only module that performs fetch(); executes Effect[]
  src/lib/translate.ts  MessageKey -> /api/i18n, cached and reactive
  src/types/bridge.ts   generated DTO re-exports + the wasm envelope/command types
  src/pages/ListPage.tsx
  src/pages/FormPage.tsx
```

## Requirements

- Bun 1.4.5 (`bun --version`).
- The wasm artifacts are **not required to typecheck or build**. Without them the
  pages render the exact cargo/wasm-bindgen commands needed.
- A running Ferris server for real data (`/api/*`), same origin in production.

## Build the wasm artifacts

Run inside the project container from the repository root (or run the
packaged `sh ferris-desk-web/scripts/build-wasm.sh`):

```bash
# form route
cargo build -p ferris-desk-wasm --no-default-features --features form \
  --release --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir pkg --out-name desk_form \
  target/wasm32-unknown-unknown/release/ferris_desk_wasm.wasm

# list route
cargo build -p ferris-desk-wasm --no-default-features --features list \
  --release --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir pkg --out-name desk_list \
  target/wasm32-unknown-unknown/release/ferris_desk_wasm.wasm
```

The shell loads `/pkg/desk_form.js` and `/pkg/desk_list.js` with a dynamic
`import(/* @vite-ignore */ url)`. In development a small Vite plugin serves
`../pkg/` under `/pkg/`; `vite build` copies that directory to `dist/pkg/`.
Missing files produce the "engine is not built yet" screen, never a build or
runtime crash.

## Run it

```bash
bun install --frozen-lockfile
bun run dev        # http://localhost:5173
bun run typecheck
bun run build
bun run test
```

The dev server proxies `/api` to `FERRIS_API` (`http://127.0.0.1:8000` by
default). Start the backend separately (for example `ferris serve`).

`bun run test` (Vitest) covers both layers: the pure `lib/` suites run in Bun, and the
component suites (`.test.tsx`) run in jsdom, opted in per file with a
`// @vitest-environment jsdom` docblock. `bun run test:components` narrows the
run to `src/components` and `src/pages`. The Chromium check
(`scripts/e2e-cdp.mjs`) is deliberately outside `bun run test`: it needs a running
`ferris serve`, this dev server and a browser on the host.

To build the whole product — the wasm handles above, this bundle and the
`ferris` binary that serves it — run `sh ./build` from the repository root.
`ferris dev` builds the same bundle on first use when `dist/` is missing and
tries the wasm script too; it warns (instead of failing) when `wasm-bindgen`
is not installed.

## Routes

The table mirrors the Desk's own (`ferris-web/src/app/routes.rs`), including the
legacy paths. A screen that has not been migrated yet renders `Placeholder`
with its name and a pointer to ADR 0003; it never fakes data and never 404s
silently.

| Route | Screen | State |
|---|---|---|
| `/login` | Sign-in, MFA, OAuth, `?next=` | M1 |
| `/` | Desk dashboard | M5 |
| `/desk` | Desktop grid | M5 |
| `/desk/:module/:doctype` | List (a Single renders its form here) | M2 |
| `/desk/:module/:doctype/new` | New form | M3 |
| `/desk/:module/:doctype/:name` | `DocRoute`: `layout`, a collection keyword, or a document (form or dashboard per `DynMeta.view`) | M3/M5 |
| `/report/:name` | Report | M4 |
| `/kanban/:doctype` | Kanban | M4 |
| `/calendar`, `/calendar/:doctype` | Calendar | M4 |
| `/tree/:doctype` | Tree | M4 |
| `/gantt/:doctype` | Gantt | M4 |
| `/settings`, `/settings/*rest` | Settings | M6 |
| `/*` | App/plugin page | Placeholder (M7, the last milestone: the extension model changes with the JS environment) |

## Frame (M1)

- `src/app/session.tsx` — `GET /api/auth/session`, login/MFA/logout, language,
  `anonymous → /login?next=`, `offline` keeps the shell with a retry banner.
- `src/app/shell.tsx` — Solid UI `SidebarProvider`: 15 rem rail / 4 rem icon
  rail from `GET /api/modules`, top bar with `SidebarTrigger` and `Breadcrumb`,
  user menu,
  notification panel fed by `EventSource('/api/notifications/stream')`, global
  search (`/api/search`), theme dialog, language picker, mobile drawer and
  bottom nav.
- `src/app/routing.ts` — the pure route dispatcher, covered by tests.
- `src/app/types.ts` — temporary hand mirrors of the Core contract types
  (`WebUser`, `DeskLayout`, `SiteSettings`, …). They exist because `ts-rs` only
  covers this repository's DTOs; they are defensive parsers, not business
  logic, and are replaced when the Core types are generated (OpenAPI or ts-rs).
- `src/styles/components.css` — the `.ferris-*` catalogue ported verbatim.
  There is no scaffold-local stylesheet left: pages use the catalogue or the
  same Tailwind utilities the Leptos views use.

## Component layer

The primitives are [Solid UI](https://www.solid-ui.com) components (shadcn-style,
copy-and-own) for Solid 2, generated with `solidui-cli` and the **Vega** preset.
The theme lives in `src/styles/solid-ui.css` and is imported after
`tokens.css`, so Vega decides the values of the shared token names. The
`.ferris-*` catalogue remains for layout and the virtual table's geometry.

App-specific extensions live beside the generated components: `AppDialog` /
`AppSheet` keep the Desk's `open`/`title`/`footer` API on top of the Solid UI
parts; `Table` keeps `virtual`/`selected`/`columns` for the virtualized list;
`Checkbox`, `Textarea`, `Button` and `Badge` add the small API gaps the Desk
needs. See ADR 0005.

## Visual parity audit

`bun scripts/parity-audit.mjs` measures the claim instead of asserting it:

- `components.css` is compared declaration by declaration against
  `ferris-web/style/components.css` (comments ignored);
- the `:root` token names **and values** are compared against
  `style/tailwind.css`;
- any `.fd-*` class left in `src/` fails the audit (those were the scaffold's);
- every `ferris-*` class used must be defined in the catalogue or be a
  documented hook, and every Leptos route must be present in `App.tsx`.

It exits non-zero on any failure, so CI can gate structural drift. Since ADR
0005 the rendered theme is Solid UI's Vega, so this is not a pixel diff: the
catalogue, tokens, class usage and routes are the invariant, while Vega owns
the colours, radii and type.

`bun scripts/i18n-audit.mjs` covers the other half: it reads the FerrisCore
catalogues, asserts that `en` and `es` carry the same key set, and fails when a
literal key used by `t`/`st`/`tOr` is missing from either. Together with the
parity audit it keeps the two UIs visually and textually in step.

## The wasm contract

State lives inside the wasm module behind a `u32` handle. Solid keeps only the
last view in a signal and re-renders from it.

```
form_open(doctype, module, metaJson, docJson, isNew) -> "{handle, view, effects}"
form_dispatch(handle, commandJson)                  -> "{handle, view, effects}"
form_view(handle) / form_close(handle)

list_open(doctype, module, viewId, metaJson, savedJson)
                                                    -> "{handle, view, effects, generation, persist_key}"
list_dispatch(handle, commandJson)                  -> same envelope
list_view(handle) / list_close(handle)

eval_rule(expression, fieldsJson) -> boolean
```

Commands use serde's external tagging: a unit variant is the string `"Save"`, a
struct variant is `{ "SetField": { "field": "title", "value": { … } } }`.

`src/types/bridge.ts` re-exports every generated DTO, including
`FormCommand` and `ListCommand`. Regenerate them with the core's `ts-rs` export
(`cargo test`) whenever a command changes; the app does not keep a second copy.

## Effects (the adapter contract)

`src/lib/effects.ts` executes `Effect[]` in order, then feeds the result back as
the command the reducer expects:

| Effect | What the adapter does | Fed back as |
|---|---|---|
| `request` + `write` | POST/PUT/PATCH/DELETE | `WriteSucceeded` / `WriteFailed` |
| `request` + `load_meta` | GET `/api/doctype/meta/{doctype}` | `MetaLoaded` / `LoadFailed` |
| `request` + `load_document` / `load_single` | GET resource/single | `Loaded` |
| `request` + `list_page` | POST `/api/resource/{doctype}/list` | `Loaded { rows, total, reset, generation }` / `Failed` |
| `request` + `write` inside a list | DELETE per selected name, sequentially | `BulkProgressed { done }` … then `BulkFinished { failed }` |
| `persist` / `forget` | `localStorage` | — |
| `navigate` | router (`replace` honoured) | — |
| `notify` | toast, translated from `MessageKey` | — |
| `report` | client log | — |
| `reload` | `hooks.reload()` | `Loaded` (form) / `Reload` (list) |

The list echoes the `generation` from the envelope that produced the effects, so
a stale page is dropped by the core.

Every mutating request carries the session's `X-CSRF-Token`, captured from the
response header; the session bootstrap performs the initial
`GET /api/auth/session`.

## Decisions and known gaps

- **Visibility comes from the core.** `FormView` has no `hidden` flag, so the
  form evaluates `depends_on`, `read_only_depends_on` and
  `mandatory_depends_on` through `eval_rule` with the field list the view
  carries. The expression language still lives in Rust; TypeScript only supplies
  the JSON.
- **No client validation.** Inline errors are `FieldError` keys translated from
  the catalogue. `Blur` asks the core to validate one field; `Save` validates
  everything.
- **Selection mirror.** `ListView` exposes `selection_count` and
  `all_page_checked`, not the selected names. The page mirrors names to draw the
  checkboxes and reconciles from those two facts; commands still carry the name
  and the core stays authoritative. A view that exposes the set would remove the
  mirror.
- **Page size.** `ListView` does not carry `page_size`; the virtualizer estimates
  44px rows and the footer's "Load more" dispatches `NextPage`, which the core
  turns into the correct `limit_start`.
- **Child tables** edit in place: `FormView.child_metas` carries the child
  DocType's columns, with the stored row keys as the fallback while metadata
  lands.
- **Link fields** use `DocPicker`: it searches the target DocType, resolves the
  metadata `title_field` and accepts free text where the field allows it.
- **Filters** are built by `FilterBuilder` and persist through the core; search,
  sort, columns and quick filters share the same view state.
- **Bulk failure detail** remains a view limitation: the adapter reports each
  delete with `BulkProgressed`/`BulkFinished`, but `ListView` does not expose
  `BulkProgress::failure_key`, so the page cannot show per-document reasons.
  Failed names stay selected after the reload; the reason is in the toast/log.
- **TanStack Query is not wired on purpose.** The core owns the request
  lifecycle through `Effect`, so a query cache would be a second cache for the
  same data. TanStack Table and Virtual are used (columns, sorting,
  virtualization); Query enters only if a screen owns data the core does not
  (for example the global-search palette), and it must not own list or form
  state.

## Accessibility

Native `<dialog>` (focus trap + Escape), real `<button>`/`<input>`/`<select>`,
ARIA table roles with `aria-sort`, labelled checkboxes, `aria-invalid` +
`aria-describedby` + `role="alert"` on field errors, roving `tabindex` on tabs
with arrow-key navigation, a skip link, visible focus rings from the `--ring`
token, and light/dark tokens with no `dark:` colour variants.

## End-to-end check (Chromium + real server)

`parity-audit.mjs` checks the source. `scripts/e2e-cdp.mjs` checks the running
product: it drives Chromium over the DevTools protocol (no Playwright), logs in
against a real `ferris serve` site, creates a document over the API (CSRF
included), screenshots the dashboard/list/form in the Solid app **and** the
Leptos Desk, measures the same regions in both, edits and saves the form, and
deletes the document. It needs Chromium on the host and a bench:

```bash
# in the container: a site + the dev server
ferris init /tmp/bench && cd /tmp/bench
ferris site new demo --db-type sqlite --admin-email admin@demo.local --admin-password '…'
ferris site migrate demo && ferris serve --site demo --port 8000 --all
cd /workspace/ferris-desk-web && FERRIS_API=http://127.0.0.1:8000 bun run dev -- --host 0.0.0.0

# on the host
bun ferris-desk-web/scripts/e2e-cdp.mjs \
  --solid http://127.0.0.1:5173 --leptos http://127.0.0.1:8000 \
  --user admin@demo.local --password '…' --module Users --doctype Role
```

The last measured run (1440×900) was against the SPA served by the binary
itself (`ferris serve --api --web`, no Vite, no Leptos): login, create 201,
CSRF 403, form save and delete 204, the eight screens (dashboard, desktop,
settings, calendar, kanban, tree, gantt, report) with no alert, and zero
console errors. The form and the shell match exactly (`field 260,113,838×68`,
sidebar 240 px, top bar 1200×49) and so does the list (`table
257,170,1166×713`, head 40, row 39). The dashboard full-screen mode is not
measured here because the test bench declares no app dashboard. Screenshots
and `report.json` are written to `--out` (default `/tmp/opencode/e2e`).
