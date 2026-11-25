/**
 * The 16rem workspace rail and its mobile drawer.
 *
 * Same structure as `ferris-web/src/desk/sidebar/`: a workspace switcher at the
 * top, the search and notification quick actions, the active workspace's links
 * (nested groups fold inline), the settings link and the user card, plus the
 * hairline collapse handle. Collapsed to a 4rem rail the labels disappear and
 * the groups unfold their icons downward instead of opening a flyout.
 *
 * The rail now also reads the metadata icons (`DeskModule.icon`,
 * `DeskSidebarEntry.icon`) through the shell's small glyph set.
 */

import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { A } from "@solidjs/router";

import { Icon } from "./icons";
import { st } from "./text";
import type { WebUser } from "./types";
import { UserMenu } from "./top-bar";
import { firstRoute, routeIsActive, safeHref, type Workspace, type WorkspaceItem } from "@/lib/modules";

export interface SidebarProps {
  workspaces: Workspace[];
  activeIndex: number;
  pathname: string;
  expanded: boolean;
  onToggleExpanded: () => void;
  onSelectWorkspace: (name: string) => void;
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
      class="ferris-desk-sidebar__panel relative flex h-full flex-shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-300 select-none"
      classList={{ "w-[var(--sidebar-width)]": props.expanded, "w-[var(--sidebar-width-icon)]": !props.expanded }}
      aria-label={st("nav.workspaces")}
    >
      <div classList={{ "p-4": props.expanded, "p-3": !props.expanded }}>
        <WorkspaceSwitcher
          workspaces={props.workspaces}
          activeIndex={props.activeIndex}
          expanded={props.expanded}
          onSelect={props.onSelectWorkspace}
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
          title={st("desk.notifications.title")}
          icon="bell"
          onClick={props.onOpenNotifications}
          badge={props.unread > 0}
        />
      </div>

      <div class="mx-3 my-2 shrink-0 border-b border-sidebar-border" />

      <nav class="min-h-0 flex-1 overflow-y-auto px-3 space-y-0.5" aria-label={st("nav.desk")}>
        <Show when={props.loading}>
          <p class="px-2.5 py-2 text-xs text-muted-foreground">{st("common.loading")}</p>
        </Show>

        <Show when={!props.loading && props.error !== null}>
          <div class="px-2.5 py-2" role="alert">
            <p class="text-xs text-destructive">{st("components.form.field.server_unavailable")}</p>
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
          <p class="px-2.5 py-2 text-xs text-muted-foreground">{st("desk.desktop.empty")}</p>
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
      </nav>

      <div class="shrink-0 space-y-2 border-t border-sidebar-border p-3">
        <Show
          when={props.expanded}
          fallback={
            <div class="flex flex-col items-center gap-2">
              <Show when={props.user !== null}>
                <UserMenu
                  user={props.user as WebUser}
                  workspaces={props.workspaces}
                  onOpenTheme={props.onOpenTheme}
                  placement="right"
                />
              </Show>
            </div>
          }
        >
          <div class="space-y-1">
            <A
              href="/settings/about"
              class="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <Icon name="book" class="size-4 shrink-0" />
              <span>{st("desk.sidebar.getting_started")}</span>
            </A>
            <Show when={props.user !== null}>
              <UserMenu
                user={props.user as WebUser}
                workspaces={props.workspaces}
                onOpenTheme={props.onOpenTheme}
                placement="up"
                identity
              />
            </Show>
          </div>
        </Show>
      </div>

      <Show when={!props.drawer}>
        <button
          type="button"
          class="group/edge absolute inset-y-0 right-0 z-20 flex w-1 cursor-pointer items-center justify-center hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          onClick={props.onToggleExpanded}
          title={props.expanded ? st("desk.sidebar.collapse") : st("desk.sidebar.expand")}
          aria-label={st("desk.sidebar.toggle")}
        >
          <span class="pointer-events-none absolute left-1/2 top-1/2 flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-background text-muted-foreground opacity-0 shadow-sm transition-opacity duration-200 group-hover/edge:opacity-100">
            <span aria-hidden="true">{props.expanded ? "‹" : "›"}</span>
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
  badge?: boolean;
}) {
  return (
    <button
      type="button"
      class="relative flex items-center gap-2.5 rounded-lg text-xs font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      classList={{
        "w-full px-2.5 py-1.5": props.expanded,
        "mx-auto size-9 justify-center": !props.expanded,
      }}
      onClick={props.onClick}
      title={props.title}
      aria-label={props.title}
    >
      <Icon name={props.icon} class="size-4 shrink-0" />
      <Show when={props.expanded}>
        <span class="truncate">{props.label}</span>
      </Show>
      <Show when={props.badge === true}>
        <span class="absolute right-1.5 top-1 size-1.5 rounded-full bg-primary" aria-hidden="true" />
      </Show>
    </button>
  );
}

function WorkspaceSwitcher(props: {
  workspaces: Workspace[];
  activeIndex: number;
  expanded: boolean;
  onSelect: (name: string) => void;
}) {
  const [open, setOpen] = createSignal(false);
  let wrapper: HTMLDivElement | undefined;
  const current = (): Workspace | undefined => props.workspaces[props.activeIndex];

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

  return (
    <div class="relative" ref={(element) => (wrapper = element)}>
      <button
        type="button"
        class="flex items-center gap-2 rounded-lg p-2 text-left transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        classList={{
          "w-full": props.expanded,
          "mx-auto size-10 justify-center p-0": !props.expanded,
        }}
        aria-haspopup="listbox"
        aria-expanded={open() ? "true" : "false"}
        title={current()?.label ?? st("nav.workspaces")}
        aria-label={current()?.label ?? st("nav.workspaces")}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name={current()?.icon ?? "grid"} class="size-4 shrink-0" />
        <Show when={props.expanded}>
          <span class="min-w-0 flex-1 truncate text-sm font-semibold">
            {current()?.label ?? st("nav.workspaces")}
          </span>
          <span class="text-muted-foreground transition-transform duration-200" classList={{ "rotate-180": open() }}>
            <Icon name="chevron-down" class="size-3.5" />
          </span>
        </Show>
      </button>

      <Show when={open()}>
        <div
          role="listbox"
          aria-label={st("nav.workspaces")}
          class="absolute z-50 mt-1 max-h-80 w-56 overflow-y-auto rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-lg"
          classList={{ "left-0 top-full": props.expanded, "left-full top-0 ml-2": !props.expanded }}
        >
          <For each={props.workspaces}>
            {(workspace, index) => {
              const selected = (): boolean => index() === props.activeIndex;
              return (
                <button
                  type="button"
                  role="option"
                  aria-selected={selected() ? "true" : "false"}
                  class="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  classList={{ "font-medium": selected() }}
                  onClick={() => {
                    setOpen(false);
                    props.onSelect(workspace.name);
                  }}
                >
                  <Icon name={workspace.icon ?? "grid"} class="size-4 shrink-0" />
                  <span class="min-w-0 flex-1 truncate">{workspace.label}</span>
                  <Show when={selected()}>
                    <Icon name="check" class="size-3.5 text-primary" />
                  </Show>
                </button>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

interface ItemListProps {
  items: WorkspaceItem[];
  pathname: string;
  collapsed: boolean;
  groups: Set<string>;
  onToggleGroup: (key: string) => void;
  prefix: string;
  depth: number;
}

function ItemList(props: ItemListProps): import("solid-js").JSX.Element {
  return (
    <div class="mt-0.5 space-y-0.5">
      <For each={props.items}>
        {(item, index) => {
          const key = `${props.prefix}::${props.depth}::${index()}`;
          return (
            <Show when={item.kind === "group"} fallback={<Leaf item={item} pathname={props.pathname} collapsed={props.collapsed} depth={props.depth} />}>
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
  return (
    <div>
      <button
        type="button"
        class="flex items-center gap-2.5 rounded-lg text-xs font-medium text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        classList={{
          "w-full px-2.5 py-1.5": !props.collapsed,
          "mx-auto size-8 justify-center": props.collapsed,
          "bg-sidebar-accent text-sidebar-accent-foreground": props.open || hasActive(),
        }}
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
          <span class="text-muted-foreground/70 transition-transform duration-200" classList={{ "rotate-90": props.open }}>
            <Icon name="chevron-right" class="size-3.5" />
          </span>
        </Show>
      </button>
      <Show when={props.open}>
        <div
          classList={{
            "ml-4 border-l border-sidebar-border pl-2": !props.collapsed && props.depth === 0,
            "ml-3 border-l border-sidebar-border pl-2": !props.collapsed && props.depth > 0,
            "ml-2 border-l border-sidebar-border pl-1": props.collapsed && props.depth === 0,
            "ml-1.5 border-l border-sidebar-border pl-1": props.collapsed && props.depth > 0,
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
      return "flex items-center gap-2.5 px-2.5 py-1.5 text-xs rounded-lg transition-colors";
    }
    const size = props.depth === 0 ? "size-9" : props.depth === 1 ? "size-8" : "size-7";
    return `mx-auto flex ${size} items-center justify-center rounded-lg transition-colors`;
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
        classList={{ "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground": true }}
        title={props.item.label}
        aria-label={props.item.label}
      >
        <Show when={icon()}>{(name) => <Icon name={name()} class="size-4 shrink-0" />}</Show>
        <Show when={!props.collapsed}>
          <span class="min-w-0 flex-1 truncate">{props.item.label}</span>
          <Show when={props.item.open_in_new_tab}>
            <Icon name="external" class="size-3.5 shrink-0" />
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
    <a
      href={props.item.route}
      class={tile()}
      classList={{
        "ferris-desk-sidebar__item": true,
        "ferris-desk-sidebar__item--active": active(),
        "bg-sidebar-accent font-medium text-sidebar-accent-foreground": active(),
        "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground": !active(),
      }}
      title={props.item.label}
      aria-current={active() ? "page" : undefined}
      aria-label={props.item.label}
    >
      <Show when={icon()}>{(name) => <Icon name={name()} class="size-4 shrink-0" />}</Show>
      <Show when={!props.collapsed}>
        <span class="min-w-0 flex-1 truncate">{props.item.label}</span>
      </Show>
    </a>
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

/** The workspace switcher's first link, for a caller that wants to navigate. */
export function workspaceTarget(workspaces: Workspace[], name: string): string | null {
  const workspace = workspaces.find((candidate) => candidate.name === name);
  return workspace === undefined ? null : firstRoute(workspace);
}
