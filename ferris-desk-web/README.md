# ferris-desk-web

The SolidJS CSR shell for the new Desk. It is **not** a Cargo workspace member:
it consumes the core through two wasm artifacts and the TypeScript DTOs the core
generates, and it talks to the REST API for data.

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

- Node 24 / npm 11.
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
npm install
npm run dev        # http://localhost:5173
npm run typecheck
npm run build
npm test
```

The dev server proxies `/api` to `FERRIS_API` (`http://127.0.0.1:8000` by
default). Start the backend separately (for example `ferris serve`).

## Routes

The table mirrors the Desk's own (`ferris-web/src/app/routes.rs`), including the
legacy paths. A screen that has not been migrated yet renders `Placeholder`
with its name and a pointer to ADR 0003; it never fakes data and never 404s
silently.

| Route | Screen | State |
|---|---|---|
| `/login` | Sign-in, MFA, OAuth, `?next=` | M1 |
| `/` | Desk dashboard | Placeholder (M5) |
| `/desk` | Desktop grid | Placeholder (M5) |
| `/desk/:module/:doctype` | List | M2 (basic list available) |
| `/desk/:module/:doctype/new` | New form | M3 (basic form available) |
| `/desk/:module/:doctype/:name` | `DocRoute`: `layout`, a collection keyword, or a document | M1 dispatcher; M3 for `layout` |
| `/report/:name` | Report | Placeholder (M4) |
| `/kanban/:doctype` | Kanban | Placeholder (M4) |
| `/calendar`, `/calendar/:doctype` | Calendar | Placeholder (M4) |
| `/tree/:doctype` | Tree | Placeholder (M4) |
| `/gantt/:doctype` | Gantt | Placeholder (M4) |
| `/settings`, `/settings/*rest` | Settings | Placeholder (M6) |
| `/*` | App/plugin page | Placeholder (M7) |

## Frame (M1)

- `src/app/session.tsx` — `GET /api/auth/session`, login/MFA/logout, language,
  `anonymous → /login?next=`, `offline` keeps the shell with a retry banner.
- `src/app/shell.tsx` — 16 rem rail from `GET /api/modules`, top bar, user menu,
  notification panel fed by `EventSource('/api/notifications/stream')`, global
  search (`/api/search`), theme dialog, language picker, mobile drawer and
  bottom nav.
- `src/app/routing.ts` — the pure route dispatcher, covered by tests.
- `src/app/types.ts` — temporary hand mirrors of the Core contract types
  (`WebUser`, `DeskLayout`, `SiteSettings`, …). They exist because `ts-rs` only
  covers this repository's DTOs; they are defensive parsers, not business
  logic, and are replaced when the Core types are generated (OpenAPI or ts-rs).
- `src/styles/components.css` — the `.ferris-*` catalogue ported verbatim; the
  old `.fd-*` block lives in `legacy-fd.css` until the list/form pages migrate.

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
response header; `bootstrapSession()` performs the initial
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
- **Child tables** (`Table` fields) render their JSON source. Row editing needs
  the child DocType's metadata, which `FormView` does not include yet; the
  bridge already types `SetChildField`/`AddChildRow` for when it does.
- **Link fields** are plain identifier inputs. The picker needs a search endpoint
  and a list of candidate rows; it is the next widget, and the field already
  carries `options` and `fetch_from` for it.
- **No filter builder yet.** The command types accept `SetFilters` and the
  persisted view is restored through `list_open`; the toolbar only exposes search
  and sort. Filters still load and persist through the core.
- **Bulk failure detail.** The adapter reports every delete's outcome with
  `BulkProgressed`/`BulkFinished`, but `ListView` does not expose
  `BulkProgress::failure_key`, so the page cannot show the per-document reasons
  yet. The failed names stay selected after the reload; the reason is only in the
  adapter's toast/log path.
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
