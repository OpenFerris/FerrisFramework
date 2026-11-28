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

import { createContext, createTrackedEffect, createSignal, createEffect, For, Show, useContext } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Icon } from "./icons";
import { parseThemes, type ThemeSpec } from "@/app/types";
import { st, tOr } from "@/app/text";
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
      <div
        class="flex flex-col gap-1"
        role="listbox"
        aria-label={st("desk.theme.select")}
        onKeyDown={(event) => {
          const options = [
            ...(event.currentTarget.querySelectorAll<HTMLElement>("[data-theme-id]") ?? []),
          ];
          if (options.length === 0) {
            return;
          }
          const index = options.indexOf(document.activeElement as HTMLElement);
          let next = index;
          if (event.key === "ArrowDown") {
            next = index < 0 ? 0 : Math.min(options.length - 1, index + 1);
          } else if (event.key === "ArrowUp") {
            next = index <= 0 ? 0 : index - 1;
          } else if (event.key === "Home") {
            next = 0;
          } else if (event.key === "End") {
            next = options.length - 1;
          } else {
            return;
          }
          event.preventDefault();
          options[next]?.focus();
        }}
      >
        <Show when={props.open}>
          <For each={theme.themes()}>
            {(spec) => {
              const active = () => theme.current() === spec.id;
              return (
                <Button
                  variant={active() ? "accent" : "ghost"}
                  data-theme-id={spec.id}
                  role="option"
                  aria-selected={active() ? "true" : "false"}
                  class="h-auto w-full justify-start gap-3 py-2"
                  onClick={() => {
                    theme.select(spec.id);
                    props.onClose();
                  }}
                >
                  <ThemePreview spec={spec} />
                  <span class="flex min-w-0 flex-1 flex-col items-start">
                    <span class="truncate text-sm font-medium">{themeLabel(spec)}</span>
                    <Show when={themeLabel(spec).toLowerCase() !== spec.id.toLowerCase()}>
                      <span class="truncate text-xs text-muted-foreground">{spec.id}</span>
                    </Show>
                  </span>
                  <Show when={active()}>
                    <Icon name="check" class="size-4 shrink-0" />
                  </Show>
                </Button>
              );
            }}
          </For>
        </Show>
      </div>
    </Dialog>
  );
}

/** A theme's catalogue label, falling back to what the server declared. */
function themeLabel(spec: ThemeSpec): string {
  const declared =
    spec.label !== undefined && spec.label.trim() !== "" ? spec.label : spec.id;
  return tOr(`theme.${spec.id}.label`, declared);
}

/** One palette variable of a theme, with the desk token as the fallback. */
function paletteVar(spec: ThemeSpec, name: string, fallback: string): string {
  const key = name.replace(/^--/, "");
  for (const [variable, value] of spec.vars ?? []) {
    if (variable.replace(/^--/, "") === key) {
      return value;
    }
  }
  return fallback;
}

/**
 * Miniature of a theme: a window frame painted with that theme's own palette,
 * so the choice is made on the colours and not on the name (the Leptos
 * `theme_dialog.rs` preview).
 */
function ThemePreview(props: { spec: ThemeSpec }): JSX.Element {
  const frame = () => paletteVar(props.spec, "--border", "var(--border)");
  const windowBg = () => paletteVar(props.spec, "--background", "var(--background)");
  const titleBar = () => paletteVar(props.spec, "--muted", "var(--muted)");
  const dot = () => paletteVar(props.spec, "--muted-foreground", "var(--muted-foreground)");
  const bar = () => paletteVar(props.spec, "--accent", "var(--accent)");
  return (
    <span
      aria-hidden="true"
      class="flex h-16 w-24 shrink-0 flex-col overflow-hidden rounded-md border"
      style={`border-color:${frame()};background:${windowBg()}`}
    >
      <span
        class="flex h-4 items-center gap-1 rounded-t-md px-1.5"
        style={`background:${titleBar()}`}
      >
        <span class="size-1.5 rounded-full opacity-70" style={`background:${dot()}`} />
        <span class="size-1.5 rounded-full opacity-70" style={`background:${dot()}`} />
        <span class="size-1.5 rounded-full opacity-70" style={`background:${dot()}`} />
      </span>
      <span class="flex flex-1 flex-col gap-1 p-1.5">
        <span class="h-1.5 rounded-sm" style={`background:${bar()}`} />
        <span class="h-1.5 w-3/4 rounded-sm" style={`background:${bar()}`} />
        <span class="h-1.5 w-1/2 rounded-sm" style={`background:${bar()}`} />
      </span>
    </span>
  );
}
