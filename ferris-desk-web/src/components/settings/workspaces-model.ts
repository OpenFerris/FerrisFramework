/**
 * `GET /api/workspaces` -> the rows the Workspaces settings tab paints.
 *
 * The server answers with the `DeskModule` list (`contract/desk.rs`), the same
 * shape `/api/modules` uses, so a page's label, module, blocks and flags all
 * arrive in one read. This module turns that list into a small, UI-shaped row
 * and answers the three questions the tab asks of it:
 *
 *   * how a page is shared (public / private to one user / by role);
 *   * whether the signed-in user's roles are the two the Desk honours for
 *     workspace administration (the server still authorizes every write);
 *   * where the generic `Workspace` form lives, without hardcoding a module
 *     when the navigation already carries the link.
 *
 * Pure (no Solid, no DOM, no network) so the parsing and the visibility rule
 * are testable without a browser.
 */

import type { DeskModule, DeskSidebarEntry } from "@/app/types";

/** One workspace page, with only the fields the settings table renders. */
export interface WorkspacePageRow {
  name: string;
  label: string;
  module: string;
  icon: string | null;
  /** `Workspace.type`: `Workspace`, `Link` or `URL`. */
  kind: string;
  standard: boolean;
  public: boolean;
  for_user: string | null;
  roles: string[];
  sequence_id: number;
  hidden: boolean;
  parent_page: string | null;
}

/** How a page reaches its audience; exactly one case applies. */
export type WorkspaceVisibility =
  | { kind: "public" }
  | { kind: "for_user"; user: string }
  | { kind: "roles"; roles: string[] }
  | { kind: "none" };

/** The roles that administer workspaces in the Desk (`system_manager`). */
const WORKSPACE_ADMIN_ROLES = new Set(["System Manager", "Administrator"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function optionalText(value: unknown): string | null {
  const trimmed = text(value).trim();
  return trimmed === "" ? null : trimmed;
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  return Math.trunc(value);
}

/**
 * The `GET /api/workspaces` body as rows, in the server's order.
 *
 * The endpoint answers a JSON array; anything else is an empty list rather
 * than a crash. Rows without a name cannot be addressed by the generic form or
 * the reset/delete verbs, so they are dropped. Order is preserved: the server
 * sorts by `sequence_id` then name, which is the declared display order.
 */
export function parseWorkspacePages(value: unknown): WorkspacePageRow[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rows: WorkspacePageRow[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const name = text(entry.name).trim();
    if (name === "") {
      continue;
    }
    const label = text(entry.label).trim();
    rows.push({
      name,
      label: label !== "" ? label : name,
      module: text(entry.module).trim(),
      icon: optionalText(entry.icon),
      kind: text(entry.kind).trim() !== "" ? text(entry.kind).trim() : "Workspace",
      standard: entry.standard === true,
      public: entry.public === true,
      for_user: optionalText(entry.for_user),
      roles: strings(entry.roles),
      sequence_id: integer(entry.sequence_id),
      hidden: entry.hidden === true,
      parent_page: optionalText(entry.parent_page),
    });
  }
  return rows;
}

/**
 * Who may see the page.
 *
 * A page private to one user is *not* public even if both flags are set: the
 * owner is the narrower audience and the server's `visible_to` treats it that
 * way. Roles are only consulted for a page that is neither.
 */
export function workspaceVisibility(row: WorkspacePageRow): WorkspaceVisibility {
  if (row.for_user !== null) {
    return { kind: "for_user", user: row.for_user };
  }
  if (row.public) {
    return { kind: "public" };
  }
  if (row.roles.length > 0) {
    return { kind: "roles", roles: row.roles };
  }
  return { kind: "none" };
}

/**
 * Whether the signed-in user's roles include a workspace administrator.
 *
 * This only decides whether the screen offers the reset/delete buttons and the
 * "New workspace" link. It never authorizes anything: every write still goes
 * through the server's `Write`/`Delete` permission, and a refusal is shown
 * verbatim.
 */
export function canManageWorkspaces(roles: readonly string[]): boolean {
  return roles.some((role) => WORKSPACE_ADMIN_ROLES.has(role.trim()));
}

/** The generic `Workspace` form route when the navigation does not carry it. */
export const WORKSPACE_FORM_FALLBACK = "/desk/Build/Workspace";

function findWorkspaceRoute(items: readonly DeskSidebarEntry[] | undefined): string | null {
  if (!Array.isArray(items)) {
    return null;
  }
  for (const item of items) {
    if (
      item.doctype === "Workspace" &&
      typeof item.route === "string" &&
      item.route.trim() !== ""
    ) {
      return item.route.replace(/\/+$/, "");
    }
    const nested = findWorkspaceRoute(item.items);
    if (nested !== null) {
      return nested;
    }
  }
  return null;
}

/**
 * The list route of the generic `Workspace` form.
 *
 * The `Build` workspace links `Workspace` as a DocType, so the page list the
 * tab already fetched names the route (`/desk/Build/Workspace`). Reading it
 * from the feed keeps the link correct if an install renames the module; the
 * constant is only the fallback for a layout that hides every `Workspace` link.
 */
export function workspaceFormBase(pages: readonly DeskModule[]): string {
  for (const page of pages) {
    const route = findWorkspaceRoute(page.items);
    if (route !== null) {
      return route;
    }
  }
  return WORKSPACE_FORM_FALLBACK;
}

/**
 * Where the generic form opens: the list for a new page, the document for an
 * existing one. Never a second editor — the tab only links to the form.
 */
export function workspaceFormRoute(base: string, name?: string | null): string {
  const clean = base.replace(/\/+$/, "");
  if (name === undefined || name === null || name.trim() === "") {
    return `${clean}/new`;
  }
  return `${clean}/${encodeURIComponent(name.trim())}`;
}
