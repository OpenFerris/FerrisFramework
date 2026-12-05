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
  onCleanup,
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
  type PreferenceObject,
} from "@/lib/desk-preferences";
import { readSidebarPrefs, writeSidebarPrefs, type SidebarPrefs } from "@/lib/sidebar-prefs";
import {
  apiGet,
  apiRequest,
  pushToast,
  setPersistObserver,
} from "@/lib/effects";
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
  setViewPrefs: (value: PreferenceObject) => void;
  setSearchPrefs: (value: PreferenceObject) => void;
  setTreePrefs: (value: PreferenceObject) => void;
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

const VIEW_PREFIX = "ferris.view.";
const TREE_PREFIX = "ferris.tree.";
const SEARCH_RECENTS_KEY = "ferris.search.recents";
const SEARCH_FAVORITES_KEY = "ferris.search.favorites";

function readObjectKeys(prefix: string): PreferenceObject {
  const store = storage();
  if (store === null) {
    return {};
  }
  const out: PreferenceObject = {};
  try {
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key !== null && key.startsWith(prefix)) {
        const value = store.getItem(key);
        if (value !== null) {
          out[key] = value;
        }
      }
    }
  } catch {
    return {};
  }
  return out;
}

function readSearchCache(): PreferenceObject {
  const store = storage();
  if (store === null) {
    return {};
  }
  const out: PreferenceObject = {};
  for (const [name, key] of [
    ["recents", SEARCH_RECENTS_KEY],
    ["favorites", SEARCH_FAVORITES_KEY],
  ] as const) {
    try {
      const raw = store.getItem(key);
      if (raw === null) {
        continue;
      }
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        out[name] = parsed;
      }
    } catch {
      // A corrupt cache is dropped; the server side is authoritative.
    }
  }
  return out;
}

/** The last-known envelope, read before the server has answered. */
function cachedPreferences(): DeskPreferences {
  return {
    theme: readCachedTheme(),
    sidebar_preferences: readSidebarPrefs(),
    mobile_preferences: readMobilePrefs(),
    view_preferences: readObjectKeys(VIEW_PREFIX),
    search_preferences: readSearchCache(),
    tree_preferences: readObjectKeys(TREE_PREFIX),
  };
}

/**
 * Keep the local caches in step with the canonical envelope. Called for every
 * server load and every optimistic write; the `writingCache` guard keeps the
 * persist observer from feeding a cache write back into the provider.
 */
let writingCache = false;

function cachePreferences(preferences: DeskPreferences): void {
  writingCache = true;
  try {
    writeCachedTheme(preferences.theme);
    writeSidebarPrefs(preferences.sidebar_preferences);
    publishMobilePrefs(preferences.mobile_preferences);
    const store = storage();
    if (store === null) {
      return;
    }
    for (const prefix of [VIEW_PREFIX, TREE_PREFIX]) {
      const values =
        prefix === VIEW_PREFIX
          ? preferences.view_preferences
          : preferences.tree_preferences;
      const keep = new Set<string>();
      for (const [key, value] of Object.entries(values)) {
        if (key.startsWith(prefix) && typeof value === "string") {
          store.setItem(key, value);
          keep.add(key);
        }
      }
      // A key the account no longer has must not survive in this browser and
      // reappear as a stale saved view or tree on the next page open.
      for (let index = store.length - 1; index >= 0; index -= 1) {
        const key = store.key(index);
        if (key !== null && key.startsWith(prefix) && !keep.has(key)) {
          store.removeItem(key);
        }
      }
    }
    for (const [name, key] of [
      ["recents", SEARCH_RECENTS_KEY],
      ["favorites", SEARCH_FAVORITES_KEY],
    ] as const) {
      const value = preferences.search_preferences[name];
      if (Array.isArray(value)) {
        store.setItem(key, JSON.stringify(value));
      } else {
        store.removeItem(key);
      }
    }
  } finally {
    writingCache = false;
  }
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

  // The list and tree views already persist through `effects.ts`; this is the
  // one bridge that turns those local writes into the User envelope. Cache
  // hydration is guarded so it cannot bounce back as a server write.
  const updatePersisted = (
    field: "view_preferences" | "tree_preferences",
    key: string,
    value: string | null,
  ): void => {
    const current = preferences()[field];
    const next: PreferenceObject = { ...current };
    if (value === null) {
      delete next[key];
    } else {
      next[key] = value;
    }
    apply({ [field]: next } as DeskPreferencesPatch);
  };

  setPersistObserver((key, value) => {
    if (writingCache) {
      return;
    }
    if (key.startsWith(VIEW_PREFIX)) {
      updatePersisted("view_preferences", key, value);
    } else if (key.startsWith(TREE_PREFIX)) {
      updatePersisted("tree_preferences", key, value);
    }
  });
  onCleanup(() => setPersistObserver(null));

  const value: PreferencesContextValue = {
    preferences,
    status,
    error,
    setTheme: (id) => apply({ theme: id }),
    setSidebarPrefs: (value) => apply({ sidebar_preferences: value }),
    setMobilePrefs: (value) => apply({ mobile_preferences: value }),
    setViewPrefs: (value) => apply({ view_preferences: value }),
    setSearchPrefs: (value) => apply({ search_preferences: value }),
    setTreePrefs: (value) => apply({ tree_preferences: value }),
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

/**
 * The provider's value, or `null` when the caller runs outside one.
 *
 * Unlike `usePreferences`, a missing provider is a supported state (a tour
 * preview, a component test). Solid's `useContext` throws when no value exists,
 * so the lookup is guarded here instead of in each caller.
 */
export function usePreferencesOptional(): PreferencesContextValue | null {
  try {
    return useContext(PreferencesContext) ?? null;
  } catch {
    // Solid throws when the context has no provider and no default value.
    return null;
  }
}
