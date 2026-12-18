/**
 * The mobile tab bar.
 *
 * Global context: Inicio plus the installation/user workspaces. Workspace
 * context: the configured links (first four by default) and a final More tab
 * that opens the rest in a full-screen grid. The search, notifications and the
 * account live in the top bar; this bar only navigates.
 */

import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";

import { Icon } from "./icons";
import { usePreferences } from "./preferences";
import { st, tOr } from "./text";
import type { MobilePrefs } from "./mobile";
import { routeIsActive, type Workspace, type WorkspaceItem } from "@/lib/modules";
import { applySidebarPrefs, workspaceSidebarPrefs } from "@/lib/sidebar-prefs";
import {
  fetchMobileNavigation,
  globalTabs,
  leafItems,
  mergeMobileTabs,
  MOBILE_NAVIGATION_EVENT,
  workspaceTabItems,
  type DockTab,
  type MobileTabsOverride,
} from "@/lib/mobile-tabs";
import { MobileMore } from "./mobile-more";

export interface MobileNavProps {
  pathname: string;
  workspaces: Workspace[];
  /** The workspace the route belongs to; `null` on the grid and Settings. */
  activeWorkspace: Workspace | null;
  prefs: MobilePrefs;
  onNavigate: (href: string) => void;
  /** Play the slide-out before the shell unmounts it (full-screen toggle). */
  closing?: boolean;
}

export function MobileNav(props: MobileNavProps) {
  const preferences = usePreferences();
  const [defaults, setDefaults] = createSignal<MobileTabsOverride>({});
  const [moreOpen, setMoreOpen] = createSignal(false);
  let dockEl: HTMLDivElement | undefined;
  const [dockReady, setDockReady] = createSignal<HTMLDivElement | undefined>();
  let lastContext = "";
  let lastDockWidth = 0;
  let contextToken = 0;

  const loadDefaults = (): void => {
    void fetchMobileNavigation().then((value) => {
      if (value !== null) {
        setDefaults(value);
      }
    });
  };

  onSettled(() => {
    loadDefaults();
    window.addEventListener(MOBILE_NAVIGATION_EVENT, loadDefaults);
  });

  // The listener belongs to the component owner, not to the `onSettled`
  // callback (a cleanup registered there has no owner and halts Solid).
  onCleanup(() =>
    window.removeEventListener(MOBILE_NAVIGATION_EVENT, loadDefaults),
  );

  const config = createMemo(() => mergeMobileTabs(defaults(), props.prefs.tabs ?? {}));
  const workspace = (): Workspace | null => props.activeWorkspace;
  // The rail already applies the user's sidebar overlay, and so does the
  // `host.links` dashboard card. The mobile bar and its "More" screen are the
  // same navigation and must not be a way around an entry the user (or the
  // administrator who seeded the account) hid.
  const visibleItems = createMemo<WorkspaceItem[]>(() => {
    const current = workspace();
    if (current === null) {
      return [];
    }
    return applySidebarPrefs(
      current.items,
      workspaceSidebarPrefs(
        preferences.preferences().sidebar_preferences,
        current.name,
      ),
    );
  });
  const visibleWorkspace = createMemo<Workspace | null>(() => {
    const current = workspace();
    return current === null ? null : { ...current, items: visibleItems() };
  });
  const global = createMemo(() => globalTabs(props.workspaces, config()));
  const tabs = createMemo(() => {
    const current = visibleWorkspace();
    return current === null ? [] : workspaceTabItems(current, config());
  });
  // "More" is the escape hatch for links that are not in the bar. A workspace
  // whose whole tree already fits (four links or fewer, or a configuration
  // that selects them all) does not get one.
  const moreVisible = createMemo(() => {
    const current = visibleWorkspace();
    if (current === null) {
      return false;
    }
    const links = tabs().filter((tab) => tab.link).length;
    return links < leafItems(current.items).length;
  });

  const workspaceHome = (): string =>
    workspace() === null ? "/desk" : `/desk/workspace/${encodeURIComponent(workspace()!.name)}`;

  const tabActive = (tab: DockTab): boolean => {
    if (tab.href === "") {
      return false;
    }
    // The workspace dashboard is the prefix of every nested route, so it is
    // current only on the exact page; the rest match their subroutes.
    if (tab.exact || tab.href === workspaceHome()) {
      return props.pathname.replace(/\/+$/, "") === tab.href.replace(/\/+$/, "");
    }
    return routeIsActive(props.pathname, tab.href);
  };

  const moreActive = (): boolean => {
    if (workspace() === null || !moreVisible()) {
      return false;
    }
    return moreOpen() || !tabs().some((item) => tabActive(item));
  };

  const globalActive = (key: string): boolean => {
    if (key === "desk") {
      return props.pathname.replace(/\/+$/, "") === "/desk";
    }
    const isWorkspace = props.workspaces.some((workspace) => workspace.name === key);
    if (isWorkspace) {
      return props.activeWorkspace?.name === key;
    }
    return false;
  };

  const globalTabActive = (tab: DockTab): boolean =>
    globalActive(tab.key) ||
    (tab.key !== "desk" && !props.workspaces.some((workspace) => workspace.name === tab.key)
      ? tabActive(tab)
      : false);

  // The selected tab's position in the rendered row. A route that matches no
  // workspace tab (a document, a settings page) leaves "More" selected.
  const activeIndex = createMemo((): number => {
    if (workspace() === null) {
      return global().findIndex((tab) => globalActive(tab.key));
    }
    if (moreVisible() && (moreOpen() || !tabs().some((item) => tabActive(item)))) {
      return tabs().length;
    }
    return tabs().findIndex((item) => tabActive(item));
  });

  // Global -> workspace (and back) swaps the whole tab row. The dock animates
  // its width while the new tabs slide in from the direction of the change,
  // so the bar does not snap between two unrelated sets.
  const contextKey = createMemo(() => workspace()?.name ?? "global");
  const appReady = (): boolean =>
    typeof document !== "undefined" &&
    document.documentElement.dataset.appReady === "true";
  createEffect(
    () => contextKey(),
    (next) => {
      const dock = dockEl;
      if (dock === undefined) {
        lastContext = next;
        return;
      }
      // The effect runs after the new row has rendered, so the DOM width is
      // already the target. `lastDockWidth` is the previous row's width; if a
      // swap is still in flight, the current visual width is the honest start.
      const newWidth = dock.getBoundingClientRect().width;
      if (lastContext === "" || lastContext === next || !appReady()) {
        lastContext = next;
        lastDockWidth = newWidth;
        return;
      }
      const wasAnimating = dock.dataset.contextAnim !== undefined;
      let startWidth = lastDockWidth;
      if (wasAnimating) {
        startWidth = newWidth;
        dock.style.width = "";
        dock.style.overflowX = "";
        delete dock.dataset.contextAnim;
        void dock.offsetWidth;
      }
      const targetWidth = dock.getBoundingClientRect().width;
      const entering = next !== "global";
      const reduce =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!reduce && targetWidth > 0) {
        const token = (contextToken += 1);
        if (startWidth > 0) {
          dock.style.width = `${startWidth}px`;
          dock.style.overflowX = "hidden";
          void dock.offsetWidth;
        }
        dock.dataset.contextAnim = entering ? "in" : "out";
        if (startWidth > 0) {
          window.requestAnimationFrame(() => {
            if (token !== contextToken) {
              return;
            }
            dock.style.width = `${targetWidth}px`;
          });
        }
        window.setTimeout(() => {
          if (token !== contextToken) {
            return;
          }
          dock.style.width = "";
          dock.style.overflowX = "";
          delete dock.dataset.contextAnim;
        }, 260);
      }
      lastContext = next;
      lastDockWidth = targetWidth;
    },
  );

  // Track the settled width for the same context too: the global row grows
  // when `/api/modules` lands or the user changes the preference, and a later
  // workspace swap must start from that real width, not from the one-tab boot
  // width. The observer ignores frames while a context animation is running.
  createEffect(
    () => dockReady(),
    (dock) => {
      if (dock === undefined || typeof ResizeObserver === "undefined") {
        return;
      }
      const observer = new ResizeObserver(() => {
        if (dock.dataset.contextAnim !== undefined) {
          return;
        }
        const width = dock.getBoundingClientRect().width;
        if (width > 0) {
          lastDockWidth = width;
        }
      });
      observer.observe(dock);
      return () => observer.disconnect();
    },
  );

  // Keep the selected tab visible when the bar has more tabs than the phone
  // can show; the bar itself is only as wide as its items.
  createEffect(
    () => activeIndex(),
    (index) => {
      if (dockEl === undefined || index < 0) {
        return;
      }
      const item = dockEl.querySelectorAll<HTMLElement>("[data-dock-item]")[index];
      if (item === undefined) {
        return;
      }
      const target = item.offsetLeft - (dockEl.clientWidth - item.clientWidth) / 2;
      const reduce =
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      dockEl.scrollTo({
        left: Math.max(0, target),
        behavior: reduce ? "auto" : "smooth",
      });
    },
  );

  // A link inside "More" navigates away; the screen belongs to the page it was
  // opened from, so a route change closes it instead of leaving it on top.
  createEffect(
    () => props.pathname,
    () => {
      setMoreOpen(false);
    },
  );

  // If a configuration change leaves every link in the bar, "More" disappears;
  // its screen must not reopen later when the row grows again.
  createEffect(
    () => moreVisible(),
    (visible) => {
      if (!visible) {
        setMoreOpen(false);
      }
    },
  );

  return (
    <Show when={props.prefs.bottom_nav}>
      <nav
        class={[
          "ferris-mobile-nav fixed z-40 md:hidden",
          { "ferris-mobile-nav--closing": props.closing === true },
        ]}
        aria-label={st("desk.nav.label")}
        aria-hidden={props.closing === true ? "true" : undefined}
        inert={props.closing === true ? "" : undefined}
      >
        <div
          ref={(node) => {
            dockEl = node;
            setDockReady(node);
          }}
          class="ferris-mobile-nav__dock"
        >
          <span
            class="ferris-mobile-nav__indicator"
            style={{ "--tab-index": String(Math.max(activeIndex(), 0)) }}
            data-visible={activeIndex() >= 0 ? "true" : "false"}
            aria-hidden="true"
          />
          <Show
            when={workspace()}
            fallback={
              <For each={global()}>
                {(tab) => (
                  <TabButton
                    label={tab.key === "desk" ? tOr("desk.nav.home", "Home") : tab.label}
                    icon={tab.icon}
                    href={tab.href}
                    external={tab.external}
                    active={globalTabActive(tab)}
                    onNavigate={props.onNavigate}
                  />
                )}
              </For>
            }
          >
            {(current) => (
              <>
                <For each={tabs()}>
                  {(tab) => (
                    <TabButton
                      label={tab.label}
                      icon={tab.icon}
                      href={tab.href}
                      external={tab.external}
                      active={tabActive(tab)}
                      onNavigate={props.onNavigate}
                    />
                  )}
                </For>
                <Show when={moreVisible()}>
                  <TabButton
                    label={tOr("desk.nav.more", "More")}
                    icon="more-horizontal"
                    active={moreActive()}
                    onClick={() => setMoreOpen(true)}
                    expanded={moreOpen()}
                  />
                </Show>
              </>
            )}
          </Show>
        </div>
      </nav>

      <Show when={moreVisible() ? visibleWorkspace() : null}>
        {(current) => (
          <MobileMore
            open={moreOpen()}
            workspace={current()}
            items={visibleItems()}
            onClose={() => setMoreOpen(false)}
          />
        )}
      </Show>
    </Show>
  );
}

function TabButton(props: {
  label: string;
  icon: string;
  href?: string;
  external?: boolean;
  active: boolean;
  expanded?: boolean;
  onNavigate?: (href: string) => void;
  onClick?: () => void;
}) {
  const activate = (event: MouseEvent): void => {
    if (props.onClick !== undefined) {
      event.preventDefault();
      props.onClick();
      return;
    }
    if (props.href === undefined || props.href === "") {
      event.preventDefault();
      return;
    }
    if (!props.external && props.onNavigate !== undefined) {
      event.preventDefault();
      props.onNavigate(props.href);
    }
  };

  return (
    <a
      href={props.href ?? "#"}
      target={props.external ? "_blank" : undefined}
      rel={props.external ? "noopener noreferrer" : undefined}
      data-dock-item={props.icon}
      aria-current={props.active ? "page" : "false"}
      aria-expanded={props.expanded === undefined ? undefined : props.expanded ? "true" : "false"}
      onClick={activate}
      class="group relative inline-flex min-h-11 min-w-0 flex-1 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-2xl px-1.5 text-xs select-none outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <Icon name={props.icon} class="size-5" />
      <span class="max-w-full truncate">{props.label}</span>
    </a>
  );
}
