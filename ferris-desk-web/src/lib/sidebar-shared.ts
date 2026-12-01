/**
 * The shared sidebar layer: the other workspaces filed under the active
 * workspace's module.
 *
 * A Frappe module owns several pages (Selling ships Selling and Selling
 * Settings), but the rail has always painted only the active workspace. This
 * module derives one small section — "More in <module>" — from the navigation
 * the shell already has, so a sibling page stays one click away without
 * turning the rail into a second module dock.
 *
 * Pure on purpose (no Solid, no DOM): the grouping rule and the destination
 * rule are what a test can pin down, and the sidebar only paints the result.
 * It reads `Workspace[]` from `/api/modules`, whose order is the declared one;
 * the shared section keeps that order instead of sorting labels.
 */

import { firstRoute, workspacePageRoute, type Workspace } from "./modules";

/** One sibling workspace, ready to paint as a rail link. */
export interface SidebarSharedEntry {
  name: string;
  label: string;
  icon: string | null;
  /** The internal Desk route the entry opens. */
  href: string;
}

/** The sibling workspaces of the active page's module, in declared order. */
export interface SidebarSharedSection {
  /** The module the entries belong to (`Workspace.module`), as declared. */
  module: string;
  entries: SidebarSharedEntry[];
}

/**
 * A module identifier for the rail label.
 *
 * A declaration usually names its module the way it wants it read (`Build`,
 * `GEO`), so a value with capitals is left alone. An all-lowercase id or one
 * with separators (`selling`, `hr_settings`) is humanised the way the server
 * humanises identifiers, because "More in selling" would read like a typo.
 */
export function moduleLabel(module: string): string {
  const trimmed = module.trim();
  if (trimmed === "" || /[A-Z]/.test(trimmed)) {
    return trimmed;
  }
  return trimmed
    .split(/[-_\s]+/)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/**
 * Where a workspace link goes.
 *
 * Its first internal route is the honest destination today: it is the page the
 * workspace switcher already opens, and it exists for every declared workspace.
 * A workspace with no internal link (only URL shortcuts) falls back to its own
 * canonical page, `/workspace/<name>`, so the entry is never a dead anchor.
 */
export function workspaceDestination(workspace: Workspace): string {
  const route = firstRoute(workspace);
  if (route !== null && route !== "") {
    return route;
  }
  return workspacePageRoute(workspace.name);
}

/**
 * The shared section for the active workspace, or `null` when there is none.
 *
 * * the module comes from the active workspace and is compared trimmed and
 *   case-insensitively, because two declarations may disagree on casing;
 * * the active workspace is never listed, and a name is listed once even if
 *   the navigation carries it twice;
 * * a module with a single workspace produces `null`: there is nothing shared.
 */
export function sharedModuleSection(
  workspaces: readonly Workspace[],
  activeName: string,
): SidebarSharedSection | null {
  const name = activeName.trim();
  if (name === "") {
    return null;
  }
  const active = workspaces.find((workspace) => workspace.name === name);
  if (active === undefined) {
    return null;
  }
  const module = active.module.trim();
  if (module === "") {
    return null;
  }

  const wanted = module.toLowerCase();
  const seen = new Set<string>([active.name]);
  const entries: SidebarSharedEntry[] = [];
  for (const workspace of workspaces) {
    if (workspace.module.trim().toLowerCase() !== wanted) {
      continue;
    }
    if (seen.has(workspace.name)) {
      continue;
    }
    seen.add(workspace.name);
    const label = workspace.label.trim() !== "" ? workspace.label.trim() : workspace.name;
    const icon = (workspace.icon ?? "").trim();
    entries.push({
      name: workspace.name,
      label,
      icon: icon === "" ? null : icon,
      href: workspaceDestination(workspace),
    });
  }

  return entries.length === 0 ? null : { module, entries };
}
