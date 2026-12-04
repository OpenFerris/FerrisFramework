/**
 * The desk navigation: `/api/modules` -> workspaces the sidebar can draw.
 *
 * `DeskLayout::workspaces` is the list of workspaces the loaded apps declared;
 * `ferris-web/src/app/state.rs` turns each `DeskModule` into a `Workspace`
 * (label fallback, kind mapping) and this module mirrors that conversion, the
 * route matching the sidebar uses and the workspace/label indexes the
 * breadcrumbs and the global search resolve names through.
 *
 * Everything here except `fetchDeskLayout`/`fetchNavigation` is pure, so the
 * "which workspace owns this route" rule is testable without a browser.
 */

import { parseDeskLayout, type DeskIcon, type DeskLayout, type DeskModule } from "@/app/types";
import { apiRequest } from "./effects";

export type WorkspaceItemKind = "doctype" | "route" | "url" | "group";

export interface WorkspaceItem {
  name: string;
  label: string;
  kind: WorkspaceItemKind;
  doctype: string | null;
  icon: string | null;
  route: string | null;
  href: string | null;
  open_in_new_tab: boolean;
  children: WorkspaceItem[];
}

export interface Workspace {
  name: string;
  label: string;
  module: string;
  icon: string | null;
  items: WorkspaceItem[];
  /**
   * `/api/workspaces` found block rows for this workspace, so it has a page at
   * `/workspace/{name}`. The `/api/modules` feed is the sidebar and carries no
   * blocks, so this flag comes from the page list (see `lib/workspaces.ts`).
   */
  hasPage?: boolean;
}

export interface DeskNavigation {
  workspaces: Workspace[];
  icons: DeskIcon[];
}

/**
 * The navigation the whole tab shares.
 *
 * The shell, the desktop grid and the calendar all ask for the navigation,
 * sometimes on the same paint and sometimes on a later route: they await one
 * `GET /api/modules` per tab instead of one per page. The answer is per-user
 * (permissions filter the workspaces), so the session invalidates it when the
 * identity changes.
 */
let cached: DeskLayout | null = null;
/** One request in flight, shared by concurrent readers. Cleared on settle. */
let inFlight: Promise<DeskLayout | null> | null = null;

/**
 * Forget the cached navigation.
 *
 * Call it after a write that changes the layout or a workspace (for example
 * `PUT /api/desk-layout`) and whenever the signed-in user changes: the next
 * `fetchNavigation()` must observe the new state instead of reusing the answer
 * that belongs to the previous one.
 */
export function invalidateNavigation(): void {
  cached = null;
  inFlight = null;
}

/** `GET /api/modules`; `null` when the request failed or the body was not a layout. */
export async function fetchDeskLayout(): Promise<DeskLayout | null> {
  if (cached !== null) {
    return cached;
  }
  if (inFlight !== null) {
    return inFlight;
  }
  const request = requestDeskLayout().catch(() => null);
  inFlight = request;
  try {
    const layout = await request;
    // A failed read is not cached: the shell's retry must reach the server
    // again, exactly as it did when every caller fetched on its own.
    if (layout !== null && inFlight === request) {
      cached = layout;
    }
    return layout;
  } finally {
    if (inFlight === request) {
      inFlight = null;
    }
  }
}

async function requestDeskLayout(): Promise<DeskLayout | null> {
  const outcome = await apiRequest({ method: "GET", path: "/api/modules", body: null });
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return null;
  }
  return parseDeskLayout(outcome.body);
}

export async function fetchNavigation(): Promise<DeskNavigation | null> {
  const layout = await fetchDeskLayout();
  if (layout === null) {
    return null;
  }
  return {
    workspaces: toWorkspaces(layout.workspaces ?? []),
    icons: layout.icons ?? [],
  };
}

export function toWorkspaces(modules: DeskModule[]): Workspace[] {
  return modules.map(toWorkspace);
}

function toWorkspace(module: DeskModule): Workspace {
  return {
    name: module.name,
    label: module.label !== undefined && module.label.trim() !== "" ? module.label : module.name,
    module: module.module !== undefined && module.module !== "" ? module.module : module.name,
    icon: module.icon ?? null,
    items: (module.items ?? []).map(toItem),
  };
}

function toItem(entry: NonNullable<DeskModule["items"]>[number]): WorkspaceItem {
  let kind: WorkspaceItemKind = "route";
  if (entry.kind === "doctype") {
    kind = "doctype";
  } else if (entry.kind === "url") {
    kind = "url";
  } else if (entry.kind === "group") {
    kind = "group";
  }
  return {
    name: entry.name ?? entry.doctype ?? entry.label,
    label: entry.label,
    kind,
    doctype: entry.doctype ?? null,
    icon: entry.icon ?? null,
    route: entry.route ?? null,
    href: entry.href ?? null,
    open_in_new_tab: entry.open_in_new_tab ?? false,
    children: (entry.items ?? []).map(toItem),
  };
}

/**
 * Where selecting a workspace takes you: its first internal link, walking
 * groups depth-first. External links are skipped so switching a workspace never
 * leaves the desk. `null` means the workspace has nowhere to go.
 */
export function firstRoute(workspace: Workspace): string | null {
  const walk = (items: WorkspaceItem[]): string | null => {
    for (const item of items) {
      if (item.kind === "group") {
        const nested = walk(item.children);
        if (nested !== null) {
          return nested;
        }
      } else if (item.kind !== "url" && item.route !== null && item.route !== "") {
        return item.route;
      }
    }
    return null;
  };
  return walk(workspace.items);
}

/**
 * One layer of the workspace switcher: a desk folder with the workspaces it
 * groups, or a loose workspace (`folder === null`).
 *
 * Mirrors `desk/sidebar/header_dropdown.rs::workspaces_menu`: the user's own
 * arrangement decides the order and folders, and any workspace the arrangement
 * does not mention is appended so it can never become unreachable.
 */
export interface WorkspaceGroup {
  folder: DeskIcon | null;
  workspaces: Workspace[];
}

export function workspaceGroups(icons: DeskIcon[], workspaces: Workspace[]): WorkspaceGroup[] {
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));
  const placed = new Set<string>();
  const groups: WorkspaceGroup[] = [];

  for (const icon of icons) {
    if (icon.kind === "folder") {
      const members: Workspace[] = [];
      for (const member of icon.items ?? []) {
        const workspace = byName.get(member.id);
        if (workspace !== undefined && !placed.has(workspace.name)) {
          placed.add(workspace.name);
          members.push(workspace);
        }
      }
      groups.push({ folder: icon, workspaces: members });
      continue;
    }
    const workspace = byName.get(icon.id);
    if (workspace !== undefined && !placed.has(workspace.name)) {
      placed.add(workspace.name);
      groups.push({ folder: null, workspaces: [workspace] });
    }
  }

  for (const workspace of workspaces) {
    if (!placed.has(workspace.name)) {
      groups.push({ folder: null, workspaces: [workspace] });
    }
  }
  return groups;
}

/**
 * Whether a route names this workspace (group children included).
 *
 * A `/workspace/{name}` page names its workspace outright: the page is the
 * workspace, not one of its links, so the sidebar keeps highlighting it.
 */
export function workspaceMatches(workspace: Workspace, route: string): boolean {
  const pageName = workspacePageName(route);
  if (pageName !== null) {
    return pageName === workspace.name;
  }
  const walk = (items: WorkspaceItem[]): boolean =>
    items.some((item) => {
      if (item.kind === "group") {
        return walk(item.children);
      }
      if (item.kind === "url") {
        return false;
      }
      return item.route !== null && routeIsActive(route, item.route);
    });
  return walk(workspace.items);
}

/** The page route of a workspace: `/workspace/{name}`. */
export function workspacePageRoute(name: string): string {
  return `/workspace/${encodeURIComponent(name)}`;
}

/**
 * The decoded name of a `/workspace/{name}` route, or `null`.
 *
 * A trailing segment (a future sub-route) is ignored, so `/workspace/ops/x`
 * still names `ops` for the sidebar highlight.
 */
export function workspacePageName(pathname: string): string | null {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  if (segments.length < 2 || segments[0] !== "workspace") {
    return null;
  }
  const raw = segments[1] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The workspace the sidebar shows.
 *
 * A route that names exactly one workspace decides outright. An ambiguous or
 * unknown route defers to the user's explicit pick, then to the first match,
 * then to the first workspace — the same rule as `desk/sidebar/mod.rs`, where
 * apps may reuse a route across workspaces.
 *
 * The pick is a hint, not a bypass: a name that does not match the current
 * route is stale (the user is on another module) and must not win over the
 * workspace the URL actually names. "Unknown route" still honours the pick, so
 * a page outside every workspace keeps the rail the user chose.
 */
export function activeWorkspaceIndex(
  workspaces: Workspace[],
  route: string,
  picked: string | null,
): number {
  if (workspaces.length === 0) {
    return 0;
  }
  const matches = workspaces
    .map((workspace, index) => (workspaceMatches(workspace, route) ? index : -1))
    .filter((index) => index >= 0);
  if (matches.length === 1) {
    return matches[0] ?? 0;
  }
  const pickedIndex =
    picked === null ? -1 : workspaces.findIndex((workspace) => workspace.name === picked);
  const pinned = pickedIndex >= 0 && (matches.length === 0 || matches.includes(pickedIndex));
  return pinned ? pickedIndex : (matches[0] ?? 0);
}

export function routeIsActive(current: string, target: string): boolean {
  if (target === "") {
    return false;
  }
  return current === target || current.startsWith(`${target}/`);
}

/** The list route of a doctype, walking every workspace and group. */
export function doctypeRoute(workspaces: Workspace[], doctype: string): string | null {
  const walk = (items: WorkspaceItem[]): string | null => {
    for (const item of items) {
      if (
        item.kind === "doctype" &&
        item.doctype === doctype &&
        item.route !== null &&
        item.route !== ""
      ) {
        return item.route;
      }
      const nested = walk(item.children);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  };
  for (const workspace of workspaces) {
    const route = walk(workspace.items);
    if (route !== null) {
      return route;
    }
  }
  return null;
}

/**
 * Where "My profile" goes: the signed-in user's own User form. The module comes
 * from the feed so a renamed Users workspace still opens; the built-in module
 * is only the fallback before the navigation lands.
 */
export function userFormRoute(workspaces: Workspace[], user: { id: string; email: string }): string {
  const base = doctypeRoute(workspaces, "User") ?? "/desk/Users/User";
  const document = user.id.trim() !== "" ? user.id.trim() : user.email.trim();
  if (document === "") {
    return base;
  }
  return `${base.replace(/\/$/, "")}/${encodeURIComponent(document)}`;
}

/**
 * DocType and module labels indexed from the desk navigation.
 *
 * The server already translates the labels it ships in `/api/modules`, so the
 * breadcrumbs and search subtitles read the same language as the sidebar. A
 * name the navigation does not list falls back to the raw segment.
 */
export interface NavLabels {
  workspace(name: string): string;
  module(name: string): string;
  doctype(name: string): string;
}

export function navLabels(workspaces: Workspace[]): NavLabels {
  const modules: Array<[string, string]> = [];
  const workspacesByName: Array<[string, string]> = [];
  const doctypes: Array<[string, string]> = [];

  const collect = (items: WorkspaceItem[]): void => {
    for (const item of items) {
      if (
        item.doctype !== null &&
        item.label.trim() !== "" &&
        item.label !== item.doctype
      ) {
        pushOnce(doctypes, item.doctype, item.label);
      }
      collect(item.children);
    }
  };

  for (const workspace of workspaces) {
    pushOnce(workspacesByName, workspace.name, workspace.label);
    pushOnce(modules, workspace.module, workspace.label);
    collect(workspace.items);
  }

  return {
    workspace: (name) => lookup(workspacesByName, name) ?? name,
    module: (name) => lookup(modules, name) ?? name,
    doctype: (name) => lookup(doctypes, name) ?? name,
  };
}

function pushOnce(pairs: Array<[string, string]>, key: string, value: string): void {
  if (value.trim() === "") {
    return;
  }
  if (!pairs.some(([seen]) => seen === key)) {
    pairs.push([key, value]);
  }
}

function lookup(pairs: Array<[string, string]>, key: string): string | undefined {
  return pairs.find(([name]) => name === key)?.[1];
}

const ALLOWED_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/**
 * The allow-list for `href`/`src` values, matching `ferris_web_shared::url`:
 * relative references and `http`/`https`/`mailto`/`tel`, nothing else. A
 * workspace URL is metadata, and `javascript:` must never reach an attribute.
 */
export function safeHref(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }
  for (const char of trimmed) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      return null;
    }
  }
  const delimiter = [...trimmed].findIndex((char) => char === ":" || char === "/" || char === "?" || char === "#");
  if (delimiter === -1 || trimmed[delimiter] !== ":") {
    return trimmed;
  }
  const scheme = trimmed.slice(0, delimiter).toLowerCase();
  return ALLOWED_SCHEMES.has(scheme) ? trimmed : null;
}
