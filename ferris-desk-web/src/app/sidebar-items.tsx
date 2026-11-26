/**
 * The links of the active workspace in the rail.
 *
 * The expanded tree draws a label + chevron per group and indents its children;
 * collapsed to the 4rem rail it draws one centred tile per entry and unfolds a
 * group's children downward in place. Both read the same open set, so folding
 * a group survives a sidebar toggle. The markup is `desk/sidebar/item_list.rs`
 * class for class: `ferris-desk-sidebar__item`, `--active`, the 9/8/7 tile
 * sizes and the hairline that follows the nesting.
 */

import { For, Show } from "solid-js";
import { A } from "@solidjs/router";

import { Icon } from "./icons";
import { routeIsActive, safeHref, type WorkspaceItem } from "@/lib/modules";

export interface ItemListProps {
  items: WorkspaceItem[];
  pathname: string;
  collapsed: boolean;
  groups: Set<string>;
  onToggleGroup: (key: string) => void;
  prefix: string;
  depth: number;
}

export function ItemList(props: ItemListProps): import("solid-js").JSX.Element {
  return (
    <div class="mt-0.5 space-y-0.5" classList={{ "space-y-1": props.collapsed }}>
      <For each={props.items}>
        {(item, index) => {
          const key = `${props.prefix}::${props.depth}::${index()}`;
          return (
            <Show
              when={item.kind === "group"}
              fallback={
                <Leaf
                  item={item}
                  pathname={props.pathname}
                  collapsed={props.collapsed}
                  depth={props.depth}
                />
              }
            >
              <Group
                item={item}
                groupKey={key}
                open={props.groups.has(key)}
                pathname={props.pathname}
                collapsed={props.collapsed}
                groups={props.groups}
                onToggleGroup={props.onToggleGroup}
                depth={props.depth}
              />
            </Show>
          );
        }}
      </For>
    </div>
  );
}

function Group(props: {
  item: WorkspaceItem;
  groupKey: string;
  open: boolean;
  pathname: string;
  collapsed: boolean;
  groups: Set<string>;
  onToggleGroup: (key: string) => void;
  depth: number;
}) {
  const hasActive = (): boolean => itemsHaveActive(props.item.children, props.pathname);
  const tile = (): string => {
    if (!props.collapsed) {
      return "w-full flex items-center gap-2.5 px-2.5 py-1.5 text-xs font-medium ferris-desk-sidebar__item rounded-lg transition-colors max-md:py-3 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
    }
    const size =
      props.depth === 0 ? "h-9 w-9" : props.depth === 1 ? "h-8 w-8" : "h-7 w-7";
    return `relative ${size} mx-auto flex items-center justify-center rounded-lg transition-colors ${
      props.open || hasActive()
        ? "ferris-desk-sidebar__item--active"
        : "ferris-desk-sidebar__item"
    }`;
  };

  return (
    <div>
      <button
        type="button"
        class={tile()}
        title={props.item.label}
        aria-label={props.item.label}
        aria-expanded={props.open ? "true" : "false"}
        onClick={() => props.onToggleGroup(props.groupKey)}
      >
        <Show when={props.item.icon}>
          {(name) => <Icon name={name()} class="size-4 shrink-0" />}
        </Show>
        <Show when={!props.collapsed}>
          <span class="min-w-0 flex-1 truncate text-left">{props.item.label}</span>
          <span
            class="inline-flex shrink-0 text-muted-foreground/70 transition-transform duration-200"
            classList={{ "rotate-90": props.open }}
          >
            <Icon name="chevron-right" class="size-3.5" />
          </span>
        </Show>
        <Show when={props.collapsed}>
          <span
            class="pointer-events-none absolute bottom-0 right-0.5 inline-block text-muted-foreground/70 transition-transform duration-200"
            classList={{ "rotate-90": props.open }}
          >
            <Icon name="chevron-right" class="size-2.5" />
          </span>
        </Show>
      </button>
      <Show when={props.open}>
        <div
          classList={{
            "ml-4 border-l border-sidebar-border pl-2":
              !props.collapsed && props.depth === 0,
            "ml-3 border-l border-sidebar-border pl-2":
              !props.collapsed && props.depth > 0,
            "ml-2 border-l border-sidebar-border pl-1":
              props.collapsed && props.depth === 0,
            "ml-1.5 border-l border-sidebar-border pl-1":
              props.collapsed && props.depth > 0,
          }}
        >
          <ItemList
            items={props.item.children}
            pathname={props.pathname}
            collapsed={props.collapsed}
            groups={props.groups}
            onToggleGroup={props.onToggleGroup}
            prefix={props.groupKey}
            depth={props.depth + 1}
          />
        </div>
      </Show>
    </div>
  );
}

function Leaf(props: {
  item: WorkspaceItem;
  pathname: string;
  collapsed: boolean;
  depth: number;
}) {
  const icon = (): string | null =>
    props.item.icon ?? (props.item.kind === "url" ? "external" : null);
  const active = (): boolean =>
    props.item.route !== null && routeIsActive(props.pathname, props.item.route);

  const tile = (): string => {
    if (!props.collapsed) {
      return "flex items-center gap-2.5 px-2.5 py-1.5 text-xs ferris-desk-sidebar__item rounded-lg transition-colors max-md:py-3 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
    }
    const size =
      props.depth === 0 ? "h-9 w-9" : props.depth === 1 ? "h-8 w-8" : "h-7 w-7";
    return `mx-auto flex ${size} items-center justify-center ferris-desk-sidebar__item rounded-lg transition-colors`;
  };

  if (props.item.kind === "url") {
    const href = safeHref(props.item.href);
    if (href === null) {
      return (
        <span class={tile()} title={props.item.label}>
          <Show when={icon()}>{(name) => <Icon name={name()} class="size-4 shrink-0" />}</Show>
          <Show when={!props.collapsed}>
            <span class="min-w-0 flex-1 truncate">{props.item.label}</span>
          </Show>
        </span>
      );
    }
    return (
      <a
        href={href}
        target={props.item.open_in_new_tab ? "_blank" : undefined}
        rel="noopener noreferrer"
        class={tile()}
        title={props.item.label}
        aria-label={props.item.label}
      >
        <Show when={icon()}>{(name) => <Icon name={name()} class="size-4 shrink-0" />}</Show>
        <Show when={!props.collapsed}>
          <span class="min-w-0 flex-1 truncate">{props.item.label}</span>
          <Show when={props.item.open_in_new_tab}>
            <Icon name="external" class="size-4 shrink-0" />
          </Show>
        </Show>
      </a>
    );
  }

  if (props.item.route === null || safeHref(props.item.route) === null) {
    return (
      <span class={tile()} title={props.item.label}>
        <Icon name={icon()} class="size-4 shrink-0" />
        <Show when={!props.collapsed}>
          <span class="min-w-0 flex-1 truncate">{props.item.label}</span>
        </Show>
      </span>
    );
  }

  return (
    <A
      href={props.item.route}
      class={tile()}
      classList={{
        "ferris-desk-sidebar__item--active": active(),
      }}
      title={props.item.label}
      aria-current={active() ? "page" : undefined}
      aria-label={props.item.label}
    >
      <Show when={icon()}>{(name) => <Icon name={name()} class="size-4 shrink-0" />}</Show>
      <Show when={!props.collapsed}>
        <span class="min-w-0 flex-1 truncate">{props.item.label}</span>
      </Show>
    </A>
  );
}

function itemsHaveActive(items: WorkspaceItem[], pathname: string): boolean {
  return items.some((item) => {
    if (item.kind === "group") {
      return itemsHaveActive(item.children, pathname);
    }
    return item.route !== null && routeIsActive(pathname, item.route);
  });
}
