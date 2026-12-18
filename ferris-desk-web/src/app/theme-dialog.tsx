/**
 * The "Select theme" dialog.
 *
 * Split from `theme.tsx` so the provider (needed at boot) does not pull the
 * dialog markup and its previews into the first paint; the shell loads this
 * module the first time the account menu asks for it.
 */

import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { st, tOr } from "@/app/text";
import type { ThemeSpec } from "@/app/types";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";

import { Icon } from "./icons";
import { useTheme } from "./theme";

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

export default ThemeDialog;
