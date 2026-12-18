/**
 * The active workspace's links, drawn with Solid UI's sidebar menu.
 *
 * `SidebarMenuButton` owns the active/tooltip/collapsed behaviour. A folder is
 * an inline disclosure while the rail is expanded (`SidebarMenuSub`, open set
 * kept here so folding survives a route change) and a dropdown button once the
 * rail is the icon strip, where there is no room for a submenu. The tree is the
 * same one the workspace switcher shows.
 */

import { For, Show } from "solid-js";
import { useViewTransitionNavigate } from "./view-transition";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { routeIsActive, safeHref, type WorkspaceItem } from "@/lib/modules";
import type { SidebarSharedEntry } from "@/lib/sidebar-shared";
import { sidebarItemId } from "@/lib/sidebar-prefs";
import { tOr } from "@/app/text";

import { Icon } from "./icons";

export interface ItemListProps {
  items: WorkspaceItem[];
  pathname: string;
  collapsed: boolean;
  groups: Set<string>;
  onToggleGroup: (key: string) => void;
  prefix: string;
  depth: number;
}

export function ItemList(props: ItemListProps): import("@solidjs/web").JSX.Element {
  const navigate = useViewTransitionNavigate();
  const rows = (): Array<{ item: WorkspaceItem; id: string }> =>
    props.items.map((item) => ({ item, id: sidebarItemId("", item) }));

  return (
    <SidebarMenu class="min-w-0 gap-0.5">
      <For each={rows()}>
        {(row) => {
          const key = `${props.prefix}::${row.id}`;
          return (
            <Show
              when={row.item.kind === "group"}
              fallback={<Leaf item={row.item} pathname={props.pathname} depth={props.depth} />}
            >
              <Show
                when={props.collapsed}
                fallback={
                  <InlineGroup
                    item={row.item}
                    itemId={row.id}
                    groupKey={key}
                    open={props.groups.has(key)}
                    pathname={props.pathname}
                    groups={props.groups}
                    onToggleGroup={props.onToggleGroup}
                    prefix={props.prefix}
                    depth={props.depth}
                  />
                }
              >
                <CollapsedGroup
                  item={row.item}
                  pathname={props.pathname}
                  onNavigate={(href) => navigate(href)}
                />
              </Show>
            </Show>
          );
        }}
      </For>
    </SidebarMenu>
  );
}

/**
 * The shared sidebar layer: the other workspaces of the active page's module.
 *
 * It is navigation, not customization: the user's overlay (`sidebar-prefs`)
 * still applies to the active workspace's own links only, so these rows carry
 * no preference id and cannot collide with one.
 */
export function SharedWorkspaceList(props: {
  entries: SidebarSharedEntry[];
  pathname: string;
}): import("@solidjs/web").JSX.Element {
  return (
    <SidebarMenu class="min-w-0 gap-0.5">
      <For each={props.entries}>
        {(entry) => {
          const active = (): boolean => routeIsActive(props.pathname, entry.href);
          return (
            <SidebarMenuItem>
              <SidebarMenuButton
                as="a"
                href={entry.href}
                isActive={active()}
                aria-current={active() ? "page" : undefined}
                tooltip={entry.label}
              >
                <Icon name={entry.icon || "grid"} class="size-4 shrink-0" />
                <span class="truncate">{entry.label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        }}
      </For>
    </SidebarMenu>
  );
}

function Leaf(props: { item: WorkspaceItem; pathname: string; depth: number }) {
  const href = (): string | null => {
    if (props.item.kind === "url") {
      return safeHref(props.item.href ?? "");
    }
    return props.item.route;
  };
  const active = (): boolean => routeIsActive(props.pathname, props.item.route ?? "");
  const external = (): boolean => props.item.kind === "url" || props.item.open_in_new_tab;

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        as="a"
        href={href() ?? undefined}
        aria-disabled={href() === null ? "true" : undefined}
        tabindex={href() === null ? -1 : undefined}
        title={
          href() === null
            ? tOr("desk.nav.no_route", "This item has no destination")
            : undefined
        }
        onClick={(event) => {
          if (href() === null) {
            event.preventDefault();
          }
        }}
        target={external() ? "_blank" : undefined}
        rel={external() ? "noopener noreferrer" : undefined}
        isActive={active()}
        aria-current={active() ? "page" : undefined}
        tooltip={props.item.label}
        size={props.depth === 0 ? "default" : "sm"}
        class={props.depth > 0 ? "pl-2" : undefined}
      >
        <Icon name={props.item.icon || "file"} class="size-4 shrink-0" />
        <span class="truncate">{props.item.label}</span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function InlineGroup(props: {
  item: WorkspaceItem;
  itemId: string;
  groupKey: string;
  open: boolean;
  pathname: string;
  groups: Set<string>;
  onToggleGroup: (key: string) => void;
  prefix: string;
  depth: number;
}) {
  const hasActive = (): boolean => itemsHaveActive(props.item.children, props.pathname);

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={hasActive()}
        tooltip={props.item.label}
        size={props.depth === 0 ? "default" : "sm"}
        class={props.depth > 0 ? "pl-2" : undefined}
        aria-expanded={props.open ? "true" : "false"}
        onClick={() => props.onToggleGroup(props.groupKey)}
      >
        <Icon name={props.item.icon || "folder"} class="size-4 shrink-0" />
        <span class="truncate">{props.item.label}</span>
        <Icon
          name="chevron-right"
          class={`ml-auto size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform ${
            props.open ? "rotate-90" : ""
          }`}
        />
      </SidebarMenuButton>
      <Show when={props.open}>
        <SidebarMenuSub class="min-w-0">
          <For each={props.item.children}>
            {(child) => {
              const childId = sidebarItemId(props.itemId, child);
              const key = `${props.prefix}::${childId}`;
              return (
                <Show
                  when={child.kind === "group"}
                  fallback={
                    <SidebarMenuSubItem>
                      <SidebarMenuSubButton
                        as="a"
                        href={
                          (child.kind === "url"
                            ? safeHref(child.href ?? "")
                            : child.route ?? "") ?? undefined
                        }
                        aria-disabled={
                          (child.kind === "url"
                            ? safeHref(child.href ?? "")
                            : child.route ?? "") === null
                            ? "true"
                            : undefined
                        }
                        tabindex={
                          (child.kind === "url"
                            ? safeHref(child.href ?? "")
                            : child.route ?? "") === null
                            ? -1
                            : undefined
                        }
                        title={
                          (child.kind === "url"
                            ? safeHref(child.href ?? "")
                            : child.route ?? "") === null
                            ? tOr("desk.nav.no_route", "This item has no destination")
                            : undefined
                        }
                        onClick={(event) => {
                          if (
                            (child.kind === "url"
                              ? safeHref(child.href ?? "")
                              : child.route ?? "") === null
                          ) {
                            event.preventDefault();
                          }
                        }}
                        target={child.kind === "url" || child.open_in_new_tab ? "_blank" : undefined}
                        rel={
                          child.kind === "url" || child.open_in_new_tab
                            ? "noopener noreferrer"
                            : undefined
                        }
                        isActive={routeIsActive(props.pathname, child.route ?? "")}
                        aria-current={
                          routeIsActive(props.pathname, child.route ?? "") ? "page" : undefined
                        }
                      >
                        <Icon name={child.icon || "file"} class="size-4 shrink-0" />
                        <span class="truncate">{child.label}</span>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  }
                >
                  <InlineGroup
                    item={child}
                    itemId={childId}
                    groupKey={key}
                    open={props.groups.has(key)}
                    pathname={props.pathname}
                    groups={props.groups}
                    onToggleGroup={props.onToggleGroup}
                    prefix={props.prefix}
                    depth={props.depth + 1}
                  />
                </Show>
              );
            }}
          </For>
        </SidebarMenuSub>
      </Show>
    </SidebarMenuItem>
  );
}

/**
 * The icon rail has no room for an inline submenu, so a folder becomes a
 * dropdown button: its children (and nested folders, as submenus) hang from it
 * without widening the rail.
 */
function CollapsedGroup(props: {
  item: WorkspaceItem;
  pathname: string;
  onNavigate: (href: string) => void;
}) {
  const hasActive = (): boolean => itemsHaveActive(props.item.children, props.pathname);

  return (
    <SidebarMenuItem>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-slot="sidebar-menu-button"
          data-sidebar="menu-button"
          data-active={hasActive() ? "true" : undefined}
          aria-label={props.item.label}
          title={props.item.label}
          class={[
            "peer/menu-button flex size-8 min-w-0 items-center justify-center overflow-hidden rounded-md border-0 bg-transparent p-2 text-sm text-sidebar-foreground shadow-none ring-sidebar-ring transition-[width,height,padding,background-color,color] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 group-data-[collapsible=icon]:mx-auto",
            hasActive() ? "bg-sidebar-accent text-sidebar-accent-foreground" : "",
          ].join(" ")}
        >
          <Icon name={props.item.icon || "folder"} class="size-4 shrink-0" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="right" align="start" class="w-64">
          <FolderMenuItems
            items={props.item.children}
            pathname={props.pathname}
            onNavigate={props.onNavigate}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarMenuItem>
  );
}

function FolderMenuItems(props: {
  items: WorkspaceItem[];
  pathname: string;
  onNavigate: (href: string) => void;
}) {
  return (
    <For each={props.items}>
      {(item) => {
        if (item.kind === "group") {
          return (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger
                class={[
                  "gap-2",
                  itemsHaveActive(item.children, props.pathname)
                    ? "bg-accent text-accent-foreground"
                    : "",
                ].join(" ")}
              >
                <Icon name={item.icon || "folder"} class="size-4 shrink-0" />
                <span class="truncate">{item.label}</span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent class="w-64">
                <FolderMenuItems
                  items={item.children}
                  pathname={props.pathname}
                  onNavigate={props.onNavigate}
                />
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          );
        }

        const href = item.kind === "url" ? safeHref(item.href ?? "") : item.route;
        const external = item.kind === "url" || item.open_in_new_tab;
        const active = routeIsActive(props.pathname, item.route ?? "");
        return (
          <DropdownMenuItem
            disabled={href === null}
            onSelect={() => {
              if (href === null) {
                return;
              }
              if (external) {
                window.open(href, "_blank", "noopener,noreferrer");
              } else {
                props.onNavigate(href);
              }
            }}
            class={active ? "bg-accent text-accent-foreground" : undefined}
          >
            <Icon name={item.icon || "file"} class="size-4 shrink-0" />
            <span class="min-w-0 flex-1 truncate">{item.label}</span>
          </DropdownMenuItem>
        );
      }}
    </For>
  );
}

function itemsHaveActive(items: WorkspaceItem[], pathname: string): boolean {
  return items.some((item) =>
    item.kind === "group"
      ? itemsHaveActive(item.children, pathname)
      : routeIsActive(pathname, item.route ?? ""),
  );
}
