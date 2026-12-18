/**
 * Workspace navigation: the one read a workspace route needs and the pure route
 * helpers that turn a DocType into a Desk URL.
 *
 * A workspace is navigation plus a dashboard id (`Workspace.dashboard`). Its
 * body is the native dashboard grid, so this module reads no child-table
 * blocks: `GET /api/workspace/{name}` is used only to learn the workspace's
 * label, module and dashboard binding before the page mounts its board.
 *
 * Every request goes through `lib/effects.ts`; this module never calls `fetch`.
 */

import { parseDeskModule, type DeskModule } from "@/app/types";
import { workspacePageRoute, type Workspace } from "./modules";
import { apiGet, errorText, type FetchOutcome } from "./effects";

/** The `/desk/workspace/{name}` route helpers live with the navigation. */
export {
  workspaceCollectionRoute,
  workspaceDocumentRoute,
  workspacePageName,
  workspacePageRoute,
} from "./modules";

/** The answer of every call here: a value or the server's own message. */
type WorkspaceResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; status: number };

/**
 * One workspace read per route family, shared by every nested page.
 *
 * The boundary remounts on each route inside `/desk/workspace/{name}` (the
 * dashboard, a collection, a document), so without this cache every click
 * re-read the same binding and painted a skeleton. A cached page lets the
 * boundary paint immediately; a stale entry is revalidated in the background by
 * the next visit. The data is navigation metadata (label, module, dashboard),
 * so a short TTL is enough and a failed refresh keeps the cached answer.
 */
const WORKSPACE_TTL_MS = 5 * 60_000;

interface WorkspaceEntry {
  value: DeskModule;
  at: number;
}

const workspaceEntries = new Map<string, WorkspaceEntry>();
const workspaceInflight = new Map<string, Promise<WorkspaceResult<DeskModule>>>();

/** Drop one workspace, or the whole cache when no name is given. */
export function invalidateWorkspacePage(name?: string): void {
  const key = (name ?? "").trim();
  if (key === "") {
    workspaceEntries.clear();
    workspaceInflight.clear();
    return;
  }
  workspaceEntries.delete(key);
  workspaceInflight.delete(key);
}

/** A cached page without starting a request; the boundary paints it at once. */
export function peekWorkspacePage(name: string): DeskModule | null {
  const key = name.trim();
  if (key === "") {
    return null;
  }
  const cached = workspaceEntries.get(key);
  return cached !== undefined && Date.now() - cached.at < WORKSPACE_TTL_MS
    ? cached.value
    : null;
}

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

/** `GET /api/workspace/{name}` — the workspace binding the route needs. */
export async function fetchWorkspacePage(name: string): Promise<WorkspaceResult<DeskModule>> {
  const key = name.trim();
  if (key === "") {
    return { ok: false, message: "A workspace route needs a name.", status: 0 };
  }
  const cached = workspaceEntries.get(key);
  if (cached !== undefined && Date.now() - cached.at < WORKSPACE_TTL_MS) {
    return { ok: true, value: cached.value };
  }
  const pending = workspaceInflight.get(key);
  if (pending !== undefined) {
    return pending;
  }
  const request = (async (): Promise<WorkspaceResult<DeskModule>> => {
    try {
      const outcome = await apiGet(`/api/workspace/${encodeURIComponent(key)}`);
      if (!isSuccess(outcome)) {
        return fail(outcome, `Could not load the workspace ${key}`);
      }
      const page = parseDeskModule(outcome.body);
      if (page === null) {
        return { ok: false, message: "The workspace answer is not a page.", status: outcome.status };
      }
      workspaceEntries.set(key, { value: page, at: Date.now() });
      return { ok: true, value: page };
    } finally {
      workspaceInflight.delete(key);
    }
  })();
  workspaceInflight.set(key, request);
  return request;
}

/**
 * Where opening a workspace lands: its native dashboard page. A workspace
 * without a board still opens the page, which explains the missing binding
 * instead of silently landing on its first link.
 */
export function workspaceOpenRoute(workspace: Workspace): string {
  return workspace.defaultRoute ?? workspacePageRoute(workspace.name);
}

/** The workspace's module segment; the workspace name when it declares none. */
export function workspaceModule(page: DeskModule): string {
  const module = (page.module ?? "").trim();
  return module === "" ? page.name : module;
}

/** The collection suffix a `doc_view` selects on the global DocType routes. */
export function docViewSuffix(docView: string | null | undefined): string {
  switch ((docView ?? "").trim().toLowerCase()) {
    case "report builder":
      return "/report";
    case "tree":
      return "/tree";
    case "new":
      return "/new";
    case "calendar":
      return "/calendar";
    case "kanban":
      return "/kanban";
    default:
      return "";
  }
}

/** The global list (or collection) route of a doctype. */
export function doctypeHref(module: string, doctype: string, docView?: string | null): string {
  const base = `/desk/${encodeURIComponent(module)}/${encodeURIComponent(doctype)}`;
  return `${base}${docViewSuffix(docView)}`;
}

/** One document's global form route. */
export function documentHref(module: string, doctype: string, name: string): string {
  return `${doctypeHref(module, doctype)}/${encodeURIComponent(name)}`;
}
