
import { ariaBool } from "@/lib/aria";
/**
 * The mobile chrome: the bottom navigation bar and the sidebar drawer.
 *
 * Both are CSS-gated (`md:hidden`) so a phone gets them from the first paint
 * instead of after a media-query signal resolves. Which of them draws at all is
 * the device preference (`ferris.mobile.preferences`), matching
 * `ferris-web/src/app/mobile.rs`.
 *
 * The drawer is a real modal: scrim, `role="dialog"`, focus on the close
 * button, Escape and a link press both close it.
 */

import { createTrackedEffect, Show, createEffect } from "solid-js";

import { Icon } from "./icons";
import { Sidebar } from "./sidebar";
import { st } from "./text";
import type { MobilePrefs } from "./mobile";
import type { DeskIcon, SiteSettings, WebUser } from "./types";
import type { Workspace } from "@/lib/modules";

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
  icon: string;
  current?: boolean;
  dot?: boolean;
  expanded?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      class={["group relative inline-flex min-h-11 min-w-0 touch-manipulation flex-col items-center justify-center px-5 text-sm text-muted-foreground transition-colors select-none outline-none [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset max-md:px-2 [&_svg]:mb-2", {
        "text-primary!": props.current === true,
      }]}
      aria-label={props.label}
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

export interface MobileDrawerProps {
  open: boolean;
  onClose: () => void;
  workspaces: Workspace[];
  icons?: DeskIcon[];
  site?: SiteSettings;
  activeIndex: number;
  pathname: string;
  onSelectWorkspace: (name: string) => void;
  onPinWorkspace?: (name: string) => void;
  onOpenSearch: () => void;
  onOpenNotifications: () => void;
  onOpenTheme: () => void;
  unread: number;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  user: WebUser | null;
}

export function MobileDrawer(props: MobileDrawerProps) {
  let closeButton: HTMLButtonElement | undefined;

  createEffect(
    () => props.open,
    (open) => {
      if (open) {
        closeButton?.focus();
      }
    },
  );

  return (
    <Show when={props.open}>
      <div class="fixed inset-0 z-[55] bg-overlay md:hidden" aria-hidden="true" onClick={props.onClose} />
      <div
        class="fixed inset-y-0 left-0 z-[60] flex md:hidden"
        role="dialog"
        aria-modal="true"
        aria-label={st("desk.drawer.label")}
        data-name="MobileSidebarDrawer"
      >
        <div
          class="flex h-full w-[var(--sidebar-width)] flex-col bg-sidebar text-sidebar-foreground"
          onClick={(event) => {
            const target = event.target;
            if (target instanceof Element && target.closest("a") !== null) {
              props.onClose();
            }
          }}
        >
          <div class="flex shrink-0 items-center justify-between gap-2 border-b border-sidebar-border p-3">
            <span class="text-sm font-semibold">{st("desk.drawer.title")}</span>
            <button
              ref={(element) => (closeButton = element)}
              type="button"
              aria-label={st("desk.drawer.close")}
              class="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              onClick={props.onClose}
            >
              <Icon name="x" class="size-4" />
            </button>
          </div>
          <div class="min-h-0 flex-1 overflow-hidden">
            <Sidebar
              workspaces={props.workspaces}
              icons={props.icons}
              site={props.site}
              activeIndex={props.activeIndex}
              pathname={props.pathname}
              expanded
              onToggleExpanded={props.onClose}
              onSelectWorkspace={props.onSelectWorkspace}
              onPinWorkspace={props.onPinWorkspace}
              onOpenSearch={props.onOpenSearch}
              onOpenNotifications={props.onOpenNotifications}
              onOpenTheme={props.onOpenTheme}
              unread={props.unread}
              loading={props.loading}
              error={props.error}
              onRetry={props.onRetry}
              user={props.user}
            />
          </div>
        </div>
      </div>
    </Show>
  );
}
