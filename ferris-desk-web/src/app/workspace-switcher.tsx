/**
 * The rail's workspace switcher: the header dropdown of
 * `ferris-web/src/desk/sidebar/header_dropdown.rs`.
 *
 * The trigger is the desk's own tile (a full-width row while the rail is open,
 * a 2.5rem square when it is collapsed). The menu mirrors the arranged desk —
 * folders with the workspaces they group, then any workspace the arrangement
 * does not mention — and unfolds one workspace's links at a time. Choosing a
 * link pins the workspace and navigates to the link itself; choosing a
 * workspace pins it and opens its first page. Website, appearance, reload and
 * help follow the same rows the Leptos menu offers.
 */

import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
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

/** The desk folder accent class, limited to the colours the catalog defines. */
export function folderAccent(color: string | null | undefined): string {
  switch ((color ?? "").trim().toLowerCase()) {
    case "slate":
    case "blue":
    case "emerald":
    case "amber":
    case "rose":
    case "violet":
      return `ferris-desk-folder--${(color ?? "").trim().toLowerCase()}`;
    default:
      return "ferris-desk-folder--default";
  }
}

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

export function WorkspaceSwitcher(props: WorkspaceSwitcherProps) {
  const navigate = useNavigate();
  const [open, setOpen] = createSignal(false);
  // Which workspace's links are unfolded in the dropdown. One at a time keeps
  // the menu readable; the sidebar itself still draws the whole tree.
  const [linksOpen, setLinksOpen] = createSignal<string | null>(null);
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
        setLinksOpen(null);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (open() && event.key === "Escape") {
        setOpen(false);
        setLinksOpen(null);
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
    setLinksOpen(null);
  };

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
          class="absolute z-50 max-h-[70dvh] w-64 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
          classList={{
            "left-0 top-full mt-1": props.expanded,
            "left-full top-0 ml-2": !props.expanded,
          }}
        >
          <MenuRow
            icon="home"
            label={st("nav.desk")}
            onClick={() => {
              close();
              navigate("/desk");
            }}
          />

          <div class="px-2 pb-1 pt-2 text-xs font-medium text-muted-foreground">
            {st("nav.workspaces")}
          </div>

          <For each={grouped()}>
            {(group) => (
              <div role="group" aria-label={group.folder?.label ?? undefined}>
                <Show when={group.folder}>
                  {(folder) => (
                    <div
                      class={`${folderAccent(folder().color)} flex items-center gap-2 rounded-sm px-2 py-1.5 text-xs font-medium`}
                    >
                      <Icon name={folder().icon ?? "folder"} class="size-4 shrink-0" />
                      <span class="min-w-0 flex-1 truncate">{folder().label}</span>
                    </div>
                  )}
                </Show>
                <For each={group.workspaces}>
                  {(workspace) => {
                    const active = () => workspace === current();
                    const hasLinks = () => workspace.items.length > 0;
                    return (
                      <div>
                        <div class="flex items-center">
                          <button
                            type="button"
                            role="menuitem"
                            class="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            classList={{ "font-medium": active() }}
                            onClick={() => pick(workspace.name)}
                          >
                            <Icon name={workspace.icon ?? "grid"} class="size-4 shrink-0" />
                            <span class="min-w-0 flex-1 truncate">{workspace.label}</span>
                            <Show when={active()}>
                              <Icon name="check" class="size-4 shrink-0" />
                            </Show>
                          </button>
                          <Show when={hasLinks()}>
                            <button
                              type="button"
                              class="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                              aria-label={workspace.label}
                              aria-expanded={
                                linksOpen() === workspace.name ? "true" : "false"
                              }
                              onClick={() =>
                                setLinksOpen((value) =>
                                  value === workspace.name ? null : workspace.name,
                                )
                              }
                            >
                              <span
                                class="transition-transform duration-200"
                                classList={{
                                  "rotate-90": linksOpen() === workspace.name,
                                }}
                              >
                                <Icon name="chevron-right" class="size-3.5" />
                              </span>
                            </button>
                          </Show>
                        </div>
                        <Show when={linksOpen() === workspace.name}>
                          <DropdownLinks
                            items={workspace.items}
                            onOpen={(route) => openLink(workspace.name, route)}
                          />
                        </Show>
                      </div>
                    );
                  }}
                </For>
              </div>
            )}
          </For>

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

          <div class="px-2 pb-1 pt-1 text-xs font-medium text-muted-foreground">
            {st("desk.header.appearance")}
          </div>
          <MenuRow
            icon="palette"
            label={st("desk.theme.change")}
            onClick={() => {
              close();
              props.onOpenTheme();
            }}
          />
          <MenuRow
            icon="maximize"
            label={st("desk.header.fullscreen")}
            onClick={toggleFullscreen}
          />
          <MenuRow
            icon="panel"
            label={st("desk.sidebar.toggle")}
            onClick={() => {
              close();
              props.onToggleExpanded();
            }}
          />
          <MenuRow icon="refresh" label={st("desk.header.reload")} onClick={reload} />

          <Show when={helpLink() !== null}>
            <MenuRow
              icon="info"
              label={st("desk.header.help")}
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

function MenuRow(props: { icon: string; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      class="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      onClick={props.onClick}
    >
      <Icon name={props.icon} class="size-4 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{props.label}</span>
    </button>
  );
}

/** The workspace's links inside the switcher, one level of groups included. */
function DropdownLinks(props: {
  items: WorkspaceItem[];
  onOpen: (route: string) => void;
  depth?: number;
}) {
  const depth = (): number => props.depth ?? 0;
  return (
    <div
      class="ml-3 space-y-0.5 border-l border-border pl-2"
      classList={{ "ml-2": depth() > 0 }}
    >
      <For each={props.items}>
        {(item) =>
          item.kind === "group" ? (
            <div>
              <div class="flex items-center gap-2 px-2 py-1 text-xs font-medium text-muted-foreground">
                <Show when={item.icon}>
                  {(icon) => <Icon name={icon()} class="size-3.5 shrink-0" />}
                </Show>
                <span class="min-w-0 flex-1 truncate">{item.label}</span>
              </div>
              <DropdownLinks
                items={item.children}
                onOpen={props.onOpen}
                depth={depth() + 1}
              />
            </div>
          ) : item.kind === "url" ? (
            <Show
              when={safeHref(item.href)}
              fallback={
                <span class="block px-2 py-1 text-xs text-muted-foreground">
                  {item.label}
                </span>
              }
            >
              {(href) => (
                <a
                  class="flex items-center gap-2 rounded-sm px-2 py-1 text-xs text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  href={href()}
                  target={item.open_in_new_tab ? "_blank" : undefined}
                  rel="noopener noreferrer"
                >
                  <Icon name={item.icon ?? "external"} class="size-3.5 shrink-0" />
                  <span class="min-w-0 flex-1 truncate">{item.label}</span>
                </a>
              )}
            </Show>
          ) : (
            <Show
              when={item.route !== null && safeHref(item.route) !== null}
              fallback={
                <span class="block px-2 py-1 text-xs text-muted-foreground">
                  {item.label}
                </span>
              }
            >
              <button
                type="button"
                role="menuitem"
                class="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-xs text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                onClick={() => props.onOpen(item.route ?? "")}
              >
                <Show when={item.icon}>
                  {(icon) => <Icon name={icon()} class="size-3.5 shrink-0" />}
                </Show>
                <span class="min-w-0 flex-1 truncate">{item.label}</span>
              </button>
            </Show>
          )
        }
      </For>
    </div>
  );
}
