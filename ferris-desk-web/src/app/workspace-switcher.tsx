/**
 * The rail's workspace switcher: the header dropdown of
 * `ferris-web/src/desk/sidebar/header_dropdown.rs`.
 *
 * The trigger is the desk's own tile (a full-width row while the rail is open,
 * a 2.5rem square when it is collapsed). The menu mirrors the arranged desk as
 * **cascading submenus**, exactly like the Leptos `DropdownBuilder`:
 *
 *   - `Workspaces` unfolds one row per arranged folder (or loose workspace);
 *   - a folder unfolds the workspaces it groups;
 *   - a workspace unfolds all of its links, groups included, as further
 *     submenus — the same tree the sidebar draws;
 *   - `Appearance` unfolds theme, fullscreen and the rail toggle.
 *
 * Choosing a link pins its workspace and navigates to the link itself; a
 * workspace with no links is a plain row to `/desk`. Website, reload and help
 * follow the rows the Leptos menu offers.
 *
 * The submenu rows are `role="menuitem"` with `aria-haspopup`/`aria-expanded`;
 * hover opens a level (a pointer device), press opens it (touch), Enter/Space
 * toggles, ArrowRight opens and focuses the first row, ArrowLeft closes and
 * returns focus, and Escape closes. Up/down/Home/End move inside a level.
 */

import { createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";

import { Icon } from "./icons";
import { st } from "./text";
import type { DeskIcon, SiteSettings } from "./types";
import {
  safeHref,
  workspaceGroups,
  type Workspace,
  type WorkspaceItem,
} from "@/lib/modules";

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
}

/**
 * The rows a menu panel owns: `role="menuitem"` elements whose nearest
 * `[data-menu-level]` ancestor is this panel. Without the filter, an open
 * nested submenu would splice its rows into the parent's arrow-key order.
 */
function menuRows(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>('[role="menuitem"]')).filter(
    (row) => row.closest("[data-menu-level]") === panel,
  );
}

export function WorkspaceSwitcher(props: WorkspaceSwitcherProps) {
  const navigate = useNavigate();
  const [open, setOpen] = createSignal(false);
  let wrapper: HTMLDivElement | undefined;
  const current = (): Workspace | undefined => props.workspaces[props.activeIndex];
  const grouped = createMemo(() => workspaceGroups(props.icons, props.workspaces));
  const homePage = () => safeHref(props.site?.home_page);
  const helpLink = () => safeHref(props.site?.help_link);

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

  const close = (): void => {
    setOpen(false);
  };

  /**
   * Pin a workspace and open its first page.
   *
   * Only a workspace with no links reaches this row: one that has links is a
   * submenu of those links, and each link pins the workspace and navigates to
   * itself, exactly like `header_dropdown.rs::workspace_entry`.
   */
  const pick = (name: string): void => {
    close();
    props.onSelect(name);
  };

  const openLink = (workspace: string, route: string): void => {
    close();
    props.onPin(workspace);
    navigate(route);
  };

  const reload = (): void => {
    close();
    window.location.reload();
  };

  const toggleFullscreen = (): void => {
    close();
    if (document.fullscreenElement !== null) {
      void document.exitFullscreen();
    } else {
      void document.documentElement.requestFullscreen().catch(() => undefined);
    }
  };

  const onMenuKeyDown = (
    event: KeyboardEvent & { currentTarget: HTMLDivElement },
  ): void => {
    const rows = menuRows(event.currentTarget);
    if (rows.length === 0) {
      return;
    }
    const index = rows.indexOf(document.activeElement as HTMLElement);
    // Focus is in a nested panel (its handler runs first): this level must not
    // steal the key and jump to its own first row.
    if (index < 0) {
      return;
    }
    const next =
      event.key === "ArrowDown"
        ? (index + 1) % rows.length
        : event.key === "ArrowUp"
          ? index <= 0
            ? rows.length - 1
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : -1;
    if (next < 0) {
      return;
    }
    event.preventDefault();
    rows[next]?.focus();
  };

  return (
    <div class="relative" ref={(element) => (wrapper = element)} data-name="HeaderDropdown">
      <button
        type="button"
        class="flex items-center rounded-lg transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        classList={{
          "w-full gap-2.5 p-2": props.expanded,
          "mx-auto h-10 w-10 justify-center": !props.expanded,
        }}
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        title={current()?.label ?? st("desk.header.workspace_fallback")}
        aria-label={current()?.label ?? st("desk.header.workspace_fallback")}
        onClick={() => setOpen((value) => !value)}
      >
        <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <Icon name={current()?.icon ?? "grid"} class="size-4" />
        </span>
        <Show when={props.expanded}>
          <span class="flex min-w-0 flex-1 flex-col text-left">
            <span class="block truncate text-sm font-medium text-foreground">
              {current()?.label ?? st("desk.header.workspace_fallback")}
            </span>
            <span class="block truncate text-xs text-muted-foreground">
              {current()?.module ?? ""}
            </span>
          </span>
          <span
            class="inline-flex shrink-0 text-muted-foreground transition-transform duration-200"
            classList={{ "rotate-180": open() }}
          >
            <Icon name="chevron-down" class="size-4" />
          </span>
        </Show>
      </button>

      <Show when={open()}>
        <div
          role="menu"
          aria-label={st("nav.workspaces")}
          data-menu-level=""
          // The panel scrolls only on a phone: a desktop submenu opens beside
          // its row with `left-full`, and `overflow-y-auto` here would clip it.
          class="absolute z-50 w-64 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-card p-1 text-popover-foreground shadow-lg max-md:max-h-[70dvh] max-md:overflow-y-auto max-md:overscroll-contain"
          classList={{
            "left-0 top-full mt-1": props.expanded,
            "left-full top-0 ml-2": !props.expanded,
          }}
          onKeyDown={onMenuKeyDown}
        >
          <MenuRow
            icon="house"
            label={st("nav.desk")}
            onClick={() => {
              close();
              navigate("/desk");
            }}
          />

          <SubMenu label={st("nav.workspaces")} icon="layers">
            <For each={grouped()}>
              {(group) => (
                <Show
                  when={group.folder}
                  fallback={
                    <For each={group.workspaces}>
                      {(workspace) => (
                        <WorkspaceEntry
                          workspace={workspace}
                          active={workspace === current()}
                          onPick={() => pick(workspace.name)}
                          onOpen={(route) => openLink(workspace.name, route)}
                        />
                      )}
                    </For>
                  }
                >
                  {(folder) => (
                    <SubMenu
                      label={folder().label ?? ""}
                      icon={folder().icon ?? "folder"}
                    >
                      <For each={group.workspaces}>
                        {(workspace) => (
                          <WorkspaceEntry
                            workspace={workspace}
                            active={workspace === current()}
                            onPick={() => pick(workspace.name)}
                            onOpen={(route) => openLink(workspace.name, route)}
                          />
                        )}
                      </For>
                    </SubMenu>
                  )}
                </Show>
              )}
            </For>
          </SubMenu>

          <Show when={homePage() !== null}>
            <MenuRow
              icon="globe"
              label={st("desk.header.website")}
              onClick={() => {
                close();
                const target = homePage() ?? "/desk";
                if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
                  window.location.assign(target);
                } else {
                  navigate(target);
                }
              }}
            />
          </Show>

          <div class="my-1 h-px bg-border" role="separator" />

          <SubMenu label={st("desk.header.appearance")} icon="layout-grid">
            <MenuRow
              icon="palette"
              label={st("desk.theme.change")}
              onClick={() => {
                close();
                props.onOpenTheme();
              }}
            />
            <MenuRow icon="maximize" label={st("desk.header.fullscreen")} onClick={toggleFullscreen} />
            <MenuRow
              icon="panel"
              label={st("desk.sidebar.toggle")}
              onClick={() => {
                close();
                props.onToggleExpanded();
              }}
            />
          </SubMenu>

          <MenuRow icon="refresh" label={st("desk.header.reload")} onClick={reload} />

          <Show when={helpLink() !== null}>
            <MenuRow
              icon="info"
              label={st("desk.header.help")}
              muted
              onClick={() => {
                close();
                window.open(helpLink() ?? "", "_blank", "noopener,noreferrer");
              }}
            />
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** A row that performs an action and closes the menu. */
function MenuRow(props: {
  icon: string;
  label: string;
  muted?: boolean;
  active?: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      class="flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:min-h-10"
      classList={{
        "text-popover-foreground": props.muted !== true,
        "text-muted-foreground": props.muted === true,
      }}
      onClick={props.onClick}
    >
      <Icon name={props.icon} class="size-4 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{props.label}</span>
      <Show when={props.active}>
        <Icon name="check" class="size-4 shrink-0" />
      </Show>
    </button>
  );
}

/**
 * One cascading level: a `menuitem` row that unfolds its own `menu` panel
 * beside itself (stacked under the row below `md`, where a flyout would leave
 * the viewport). The open state is local to the instance, so nested levels
 * open one at a time and a menu that closes takes every panel with it.
 */
function SubMenu(props: {
  label: string;
  icon: string;
  active?: boolean;
  children: JSX.Element;
}): JSX.Element {
  const [open, setOpen] = createSignal(false);
  let trigger: HTMLButtonElement | undefined;
  let panel: HTMLDivElement | undefined;

  const firstRow = (): HTMLElement | null =>
    panel === undefined ? null : (menuRows(panel)[0] ?? null);

  const onPanelKeyDown = (
    event: KeyboardEvent & { currentTarget: HTMLDivElement },
  ): void => {
    if (event.key === "ArrowLeft" || event.key === "Escape") {
      // Closing one level is that level's business: the outer menu (and the
      // document-level Escape that closes it) stays put.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger?.focus();
      return;
    }
    const rows = menuRows(event.currentTarget);
    if (rows.length === 0) {
      return;
    }
    const index = rows.indexOf(document.activeElement as HTMLElement);
    // Focus is in a deeper panel: let that level own the key.
    if (index < 0) {
      return;
    }
    const next =
      event.key === "ArrowDown"
        ? (index + 1) % rows.length
        : event.key === "ArrowUp"
          ? index <= 0
            ? rows.length - 1
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : -1;
    if (next < 0) {
      return;
    }
    event.preventDefault();
    rows[next]?.focus();
  };

  return (
    <div
      class="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        ref={(element) => (trigger = element)}
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        class="flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:min-h-10"
        // A press only opens: a touch screen follows the tap with an emulated
        // `mouseenter` and a `click`, so toggling here would open and close in
        // the same gesture. Enter/Space (no hover on a keyboard) does toggle.
        onClick={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setOpen((value) => !value);
          } else if (event.key === "ArrowRight") {
            event.preventDefault();
            setOpen(true);
            // The panel is rendered at the end of the event's batch, so the
            // first row cannot be reached until the DOM has caught up.
            queueMicrotask(() => firstRow()?.focus());
          } else if (event.key === "Escape") {
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <Icon name={props.icon} class="size-4 shrink-0" />
        <span class="min-w-0 flex-1 truncate">{props.label}</span>
        <Show when={props.active}>
          <Icon name="check" class="size-4 shrink-0" />
        </Show>
        <span class="inline-flex shrink-0 text-muted-foreground/70">
          <Icon name="chevron-right" class="size-4" />
        </span>
      </button>

      <Show when={open()}>
        <div
          ref={(element) => (panel = element)}
          role="menu"
          aria-label={props.label}
          data-menu-level=""
          class="absolute left-full top-0 z-[100] ml-1 min-w-40 max-w-[calc(100vw-1rem)] rounded-xl border border-border bg-card p-1 text-popover-foreground shadow-lg max-md:left-0 max-md:top-full max-md:ml-0 max-md:max-h-[60dvh] max-md:w-full max-md:min-w-0 max-md:overflow-y-auto max-md:overscroll-contain"
          onKeyDown={onPanelKeyDown}
        >
          {props.children}
        </div>
      </Show>
    </div>
  );
}

/**
 * One workspace: a submenu of all of its links, or a plain row to the desk when
 * it declares none. The tick marks the workspace the header currently names.
 */
function WorkspaceEntry(props: {
  workspace: Workspace;
  active: boolean;
  onPick: () => void;
  onOpen: (route: string) => void;
}): JSX.Element {
  return (
    <Show
      when={props.workspace.items.length > 0}
      fallback={
        <MenuRow
          icon={props.workspace.icon ?? "grid"}
          label={props.workspace.label}
          active={props.active}
          onClick={props.onPick}
        />
      }
    >
      <SubMenu
        label={props.workspace.label}
        icon={props.workspace.icon ?? "grid"}
        active={props.active}
      >
        <For each={props.workspace.items}>
          {(item) => <ItemNode item={item} onOpen={props.onOpen} />}
        </For>
      </SubMenu>
    </Show>
  );
}

/** A workspace link: groups are submenus, leaves are rows or anchors. */
function ItemNode(props: {
  item: WorkspaceItem;
  onOpen: (route: string) => void;
}): JSX.Element {
  if (props.item.kind === "group") {
    return (
      <SubMenu label={props.item.label} icon={props.item.icon ?? "folder"}>
        <For each={props.item.children}>
          {(child) => <ItemNode item={child} onOpen={props.onOpen} />}
        </For>
      </SubMenu>
    );
  }

  if (props.item.kind === "url") {
    const href = safeHref(props.item.href);
    if (href === null) {
      return <UnavailableRow label={props.item.label} icon={props.item.icon} />;
    }
    return (
      <a
        role="menuitem"
        class="flex min-w-0 items-center gap-2 rounded-sm px-2 py-1 text-xs text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:min-h-10"
        href={href}
        target={props.item.open_in_new_tab ? "_blank" : undefined}
        rel="noopener noreferrer"
      >
        <Icon name={props.item.icon ?? "external"} class="size-3.5 shrink-0" />
        <span class="min-w-0 flex-1 truncate">{props.item.label}</span>
      </a>
    );
  }

  const route = props.item.route === null ? null : safeHref(props.item.route);
  if (route === null) {
    return <UnavailableRow label={props.item.label} icon={props.item.icon} />;
  }
  return (
    <button
      type="button"
      role="menuitem"
      class="flex w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1 text-left text-xs text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:min-h-10"
      onClick={() => props.onOpen(route)}
    >
      <Icon name={props.item.icon} class="size-3.5 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{props.item.label}</span>
    </button>
  );
}

/** A link whose destination failed the scheme allow-list: label only. */
function UnavailableRow(props: { label: string; icon: string | null }): JSX.Element {
  return (
    <span class="flex min-w-0 items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
      <Icon name={props.icon} class="size-3.5 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{props.label}</span>
    </span>
  );
}
