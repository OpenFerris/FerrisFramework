/**
 * The desk grid (`/desk`): arrangement rules, mirror types and its two calls.
 *
 * The behaviour is the Leptos desk's (`ferris-web/src/desk/desktop/arrange.rs`)
 * ported as pure functions: move an icon inside a list, file it into a folder,
 * take it out, hide it, and fold the grid back into the placements
 * `PUT /api/desk-layout` accepts. Folders are one level deep by construction —
 * a folder holds workspaces, never folders — so every edit ends there.
 *
 * `DeskIcon` comes from `src/app/types.ts`, the documented M1 mirror of
 * `ferris_schema::contract::desk`. Only the placement shape (`DeskIconPlacement`,
 * which has no ts-rs export either) is added here, with a defensive reader.
 */

import type { DeskIcon } from "@/app/types";
import type { JsonValue } from "@bindings/serde_json/JsonValue";
import { t } from "@/app/text";
import { apiGet, apiRequest, errorText } from "./effects";

/** The icon a folder gets until the user picks another one. */
const DEFAULT_FOLDER_ICON = "Folder";
const DEFAULT_WORKSPACE_ICON = "grid";

/** The short folder icon list the picker offers, as (stored value, glyph name). */
export const FOLDER_ICONS: ReadonlyArray<readonly [string, string]> = [
  ["Folder", "folder"],
  ["Boxes", "boxes"],
  ["Briefcase", "briefcase"],
  ["Building2", "building-2"],
  ["Truck", "truck"],
  ["Receipt", "receipt"],
  ["Users", "users"],
  ["Wrench", "wrench"],
];

/** Folder accents, as (stored value, token utility classes from `tokens.css`). */
export const FOLDER_COLORS: ReadonlyArray<readonly [string, string]> = [
  ["slate", "bg-folder-slate/15 text-folder-slate"],
  ["blue", "bg-folder-blue/15 text-folder-blue"],
  ["emerald", "bg-folder-emerald/15 text-folder-emerald"],
  ["amber", "bg-folder-amber/15 text-folder-amber"],
  ["rose", "bg-folder-rose/15 text-folder-rose"],
  ["violet", "bg-folder-violet/15 text-folder-violet"],
];

/** One entry of the user's saved arrangement (`DeskIconPlacement`). */
interface DeskIconPlacement {
  workspace: string;
  folder: string;
  label: string;
  icon: string;
  color: string;
  items: string[];
  hidden: boolean;
}

/** Where a dropped icon goes: which list, next to what, on which side. */
export interface IconDrop {
  inside?: string;
  target?: string;
  after: boolean;
}

function dropOnto(target: string | undefined, after: boolean): IconDrop {
  return { target, after };
}

function dropWithin(folder: string, target: string | undefined, after: boolean): IconDrop {
  return { inside: folder, target, after };
}

function cloneIcon(icon: DeskIcon): DeskIcon {
  return {
    ...icon,
    items: (icon.items ?? []).map(cloneIcon),
  };
}

function folder(icon: DeskIcon): boolean {
  return icon.kind === "folder";
}

/** The folder with this id, if the grid has one. */
export function folderOf(icons: DeskIcon[], id: string): DeskIcon | undefined {
  return icons.find((icon) => icon.id === id && folder(icon));
}

function takeIcon(icons: DeskIcon[], dragged: string): { taken: DeskIcon; rest: DeskIcon[] } | null {
  let taken: DeskIcon | null = null;
  const rest: DeskIcon[] = [];
  for (const icon of icons) {
    if (icon.id === dragged) {
      taken = cloneIcon(icon);
      continue;
    }
    if (folder(icon)) {
      const nested = takeIcon(icon.items ?? [], dragged);
      if (nested !== null) {
        taken = nested.taken;
        rest.push({ ...cloneIcon(icon), items: nested.rest });
      } else {
        rest.push(cloneIcon(icon));
      }
      continue;
    }
    rest.push(cloneIcon(icon));
  }
  return taken === null ? null : { taken, rest };
}

function insertAt(
  items: DeskIcon[],
  moved: DeskIcon,
  target: string | undefined,
  after: boolean,
): void {
  const at = target === undefined ? -1 : items.findIndex((icon) => icon.id === target);
  if (at === -1) {
    items.push(moved);
  } else {
    items.splice(after ? at + 1 : at, 0, moved);
  }
}

/**
 * Move `dragged` where the drop says it goes. A drop inside a folder reorders
 * within it (folders hold workspaces only); a drop on a folder files the icon;
 * a drop elsewhere reorders the desk. Dropping an icon on itself is a no-op.
 */
export function moveIcon(icons: DeskIcon[], dragged: string, drop: IconDrop): DeskIcon[] {
  const taken = takeIcon(icons, dragged);
  if (taken === null) {
    return icons.map(cloneIcon);
  }
  const { taken: moved, rest } = taken;
  if (drop.target === dragged && drop.inside === undefined) {
    return icons.map(cloneIcon);
  }

  if (drop.inside !== undefined) {
    const target = rest.find((icon) => icon.id === drop.inside && folder(icon));
    const targetId = drop.target === dragged ? undefined : drop.target;
    if (target === undefined) {
      rest.push(moved);
    } else {
      insertAt(target.items ?? (target.items = []), moved, targetId, drop.after);
    }
    return rest;
  }

  const target = drop.target?.trim();
  const landing = target === undefined || target === "" ? undefined : target;
  const targetFolder = landing === undefined ? undefined : rest.find((icon) => icon.id === landing);
  if (targetFolder !== undefined && folder(targetFolder)) {
    if (folder(moved)) {
      insertAt(rest, moved, landing, drop.after);
    } else {
      targetFolder.items = [...(targetFolder.items ?? []), moved];
    }
    return rest;
  }
  insertAt(rest, moved, landing, drop.after);
  return rest;
}

/** Move an icon one position inside the list that currently holds it. */
export function moveRelative(icons: DeskIcon[], id: string, delta: number): DeskIcon[] {
  const moveIn = (list: DeskIcon[]): boolean => {
    const at = list.findIndex((icon) => icon.id === id);
    if (at !== -1) {
      const next = at + delta;
      if (next < 0 || next >= list.length) {
        return true;
      }
      const [item] = list.splice(at, 1);
      if (item !== undefined) {
        list.splice(next, 0, item);
      }
      return true;
    }
    for (const icon of list) {
      if (folder(icon) && moveIn(icon.items ?? (icon.items = []))) {
        return true;
      }
    }
    return false;
  };
  const next = icons.map(cloneIcon);
  moveIn(next);
  return next;
}

/** File a workspace into `folderId` (or the root when it is empty). */
export function moveToFolder(
  icons: DeskIcon[],
  id: string,
  folderId: string | null,
): DeskIcon[] {
  if (folderId === null) {
    return moveIcon(icons, id, dropOnto(undefined, false));
  }
  return moveIcon(icons, id, dropWithin(folderId, undefined, false));
}

/** Rename a folder and dress it (one save for label/icon/colour). */
export function editFolder(
  icons: DeskIcon[],
  id: string,
  label: string,
  icon: string,
  color: string,
): DeskIcon[] {
  return icons.map((found) => {
    if (found.id !== id || !folder(found)) {
      return cloneIcon(found);
    }
    const next = cloneIcon(found);
    const cleanLabel = label.trim();
    if (cleanLabel !== "") {
      next.label = cleanLabel;
    }
    if (icon.trim() !== "") {
      next.icon = icon.trim();
    }
    next.color = color.trim() === "" ? null : color.trim();
    return next;
  });
}

/** Delete a folder; its workspaces return to the desk root. */
export function deleteFolder(icons: DeskIcon[], id: string): DeskIcon[] {
  const out: DeskIcon[] = [];
  for (const icon of icons) {
    if (icon.id === id && folder(icon)) {
      out.push(...(icon.items ?? []).map(cloneIcon));
    } else {
      out.push(cloneIcon(icon));
    }
  }
  return out;
}

function isFiled(icons: DeskIcon[], id: string): boolean {
  return icons.some(
    (icon) =>
      folder(icon) &&
      ((icon.items ?? []).some((item) => item.id === id) || isFiled(icon.items ?? [], id)),
  );
}

/** Hide a workspace, or bring it back; a filed one leaves its folder for the root. */
export function hideIcon(icons: DeskIcon[], id: string, hidden: boolean): DeskIcon[] {
  if (!isFiled(icons, id)) {
    return icons.map((icon) =>
      icon.id === id && !folder(icon) ? { ...cloneIcon(icon), hidden } : cloneIcon(icon),
    );
  }
  const taken = takeIcon(icons, id);
  if (taken === null) {
    return icons.map(cloneIcon);
  }
  return [...taken.rest, { ...taken.taken, hidden }];
}

/** An id no icon is using, for a new folder. */
function newFolderId(icons: DeskIcon[]): string {
  let n = icons.length + 1;
  while (icons.some((icon) => icon.id === `folder-${n}`)) {
    n += 1;
  }
  return `folder-${n}`;
}

/** Add an empty folder at the end and answer the id it was given. */
export function addFolder(icons: DeskIcon[], label: string): { icons: DeskIcon[]; id: string } {
  const id = newFolderId(icons);
  return {
    icons: [
      ...icons.map(cloneIcon),
      {
        id,
        kind: "folder",
        label,
        icon: DEFAULT_FOLDER_ICON,
        color: null,
        items: [],
        hidden: false,
      },
    ],
    id,
  };
}

/** The id of the folder that currently holds `id`, or `null` at the root. */
export function folderContaining(icons: DeskIcon[], id: string): string | null {
  for (const icon of icons) {
    if (!folder(icon)) {
      continue;
    }
    if ((icon.items ?? []).some((item) => item.id === id)) {
      return icon.id;
    }
    const nested = folderContaining(icon.items ?? [], id);
    if (nested !== null) {
      return nested;
    }
  }
  return null;
}

/** The grid as the server stores it: folders, then hidden members as placements. */
export function placementsOf(icons: DeskIcon[]): DeskIconPlacement[] {
  const out: DeskIconPlacement[] = [];
  const empty = (): DeskIconPlacement => ({
    workspace: "",
    folder: "",
    label: "",
    icon: "",
    color: "",
    items: [],
    hidden: false,
  });

  for (const icon of icons) {
    if (folder(icon)) {
      out.push({
        ...empty(),
        folder: icon.id,
        label: icon.label ?? "",
        icon: icon.icon ?? "",
        color: icon.color ?? "",
        items: (icon.items ?? []).filter((item) => !item.hidden).map((item) => item.id),
      });
    } else {
      out.push({ ...empty(), workspace: icon.id, hidden: icon.hidden === true });
    }
  }
  for (const icon of icons) {
    if (!folder(icon)) {
      continue;
    }
    for (const member of icon.items ?? []) {
      if (member.hidden) {
        out.push({ ...empty(), workspace: member.id, hidden: true });
      }
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Readers and I/O                                                            */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The value of the nearest ancestor carrying `name`, or an empty string. */
export function closestAttr(target: Element, name: string): string {
  return target.closest(`[${name}]`)?.getAttribute(name) ?? "";
}

function parseIcon(value: unknown): DeskIcon | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = typeof value.id === "string" ? value.id : "";
  if (id === "") {
    return null;
  }
  return {
    id,
    kind: typeof value.kind === "string" && value.kind !== "" ? value.kind : "workspace",
    label: typeof value.label === "string" ? value.label : id,
    icon: typeof value.icon === "string" ? value.icon : null,
    color: typeof value.color === "string" ? value.color : null,
    items: Array.isArray(value.items)
      ? value.items
          .map(parseIcon)
          .filter((icon): icon is DeskIcon => icon !== null)
      : [],
    hidden: value.hidden === true,
  };
}

/** `{icons: [...]}` (the layout endpoint) or a bare array, defensively read. */
export function parseDeskIcons(value: unknown): DeskIcon[] {
  const list = Array.isArray(value) ? value : isRecord(value) ? value.icons : null;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.map(parseIcon).filter((icon): icon is DeskIcon => icon !== null);
}

/** The seed a desk shows before (or without) a saved arrangement. */
export function seededIcons(
  workspaces: Array<{ name: string; label: string; icon: string | null }>,
): DeskIcon[] {
  return workspaces.map((workspace) => ({
    id: workspace.name,
    kind: "workspace",
    label: workspace.label,
    icon: workspace.icon ?? DEFAULT_WORKSPACE_ICON,
    color: null,
    items: [],
    hidden: false,
  }));
}

export type LoadResult<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * The signed-in user's arrangement, kept for the tab.
 *
 * `/api/desk-layout` is read every time the desktop mounts, and the desktop is
 * the screen the user returns to from every workspace. A short cache lets the
 * grid paint at once; a save replaces the entry with the server's own answer,
 * and a failed read is never cached (a Retry must reach the server again).
 */
const DESK_LAYOUT_TTL_MS = 60_000;

let deskLayoutCache: { value: DeskIcon[]; at: number } | null = null;
let deskLayoutInflight: Promise<LoadResult<DeskIcon[]>> | null = null;

/** Forget the cached arrangement (after a write or an identity change). */
export function invalidateDeskIcons(): void {
  deskLayoutCache = null;
  deskLayoutInflight = null;
}

/** The cached arrangement without starting a request, or `null`. */
export function peekDeskIcons(): DeskIcon[] | null {
  if (deskLayoutCache === null) {
    return null;
  }
  return Date.now() - deskLayoutCache.at < DESK_LAYOUT_TTL_MS
    ? deskLayoutCache.value
    : null;
}

function failed(outcome: Awaited<ReturnType<typeof apiGet>>, fallback: string): LoadResult<never> {
  return { ok: false, message: errorText(outcome, fallback) };
}

/** `GET /api/desk-layout`: the signed-in user's arranged icon tree. */
export async function fetchDeskIcons(): Promise<LoadResult<DeskIcon[]>> {
  if (deskLayoutCache !== null && Date.now() - deskLayoutCache.at < DESK_LAYOUT_TTL_MS) {
    return { ok: true, value: deskLayoutCache.value };
  }
  if (deskLayoutInflight !== null) {
    return deskLayoutInflight;
  }
  const request = (async (): Promise<LoadResult<DeskIcon[]>> => {
    try {
      const outcome = await apiGet("/api/desk-layout");
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        return failed(outcome, t("desk.desktop.load_failed"));
      }
      const value = parseDeskIcons(outcome.body);
      deskLayoutCache = { value, at: Date.now() };
      return { ok: true, value };
    } finally {
      deskLayoutInflight = null;
    }
  })();
  deskLayoutInflight = request;
  return request;
}

/** `PUT /api/desk-layout`: save the arrangement and draw the server's answer. */
export async function saveDeskIcons(icons: DeskIcon[]): Promise<LoadResult<DeskIcon[]>> {
  const outcome = await apiRequest({
    method: "PUT",
    path: "/api/desk-layout",
    body: { icons: placementsOf(icons) } as unknown as JsonValue,
  });
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return failed(outcome, t("desk.desktop.save_failed"));
  }
  const value = parseDeskIcons(outcome.body);
  deskLayoutCache = { value, at: Date.now() };
  return { ok: true, value };
}

/** The token classes of a folder accent; unknown or empty falls to the muted default. */
export function folderColorClass(color: string | null | undefined): string {
  const found = FOLDER_COLORS.find(([value]) => value === color);
  return found?.[1] ?? "bg-muted text-muted-foreground";
}
