/**
 * The server-backed Desk preferences envelope.
 *
 * `GET/PUT /api/auth/preferences` reads and writes one object for the signed-in
 * user:
 *
 *   { theme, sidebar_preferences, mobile_preferences,
 *     view_preferences, search_preferences, tree_preferences }
 *
 * `theme` is a theme id and every `*_preferences` is a JSON object. The local
 * `localStorage` copies stay in place as an instant-paint cache and as the
 * offline fallback; `src/app/preferences.tsx` owns that wiring. This module is
 * pure (no Solid, no DOM) so the decode and merge rules are testable under
 * plain Node, the same split `sidebar-prefs.ts` uses.
 *
 * The three object families the Desk already understands (`sidebar`, `mobile`)
 * decode through their own defensive parsers. The remaining three are carried
 * as opaque objects: this build does not edit them yet, but a write must send
 * them back instead of dropping what another screen stored.
 */

import {
  DEFAULT_MOBILE_PREFS,
  parseMobilePrefsValue,
  type MobilePrefs,
} from "@/app/mobile";

import {
  emptySidebarPrefs,
  parseSidebarPrefsValue,
  type SidebarPrefs,
} from "./sidebar-prefs";

/** Theme cache key, kept byte-compatible with the Leptos Desk and `index.tsx`. */
export const THEME_STORAGE_KEY = "ferris.theme";

/** A JSON object this build carries without interpreting its fields. */
export type PreferenceObject = Record<string, unknown>;

export interface DeskPreferences {
  theme: string;
  sidebar_preferences: SidebarPrefs;
  mobile_preferences: MobilePrefs;
  view_preferences: PreferenceObject;
  search_preferences: PreferenceObject;
  tree_preferences: PreferenceObject;
}

/** A partial envelope: what `PUT /api/auth/preferences` accepts. */
export type DeskPreferencesPatch = Partial<DeskPreferences>;

/** The empty preference set, with the theme the caller already painted. */
export function defaultDeskPreferences(theme = ""): DeskPreferences {
  return {
    theme,
    sidebar_preferences: emptySidebarPrefs(),
    mobile_preferences: { ...DEFAULT_MOBILE_PREFS },
    view_preferences: {},
    search_preferences: {},
    tree_preferences: {},
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Keep only a plain object; arrays and scalars are not preference objects. */
function preferenceObject(value: unknown): PreferenceObject {
  return isRecord(value) ? { ...value } : {};
}

/**
 * Decode the envelope defensively.
 *
 * `null` means the body is not the contract's shape at all (a string, an
 * array, a missing response); the caller keeps its cache in that case. A shape
 * that is an object but misses a key gets the key's default, so a server built
 * before one field existed still produces a usable envelope.
 */
export function parseDeskPreferences(value: unknown): DeskPreferences | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    theme: typeof value.theme === "string" ? value.theme.trim() : "",
    sidebar_preferences: parseSidebarPrefsValue(value.sidebar_preferences),
    mobile_preferences: parseMobilePrefsValue(value.mobile_preferences),
    view_preferences: preferenceObject(value.view_preferences),
    search_preferences: preferenceObject(value.search_preferences),
    tree_preferences: preferenceObject(value.tree_preferences),
  };
}

function mergeObject<T extends object>(base: T, patch: T | undefined): T {
  return patch === undefined ? base : { ...base, ...patch };
}

/**
 * Overlay a patch on the current envelope.
 *
 * Every object field is merged one level deep so a patch that only carries a
 * known sub-key keeps the rest; a `*_preferences` object is always sent whole
 * by the Desk, so the common path is an exact replace.
 */
export function mergeDeskPreferences(
  base: DeskPreferences,
  patch: DeskPreferencesPatch,
): DeskPreferences {
  return {
    theme: patch.theme ?? base.theme,
    sidebar_preferences: mergeObject(base.sidebar_preferences, patch.sidebar_preferences),
    mobile_preferences: mergeObject(base.mobile_preferences, patch.mobile_preferences),
    view_preferences: mergeObject(base.view_preferences, patch.view_preferences),
    search_preferences: mergeObject(base.search_preferences, patch.search_preferences),
    tree_preferences: mergeObject(base.tree_preferences, patch.tree_preferences),
  };
}

/**
 * Adopt a server envelope while keeping the theme the browser already painted.
 *
 * An empty `theme` means "this account never chose one": the local cache (or
 * the OS preference, already resolved by `index.tsx`) is the better answer than
 * a blank `data-theme`. The object fields always follow the server, even when
 * empty, because the server is the canonical store once it answers.
 */
export function adoptServerPreferences(
  server: DeskPreferences,
  cached: DeskPreferences,
): DeskPreferences {
  const theme = server.theme.trim();
  return theme === "" ? { ...server, theme: cached.theme } : server;
}
