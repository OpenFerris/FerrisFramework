/**
 * The active workspace's links, drawn with Solid UI's sidebar menu.
 *
 * `SidebarMenuButton` owns the active/tooltip/collapsed behaviour; groups use
 * `SidebarMenuSub` and keep their open set here so folding survives a rail
 * toggle. The tree is the same one the workspace switcher shows.
 */

import { For, Show } from "solid-js";

import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { routeIsActive, safeHref, type WorkspaceItem } from "@/lib/modules";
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
  return (
    <SidebarMenu class="min-w-0 gap-0.5">
      <For each={props.collapsed ? flatten(props.items) : props.items}>
        {(item, index) => {
          const key = `${props.prefix}::${props.depth}::${index()}`;
          return (
            <Show
              when={item.kind === "group"}
              fallback={<Leaf item={item} pathname={props.pathname} depth={props.depth} />}
            >
              <Group
                item={item}
                groupKey={key}
                open={props.groups.has(key)}
                pathname={props.pathname}
                groups={props.groups}
                onToggleGroup={props.onToggleGroup}
                depth={props.depth}
              />
            </Show>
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

function Group(props: {
  item: WorkspaceItem;
  groupKey: string;
  open: boolean;
  pathname: string;
  groups: Set<string>;
  onToggleGroup: (key: string) => void;
  depth: number;
}) {
  const hasActive = (): boolean => itemsHaveActive(props.item.children, props.pathname);

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={hasActive()}
        tooltip={props.item.label}
        size={props.depth === 0 ? "default" : "sm"}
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
            {(child, index) => {
              const key = `${props.groupKey}::${index()}`;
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
                  <Group
                    item={child}
                    groupKey={key}
                    open={props.groups.has(key)}
                    pathname={props.pathname}
                    groups={props.groups}
                    onToggleGroup={props.onToggleGroup}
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
 * The icon rail has no room for a submenu; flatten the group tree into its
 * leaves so every link keeps an icon button. The workspace switcher still
 * offers the grouped tree with labels.
 */
function flatten(items: WorkspaceItem[]): WorkspaceItem[] {
  const out: WorkspaceItem[] = [];
  for (const item of items) {
    if (item.kind === "group") {
      out.push(...flatten(item.children));
    } else {
      out.push(item);
    }
  }
  return out;
}

function itemsHaveActive(items: WorkspaceItem[], pathname: string): boolean {
  return items.some((item) =>
    item.kind === "group"
      ? itemsHaveActive(item.children, pathname)
      : routeIsActive(pathname, item.route ?? ""),
  );
}
