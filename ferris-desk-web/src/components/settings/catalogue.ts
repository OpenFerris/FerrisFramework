/**
 * Settings catalogue reads: the Desk layout, the workspace pages and the
 * liveness probe the General and Permissions screens render.
 *
 * Routes used (see `ferris-server/src/router/`, `ferris-api/src/router/routes.rs`):
 *
 *   GET    /api/desk-layout                            the signed-in Desk catalogue
 *   GET    /api/workspaces                             workspace page list (hidden included)
 *   POST   /api/workspace/{name}/reset                 reapply a standard declaration
 *   DELETE /api/workspace/{name}                       delete a non-standard page
 *   GET    /health                                     liveness
 *
 * `./api` re-exports every symbol here, so a screen keeps importing from the
 * facade. Refusals travel verbatim through `./api-core`.
 */

import { pathSegment } from "@/app/routing";
import { t } from "@/app/text";
import { parseDeskLayout } from "@/app/types";

import { getJson, isRecord, mutate, text, type Outcome } from "./api-core";
import {
  parseWorkspacePages,
  workspaceFormBase,
  type WorkspacePageRow,
} from "./workspaces-model";

/* -------------------------------------------------------------------------- */
/* Catalogue and diagnostics                                                   */
/* -------------------------------------------------------------------------- */

/** `/api/desk-layout` summarised for the pickers and the General diagnostics. */
export interface DeskCatalogue {
  doctypes: string[];
  workspaces: number;
  entries: number;
}

function collectDoctypes(value: unknown, into: Set<string>): void {
  if (!isRecord(value)) {
    return;
  }
  const doctype = text(value.doctype).trim();
  if (doctype !== "") {
    into.add(doctype);
  }
  if (Array.isArray(value.items)) {
    for (const item of value.items) {
      collectDoctypes(item, into);
    }
  }
}

/**
 * The DocTypes the Desk actually exposes, from the signed-in user's layout.
 *
 * This is the same read the Leptos pickers and diagnostics make
 * (`session::desk_layout()` -> `GET /api/desk-layout`, not the unarranged
 * `/api/modules` seed): a custom `DocType` that no workspace links to is not
 * listed, which is why the builder also accepts a typed name.
 */
export async function fetchDeskCatalogue(): Promise<Outcome<DeskCatalogue>> {
  const result = await getJson("/api/desk-layout", t("views.settings.error.catalogue"));
  if (!result.ok) {
    return result;
  }
  const body = isRecord(result.value) ? result.value : {};
  const workspaces = Array.isArray(body.workspaces) ? body.workspaces : [];
  const doctypes = new Set<string>();
  let entries = 0;
  for (const workspace of workspaces) {
    if (!isRecord(workspace)) {
      continue;
    }
    collectDoctypes(workspace, doctypes);
    if (Array.isArray(workspace.items)) {
      entries += workspace.items.length;
    }
  }
  return {
    ok: true,
    value: {
      doctypes: [...doctypes].sort((left, right) => left.localeCompare(right)),
      workspaces: workspaces.length,
      entries,
    },
  };
}

/** `GET /health` — the public liveness answer, `status` or the server's body. */
export async function fetchHealthStatus(): Promise<Outcome<string>> {
  const result = await getJson("/health", t("views.settings.error.unreachable"));
  if (!result.ok) {
    return result;
  }
  const status = isRecord(result.value) ? text(result.value.status) : "";
  return { ok: true, value: status === "" ? "ok" : status };
}

/* -------------------------------------------------------------------------- */
/* Workspace pages                                                             */
/* -------------------------------------------------------------------------- */

/** The Workspaces tab's one read: the rows plus where the generic form lives. */
export interface WorkspaceCatalogue {
  rows: WorkspacePageRow[];
  /** The list route of the generic `Workspace` form (`/desk/Build/Workspace`). */
  formBase: string;
}

/**
 * `GET /api/workspaces` — every page the caller may see, hidden ones included.
 *
 * The body is the `DeskModule[]` shape, so the same parser the navigation uses
 * (`parseDeskLayout`) reads it; the form route is taken from the `Workspace`
 * DocType link the feed itself carries, with a constant fallback.
 */
export async function fetchWorkspacePages(): Promise<Outcome<WorkspaceCatalogue>> {
  const result = await getJson(
    "/api/workspaces",
    t("views.settings.workspaces.error_load"),
  );
  if (!result.ok) {
    return result;
  }
  const modules = parseDeskLayout({ workspaces: result.value }).workspaces ?? [];
  return {
    ok: true,
    value: {
      rows: parseWorkspacePages(result.value),
      formBase: workspaceFormBase(modules),
    },
  };
}

/** `POST /api/workspace/{name}/reset` — reapply the app's declaration. */
export async function resetWorkspacePage(name: string): Promise<Outcome<null>> {
  const result = await mutate(
    "POST",
    `/api/workspace/${pathSegment(name)}/reset`,
    null,
    t("views.settings.workspaces.error_reset", [["name", name]]),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/** `DELETE /api/workspace/{name}` — the server refuses a `standard` page. */
export async function deleteWorkspacePage(name: string): Promise<Outcome<null>> {
  const result = await mutate(
    "DELETE",
    `/api/workspace/${pathSegment(name)}`,
    null,
    t("views.settings.workspaces.error_delete", [["name", name]]),
  );
  return result.ok ? { ok: true, value: null } : result;
}
