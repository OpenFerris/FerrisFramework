/**
 * Workspace pages: the REST contract, the block reader and the pure helpers
 * that turn a stored block row into a Desk route.
 *
 * A workspace page is one `DeskModule` with its flags and its six child-table
 * blocks (`ferris-schema/src/contract/desk.rs`). The endpoints are Core's:
 *
 *   GET    /api/workspaces              every page the caller may see
 *   GET    /api/workspace/{name}        one page with flags and blocks
 *   PUT    /api/workspace/{name}        save it (the engine validates/versions)
 *   DELETE /api/workspace/{name}        delete a non-standard page
 *   POST   /api/workspace/{name}/reset  reapply the app's declaration
 *   POST   /api/resource/{doctype}/aggregate
 *
 * The page decides nothing: visibility, `Write`/`Delete` and field validation
 * are the server's. Everything here except the six calls is pure, so the
 * "which route does this block open" rule is testable without a browser.
 *
 * Block rows are data, not schema: a row whose target no longer exists is
 * still painted (its card says so) instead of being silently dropped.
 *
 * Every request goes through `lib/effects.ts`; this module never calls `fetch`.
 */

import {
  hasWorkspaceBlocks,
  parseDeskModule,
  parseWorkspacePages,
  type DeskModule,
  type WorkspaceBlock,
} from "@/app/types";
import type { JsonValue } from "@bindings/serde_json/JsonValue";
import { firstRoute, safeHref, workspacePageRoute, type Workspace } from "./modules";
import { apiGet, apiRequest, errorText, type FetchOutcome } from "./effects";
import { canonicalDecimal } from "./decimal";

/** The `/workspace/{name}` route helpers live with the rest of the navigation. */
export { workspacePageName, workspacePageRoute } from "./modules";

/* -------------------------------------------------------------------------- */
/* Calls                                                                      */
/* -------------------------------------------------------------------------- */

/** The answer of every call here: a value or the server's own message. */
export type WorkspaceResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; status: number };

function isSuccess(outcome: FetchOutcome): outcome is Extract<FetchOutcome, { ok: true }> {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function fail(outcome: FetchOutcome, fallback: string): WorkspaceResult<never> {
  return {
    ok: false,
    message: errorText(outcome, fallback),
    status: outcome.ok ? outcome.status : 0,
  };
}

/**
 * The management list is also the navigation's "does this workspace have a
 * page" probe, so the whole tab shares one `GET /api/workspaces`: the desk grid
 * and the switcher ask on the same paint. A page write invalidates it.
 */
let pagesCache: DeskModule[] | null = null;
let pagesInFlight: Promise<WorkspaceResult<DeskModule[]>> | null = null;

/** Forget the cached page list (after a write, a delete or a reset). */
export function invalidateWorkspacePages(): void {
  pagesCache = null;
  pagesInFlight = null;
}

/** `GET /api/workspaces`; one request per tab, shared by concurrent readers. */
export async function fetchWorkspacePages(): Promise<WorkspaceResult<DeskModule[]>> {
  if (pagesCache !== null) {
    return { ok: true, value: pagesCache };
  }
  if (pagesInFlight !== null) {
    return pagesInFlight;
  }
  const request = requestWorkspacePages();
  pagesInFlight = request;
  try {
    const result = await request;
    if (result.ok && pagesInFlight === request) {
      pagesCache = result.value;
    }
    return result;
  } finally {
    if (pagesInFlight === request) {
      pagesInFlight = null;
    }
  }
}

async function requestWorkspacePages(): Promise<WorkspaceResult<DeskModule[]>> {
  const outcome = await apiGet("/api/workspaces");
  if (!isSuccess(outcome)) {
    return fail(outcome, "Could not load the workspace pages");
  }
  return { ok: true, value: parseWorkspacePages(outcome.body) };
}

/** `GET /api/workspace/{name}` — one page, always fresh. */
export async function fetchWorkspacePage(name: string): Promise<WorkspaceResult<DeskModule>> {
  const outcome = await apiGet(`/api/workspace/${encodeURIComponent(name)}`);
  if (!isSuccess(outcome)) {
    return fail(outcome, `Could not load the workspace ${name}`);
  }
  const page = parseDeskModule(outcome.body);
  if (page === null) {
    return { ok: false, message: "The workspace answer is not a page.", status: outcome.status };
  }
  return { ok: true, value: page };
}

/**
 * `PUT /api/workspace/{name}`.
 *
 * The body is the page shape the read answered with: the server translates
 * `blocks`/`kind`/`roles` back to child tables (`workspace_pages.rs`), so a
 * round trip is not a `400` over a derived field.
 */
export async function saveWorkspacePage(
  name: string,
  body: JsonValue,
): Promise<WorkspaceResult<DeskModule>> {
  const outcome = await apiRequest({
    method: "PUT",
    path: `/api/workspace/${encodeURIComponent(name)}`,
    body,
  });
  if (!isSuccess(outcome)) {
    return fail(outcome, `Could not save the workspace ${name}`);
  }
  invalidateWorkspacePages();
  const page = parseDeskModule(outcome.body);
  if (page === null) {
    return { ok: false, message: "The workspace answer is not a page.", status: outcome.status };
  }
  return { ok: true, value: page };
}

/** `DELETE /api/workspace/{name}`; the store refuses a `standard` page. */
export async function deleteWorkspacePage(name: string): Promise<WorkspaceResult<null>> {
  const outcome = await apiRequest({
    method: "DELETE",
    path: `/api/workspace/${encodeURIComponent(name)}`,
    body: null,
  });
  if (!isSuccess(outcome)) {
    return fail(outcome, `Could not delete the workspace ${name}`);
  }
  invalidateWorkspacePages();
  return { ok: true, value: null };
}

/** `POST /api/workspace/{name}/reset` — reapply the app's declaration. */
export async function resetWorkspacePage(name: string): Promise<WorkspaceResult<DeskModule>> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/workspace/${encodeURIComponent(name)}/reset`,
    body: null,
  });
  if (!isSuccess(outcome)) {
    return fail(outcome, `Could not reset the workspace ${name}`);
  }
  invalidateWorkspacePages();
  const page = parseDeskModule(outcome.body);
  if (page === null) {
    return { ok: false, message: "The workspace answer is not a page.", status: outcome.status };
  }
  return { ok: true, value: page };
}

/** The aggregate a number card or a chart total is computed from. */
export type AggregateOperation = "count" | "sum" | "avg" | "min" | "max";

/** `POST /api/resource/{doctype}/aggregate` — one number over a filter. */
export interface AggregateResult {
  doctype: string;
  operation: string;
  field: string | null;
  /**
   * A JSON number for `Int`/`Float`, or the canonical decimal **string** for
   * `Currency`/`Percent`. The string is kept as text: converting it to a
   * number would undo the exactness the server just preserved.
   */
  value: number | string | null;
  count: number;
  scanned: number;
  total: number;
  /** The scan bound was hit: `value` covers `scanned` rows only. */
  truncated: boolean;
}

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function scalar(value: unknown): number | string | null {
  if (typeof value === "string") {
    return canonicalDecimal(value);
  }
  return numeric(value);
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/**
 * Read the aggregate answer defensively.
 *
 * `value` is legitimately `null` (an average over no rows), so `null` must not
 * be confused with "the body was not an aggregate": the caller paints the
 * declared empty state for the former and an error for the latter.
 */
export function parseAggregate(value: unknown): AggregateResult | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.doctype !== "string" || typeof record.operation !== "string") {
    return null;
  }
  return {
    doctype: record.doctype,
    operation: record.operation,
    field: typeof record.field === "string" ? record.field : null,
    value: scalar(record.value),
    count: count(record.count),
    scanned: count(record.scanned),
    total: count(record.total),
    truncated: record.truncated === true,
  };
}

/**
 * `POST /api/resource/{doctype}/aggregate`.
 *
 * `filters` is the Desk's structural filter string (the stored `filters_json`
 * of a chart or card); the server accepts the string, a structural array or an
 * equality map, so it is forwarded untouched and `null` means "every row".
 */
export async function aggregate(
  doctype: string,
  operation: AggregateOperation,
  field: string | null,
  filters: string | null = null,
): Promise<WorkspaceResult<AggregateResult>> {
  const type = doctype.trim();
  if (type === "") {
    return { ok: false, message: "An aggregate needs a DocType.", status: 0 };
  }
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${encodeURIComponent(type)}/aggregate`,
    body: {
      operation,
      field: field === null || field.trim() === "" ? null : field.trim(),
      filters: filters === null || filters.trim() === "" ? null : filters,
    },
  });
  if (!isSuccess(outcome)) {
    return fail(outcome, `Could not aggregate ${type}`);
  }
  const result = parseAggregate(outcome.body);
  if (result === null) {
    return { ok: false, message: "The aggregate answer is not a number.", status: outcome.status };
  }
  return { ok: true, value: result };
}

/* -------------------------------------------------------------------------- */
/* Navigation                                                                 */
/* -------------------------------------------------------------------------- */


/**
 * Where opening a workspace should land: its page when it has blocks, its
 * first internal link otherwise (the pre-page behaviour). A failed page read
 * leaves `hasPage` unset, so the fallback is the same route the desk always
 * used rather than a dead `/workspace/{name}`.
 */
export function workspaceOpenRoute(workspace: Workspace): string | null {
  if (workspace.hasPage === true) {
    return workspacePageRoute(workspace.name);
  }
  return firstRoute(workspace);
}

/** The names of the pages that carry blocks, for the grid and the switcher. */
export function pageNamesWithBlocks(pages: readonly DeskModule[]): Set<string> {
  const names = new Set<string>();
  for (const page of pages) {
    if (hasWorkspaceBlocks(page.blocks)) {
      names.add(page.name);
    }
  }
  return names;
}

/**
 * Mark the navigation's workspaces with whether `/api/workspaces` found a page
 * for them. The `/api/modules` feed deliberately carries no blocks (it is the
 * sidebar), so the page list is the one place that knows.
 */
export function markWorkspacesWithPages(
  workspaces: readonly Workspace[],
  pages: readonly DeskModule[],
): Workspace[] {
  const names = pageNamesWithBlocks(pages);
  return workspaces.map((workspace) =>
    names.has(workspace.name) ? { ...workspace, hasPage: true } : workspace,
  );
}

/* -------------------------------------------------------------------------- */
/* Links                                                                      */
/* -------------------------------------------------------------------------- */

/** A destination a block opens: a Desk route or an approved external URL. */
export interface ResolvedLink {
  href: string;
  /** `true` when the browser opens a new tab instead of the router. */
  external: boolean;
}

/** The page's module segment; the workspace name when the page declares none. */
export function workspaceModule(page: DeskModule): string {
  const module = (page.module ?? "").trim();
  return module === "" ? page.name : module;
}

/** The collection suffix a `doc_view` selects (`Workspace Shortcut.doc_view`). */
export function docViewSuffix(docView: string | null | undefined): string {
  switch ((docView ?? "").trim().toLowerCase()) {
    case "report builder":
      return "/report";
    case "dashboard":
      return "/dashboard";
    case "tree":
      return "/tree";
    case "new":
      return "/new";
    case "calendar":
      return "/calendar";
    case "kanban":
      return "/kanban";
    default:
      // `List`, `Image` and a blank value all open the list.
      return "";
  }
}

/** The list (or collection) route of a doctype. */
export function doctypeHref(module: string, doctype: string, docView?: string | null): string {
  const base = `/desk/${encodeURIComponent(module)}/${encodeURIComponent(doctype)}`;
  return `${base}${docViewSuffix(docView)}`;
}

/** One document's form route. */
export function documentHref(module: string, doctype: string, name: string): string {
  return `${doctypeHref(module, doctype)}/${encodeURIComponent(name)}`;
}

/** A configured `Dashboard` record opens its dashboard document route. */
export function dashboardHref(module: string, name: string): string {
  return documentHref(module, "Dashboard", name);
}

/**
 * A `link_to`/`url`/`link_type` triple as a destination.
 *
 * The server stores a non-DocType link target as a Desk route
 * (`workspace_store.rs::items_from_child_rows`), so a value that already
 * starts with `/` wins over any convention here. The fallbacks are the routes
 * this Desk really serves: `/report/{name}` for a report and `/{name}` for an
 * app/website page (the shell's catch-all resolves those).
 */
export function resolveWorkspaceLink(
  module: string,
  linkType: string | null | undefined,
  linkTo: string | null | undefined,
  url?: string | null,
  docView?: string | null,
): ResolvedLink | null {
  const target = (linkTo ?? "").trim();
  const external = (url ?? "").trim();
  const type = (linkType ?? "").trim().toLowerCase();

  // A `URL` shortcut carries its destination in `url`; a `DocType` one may
  // also carry a stale `url`, so the type decides which column is real.
  if (type === "url" || type === "external") {
    const href = safeHref(external !== "" ? external : target);
    return href === null ? null : { href, external: true };
  }
  if (target === "") {
    return null;
  }
  const route = internalPath(target);
  if (route !== null && (type === "page" || type === "report" || type === "")) {
    return { href: route, external: false };
  }

  switch (type) {
    case "doctype":
      return { href: doctypeHref(module, target, docView), external: false };
    case "report":
      return { href: `/report/${encodeURIComponent(target)}`, external: false };
    case "page":
      return { href: `/${encodeURIComponent(target)}`, external: false };
    case "dashboard":
      return { href: route ?? dashboardHref(module, target), external: false };
    default: {
      // No (known) link type: a route is a route; anything else names a
      // DocType, which is what the six child tables overwhelmingly store.
      if (route !== null) {
        return { href: route, external: false };
      }
      return { href: doctypeHref(module, target, docView), external: false };
    }
  }
}

/**
 * The destination of one `links`/`shortcuts` block.
 *
 * A shortcut keeps its discriminant in `type` (`DocType`, `Report`, `Page`,
 * `Dashboard`, `URL`); a link keeps it in `link_type` (`DocType`, `Page`,
 * `Report`). `link_type` wins when both are present.
 */
export function blockHref(
  page: DeskModule,
  block: WorkspaceBlock,
  kind: "link" | "shortcut" = "link",
): ResolvedLink | null {
  const declared = (block.link_type ?? "").trim();
  const linkType = declared !== "" ? declared : kind === "shortcut" ? block.type : "";
  return resolveWorkspaceLink(
    workspaceModule(page),
    linkType,
    block.link_to,
    block.url,
    block.doc_view,
  );
}

function internalPath(raw: string): string | null {
  if (!raw.startsWith("/") || raw.startsWith("//")) {
    return null;
  }
  return raw;
}

/** Blocks a page paints: `hidden` rows are configuration, not content. */
export function visibleBlocks(blocks: readonly WorkspaceBlock[] | undefined): WorkspaceBlock[] {
  return (blocks ?? []).filter((block) => !block.hidden);
}

/** One link card: a `Card Break` header and the links under it. */
export interface WorkspaceLinkCard {
  id: string;
  label: string;
  icon: string | null;
  links: WorkspaceBlock[];
}

/**
 * `Workspace Link` rows grouped by their `Card Break` headers.
 *
 * Links before the first break (and an install that stores no breaks at all)
 * form one untitled card; a break with no links paints nothing — an empty
 * card header is configuration noise, not a block.
 */
export function groupLinkCards(blocks: readonly WorkspaceBlock[] | undefined): WorkspaceLinkCard[] {
  const cards: WorkspaceLinkCard[] = [];
  let current: WorkspaceLinkCard = { id: "links-0", label: "", icon: null, links: [] };

  const flush = (): void => {
    if (current.links.length > 0) {
      cards.push(current);
    }
  };

  let index = 0;
  for (const block of visibleBlocks(blocks)) {
    const type = block.type.trim().toLowerCase();
    if (type === "card break") {
      flush();
      index += 1;
      current = {
        id: `links-${index}`,
        label: block.label,
        icon: block.icon,
        links: [],
      };
      continue;
    }
    current.links.push(block);
  }
  flush();
  return cards;
}

/* -------------------------------------------------------------------------- */
/* Cards and charts                                                           */
/* -------------------------------------------------------------------------- */

/**
 * `Number Card.function` as the aggregate operation the server understands.
 *
 * The select is `Count\nSum\nAverage\nMinimum\nMaximum`; an unknown value is
 * `count`, which is the server's own default and the only operation that needs
 * no field.
 */
export function numberCardOperation(fn: string | null | undefined): AggregateOperation {
  switch ((fn ?? "").trim().toLowerCase()) {
    case "sum":
      return "sum";
    case "average":
    case "avg":
      return "avg";
    case "minimum":
    case "min":
      return "min";
    case "maximum":
    case "max":
      return "max";
    default:
      return "count";
  }
}

/** What a `Dashboard Chart` totals: its value field, or a plain count. */
export interface ChartAggregate {
  operation: AggregateOperation;
  field: string | null;
}

/**
 * A chart's card shows one real number over its own filter.
 *
 * The aggregate endpoint has no group-by, so a chart that names a
 * `value_field` shows that field's sum; one that only groups by `based_on`
 * shows the matching document count. Either way the number is the server's,
 * never a series invented in the browser.
 */
export function chartAggregate(definition: {
  valueField: string | null;
  chartType: string | null;
}): ChartAggregate {
  const field = (definition.valueField ?? "").trim();
  if (field !== "") {
    return { operation: "sum", field };
  }
  return { operation: "count", field: null };
}

/* -------------------------------------------------------------------------- */
/* Permissions (affordances)                                                  */
/* -------------------------------------------------------------------------- */

/** The roles that administer shared workspace pages. */
const WORKSPACE_ADMIN_ROLES = ["System Manager", "Administrator", "Workspace Manager"];

/**
 * Whether to offer the administrative actions (Manage, Reset).
 *
 * An affordance rule, not authorization: the server re-checks `Write` on every
 * call, and `reset`/`delete` still refuse a page the caller may not touch. A
 * viewer simply does not get a button that could only fail.
 */
export function canManageWorkspaces(roles: readonly string[]): boolean {
  return WORKSPACE_ADMIN_ROLES.some((role) => roles.includes(role));
}

/** A `Link`/`URL` workspace has no blocks to edit, so it gets no Edit action. */
export function hasEditablePage(page: DeskModule): boolean {
  const kind = (page.kind ?? "").trim().toLowerCase();
  return kind === "" || kind === "workspace";
}

/* -------------------------------------------------------------------------- */
/* Reading resource documents                                                 */
/* -------------------------------------------------------------------------- */

/** A resource body as a record, or `null` when it is not one. */
export function asDocument(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** One string column of a resource body; `""` for a missing/non-string value. */
export function documentText(doc: Record<string, unknown> | null, field: string): string {
  if (doc === null) {
    return "";
  }
  const value = doc[field];
  return typeof value === "string" ? value.trim() : "";
}
