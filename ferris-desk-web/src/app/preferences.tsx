/**
 * The signed-in account's Desk preferences.
 *
 * One provider owns the envelope served by `GET/PUT /api/auth/preferences`:
 * theme, sidebar ordering, mobile layout and the three object families this
 * build only carries through. It boots from the `localStorage` cache (the same
 * keys the Leptos Desk used), asks the server once the probe reports a session
 * and then treats the server as the source of truth.
 *
 * The cache is not a second store: it is what paints before the request lands
 * and what remains usable when there is no backend. Every write is optimistic
 * — the UI applies it and the cache follows — and a failed `PUT` reports a
 * translated error without rolling the UI back, because a later load (or retry)
 * is the reconciliation point.
 */

import {
  createContext,
  createEffect,
  createSignal,
  useContext,
  type Accessor,
} from "solid-js";
import type { JSX } from "@solidjs/web";

import type { JsonValue } from "@bindings/serde_json/JsonValue";

import {
  adoptServerPreferences,
  mergeDeskPreferences,
  parseDeskPreferences,
  THEME_STORAGE_KEY,
  type DeskPreferences,
  type DeskPreferencesPatch,
} from "@/lib/desk-preferences";
import { readSidebarPrefs, writeSidebarPrefs, type SidebarPrefs } from "@/lib/sidebar-prefs";
import { apiGet, apiRequest, pushToast } from "@/lib/effects";
import {
  publishMobilePrefs,
  readMobilePrefs,
  type MobilePrefs,
} from "./mobile";
import { useSession } from "./session";
import { tOr } from "./text";

export const PREFERENCES_PATH = "/api/auth/preferences";

export type PreferencesStatus = "idle" | "loading" | "ready" | "error";

export interface PreferencesContextValue {
  preferences: Accessor<DeskPreferences>;
  status: Accessor<PreferencesStatus>;
  error: Accessor<string | null>;
  setTheme: (id: string) => void;
  setSidebarPrefs: (value: SidebarPrefs) => void;
  setMobilePrefs: (value: MobilePrefs) => void;
  /** Ask again after an offline start or a failed load. */
  retry: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue>();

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

function readCachedTheme(): string {
  try {
    return storage()?.getItem(THEME_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeCachedTheme(id: string): void {
  if (id.trim() === "") {
    return;
  }
  try {
    storage()?.setItem(THEME_STORAGE_KEY, id);
  } catch {
    // Persistence is a preference, not a reason to lose the theme on screen.
  }
}

/** The last-known envelope, read before the server has answered. */
function cachedPreferences(): DeskPreferences {
  return {
    theme: readCachedTheme(),
    sidebar_preferences: readSidebarPrefs(),
    mobile_preferences: readMobilePrefs(),
    view_preferences: {},
    search_preferences: {},
    tree_preferences: {},
  };
}

/** Keep the local caches in step with the canonical envelope. */
function cachePreferences(preferences: DeskPreferences): void {
  writeCachedTheme(preferences.theme);
  writeSidebarPrefs(preferences.sidebar_preferences);
  publishMobilePrefs(preferences.mobile_preferences);
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

export function PreferencesProvider(props: { children?: JSX.Element }): JSX.Element {
  const session = useSession();
  const [preferences, setPreferences] = createSignal<DeskPreferences>(cachedPreferences());
  const [status, setStatus] = createSignal<PreferencesStatus>("idle");
  const [error, setError] = createSignal<string | null>(null);

  /** The account whose server preferences are already loaded. */
  let loadedFor: string | null = null;
  let loadToken = 0;
  let loadInFlight = false;
  let writeCount = 0;

  const load = async (): Promise<void> => {
    if (loadInFlight) {
      return;
    }
    loadInFlight = true;
    const token = (loadToken += 1);
    const writesAtStart = writeCount;
    setStatus("loading");
    setError(null);

    const outcome = await apiGet(PREFERENCES_PATH);
    if (token !== loadToken) {
      return;
    }
    loadInFlight = false;

    if (!outcome.ok || !isSuccess(outcome.status)) {
      setStatus("error");
      setError(tOr("views.preferences.load_failed", "Could not load your preferences."));
      return;
    }

    const parsed = parseDeskPreferences(outcome.body);
    if (parsed === null) {
      setStatus("error");
      setError(tOr("views.preferences.load_failed", "Could not load your preferences."));
      return;
    }

    // A write started while the read was in flight, or landed before this
    // load began: either way the optimistic envelope is newer than this
    // snapshot, so keep it and let the write settle instead of clobbering a
    // just-hidden sidebar entry with the previous server value.
    if (writeCount !== writesAtStart || writeCount > 0) {
      setStatus("ready");
      return;
    }

    const next = adoptServerPreferences(parsed, preferences());
    setPreferences(next);
    cachePreferences(next);
    setStatus("ready");
  };

  // Load once per signed-in account. `/login` is owned by the route guard and
  // never waits for this request: `anonymous`/`offline` simply keep the cache.
  createEffect(
    () => ({ status: session.status(), id: session.user()?.id ?? "" }),
    (current) => {
      if (current.status !== "authenticated" || current.id === "") {
        loadedFor = null;
        return;
      }
      if (loadedFor === current.id) {
        return;
      }
      loadedFor = current.id;
      // Invalidate a read that belonged to the previous account.
      loadToken += 1;
      loadInFlight = false;
      setPreferences(cachedPreferences());
      setStatus("idle");
      void load();
    },
  );

  const save = async (
    next: DeskPreferences,
    patch: DeskPreferencesPatch,
  ): Promise<void> => {
    if (session.status() !== "authenticated") {
      return;
    }
    const sequence = (writeCount += 1);
    // Before the first read lands, send only the key the user changed so the
    // cache's defaults cannot clobber preferences this browser has not seen.
    // Once the envelope is known, send the whole applied value (not a re-read
    // of the signal: the initial GET can land between the optimistic write
    // and this call, and a re-read would persist the stale server value).
    const body = status() === "ready" ? next : patch;
    const outcome = await apiRequest({
      method: "PUT",
      path: PREFERENCES_PATH,
      body: body as unknown as JsonValue,
    });
    if (sequence !== writeCount) {
      return;
    }
    if (!outcome.ok || !isSuccess(outcome.status)) {
      // Keep the optimistic value: a later load reconciles it. The message is
      // the only user-visible part of a failed preference write.
      const message = tOr(
        "views.preferences.save_failed",
        "Could not save your preferences. The change stays on this device for now.",
      );
      setError(message);
      pushToast("error", message);
      return;
    }
    const parsed = parseDeskPreferences(outcome.body);
    if (parsed === null) {
      setError(null);
      return;
    }
    const stored = adoptServerPreferences(parsed, preferences());
    setPreferences(stored);
    cachePreferences(stored);
    setError(null);
  };

  const apply = (patch: DeskPreferencesPatch): void => {
    const next = mergeDeskPreferences(preferences(), patch);
    setPreferences(next);
    cachePreferences(next);
    void save(next, patch);
  };

  const value: PreferencesContextValue = {
    preferences,
    status,
    error,
    setTheme: (id) => apply({ theme: id }),
    setSidebarPrefs: (value) => apply({ sidebar_preferences: value }),
    setMobilePrefs: (value) => apply({ mobile_preferences: value }),
    retry: () => {
      if (session.status() !== "authenticated") {
        return;
      }
      loadToken += 1;
      loadInFlight = false;
      void load();
    },
  };

  return <PreferencesContext value={value}>{props.children}</PreferencesContext>;
}

export function usePreferences(): PreferencesContextValue {
  const value = useContext(PreferencesContext);
  if (value === undefined) {
    throw new Error("usePreferences must be used inside <PreferencesProvider>");
  }
  return value;
}
