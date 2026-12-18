/**
 * Theme state: `ferris.theme` in `localStorage` + `data-theme` on `<html>`.
 *
 * The Desk stores the chosen theme id under `ferris.theme`, paints it by
 * writing `data-theme` (and `color-scheme`) on `<html>` and, for a theme that
 * carries its own palette, injecting one `<style id="ferris-theme">` with the
 * custom properties. `GET /api/themes` offers the built-ins plus any app theme
 * the server registered; the two built-ins are the offline fallback, and the
 * ported `tokens.css` already paints them, so a failed request still leaves the
 * shell in the right colours.
 */

import { on } from "@/lib/solid-compat";

import { createContext, createTrackedEffect, createEffect, createSignal, useContext } from "solid-js";
import type { JSX } from "@solidjs/web";

import { parseThemes, type ThemeSpec } from "@/app/types";
import { THEME_STORAGE_KEY } from "@/lib/desk-preferences";
import { useSession } from "./session";
import { usePreferences } from "./preferences";
import { apiGet } from "@/lib/effects";

export { THEME_STORAGE_KEY };
const BUILTIN_THEMES: ThemeSpec[] = [
  { id: "light", label: "Light", dark: false, vars: [] },
  { id: "dark", label: "Dark", dark: true, vars: [] },
];

export interface ThemeContextValue {
  themes: () => ThemeSpec[];
  current: () => string;
  select: (id: string) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  themes: () => [],
  current: () => "light",
  select: () => {},
});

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

function storedThemeId(): string | null {
  try {
    return storage()?.getItem(THEME_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function prefersDark(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function initialThemeId(): string {
  const stored = storedThemeId();
  if (stored === "light" || stored === "dark") {
    return stored;
  }
  return prefersDark() ? "dark" : "light";
}

/** Keep the browser/PWA chrome (status bar, toolbar edge) on the app theme. */
function syncNativeThemeColor(): void {
  if (typeof document === "undefined") {
    return;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta === null) {
    return;
  }
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue("--native-chrome")
    .trim();
  if (value !== "") {
    meta.setAttribute("content", value);
  }
}

/** Paint one theme on the document, palette included. */
export function applyTheme(spec: ThemeSpec): void {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  root.dataset.theme = spec.id;
  root.style.colorScheme = spec.dark === true ? "dark" : "light";

  let style = document.getElementById("ferris-theme");
  // The built-in light/dark palettes are the CSS tokens in `tokens.css` and the
  // Foundry override in `app.css` (ADR 0010). The server feed still carries the
  // reference Leptos palette for `ferris-web`; injecting it here would repaint
  // the Solid Desk in the old colours. Only app-registered themes inject vars.
  const builtin = spec.id === "light" || spec.id === "dark";
  const vars = builtin ? [] : (spec.vars ?? []);
  if (vars.length === 0) {
    // The built-ins live in tokens.css; leaving a stale custom palette here
    // would keep the previous theme's colours after switching back.
    if (style !== null) {
      style.textContent = "";
    }
    syncNativeThemeColor();
    return;
  }
  if (style === null) {
    style = document.createElement("style");
    style.id = "ferris-theme";
    document.head.append(style);
  }
  const declarations = vars
    .map(([name, value]) => `--${name.replace(/^--/, "")}:${value};`)
    .join("");
  style.textContent = `:root{${declarations}}`;
  syncNativeThemeColor();
}

export function ThemeProvider(props: { children?: JSX.Element }): JSX.Element {
  const session = useSession();
  const preferences = usePreferences();
  const [themes, setThemes] = createSignal<ThemeSpec[]>(BUILTIN_THEMES);
  const [current, setCurrent] = createSignal(initialThemeId());

  // The server theme wins once it lands. Before that (and offline) `current`
  // keeps the `ferris.theme` / OS value the page already painted.
  createEffect(
    () => preferences.preferences().theme,
    (id) => {
      const next = id.trim();
      if (next === "" || next === current()) {
        return;
      }
      setCurrent(next);
    },
  );

  // Paint before the first paint (index.tsx already set the attribute; this
  // also applies the saved palette once its spec is known).
  createTrackedEffect(() => {
    const id = current();
    const spec = themes().find((theme) => theme.id === id) ?? fallbackTheme(themes(), id);
    applyTheme(spec);
    try {
      storage()?.setItem(THEME_STORAGE_KEY, id);
    } catch {
      // Persistence is a preference, not a reason to lose the theme on screen.
    }
  });

  // `/api/themes` is session-guarded (the login page boots from the local
  // built-ins), so ask for the catalogue only once the probe is authenticated.
  let fetched = false;
  createTrackedEffect(
    on(
      () => session.status(),
      (status) => {
        if (status !== "authenticated" || fetched) {
          return;
        }
        fetched = true;
        void (async () => {
          const outcome = await apiGet("/api/themes");
          if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
            return;
          }
          const list = parseThemes(outcome.body);
          if (list.length === 0) {
            return;
          }
          setThemes(list);
          const wanted = current();
          if (!list.some((theme) => theme.id === wanted)) {
            setCurrent(list.some((theme) => theme.id === "light") ? "light" : (list[0]?.id ?? "light"));
          }
        })();
      },
    ),
  );

  const value: ThemeContextValue = {
    themes,
    current,
    select: (id) => {
      const next = themes().find((theme) => theme.id === id);
      if (next === undefined) {
        return;
      }
      setCurrent(id);
      applyTheme(next);
      // The server envelope is the canonical store; the paint effect above
      // keeps `ferris.theme` as the instant-paint cache.
      preferences.setTheme(id);
    },
  };

  return <ThemeContext value={value}>{props.children}</ThemeContext>;
}

function fallbackTheme(themes: ThemeSpec[], id: string): ThemeSpec {
  return (
    themes.find((theme) => theme.id === id) ??
    themes.find((theme) => theme.id === "light") ??
    themes[0] ?? {
      id: "light",
      label: "Light",
      dark: false,
      vars: [],
    }
  );
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (value === undefined) {
    throw new Error("useTheme must be used inside <ThemeProvider>");
  }
  return value;
}
