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

import {
  createContext,
  createEffect,
  createSignal,
  For,
  on,
  Show,
  useContext,
  type JSX,
} from "solid-js";

import { Dialog } from "@/components/ui/dialog";
import { parseThemes, type ThemeSpec } from "@/app/types";
import { st } from "@/app/text";
import { useSession } from "./session";
import { apiGet } from "@/lib/effects";

export const THEME_STORAGE_KEY = "ferris.theme";
const BUILTIN_THEMES: ThemeSpec[] = [
  { id: "light", label: "Light", dark: false, vars: [] },
  { id: "dark", label: "Dark", dark: true, vars: [] },
];

export interface ThemeContextValue {
  themes: () => ThemeSpec[];
  current: () => string;
  select: (id: string) => void;
}

const ThemeContext = createContext<ThemeContextValue>();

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

/** Paint one theme on the document, palette included. */
export function applyTheme(spec: ThemeSpec): void {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  root.dataset.theme = spec.id;
  root.style.colorScheme = spec.dark === true ? "dark" : "light";

  let style = document.getElementById("ferris-theme");
  const vars = spec.vars ?? [];
  if (vars.length === 0) {
    // The built-ins live in tokens.css; leaving a stale custom palette here
    // would keep the previous theme's colours after switching back.
    if (style !== null) {
      style.textContent = "";
    }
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
}

export function ThemeProvider(props: { children?: JSX.Element }): JSX.Element {
  const session = useSession();
  const [themes, setThemes] = createSignal<ThemeSpec[]>(BUILTIN_THEMES);
  const [current, setCurrent] = createSignal(initialThemeId());

  // Paint before the first paint (index.tsx already set the attribute; this
  // also applies the saved palette once its spec is known).
  createEffect(() => {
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
  createEffect(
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
      try {
        storage()?.setItem(THEME_STORAGE_KEY, id);
      } catch {
        // See the effect above.
      }
    },
  };

  return <ThemeContext.Provider value={value}>{props.children}</ThemeContext.Provider>;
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

/** The "Select theme" dialog; `open` is owned by the top bar. */
export function ThemeDialog(props: { open: boolean; onClose: () => void }): JSX.Element {
  const theme = useTheme();
  return (
    <Dialog
      open={props.open}
      title={st("desk.theme.select")}
      description={st("desk.theme.choose")}
      onClose={props.onClose}
    >
      <div class="flex flex-col gap-1" role="listbox" aria-label={st("desk.theme.select")}>
        <Show when={props.open}>
          <For each={theme.themes()}>
            {(spec) => {
              const active = () => theme.current() === spec.id;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={active() ? "true" : "false"}
                  class="flex w-full items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  onClick={() => {
                    theme.select(spec.id);
                    props.onClose();
                  }}
                >
                  <span class="flex min-w-0 flex-col">
                    <span class="truncate font-medium">
                      {spec.label !== "" && spec.label !== undefined ? spec.label : spec.id}
                    </span>
                    <span class="truncate text-xs text-muted-foreground">{spec.id}</span>
                  </span>
                  <Show when={active()}>
                    <span class="text-primary" aria-hidden="true">
                      ●
                    </span>
                  </Show>
                </button>
              );
            }}
          </For>
        </Show>
      </div>
    </Dialog>
  );
}
