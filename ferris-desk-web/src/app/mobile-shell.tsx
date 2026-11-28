
import { ariaBool } from "@/lib/aria";
/**
 * The mobile bottom navigation.
 *
 * The sidebar drawer is Solid UI's `Sidebar` sheet (`SidebarProvider`), so this
 * module keeps only the bottom bar. Its visibility is the device preference
 * (`ferris.mobile.preferences`), and the menu button opens the same provider
 * sheet the top-bar trigger opens.
 */

import { createTrackedEffect, Show } from "solid-js";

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
      {/* The bar's surface and metrics are the Core `BottomNav`'s: the same
          `bg-background`/`border-border` pair and `4rem` height the Leptos
          build draws, with the safe-area padding a phone needs. Only the
          breakpoint decision is CSS (`md:hidden`), never a media-query signal,
          so a phone gets the bar on the first paint. */}
      <nav
        class="fixed inset-x-0 bottom-0 z-40 w-full border-t border-border bg-background pb-[env(safe-area-inset-bottom,0px)] md:hidden"
        aria-label={st("desk.nav.label")}
      >
        <div class="grid h-[var(--bottom__nav__height,4rem)] auto-cols-fr grid-flow-col font-medium">
          <NavButton
            label={st("nav.desk")}
            icon="grid"
            current={isDesk()}
            onClick={props.onGoDesk}
          />
          <NavButton label={st("desk.nav.search")} icon="search" onClick={props.onOpenSearch} />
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
          />
          <Show
            when={props.prefs.sidebar_drawer}
            fallback={
              <NavButton
                label={st("nav.settings")}
                icon="settings"
                onClick={props.onGoSettings}
              />
            }
          >
            <NavButton
              label={st("desk.nav.menu")}
              icon="menu"
              onClick={props.onOpenMenu}
              expanded={props.menuOpen}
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
  current?: boolean;
  dot?: boolean;
  expanded?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      class={["group relative inline-flex min-h-11 min-w-0 touch-manipulation flex-col items-center justify-center px-2 text-xs text-muted-foreground transition-colors select-none outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-md:px-2 [&_svg]:mb-2", {
        "text-primary!": props.current === true,
      }]}
      aria-label={props.ariaLabel ?? props.label}
      aria-current={props.current === true ? "page" : undefined}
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
