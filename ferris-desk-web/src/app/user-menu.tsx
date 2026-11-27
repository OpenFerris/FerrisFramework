/**
 * The account menu shared by the top bar and the rail.
 *
 * Split out of `top-bar.tsx` when the route bar grew the view switcher and the
 * export dropdown: the menu is chrome the shell and the sidebar both open, not
 * part of the route's bar. `top-bar.tsx` re-exports it, so the sidebar keeps
 * importing the same module it always did.
 */

import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { A } from "@solidjs/router";

import { Select } from "@/components/ui/input";
import { userFormRoute, type Workspace } from "@/lib/modules";

import { useSession } from "./session";
import { Icon } from "./icons";
import { st } from "./text";
import type { WebUser } from "./types";

export interface UserMenuProps {
  user: WebUser;
  workspaces: Workspace[];
  /** Only the desk-home menu offers the theme dialog; the rail reaches it
   * through the workspace dropdown, like the Leptos `UserMenu`. */
  onOpenTheme?: () => void;
  /** Where the menu opens; the sidebar footer opens upward/rightward. */
  placement?: "down" | "up" | "right";
  /** Draw the name and email beside the avatar (the expanded sidebar card). */
  identity?: boolean;
  /** The collapsed rail's square tile instead of the top bar's round avatar. */
  rail?: boolean;
}

export function UserMenu(props: UserMenuProps) {
  const session = useSession();
  const [open, setOpen] = createSignal(false);
  let wrapper: HTMLDivElement | undefined;

  const close = (): void => {
    setOpen(false);
  };
  const placement = (): "down" | "up" | "right" => props.placement ?? "down";
  const menuClass = (): string => {
    switch (placement()) {
      case "up":
        return "absolute bottom-full left-0 z-50 mb-2 w-64 rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-lg";
      case "right":
        return "absolute left-full top-1/2 z-50 ml-2 w-64 -translate-y-1/2 rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-lg";
      default:
        return "absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-lg";
    }
  };

  onMount(() => {
    const onPointer = (event: PointerEvent): void => {
      if (!open()) {
        return;
      }
      const target = event.target;
      if (target instanceof Node && wrapper?.contains(target) !== true) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (open() && event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    onCleanup(() => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    });
  });

  const initial = (): string => {
    const name = props.user.full_name.trim() !== "" ? props.user.full_name : props.user.email;
    return name.trim().slice(0, 1).toUpperCase() || "U";
  };

  const profile = (): string => userFormRoute(props.workspaces, props.user);

  return (
    <div class="relative" ref={(element) => (wrapper = element)}>
      <button
        type="button"
        class="flex items-center rounded-lg transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        classList={{
          "size-9 justify-center rounded-full":
            props.identity !== true && props.rail !== true,
          "mx-auto h-10 w-10 justify-center": props.rail === true,
          "w-full gap-3 p-2 text-left": props.identity === true,
        }}
        title={props.user.full_name}
        aria-label={st("desk.topbar.user_menu")}
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        onClick={() => setOpen((value) => !value)}
      >
        <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
          {initial()}
        </span>
        <Show when={props.identity === true}>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">{props.user.full_name}</span>
            <span class="block truncate text-xs text-muted-foreground">{props.user.email}</span>
          </span>
          <span aria-hidden="true" class="text-muted-foreground">
            <Icon name="chevron-down" class="size-3.5" />
          </span>
        </Show>
      </button>

      <Show when={open()}>
        <div role="menu" class={menuClass()}>
          <div class="border-b border-border px-4 py-2">
            <p class="truncate text-sm font-medium">{props.user.full_name}</p>
            <p class="truncate text-xs text-muted-foreground">{props.user.email}</p>
          </div>
          <A
            href={profile()}
            role="menuitem"
            class="block px-4 py-2 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={close}
          >
            {st("desk.user_menu.profile")}
          </A>
          <A
            href="/settings"
            role="menuitem"
            class="block px-4 py-2 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={close}
          >
            {st("nav.settings")}
          </A>
          <Show when={props.onOpenTheme !== undefined}>
            <button
              type="button"
              role="menuitem"
              class="flex w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              onClick={() => {
                close();
                props.onOpenTheme?.();
              }}
            >
              <Icon name="palette" class="size-4" />
              {st("desk.theme.change")}
            </button>
          </Show>
          <LanguagePicker />
          <div class="my-1 border-t border-border" />
          <button
            type="button"
            role="menuitem"
            class="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-destructive hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={() => {
              close();
              void session.signOut();
            }}
          >
            <Icon name="logout" class="size-4" />
            {st("nav.logout")}
          </button>
        </div>
      </Show>
    </div>
  );
}

/**
 * Per-account language picker.
 *
 * The server stores the choice on the `User` row and applies it on the next
 * render, so the provider reloads the page after a successful `PUT
 * /api/auth/language` — the same behaviour as the Desk picker.
 */
export function LanguagePicker() {
  const session = useSession();
  const [error, setError] = createSignal<string | null>(null);
  const options = (): string[] => {
    const supported = session.locales()?.supported ?? [];
    if (supported.length > 0) {
      return supported;
    }
    const current = session.locale();
    return current === "" ? [] : [current];
  };
  const current = (): string => session.user()?.language ?? session.locale();

  return (
    <div class="px-2 py-1.5">
      <label class="mb-1 block text-xs font-medium text-muted-foreground" for="desk-language">
        {st("desk.language.label")}
      </label>
      <Select
        id="desk-language"
        aria-label={st("desk.language.label")}
        value={current()}
        onChange={(event) => {
          const next = event.currentTarget.value;
          if (next === "" || next === current()) {
            return;
          }
          setError(null);
          void (async () => {
            const message = await session.changeLocale(next);
            if (message !== null) {
              setError(message);
            }
          })();
        }}
      >
        <For each={options()}>
          {(code) => {
            const key = `desk.language.${code}`;
            const label = createMemo(() => {
              const text = st(key);
              return text === key ? code : text;
            });
            return <option value={code}>{label()}</option>;
          }}
        </For>
      </Select>
      <Show when={error() !== null}>
        <p class="mt-1 text-xs text-destructive" role="alert">
          {error()}
        </p>
      </Show>
    </div>
  );
}
