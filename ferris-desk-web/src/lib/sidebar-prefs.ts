/**
 * Per-user sidebar customization: order, hidden entries and collapsed sections.
 *
 * Frappe lets each user arrange the sidebar for themselves; the shared
 * workspace definition stays untouched, so this layer is a local overlay keyed
 * by workspace name and stored in `localStorage`. Nothing here talks to the
 * server: applying a preference only reorders or filters the navigation the
 * shell already received from `/api/modules`.
 *
 * The stored shape is versioned. Unknown versions and malformed entries fall
 * back to "no customization" rather than throwing, and ids the current
 * navigation no longer declares are ignored. New entries are not dropped: the
 * merge keeps them at the end of their section, in the order the workspace
 * declares them.
 *
 * Pure (no Solid, no DOM) so the merge rules are testable under plain Node;
 * only `readSidebarPrefs` / `writeSidebarPrefs` touch storage.
 */

import type { WorkspaceItem } from "./modules";

export const SIDEBAR_PREFS_STORAGE_KEY = "ferris.sidebar.preferences";
export const SIDEBAR_PREFS_VERSION = 1;

/** One workspace's overlay. Order and hidden are flat id lists; see `sidebarItemId`. */
export interface SidebarWorkspacePrefs {
  /** Ids in the user's preferred order; missing ids keep the workspace order, at the end. */
  order: string[];
  /** Entries the user hid. A hidden section hides its children with it. */
  hidden: string[];
  /** Sections the user collapsed. A section absent here is open. */
  collapsed: string[];
}

export interface SidebarPrefs {
  version: number;
  workspaces: Record<string, SidebarWorkspacePrefs>;
}

/** A row of the customize dialog: the applied order, hidden entries included. */
export interface SidebarRow {
  id: string;
  item: WorkspaceItem;
  /** Nesting level, 0 for a top-level entry. */
  depth: number;
  /** Position among this entry's siblings in the applied order. */
  index: number;
  /** Number of siblings in this container. */
  count: number;
  hidden: boolean;
}

export function emptySidebarPrefs(): SidebarPrefs {
  return { version: SIDEBAR_PREFS_VERSION, workspaces: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function uniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.trim() !== "" && !seen.has(entry)) {
      seen.add(entry);
      out.push(entry);
    }
  }
  return out;
}

function workspacePrefs(value: unknown): SidebarWorkspacePrefs | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    order: uniqueStrings(value.order),
    hidden: uniqueStrings(value.hidden),
    collapsed: uniqueStrings(value.collapsed),
  };
}

/**
 * Decode a sidebar preferences value from any source.
 *
 * The local cache and the server's `sidebar_preferences` share this parser.
 * A version this build does not know is treated as "no customization": the
 * alternative (guessing at a future shape) would silently mangle an order the
 * user can still see. A non-object has the same outcome.
 */
export function parseSidebarPrefsValue(value: unknown): SidebarPrefs {
  if (!isRecord(value) || value.version !== SIDEBAR_PREFS_VERSION) {
    return emptySidebarPrefs();
  }
  const source = isRecord(value.workspaces) ? value.workspaces : {};
  const workspaces: Record<string, SidebarWorkspacePrefs> = {};
  for (const [name, entry] of Object.entries(source)) {
    if (name.trim() === "") {
      continue;
    }
    const parsed = workspacePrefs(entry);
    if (parsed !== null) {
      workspaces[name] = parsed;
    }
  }
  return { version: SIDEBAR_PREFS_VERSION, workspaces };
}

/**
 * Read a stored blob defensively. Corrupt JSON is "no customization".
 */
export function parseSidebarPrefs(raw: string | null): SidebarPrefs {
  if (raw === null || raw.trim() === "") {
    return emptySidebarPrefs();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return emptySidebarPrefs();
  }
  return parseSidebarPrefsValue(parsed);
}

/** The bytes written to storage; the shape `parseSidebarPrefs` reads. */
export function serializeSidebarPrefs(prefs: SidebarPrefs): string {
  return JSON.stringify({
    version: SIDEBAR_PREFS_VERSION,
    workspaces: prefs.workspaces,
  });
}

export function readSidebarPrefs(): SidebarPrefs {
  if (typeof window === "undefined") {
    return emptySidebarPrefs();
  }
  try {
    return parseSidebarPrefs(window.localStorage.getItem(SIDEBAR_PREFS_STORAGE_KEY));
  } catch {
    return emptySidebarPrefs();
  }
}

/** Persist; storage may be disabled or full, which only loses the preference. */
export function writeSidebarPrefs(prefs: SidebarPrefs): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const raw = serializeSidebarPrefs(prefs);
    if (window.localStorage.getItem(SIDEBAR_PREFS_STORAGE_KEY) === raw) {
      return;
    }
    window.localStorage.setItem(SIDEBAR_PREFS_STORAGE_KEY, raw);
  } catch {
    // See above.
  }
}

/** The overlay for one workspace; absent means "nothing customized". */
export function workspaceSidebarPrefs(
  prefs: SidebarPrefs,
  name: string,
): SidebarWorkspacePrefs {
  const entry = prefs.workspaces[name];
  return entry === undefined
    ? { order: [], hidden: [], collapsed: [] }
    : entry;
}

/** Replace one workspace's overlay without touching the others. */
export function withWorkspaceSidebarPrefs(
  prefs: SidebarPrefs,
  name: string,
  entry: SidebarWorkspacePrefs,
): SidebarPrefs {
  return {
    version: SIDEBAR_PREFS_VERSION,
    workspaces: { ...prefs.workspaces, [name]: entry },
  };
}

/** Drop one workspace's overlay; every other workspace keeps its own. */
export function resetSidebarWorkspace(
  prefs: SidebarPrefs,
  name: string,
): SidebarPrefs {
  if (!(name in prefs.workspaces)) {
    return prefs;
  }
  const workspaces = { ...prefs.workspaces };
  delete workspaces[name];
  return { version: SIDEBAR_PREFS_VERSION, workspaces };
}

/**
 * A stable id for an entry inside its navigation tree.
 *
 * The id is the encoded path of `item.name` segments. Reordering the
 * navigation does not change it, and a renamed entry simply becomes a new id:
 * its old order/hidden preference is then stale and ignored.
 */
export function sidebarItemId(parentId: string, item: WorkspaceItem): string {
  const name = item.name.trim() !== "" ? item.name : item.route ?? item.label;
  const segment = encodeURIComponent(name);
  return parentId === "" ? segment : `${parentId}/${segment}`;
}

function rankMap(order: readonly string[]): Map<string, number> {
  const rank = new Map<string, number>();
  for (const [index, id] of order.entries()) {
    if (!rank.has(id)) {
      rank.set(id, index);
    }
  }
  return rank;
}

function sortIds<T extends { id: string; index: number }>(
  rows: ReadonlyArray<T>,
  rank: Map<string, number>,
): T[] {
  return [...rows].sort((left, right) => {
    const leftRank = rank.get(left.id) ?? Number.POSITIVE_INFINITY;
    const rightRank = rank.get(right.id) ?? Number.POSITIVE_INFINITY;
    return leftRank === rightRank ? left.index - right.index : leftRank - rightRank;
  });
}

/**
 * The navigation after applying one workspace's overlay.
 *
 * Entries absent from `order` keep the declared order and go after the entries
 * the user placed. Hidden entries and their subtrees are removed; the source
 * items are never mutated, so the server navigation stays pristine.
 */
export function applySidebarPrefs(
  items: readonly WorkspaceItem[],
  prefs: SidebarWorkspacePrefs | undefined,
): WorkspaceItem[] {
  const rank = rankMap(prefs?.order ?? []);
  const hidden = new Set(prefs?.hidden ?? []);

  const walk = (
    source: readonly WorkspaceItem[],
    parentId: string,
  ): WorkspaceItem[] => {
    const rows = source.map((item, index) => ({
      item,
      id: sidebarItemId(parentId, item),
      index,
    }));
    return sortIds(rows, rank)
      .filter((row) => !hidden.has(row.id))
      .map((row) => ({
        ...row.item,
        children: walk(row.item.children, row.id),
      }));
  };

  return walk(items, "");
}

/** Every group id in the declared tree, for seeding collapse state. */
export function sidebarGroupIds(items: readonly WorkspaceItem[]): string[] {
  const out: string[] = [];
  const walk = (source: readonly WorkspaceItem[], parentId: string): void => {
    for (const item of source) {
      const id = sidebarItemId(parentId, item);
      if (item.kind === "group") {
        out.push(id);
      }
      walk(item.children, id);
    }
  };
  walk(items, "");
  return out;
}

/** The full applied order, hidden entries included (the dialog's row order). */
export function sidebarRows(
  items: readonly WorkspaceItem[],
  prefs: SidebarWorkspacePrefs | undefined,
): SidebarRow[] {
  const rank = rankMap(prefs?.order ?? []);
  const hidden = new Set(prefs?.hidden ?? []);

  const walk = (
    source: readonly WorkspaceItem[],
    parentId: string,
    depth: number,
  ): SidebarRow[] => {
    const rows = sortIds(
      source.map((item, index) => ({
        item,
        id: sidebarItemId(parentId, item),
        index,
      })),
      rank,
    );
    const out: SidebarRow[] = [];
    for (const [index, row] of rows.entries()) {
      out.push({
        id: row.id,
        item: row.item,
        depth,
        index,
        count: rows.length,
        hidden: hidden.has(row.id),
      });
      out.push(...walk(row.item.children, row.id, depth + 1));
    }
    return out;
  };

  return walk(items, "", 0);
}

/** The flat applied order of every known entry, hidden ones included. */
export function sidebarDisplayOrder(
  items: readonly WorkspaceItem[],
  prefs: SidebarWorkspacePrefs | undefined,
): string[] {
  return sidebarRows(items, prefs).map((row) => row.id);
}

/**
 * Move an entry one place up (`-1`) or down (`+1`) among its siblings.
 *
 * Siblings only: a link never jumps out of its section, and moving a section
 * moves its visible position without touching the order of its children.
 */
export function moveSidebarItem(
  items: readonly WorkspaceItem[],
  prefs: SidebarWorkspacePrefs,
  id: string,
  delta: number,
): SidebarWorkspacePrefs {
  const rows = sidebarRows(items, prefs);
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined) {
    return prefs;
  }
  const target = row.index + delta;
  if (target < 0 || target >= row.count) {
    return prefs;
  }

  const parent = parentPath(row.id);
  const siblings = rows.filter(
    (candidate) => candidate.depth === row.depth && parentPath(candidate.id) === parent,
  );
  const other = siblings[target];
  if (other === undefined) {
    return prefs;
  }

  const order = rows.map((candidate) => candidate.id);
  const from = order.indexOf(id);
  const to = order.indexOf(other.id);
  if (from < 0 || to < 0) {
    return prefs;
  }
  order[from] = other.id;
  order[to] = id;
  return { ...prefs, order };
}

/**
 * The container of an id: everything up to its last `/`.
 *
 * A group's children are its own container, never its siblings', so this is
 * enough to keep a move inside the section the user pointed at.
 */
function parentPath(id: string): string {
  const slash = id.lastIndexOf("/");
  return slash < 0 ? "" : id.slice(0, slash);
}

/** Add or remove an entry from the hidden set. */
export function setSidebarItemHidden(
  prefs: SidebarWorkspacePrefs,
  id: string,
  hidden: boolean,
): SidebarWorkspacePrefs {
  const current = new Set(prefs.hidden);
  if (hidden) {
    current.add(id);
  } else {
    current.delete(id);
  }
  return { ...prefs, hidden: [...current] };
}

export function toggleSidebarItemHidden(
  prefs: SidebarWorkspacePrefs,
  id: string,
): SidebarWorkspacePrefs {
  return setSidebarItemHidden(prefs, id, !prefs.hidden.includes(id));
}

/** Record a section's collapse state; the sidebar's toggle persists through this. */
export function setSidebarSectionCollapsed(
  prefs: SidebarWorkspacePrefs,
  id: string,
  collapsed: boolean,
): SidebarWorkspacePrefs {
  const current = new Set(prefs.collapsed);
  if (collapsed) {
    current.add(id);
  } else {
    current.delete(id);
  }
  return { ...prefs, collapsed: [...current] };
}
