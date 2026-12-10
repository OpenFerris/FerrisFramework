import { ariaBool } from "@/lib/aria";
/**
 * The mobile bottom navigation.
 *
 * The sidebar drawer is Solid UI's `Sidebar` sheet (`SidebarProvider`), so this
 * module keeps only the bottom bar. Its visibility is the device preference
 * (`ferris.mobile.preferences`), and the menu button opens the same provider
 * sheet the top-bar trigger opens.
 */

import { Show } from "solid-js";

import { Icon } from "./icons";
import { st } from "./text";
import type { MobilePrefs } from "./mobile";

export interface MobileNavProps {
  pathname: string;
  unread: number;
  prefs: MobilePrefs;
  onGoDesk: () => void;
  onGoSettings: () => void;
  onOpenSearch: () => void;
  onOpenNotifications: () => void;
  onOpenMenu: () => void;
  notificationsOpen?: boolean;
  menuOpen?: boolean;
}

export function MobileNav(props: MobileNavProps) {
  const isDesk = (): boolean => props.pathname.replace(/\/+$/, "") === "/desk";
  return (
    <Show when={props.prefs.bottom_nav}>
      <nav
        class="ferris-mobile-nav fixed z-40 md:hidden"
        aria-label={st("desk.nav.label")}
      >
        <div class="ferris-mobile-nav__dock h-[var(--bottom__nav__height,4rem)]">
          <Show when={!isDesk()}>
            <NavButton
              label={st("nav.desk")}
              icon="home"
              onClick={props.onGoDesk}
              dockItem="home"
            />
          </Show>
          <NavButton
            label={st("desk.nav.search")}
            icon="search"
            onClick={props.onOpenSearch}
            dockItem="search"
          />
          <NavButton
            label={st("desk.nav.notifications")}
            ariaLabel={
              props.unread > 0
                ? st("desk.notifications.label_unread", [
                    ["count", String(props.unread)],
                  ])
                : st("desk.nav.notifications")
            }
            icon="bell"
            onClick={props.onOpenNotifications}
            dot={props.unread > 0}
            expanded={props.notificationsOpen}
            dockItem="notifications"
          />
          <Show
            when={props.prefs.sidebar_drawer}
            fallback={
              <NavButton
                label={st("nav.settings")}
                icon="settings"
                onClick={props.onGoSettings}
                dockItem="settings"
              />
            }
          >
            <NavButton
              label={st("desk.nav.menu")}
              icon="menu"
              onClick={props.onOpenMenu}
              expanded={props.menuOpen}
              dockItem="menu"
            />
          </Show>
        </div>
      </nav>
    </Show>
  );
}

function NavButton(props: {
  label: string;
  /** Accessible name when the visible label cannot carry the count. */
  ariaLabel?: string;
  icon: string;
  dot?: boolean;
  expanded?: boolean;
  dockItem?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      class="group relative inline-flex min-h-11 min-w-0 touch-manipulation flex-col items-center justify-center gap-0.5 px-2 text-xs select-none outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      data-dock-item={props.dockItem}
      aria-label={props.ariaLabel ?? props.label}
      aria-expanded={
        props.expanded === undefined ? undefined : props.expanded ? "true" : "false"
      }
      onClick={props.onClick}
    >
      <Icon name={props.icon} class="size-5" />
      <Show when={props.dot === true}>
        <span
          class="absolute right-1.5 top-1 h-1.5 w-1.5 rounded-full bg-primary"
          aria-hidden="true"
        />
      </Show>
      <span class="max-w-full truncate">{props.label}</span>
    </button>
  );
}
