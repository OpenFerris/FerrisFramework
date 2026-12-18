/**
 * The account menu shared by the top bar and the rail, on Solid UI.
 *
 * `DropdownMenu` owns the keyboard model, the collision handling and the
 * submenu semantics; this module only maps the account rows. The rail uses the
 * same component with `identity`/`rail` layouts, so the trigger is one
 * implementation in both places.
 *
 * The account language is a `User` field, not a menu preference: the profile
 * row opens that form, and the Desk does not keep a second editor here.
 */

import { Show } from "solid-js";
import { useViewTransitionNavigate } from "./view-transition";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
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
  const navigate = useViewTransitionNavigate();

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
        <div class="flex flex-col gap-0.5 px-2 py-1.5">
          <span class="block truncate text-sm font-medium text-foreground">
            {props.user.full_name}
          </span>
          <span class="block truncate text-xs font-normal text-muted-foreground">
            {props.user.email}
          </span>
        </div>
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
        <DropdownMenuItem variant="destructive" onSelect={() => void session.signOut()}>
          <Icon name="logout" class="size-4" />
          {st("nav.logout")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
