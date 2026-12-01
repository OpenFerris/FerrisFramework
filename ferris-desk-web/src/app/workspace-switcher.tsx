/**
 * The rail's workspace switcher, on Solid UI's dropdown menu.
 *
 * The menu mirrors the arranged desk: one `Workspaces` submenu with the user's
 * folders and loose workspaces, and each workspace unfolds its own link tree.
 * `DropdownMenuSub` owns hover/press/Escape/arrow semantics, so the rail no
 * longer keeps a second keyboard implementation.
 *
 * Choosing a link pins its workspace and navigates to the link. A workspace
 * with no links pins itself; the website/reload/help rows follow the Desk.
 */

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  firstRoute,
  safeHref,
  workspaceGroups,
  workspacePageRoute,
  type Workspace,
  type WorkspaceItem,
} from "@/lib/modules";
import { fetchWorkspacePages, pageNamesWithBlocks } from "@/lib/workspaces";

import { Icon } from "./icons";
import { st } from "./text";
import type { DeskIcon, SiteSettings } from "./types";

export interface WorkspaceSwitcherProps {
  workspaces: Workspace[];
  icons: DeskIcon[];
  site?: SiteSettings;
  activeIndex: number;
  expanded: boolean;
  onSelect: (name: string) => void;
  onPin: (name: string) => void;
  onToggleExpanded: () => void;
  onOpenTheme: () => void;
  /** Open the per-user order/hide editor for the active workspace. */
  onCustomizeSidebar: () => void;
}

export function WorkspaceSwitcher(props: WorkspaceSwitcherProps) {
  const navigate = useNavigate();
  const active = (): Workspace | undefined => props.workspaces[props.activeIndex];
  const groups = createMemo(() => workspaceGroups(props.icons, props.workspaces));
  const website = () => safeHref(props.site?.home_page ?? "");

  // The page list is the one feed that carries blocks; a workspace with one
  // opens `/workspace/{name}`, anything else keeps its first-link behaviour.
  // The fetch is shared with the desk grid (and cached per tab).
  const [pages, setPages] = createSignal<Set<string>>(new Set());
  onSettled(() => {
    void (async () => {
      const result = await fetchWorkspacePages();
      if (result.ok) {
        setPages(pageNamesWithBlocks(result.value));
      }
    })();
  });
  const routeOf = (workspace: Workspace): string | null =>
    pages().has(workspace.name) ? workspacePageRoute(workspace.name) : firstRoute(workspace);

  const pinAndSelect = (workspace: Workspace, route: string | null) => {
    props.onPin(workspace.name);
    if (route !== null && route !== "") {
      navigate(route);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        class={cn(
          "ferris-workspace-switcher flex items-center gap-2 rounded-xl border border-sidebar-border bg-sidebar-accent/70 text-left text-sidebar-foreground shadow-sm transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring",
          props.expanded ? "w-full p-2" : "mx-auto size-10 justify-center",
        )}
        aria-label={st("nav.workspaces")}
        title={active()?.label ?? st("desk.header.workspace_fallback")}
      >
        <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
          <Icon name={active()?.icon || "grid"} class="size-4" />
        </span>
        <Show when={props.expanded}>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">
              {active()?.label ?? st("desk.header.workspace_fallback")}
            </span>
            <Show
              when={
                (active()?.module ?? "").trim() !== "" &&
                active()?.module !== active()?.label
              }
            >
              <span class="block truncate text-xs text-muted-foreground">
                {active()?.module}
              </span>
            </Show>
          </span>
          <Icon name="chevron-down" class="size-4 shrink-0 text-muted-foreground" />
        </Show>
      </DropdownMenuTrigger>

      <DropdownMenuContent align="start" side={props.expanded ? "bottom" : "right"} class="w-64">
        <DropdownMenuItem onSelect={() => navigate("/desk")}>
          <Icon name="grid" class="size-4" />
          {st("nav.desk")}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Icon name="folder" class="size-4" />
            {st("nav.workspaces")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent class="w-64">
            <For each={groups()}>
              {(group) => (
                <Show
                  when={group.folder}
                  fallback={
                    <For each={group.workspaces}>
                      {(workspace) => (
                        <WorkspaceRow
                          workspace={workspace}
                          active={workspace.name === active()?.name}
                          onPin={props.onPin}
                          onSelect={pinAndSelect}
                          routeOf={routeOf}
                          navigate={navigate}
                        />
                      )}
                    </For>
                  }
                >
                  {(folder) => (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>
                        <Icon name={folder().icon || "folder"} class="size-4" />
                        {folder().label ?? folder().id}
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent class="w-64">
                        <For each={group.workspaces}>
                          {(workspace) => (
                            <WorkspaceRow
                              workspace={workspace}
                              active={workspace.name === active()?.name}
                              onPin={props.onPin}
                              onSelect={pinAndSelect}
                              routeOf={routeOf}
                              navigate={navigate}
                            />
                          )}
                        </For>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  )}
                </Show>
              )}
            </For>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        <DropdownMenuItem onSelect={() => props.onCustomizeSidebar()}>
          <Icon name="settings" class="size-4" />
          {st("components.sidebar_customize.title")}
        </DropdownMenuItem>

        <Show when={website() !== null}>
          <DropdownMenuItem
            onSelect={() => window.open(website() ?? "", "_blank", "noopener,noreferrer")}
          >
            <Icon name="globe" class="size-4" />
            {st("desk.header.website")}
          </DropdownMenuItem>
        </Show>

        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Icon name="settings" class="size-4" />
            {st("desk.header.appearance")}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent class="w-56">
            <DropdownMenuItem onSelect={() => props.onOpenTheme()}>
              <Icon name="palette" class="size-4" />
              {st("desk.theme.change")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => toggleBrowserFullscreen()}>
              <Icon name="maximize" class="size-4" />
              {st("desk.header.fullscreen")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onToggleExpanded()}>
              <Icon name="panel" class="size-4" />
              {st("desk.sidebar.toggle")}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>

        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => window.location.reload()}>
          <Icon name="refresh" class="size-4" />
          {st("desk.header.reload")}
        </DropdownMenuItem>
        <Show when={safeHref(props.site?.help_link ?? "")}>
          {(help) => (
            <DropdownMenuItem
              onSelect={() => {
                window.open(help(), "_blank", "noopener,noreferrer");
              }}
            >
              <Icon name="book" class="size-4" />
              {st("desk.header.help")}
            </DropdownMenuItem>
          )}
        </Show>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkspaceRow(props: {
  workspace: Workspace;
  active: boolean;
  onPin: (name: string) => void;
  onSelect: (workspace: Workspace, route: string | null) => void;
  routeOf: (workspace: Workspace) => string | null;
  navigate: (to: string) => void;
}) {
  const route = (): string | null => props.routeOf(props.workspace);

  return (
    <Show
      when={props.workspace.items.length > 0}
      fallback={
        <DropdownMenuItem onSelect={() => props.onPin(props.workspace.name)}>
          <Icon name={props.workspace.icon || "grid"} class="size-4" />
          {props.workspace.label}
        </DropdownMenuItem>
      }
    >
      <DropdownMenuSub>
        <DropdownMenuSubTrigger aria-current={props.active ? "true" : undefined}>
          <Icon name={props.workspace.icon || "grid"} class="size-4" />
          <span class="min-w-0 flex-1 truncate">{props.workspace.label}</span>
          <Show when={props.active}>
            <span class="text-xs text-muted-foreground" aria-hidden="true">
              ●
            </span>
          </Show>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent class="w-64">
          <DropdownMenuItem onSelect={() => props.onSelect(props.workspace, route())}>
            <Icon name="panel" class="size-4" />
            {st("desk.header.workspace_fallback")}
          </DropdownMenuItem>
          <WorkspaceLinks
            items={props.workspace.items}
            onSelect={(item) => {
              props.onPin(props.workspace.name);
              openItem(item, props.navigate);
            }}
          />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </Show>
  );
}

function WorkspaceLinks(props: {
  items: WorkspaceItem[];
  onSelect: (item: WorkspaceItem) => void;
}) {
  return (
    <For each={props.items}>
      {(item) => (
        <Show
          when={item.kind === "group"}
          fallback={
            <DropdownMenuItem onSelect={() => props.onSelect(item)}>
              <Icon name={item.icon || "file"} class="size-4" />
              <span class="min-w-0 flex-1 truncate">{item.label}</span>
            </DropdownMenuItem>
          }
        >
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Icon name={item.icon || "folder"} class="size-4" />
              {item.label}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent class="w-64">
              <WorkspaceLinks items={item.children} onSelect={props.onSelect} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </Show>
      )}
    </For>
  );
}


function openItem(item: WorkspaceItem, navigate: (to: string) => void): void {
  if (item.kind === "url") {
    const href = safeHref(item.href ?? "");
    if (href !== null) {
      window.open(href, "_blank", "noopener,noreferrer");
    }
    return;
  }
  if (item.route !== null && item.route !== "") {
    navigate(item.route);
  }
}

function toggleBrowserFullscreen(): void {
  if (typeof document === "undefined") {
    return;
  }
  if (document.fullscreenElement !== null) {
    void document.exitFullscreen();
  } else {
    void document.documentElement.requestFullscreen().catch(() => undefined);
  }
}
