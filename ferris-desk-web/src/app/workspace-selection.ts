/**
 * The workspace the user last opened, for the rail and the breadcrumb.
 *
 * A route can name more than one workspace: `/desk/Selling/Item` belongs to
 * every workspace whose module is `Selling`, so the URL alone cannot decide
 * which one is active. This small store records the explicit choice made when
 * a workspace is opened (a desk tile, the switcher or `/desk/workspace/{name}`) and
 * keeps it in `sessionStorage` so reloading a shared route leaves the same rail
 * in place.
 *
 * It is an instant-paint hint, never authority. `activeWorkspaceIndex` still
 * requires the pinned workspace to match the current route, so a name left over
 * from another module cannot outrank the URL.
 */

import { createSignal } from "solid-js";

export const PICKED_WORKSPACE_STORAGE_KEY = "ferris.desk.workspace";

function storage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    // Session scope: the pin belongs to this tab, like the navigation it feeds.
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function readPicked(): string | null {
  const store = storage();
  if (store === null) {
    return null;
  }
  try {
    const value = store.getItem(PICKED_WORKSPACE_STORAGE_KEY);
    return value === null || value.trim() === "" ? null : value;
  } catch {
    return null;
  }
}

const [picked, setPicked] = createSignal<string | null>(readPicked());

/** The workspace the user explicitly opened, or `null` when none was pinned. */
export function pickedWorkspace(): string | null {
  return picked();
}

/**
 * Remember `name` as the open workspace; `null` forgets the choice.
 *
 * Every entry point pins before it navigates, so the rail does not fall back to
 * the first workspace that happens to declare the route's module.
 */
export function pinWorkspace(name: string | null): void {
  const next = name === null || name.trim() === "" ? null : name.trim();
  setPicked(next);
  const store = storage();
  if (store === null) {
    return;
  }
  try {
    if (next === null) {
      store.removeItem(PICKED_WORKSPACE_STORAGE_KEY);
    } else {
      store.setItem(PICKED_WORKSPACE_STORAGE_KEY, next);
    }
  } catch {
    // Storage may be disabled or full; the pin still applies to this visit.
  }
}
