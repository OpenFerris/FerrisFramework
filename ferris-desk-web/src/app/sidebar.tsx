/**
 * The 15rem workspace rail.
 *
 * Same structure as `ferris-web/src/desk/sidebar/`: the workspace switcher at
 * the top (a real header dropdown with the desk's folders, workspaces and
 * links), the search and notification quick actions, the active workspace's
 * links (nested groups fold inline), the getting-started link and the user
 * card, plus the hairline collapse handle. Collapsed to a 4rem rail the labels
 * disappear and the groups unfold their icons downward instead of opening a
 * flyout.
 *
 * The class names are the desk's own (`ferris-desk-sidebar__item`,
 * `--active`, the folder accents), so the CSS catalog is the one source of
 * colour. Pin state is the shell's `activeIndex`; opening a workspace in the
 * dropdown pins it before navigating, like the Leptos header dropdown.
 */

import { createSignal, Show } from "solid-js";
import { A } from "@solidjs/router";

import { Icon } from "./icons";
import { st } from "./text";
import { UserMenu } from "./top-bar";
import { ItemList } from "./sidebar-items";
import { WorkspaceSwitcher } from "./workspace-switcher";
import type { DeskIcon, SiteSettings, WebUser } from "./types";
import { firstRoute, type Workspace } from "@/lib/modules";

export interface SidebarProps {
  workspaces: Workspace[];
  /** The user's arranged desk; folders group the switcher the same way. */
  icons?: DeskIcon[];
  /** Install-wide links (`Website Settings.home_page`, `help_link`). */
  site?: SiteSettings;
  activeIndex: number;
  pathname: string;
  expanded: boolean;
  onToggleExpanded: () => void;
  onSelectWorkspace: (name: string) => void;
  /** Pin a workspace without navigating (the dropdown's own links). */
  onPinWorkspace?: (name: string) => void;
  onOpenSearch: () => void;
  onOpenNotifications: () => void;
  onOpenTheme: () => void;
  unread: number;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  user: WebUser | null;
  /** Rendered inside the mobile drawer: no collapse handle. */
  drawer?: boolean;
}

export function Sidebar(props: SidebarProps) {
  const [groups, setGroups] = createSignal<Set<string>>(new Set());
  const active = (): Workspace | undefined => props.workspaces[props.activeIndex];

  const toggleGroup = (key: string): void => {
    setGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  return (
    <aside
      class="desk-sidebar relative flex h-full flex-shrink-0 flex-col transition-[width] duration-300 select-none"
      classList={{
        "w-[var(--sidebar-width)]": props.expanded,
        "w-[var(--sidebar-width-icon)]": !props.expanded,
      }}
      aria-label={st("nav.workspaces")}
    >
      <div class="ferris-desk-sidebar__panel flex h-full min-h-0 flex-col border-r">
        <div classList={{ "p-4": props.expanded, "p-3": !props.expanded }}>
          <WorkspaceSwitcher
            workspaces={props.workspaces}
            icons={props.icons ?? []}
            site={props.site}
            activeIndex={props.activeIndex}
            expanded={props.expanded}
            onSelect={props.onSelectWorkspace}
            onPin={(name) => props.onPinWorkspace?.(name)}
            onToggleExpanded={props.onToggleExpanded}
            onOpenTheme={props.onOpenTheme}
          />
        </div>

        <div class="shrink-0 space-y-1 px-3 py-1">
          <RailButton
            expanded={props.expanded}
            label={st("desk.nav.search")}
            title={st("desk.sidebar.search_title")}
            icon="search"
            onClick={props.onOpenSearch}
          />
          <RailButton
            expanded={props.expanded}
            label={st("desk.notifications.title")}
            title={
              props.unread > 0
                ? st("desk.notifications.unread_count", [["count", String(props.unread)]])
                : st("desk.notifications.title")
            }
            icon="bell"
            onClick={props.onOpenNotifications}
            count={props.unread}
          />
        </div>

        <div class="mx-3 my-2 shrink-0 border-b border-sidebar-border" />

        <div
          class="flex-1 min-h-0 overflow-y-auto space-y-0.5"
          classList={{ "px-3": props.expanded, "px-1": !props.expanded }}
        >
          <Show when={props.loading}>
            <p class="px-2.5 py-2 text-xs text-muted-foreground">{st("common.loading")}</p>
          </Show>

          <Show when={!props.loading && props.error !== null}>
            <div class="px-2.5 py-2" role="alert">
              <p class="text-xs text-destructive">
                {st("components.form.field.server_unavailable")}
              </p>
              <Show when={props.expanded}>
                <button
                  type="button"
                  class="mt-2 inline-flex h-7 items-center rounded border border-input px-2 text-xs font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  onClick={props.onRetry}
                >
                  {st("views.common.reload")}
                </button>
              </Show>
            </div>
          </Show>

          <Show when={!props.loading && props.error === null && props.workspaces.length === 0}>
            <p class="px-2.5 py-2 text-xs text-muted-foreground">
              {st("desk.desktop.empty")}
            </p>
          </Show>

          <Show when={!props.loading && props.error === null}>
            <Show when={active()}>
              {(workspace) => (
                <ItemList
                  items={workspace().items}
                  pathname={props.pathname}
                  collapsed={!props.expanded}
                  groups={groups()}
                  onToggleGroup={toggleGroup}
                  prefix={workspace().name}
                  depth={0}
                />
              )}
            </Show>
          </Show>
        </div>

        <div class="shrink-0 space-y-2 border-t border-sidebar-border p-3">
          <Show
            when={props.expanded}
            fallback={
              <div class="flex flex-col items-center gap-2">
                <Show when={props.user !== null}>
                  <UserMenu
                    user={props.user as WebUser}
                    workspaces={props.workspaces}
                    placement="right"
                    rail
                  />
                </Show>
              </div>
            }
          >
            <div class="space-y-1">
              <A
                href="/settings/about"
                class="ferris-desk-sidebar__item flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors max-md:py-3 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Icon name="book" class="size-4 shrink-0" />
                <span>{st("desk.sidebar.getting_started")}</span>
              </A>
              <div class="pt-1">
                <Show when={props.user !== null}>
                  <UserMenu
                    user={props.user as WebUser}
                    workspaces={props.workspaces}
                    placement="up"
                    identity
                  />
                </Show>
              </div>
            </div>
          </Show>
        </div>
      </div>

      <Show when={!props.drawer}>
        <button
          type="button"
          class="group/edge absolute inset-y-0 right-0 z-20 flex w-1 cursor-pointer items-center justify-center hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={props.onToggleExpanded}
          title={
            props.expanded ? st("desk.sidebar.collapse") : st("desk.sidebar.expand")
          }
          aria-label={st("desk.sidebar.toggle")}
        >
          <span class="pointer-events-none absolute left-1/2 top-1/2 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border bg-background text-muted-foreground opacity-0 shadow-sm transition-opacity duration-200 group-hover/edge:opacity-100">
            <Icon name="panel" class="size-3.5" />
          </span>
        </button>
      </Show>
    </aside>
  );
}

function RailButton(props: {
  expanded: boolean;
  label: string;
  title: string;
  icon: string;
  onClick: () => void;
  count?: number;
}) {
  return (
    <button
      type="button"
      class="relative ferris-desk-sidebar__item flex items-center gap-2.5 rounded-lg text-xs font-medium transition-colors max-md:py-3 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      classList={{
        "w-full px-2.5 py-1.5": props.expanded,
        "mx-auto h-9 w-9 justify-center": !props.expanded,
      }}
      onClick={props.onClick}
      title={props.title}
      aria-label={props.title}
    >
      <Icon name={props.icon} class="size-4 shrink-0" />
      <Show when={props.expanded}>
        <span class="truncate">{props.label}</span>
      </Show>
      <Show when={(props.count ?? 0) > 0}>
        <span
          class="absolute right-1.5 top-1 size-1.5 rounded-full bg-primary"
          title={props.title}
          aria-hidden="true"
        />
      </Show>
    </button>
  );
}

/** The workspace switcher's first link, for a caller that wants to navigate. */
export function workspaceTarget(workspaces: Workspace[], name: string): string | null {
  const workspace = workspaces.find((candidate) => candidate.name === name);
  return workspace === undefined ? null : firstRoute(workspace);
}
