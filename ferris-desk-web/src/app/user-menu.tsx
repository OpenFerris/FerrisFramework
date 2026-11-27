/**
 * The account menu shared by the top bar and the rail, on Solid UI.
 *
 * `DropdownMenu` owns the keyboard model, the collision handling and the
 * submenu semantics; this module only maps the account rows and the per-account
 * language picker. The rail uses the same component with `identity`/`rail`
 * layouts, so the trigger is one implementation in both places.
 */

import { createMemo, createSignal, For, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";

import { Select } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { userFormRoute, type Workspace } from "@/lib/modules";

import { useSession } from "./session";
import { Icon } from "./icons";
import { st } from "./text";
import type { WebUser } from "./types";

export interface UserMenuProps {
  user: WebUser;
  workspaces: Workspace[];
  /** Only the desk-home menu offers the theme dialog. */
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
  const navigate = useNavigate();

  const initial = (): string => {
    const name = props.user.full_name.trim() !== "" ? props.user.full_name : props.user.email;
    return name.trim().slice(0, 1).toUpperCase() || "U";
  };

  const profile = (): string => userFormRoute(props.workspaces, props.user);

  const placement = () => props.placement ?? "down";
  const side = () => (placement() === "up" ? "top" : placement() === "right" ? "right" : "bottom");
  const align = () => (placement() === "right" ? "start" : "end");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        class={cn(
          "flex items-center rounded-lg border-0 bg-transparent p-0 text-left shadow-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring",
          props.identity === true
            ? "w-full gap-3 p-2"
            : props.rail === true
              ? "mx-auto h-10 w-10 justify-center"
              : "size-9 justify-center rounded-full",
        )}
        aria-label={st("desk.topbar.user_menu")}
        title={props.user.full_name}
      >
        <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
          {initial()}
        </span>
        <Show when={props.identity === true}>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">{props.user.full_name}</span>
            <span class="block truncate text-xs text-muted-foreground">{props.user.email}</span>
          </span>
          <Icon name="chevron-down" class="size-3.5 shrink-0 text-muted-foreground" />
        </Show>
      </DropdownMenuTrigger>

      <DropdownMenuContent side={side()} align={align()} class="w-64">
        <DropdownMenuLabel class="px-2 py-1.5">
          <span class="block truncate text-sm font-medium text-foreground">
            {props.user.full_name}
          </span>
          <span class="block truncate text-xs font-normal text-muted-foreground">
            {props.user.email}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate(profile())}>
          {st("desk.user_menu.profile")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate("/settings")}>
          {st("nav.settings")}
        </DropdownMenuItem>
        <Show when={props.onOpenTheme !== undefined}>
          <DropdownMenuItem onSelect={() => props.onOpenTheme?.()}>
            <Icon name="palette" class="size-4" />
            {st("desk.theme.change")}
          </DropdownMenuItem>
        </Show>
        <DropdownMenuSeparator />
        <div class="px-2 py-1.5">
          <LanguagePicker />
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void session.signOut()}>
          <Icon name="logout" class="size-4" />
          {st("nav.logout")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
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
    <div class="flex flex-col gap-1">
      <label class="text-xs font-medium text-muted-foreground" for="desk-language">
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
        <p class="text-xs text-destructive" role="alert">
          {error()}
        </p>
      </Show>
    </div>
  );
}
