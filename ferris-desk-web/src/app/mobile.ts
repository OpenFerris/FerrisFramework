/**
 * Per-device mobile preferences (`ferris.mobile.preferences`).
 *
 * Which layout a device gets is not an install-wide setting: it belongs to the
 * browser looking at the page, so it lives in `localStorage` next to the theme,
 * exactly as in `ferris-web/src/app/mobile.rs`. Every field defaults, so an
 * object written by an older build still decodes and a missing preference is
 * simply the default.
 */

import { parseMobileTabs, type MobileTabsOverride } from "@/lib/mobile-tabs";

export const MOBILE_PREFS_STORAGE_KEY = "ferris.mobile.preferences";

export interface MobilePrefs {
  /** Draw the bottom navigation bar. */
  bottom_nav: boolean;
  /** Offer the sidebar as a drawer instead of hiding it outright. */
  sidebar_drawer: boolean;
  /** Show the form's right sidebar on mobile (used from M3). */
  form_sidebar: boolean;
  /** The user's mobile tab overrides (global bar and per workspace). */
  tabs: MobileTabsOverride;
}

export const DEFAULT_MOBILE_PREFS: MobilePrefs = {
  bottom_nav: true,
  sidebar_drawer: true,
  form_sidebar: false,
  tabs: {},
};

function storage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Decode a preferences object from any source.
 *
 * The local cache and the server's `mobile_preferences` share this parser: a
 * missing or malformed field is simply its default, so an older build and a
 * fresh account both produce a usable object.
 */
export function parseMobilePrefsValue(value: unknown): MobilePrefs {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ...DEFAULT_MOBILE_PREFS };
  }
  const record = value as Partial<Record<keyof MobilePrefs, unknown>>;
  return {
    bottom_nav:
      typeof record.bottom_nav === "boolean"
        ? record.bottom_nav
        : DEFAULT_MOBILE_PREFS.bottom_nav,
    sidebar_drawer:
      typeof record.sidebar_drawer === "boolean"
        ? record.sidebar_drawer
        : DEFAULT_MOBILE_PREFS.sidebar_drawer,
    form_sidebar:
      typeof record.form_sidebar === "boolean"
        ? record.form_sidebar
        : DEFAULT_MOBILE_PREFS.form_sidebar,
    tabs: parseMobileTabs(record.tabs),
  };
}

/**
 * The stored preferences, or the defaults. A corrupt entry is removed so the
 * next save starts from a clean slate instead of failing forever.
 */
export function readMobilePrefs(): MobilePrefs {
  const store = storage();
  if (store === null) {
    return { ...DEFAULT_MOBILE_PREFS };
  }
  let raw: string | null = null;
  try {
    raw = store.getItem(MOBILE_PREFS_STORAGE_KEY);
  } catch {
    return { ...DEFAULT_MOBILE_PREFS };
  }
  if (raw === null) {
    return { ...DEFAULT_MOBILE_PREFS };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    removePrefs(store);
    return { ...DEFAULT_MOBILE_PREFS };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    removePrefs(store);
    return { ...DEFAULT_MOBILE_PREFS };
  }
  return parseMobilePrefsValue(parsed);
}

/** Persist preferences, skipping the write when storage already matches. */
export function writeMobilePrefs(prefs: MobilePrefs): void {
  const store = storage();
  if (store === null) {
    return;
  }
  let raw: string;
  try {
    raw = JSON.stringify(prefs);
  } catch {
    return;
  }
  try {
    if (store.getItem(MOBILE_PREFS_STORAGE_KEY) === raw) {
      return;
    }
    store.setItem(MOBILE_PREFS_STORAGE_KEY, raw);
  } catch {
    // Storage may be full or disabled; the preference still applies this visit.
  }
}

function removePrefs(store: Storage): void {
  try {
    store.removeItem(MOBILE_PREFS_STORAGE_KEY);
  } catch {
    // See `writeMobilePrefs`.
  }
}

/** Fired after a settings-screen change so the shell adopts it immediately. */
export const MOBILE_PREFS_EVENT = "ferris:mobile-prefs";

/** Persist and notify the shell (the settings screen is outside its context). */
export function publishMobilePrefs(prefs: MobilePrefs): void {
  writeMobilePrefs(prefs);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(MOBILE_PREFS_EVENT));
  }
}
