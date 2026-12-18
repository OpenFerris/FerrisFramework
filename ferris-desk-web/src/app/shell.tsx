/**
 * The Desk frame: session guard, chrome (rail, top bar, mobile drawer and
 * bottom bar), notifications and the global dialogs.
 *
 * The route table lives in `App.tsx`; this component decides what surrounds a
 * matched route, exactly like `ferris-web/src/app/mod.rs`:
 *
 *   - `/login` renders the page alone (no chrome, no guard);
 *   - `/desk` is the desk grid: no rail, but the same top bar (search,
 *     notifications, user menu), which is what the Leptos `DeskTopBar` adds;
 *   - every other page gets the rail, the top bar, the overlays and the mobile
 *     bar.
 *
 * Data is client-loaded once the probe says there is a session. With no backend
 * the probe reports `offline`: the shell still renders, with an explicit
 * "server unavailable" banner, rather than bouncing the user through `/login`
 * forever or showing invented data.
 */

import { on } from "@/lib/solid-compat";

import {
  createEffect,
  createTrackedEffect,
  createMemo,
  createSignal,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";
import type { JSX } from "@solidjs/web";
import { useLocation } from "@solidjs/router";
import { Portal } from "@solidjs/web";

import {
  installViewTransitionLinks,
  useViewTransitionNavigate,
  viewTransitionActive,
} from "./view-transition";

import { ActionDialog } from "@/components/actions/ActionDialog";
import { refreshView } from "./reload";
import { FormBarProvider, useFormBar } from "@/components/form/form-bar";
import { SidebarInset, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { ActionRunnerProvider, useActionRunner } from "@/lib/action-runner";
import { pushToast } from "@/lib/effects";
import {
  activeWorkspaceIndex,
  fetchNavigation,
  navLabels,
  safeHref,
  isDocumentViewPath,
  workspaceMatches,
  type Workspace,
} from "@/lib/modules";
import {
  applyNotification,
  connectNotificationStream,
  dismissFromFeed,
  dismissNotification,
  fetchNotificationSettings,
  fetchNotifications,
  markAllRead,
  markAllReadLocally,
  markOneRead,
  markReadLocally,
  saveNotificationSettings,
} from "@/lib/notifications";
import { declaredBarePath } from "@/lib/plugin-routes";
import { useUiFeed } from "@/lib/ui-feed";
import ReloginDialog from "@/pages/ReloginDialog";

import { pickedWorkspace, pinWorkspace } from "./workspace-selection";

import { trail } from "./crumbs";
import { BootSplash } from "./boot-splash";
import { MobileProfile } from "./mobile-profile";
import { MobileNav } from "./mobile-shell";
import type { MobilePrefs } from "./mobile";
import type { NotificationsPanelMode } from "./notifications-panel";
import { GlobalOverlays } from "./overlays";
import { usePreferences } from "./preferences";
import {
  currentTarget,
  isBareChrome,
  isPublicAuthPath,
  loginRedirect,
} from "./routing";
import { useSession } from "./session";
import { Sidebar, workspaceTarget } from "./sidebar";
import { st, tOr } from "./text";
import { TopBar } from "./top-bar";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  EMPTY_FEED,
  type DeskIcon,
  type Notification,
  type NotificationFeed,
  type NotificationSettings,
} from "./types";

/**
 * Declarative redirect for router v2, which has no `<Navigate>`.
 *
 * The navigation runs after render (never during it) and replaces the history
 * entry, exactly like the 1.x component did.
 */
function Redirect(props: { href: string }): JSX.Element {
  const navigate = useViewTransitionNavigate();
  onSettled(() => navigate(props.href, { replace: true }));
  return (
    <div class="flex min-h-dvh items-center justify-center bg-muted" role="status">
      <p class="text-sm text-muted-foreground">{tOr("common.loading", "Loading…")}</p>
    </div>
  );
}

export function AppFrame(props: { children?: JSX.Element }): JSX.Element {
  // The provider wraps the whole shell, not only the bar: a route in
  // full-screen mode must be able to hide the rail and the bottom bar, and
  // those live outside `<main>`. Every route shares one action runner and one
  // dialog; a page never mounts its own.
  return (
    <ActionRunnerProvider>
      <FormBarProvider>
        <SidebarProvider
          class="ferris-app-shell min-h-0"
          style={{ "--sidebar-width": "16rem", "--sidebar-width-icon": "3.75rem" }}
        >
          <AppFrameBody>{props.children}</AppFrameBody>
        </SidebarProvider>
      </FormBarProvider>
    </ActionRunnerProvider>
  );
}

function AppFrameBody(props: { children?: JSX.Element }): JSX.Element {
  const session = useSession();
  const location = useLocation();
  const navigate = useViewTransitionNavigate();
  const bar = useFormBar();
  const runner = useActionRunner();
  const uiFeed = useUiFeed();
  // Dashboard full screen: the board owns the viewport, so the shell removes
  // the navigation and the bar keeps only the exit action (`app/mod.rs:438`).
  const fullscreen = () => bar?.state()?.chrome?.fullscreen === true;
  // Declared before the effect below: its source runs during setup, so the
  // memo must already exist (a later `const` would be a TDZ reference).
  const documentFull = createMemo(() => isDocumentViewPath(location.pathname));

  // Full screen owns the viewport, but the phone's tab bar slides away instead
  // of disappearing between frames. The bar stays mounted behind the closing
  // class, so the exit and the next entry are real CSS transitions.
  const [navClosing, setNavClosing] = createSignal(false);
  createEffect(
    () => [fullscreen(), documentFull()] as const,
    ([full, document]) => {
      setNavClosing(full || document);
    },
  );

  const sidebar = useSidebar();
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [notificationsOpen, setNotificationsOpen] = createSignal(false);
  // The trigger decides the presentation: the Desk top bar opens the right
  // sheet, the rail and the mobile bar reopen the anchored panel they always
  // had. One panel, two ways in.
  const [notificationsMode, setNotificationsMode] =
    createSignal<NotificationsPanelMode>("panel");
  const [themeOpen, setThemeOpen] = createSignal(false);
  const [profileOpen, setProfileOpen] = createSignal(false);
  // The page history inside the current workspace. In-content links push;
  // workspace navigation (sidebar, bottom tabs, breadcrumbs) starts a new
  // root instead. The stack resets when the workspace changes, so a back/sweep
  // never crosses into another workspace.
  const [pageStack, setPageStack] = createSignal<string[]>([]);
  const [pageForward, setPageForward] = createSignal<string[]>([]);
  let lastPageWorkspace: string | null | undefined;
  let pageReplay = false;
  let navIntent = false;
  // Safari's edge-back gesture cannot be cancelled reliably from CSS. A guard
  // entry with the current URL absorbs that native back: it pops to the same
  // URL, and the popstate handler turns it into the workspace-level back.
  let guardArmed = false;
  let guardHref = "";

  const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
  const [icons, setIcons] = createSignal<DeskIcon[]>([]);
  const [modulesLoading, setModulesLoading] = createSignal(true);
  const [modulesError, setModulesError] = createSignal<string | null>(null);

  const [feed, setFeed] = createSignal<NotificationFeed>(EMPTY_FEED);
  const [notificationSettings, setNotificationSettings] = createSignal<NotificationSettings>(
    DEFAULT_NOTIFICATION_SETTINGS,
  );
  const [notificationsLoading, setNotificationsLoading] = createSignal(false);
  const [notificationsError, setNotificationsError] = createSignal<string | null>(null);

  // The provider owns the account's mobile layout: it paints from the local
  // cache first, then adopts `mobile_preferences` from the server.
  const preferences = usePreferences();
  const prefs = (): MobilePrefs => preferences.preferences().mobile_preferences;

  // The splash owns the first paint: the session probe, the workspace
  // catalogue and the account preferences all resolve behind it, so the rail
  // never shows its loading skeleton first. It fades once they are ready.
  const [bootMounted, setBootMounted] = createSignal(true);
  const [bootClosing, setBootClosing] = createSignal(false);
  // A fast local boot must not read as a flash: keep the splash at full
  // opacity for at least one second, then play the fade.
  const BOOT_MIN_VISIBLE_MS = 1000;
  let bootShownAt = Date.now();
  let bootWasActive = false;
  const booting = createMemo((): boolean => {
    const status = session.status();
    if (status === "loading") {
      return true;
    }
    if (status === "authenticated") {
      return (
        modulesLoading() ||
        preferences.status() === "idle" ||
        preferences.status() === "loading"
      );
    }
    if (status === "offline") {
      return modulesLoading();
    }
    return false;
  });

  createEffect(
    () => booting(),
    (active) => {
      if (active) {
        if (!bootWasActive) {
          bootShownAt = Date.now();
        }
        bootWasActive = true;
        delete document.documentElement.dataset.appReady;
        setBootMounted(true);
        setBootClosing(false);
        return;
      }
      bootWasActive = false;
      if (!bootMounted()) {
        return;
      }
      const wait = Math.max(0, BOOT_MIN_VISIBLE_MS - (Date.now() - bootShownAt));
      let closeTimer: number | undefined;
      const showTimer = window.setTimeout(() => {
        setBootClosing(true);
        closeTimer = window.setTimeout(() => {
          setBootMounted(false);
          setBootClosing(false);
          // The first real screen is settled: entrance animations now belong
          // to user navigation, not to the load.
          document.documentElement.dataset.appReady = "true";
        }, 280);
      }, wait);
      // The apply callback owns this cleanup: `onCleanup` is forbidden inside
      // an effect body and halts the reactive system in development.
      return () => {
        window.clearTimeout(showTimer);
        if (closeTimer !== undefined) {
          window.clearTimeout(closeTimer);
        }
      };
    },
  );

  const publicRoute = (): boolean => isPublicAuthPath(location.pathname);
  // `declaredBarePath` is the feed-driven half: a `type: "bare"` website route
  // owns the whole viewport, exactly like `/login` (page_wants_bare_chrome).
  const bare = (): boolean =>
    isBareChrome(location.pathname) || declaredBarePath(uiFeed.apps(), location.pathname);

  const activeIndex = createMemo(() =>
    activeWorkspaceIndex(workspaces(), location.pathname, pickedWorkspace()),
  );
  // The workspace the URL actually belongs to. The index above falls back to
  // the first workspace (or the user's pin); the phone's context must not, so
  // the desk grid and Settings stay global.
  const activeWorkspace = createMemo<Workspace | null>(() => {
    const workspace = workspaces()[activeIndex()];
    return workspace !== undefined && workspaceMatches(workspace, location.pathname)
      ? workspace
      : null;
  });
  const labels = createMemo(() => navLabels(workspaces()));
  const crumbs = createMemo(() =>
    trail(location.pathname, labels(), workspaces()[activeIndex()] ?? null),
  );

  // Per-workspace link history. A route change starts a new root when the
  // workspace changes or the click came from the navigation chrome (sidebar,
  // bottom tabs, breadcrumbs). A click inside the page content pushes. The
  // back/forward helpers set `pageReplay` so their own navigation does not
  // push a second copy.
  const pagePath = (): string => `${location.pathname}${location.search}`;
  createTrackedEffect(
    on(
      () => [pagePath(), activeWorkspace()?.name ?? null] as const,
      ([path, workspace]) => {
        if (lastPageWorkspace === undefined || workspace !== lastPageWorkspace) {
          lastPageWorkspace = workspace;
          setPageStack([path]);
          setPageForward([]);
          pageReplay = false;
          navIntent = false;
          return;
        }
        lastPageWorkspace = workspace;
        if (pageReplay) {
          pageReplay = false;
          return;
        }
        if (navIntent) {
          navIntent = false;
          setPageStack([path]);
          setPageForward([]);
          return;
        }
        setPageStack((stack) =>
          stack[stack.length - 1] === path ? stack : [...stack, path],
        );
        setPageForward([]);
      },
    ),
  );

  // A click on the navigation chrome marks the next route change as a root.
  // The listener runs in the capture phase, before the router's anchor click.
  onSettled(() => {
    const navSelector =
      "[data-nav-root], [data-slot='sidebar'], .ferris-mobile-nav, .ferris-topbar a, .ferris-workspace-switcher";
    const onClick = (event: MouseEvent): void => {
      navIntent =
        event.target instanceof Element &&
        event.target.closest(navSelector) !== null;
    };
    document.addEventListener("click", onClick, true);
    const uninstallLinks = installViewTransitionLinks((to) => navigate(to));
    return () => {
      document.removeEventListener("click", onClick, true);
      uninstallLinks();
    };
  });

  // Keep one guard entry above the current route while inside a workspace.
  // It is a duplicate URL: the native back pops it without changing the page,
  // and the popstate listener below runs the internal page back instead.
  createTrackedEffect(
    on(
      () => [pagePath(), activeWorkspace()?.name ?? null] as const,
      ([, workspace]) => {
        if (typeof window === "undefined" || typeof history === "undefined") {
          return;
        }
        if (workspace === null) {
          guardArmed = false;
          guardHref = "";
          return;
        }
        // The router writes its own history entry around this update; push the
        // guard on the next microtask so it lands on top of that entry.
        queueMicrotask(() => {
          if ((activeWorkspace()?.name ?? null) !== workspace) {
            return;
          }
          const href = window.location.href;
          if (history.state?.ferrisGuard === true && guardHref === href) {
            guardArmed = true;
            return;
          }
          const base =
            typeof history.state === "object" && history.state !== null
              ? history.state
              : {};
          try {
            history.pushState({ ...base, ferrisGuard: true }, "", href);
            guardArmed = true;
            guardHref = href;
          } catch {
            guardArmed = false;
            guardHref = "";
          }
        });
      },
    ),
  );

  // Returning to the grid is not a workspace selection. A pin left over from
  // the previous page would otherwise keep Build highlighted and could make the
  // next navigation start from it.
  createTrackedEffect(
    on(
      () => location.pathname,
      (pathname) => {
        if (pathname.replace(/\/+$/, "") === "/desk") {
          pinWorkspace(null);
        }
      },
    ),
  );
  const unread = createMemo(() => (notificationSettings().desktop ? feed().unread : 0));

  const loadNavigation = async (): Promise<void> => {
    setModulesLoading(true);
    setModulesError(null);
    const navigation = await fetchNavigation();
    setModulesLoading(false);
    if (navigation === null) {
      setModulesError(st("components.form.field.server_unavailable"));
      return;
    }
    setWorkspaces(navigation.workspaces);
    setIcons(navigation.icons);
  };

  const refreshNotifications = async (): Promise<void> => {
    setNotificationsLoading(true);
    setNotificationsError(null);
    const [nextFeed, nextSettings] = await Promise.all([
      fetchNotifications(),
      fetchNotificationSettings(),
    ]);
    if (nextSettings !== null) {
      setNotificationSettings(nextSettings);
    }
    if (nextFeed !== null) {
      setFeed(nextFeed);
    } else {
      setNotificationsError(st("components.form.field.server_unavailable"));
    }
    setNotificationsLoading(false);
  };

  /**
   * Persist the notification preferences.
   *
   * The panel owns the draft while its settings dialog is open; the shell owns
   * the committed value because the desktop flag paints the badge in three
   * places (rail, top bar, tab title). A failure returns the server's message
   * and keeps the dialog open with the user's toggles.
   */
  const saveNotifications = async (next: NotificationSettings): Promise<string | null> => {
    const message = await saveNotificationSettings(next);
    if (message !== null) {
      return message;
    }
    setNotificationSettings(next);
    return null;
  };

  // Boot the desk feeds once the probe knows there is a session. An offline
  // probe still asks for the navigation so the rail can show the real error
  // with a retry instead of an endless "loading".
  createTrackedEffect(
    on(
      () => session.status(),
      (status) => {
        if (status === "authenticated") {
          void loadNavigation();
          void refreshNotifications();
        } else if (status === "offline") {
          void loadNavigation();
        }
      },
      { defer: true },
    ),
  );

  // One SSE stream per signed-in user. The stream only prepends (deduped by
  // id); the unread badge and the panel read the same feed.
  createEffect(
    () => session.user(),
    (user) => {
      if (user === null) {
        return;
      }
      const stream = connectNotificationStream({
        onNotification: (item: Notification) => {
          let fresh = false;
          setFeed((current) => {
            const result = applyNotification(current, item);
            fresh = result.fresh;
            return result.feed;
          });
          if (fresh && !notificationsOpen()) {
            pushToast("info", item.title);
          }
        },
        onStatus: (status) => {
          if (status === "error") {
            setNotificationsError(st("components.form.field.server_unavailable"));
          } else {
            setNotificationsError(null);
          }
        },
      });
      return () => stream.close();
    },
  );

  // Tab title: the unread count, the current route and the site name. The
  // form/dashboard registry already publishes the human label, so a tab is not
  // called "Ferris Desk" on every page.
  createTrackedEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const prefix = session.site().title_prefix.trim();
    const name = prefix === "" ? "Ferris Desk" : prefix;
    const published = bar?.state()?.title?.trim() ?? "";
    const current = [...crumbs()].reverse().find((crumb) => crumb.current)?.label ?? "";
    const page = published !== "" ? published : current;
    const label = page === "" || page === name ? name : `${page} · ${name}`;
    document.title = unread() > 0 ? `(${unread()}) ${label}` : label;
  });

  // Turning the drawer preference off while it is open must close it now, not
  // leave a hidden flag that reappears the next time the bar is pressed.
  createTrackedEffect(() => {
    if (!prefs().sidebar_drawer) {
      sidebar.setOpenMobile(false);
    }
  });

  onSettled(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (publicRoute()) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen((open) => !open);
        return;
      }
      if (event.key === "Escape") {
        sidebar.setOpenMobile(false);
      }
    };
    window.addEventListener("keydown", onKey);


    return () => window.removeEventListener("keydown", onKey);
  });

  // A route change closes the drawer; the panel belongs to the page and stays.
  createTrackedEffect(
    on(fullscreen, (active) => {
      if (active) {
        sidebar.setOpenMobile(false);
        setNotificationsOpen(false);
        setProfileOpen(false);
      }
    }),
  );

  createTrackedEffect(
    on(
      () => location.pathname,
      () => {
        sidebar.setOpenMobile(false);
        setProfileOpen(false);
      },
      { defer: true },
    ),
  );

  const selectWorkspace = (name: string): void => {
    pinWorkspace(name);
    sidebar.setOpenMobile(false);
    const target = workspaceTarget(workspaces(), name);
    if (target !== null) {
      navigate(target);
    }
  };

  // The phone's back walks the page history of the current workspace: document
  // -> list, link -> where the link was clicked. At the workspace root it falls
  // back to the desk grid; it never jumps to another workspace.
  const goBack = (): void => {
    const stack = pageStack();
    if (stack.length < 2) {
      setPageForward([]);
      pageReplay = true;
      navigate("/desk");
      return;
    }
    const current = stack[stack.length - 1] ?? "";
    const previous = stack[stack.length - 2] ?? "";
    setPageForward((forward) => (current === "" ? forward : [current, ...forward]));
    setPageStack(stack.slice(0, -1));
    pageReplay = true;
    navigate(previous);
  };

  // The left swipe replays the page the user left with the internal stack, not
  // the browser's link history. An empty forward stack is a no-op.
  const goForward = (): void => {
    const forward = pageForward();
    if (forward.length === 0) {
      return;
    }
    const next = forward[0] ?? "";
    if (next === "") {
      return;
    }
    setPageForward(forward.slice(1));
    setPageStack((stack) => [...stack, next]);
    pageReplay = true;
    navigate(next);
  };

  // Pull down to reload (phones): at the top of the scroll a downward drag
  // moves the whole app down and the logo appears above it. At the critical
  // point the app locks there, the logo pulses, and the current view reloads
  // in place (caches dropped, app remounted, no browser navigation); once the
  // fresh boot (>= 1s) is ready the app rises while the logo fades.
  const PULL_LIMIT = 96;
  const [pull, setPull] = createSignal(0);
  const [reloading, setReloading] = createSignal(false);
  let pullStart: { x: number; y: number } | null = null;
  let pullTriggered = false;
  const rootEl = document.documentElement;
  const setRefreshShift = (px: number): void => {
    rootEl.style.setProperty("--app-refresh-shift", `${px}px`);
  };
  const releaseShift = (): void => {
    delete rootEl.dataset.pulling;
    setRefreshShift(0);
  };
  const atScrollStart = (el: Element): boolean =>
    el.scrollHeight <= el.clientHeight + 2 || el.scrollTop <= 2;
  const canPullFrom = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) {
      return false;
    }
    if (
      target.closest(
        "input, textarea, select, [contenteditable='true'], [data-swipe-ignore], [role='slider']",
      ) !== null
    ) {
      return false;
    }
    let node: Element | null = target;
    while (node !== null) {
      const style = window.getComputedStyle(node);
      if (style.overflowY === "auto" || style.overflowY === "scroll") {
        if (!atScrollStart(node)) {
          return false;
        }
      }
      if (node === scrollBox) {
        break;
      }
      node = node.parentElement;
    }
    return scrollBox !== undefined && atScrollStart(scrollBox);
  };
  // The view is ready once its route content has painted and no first-load
  // skeleton or busy region is left. Pulling while a page is still loading
  // would just restart it over and over.
  const pageReady = (): boolean => {
    const page = scrollBox?.querySelector(".ferris-route-page");
    if (page === null || page === undefined) {
      return false;
    }
    return page.querySelector("[data-slot='skeleton'], [aria-busy='true']") === null;
  };
  // Pull-to-reload belongs to the scrolling page only: full-screen views
  // (profile, document forms, dashboards, chrome-less pages) and any open
  // sheet/dialog/menu own the viewport and must swallow the gesture.
  const pullBlocked = (): boolean => {
    if (fullscreen() || documentFull() || bare() || !pageReady()) {
      return true;
    }
    if (profileOpen() || searchOpen() || notificationsOpen() || themeOpen()) {
      return true;
    }
    if (typeof document === "undefined") {
      return false;
    }
    if (
      document.querySelector(
        "dialog[open], .ferris-app-sheet, .ferris-mobile-screen, [role='dialog'], [aria-modal='true'], [data-slot='notifications-panel']",
      ) !== null
    ) {
      return true;
    }
    for (const popover of document.querySelectorAll("[popover]")) {
      // The toast region is a persistent popover, not an open menu.
      if (popover.matches("[data-slot='toast-region']")) {
        continue;
      }
      try {
        if (popover.matches(":popover-open")) {
          return true;
        }
      } catch {
        // Older engines lack :popover-open; the other checks still apply.
      }
    }
    return false;
  };
  createEffect(
    () => pullBlocked(),
    (blocked) => {
      if (!blocked) {
        return;
      }
      pullStart = null;
      if (!pullTriggered) {
        setPull(0);
        releaseShift();
      }
    },
  );
  const onPullStart = (event: TouchEvent): void => {
    pullStart = null;
    pullTriggered = false;
    if (
      reloading() ||
      pullBlocked() ||
      event.touches.length !== 1 ||
      typeof window === "undefined" ||
      !window.matchMedia("(width < 48rem)").matches
    ) {
      return;
    }
    const touch = event.touches[0];
    if (touch === undefined || !canPullFrom(event.target)) {
      return;
    }
    pullStart = { x: touch.clientX, y: touch.clientY };
    rootEl.dataset.pulling = "true";
  };
  const onPullMove = (event: TouchEvent): void => {
    const start = pullStart;
    if (start === null || event.touches.length !== 1 || pullTriggered) {
      return;
    }
    if (pullBlocked()) {
      pullStart = null;
      setPull(0);
      releaseShift();
      return;
    }
    const touch = event.touches[0];
    if (touch === undefined) {
      return;
    }
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (dy <= 0) {
      if (dy < -12 && Math.abs(dy) > Math.abs(dx)) {
        pullStart = null;
        setPull(0);
        releaseShift();
      }
      return;
    }
    if (dy < 10 || Math.abs(dx) > Math.abs(dy) * 1.2) {
      return;
    }
    event.preventDefault();
    const progress = Math.min(1, dy / PULL_LIMIT);
    setPull(progress);
    setRefreshShift(progress * PULL_LIMIT);
    if (progress >= 1) {
      pullTriggered = true;
      setReloading(true);
      // Keep the stack fixed at the limit while the logo pulses; only the
      // current route view reloads, the shell and navigation stay mounted.
      delete rootEl.dataset.pulling;
      const startedAt = Date.now();
      window.setTimeout(() => {
        refreshView();
        // Never pop: the pulse stays at least one second before the rise.
        const wait = Math.max(0, BOOT_MIN_VISIBLE_MS - (Date.now() - startedAt));
        window.setTimeout(() => {
          setPull(0);
          setRefreshShift(0);
          window.setTimeout(() => {
            rootEl.style.removeProperty("--app-refresh-shift");
            setReloading(false);
          }, 640);
        }, wait);
      }, 160);
    }
  };
  const onPullEnd = (): void => {
    pullStart = null;
    if (!pullTriggered) {
      setPull(0);
      releaseShift();
    }
  };

  // Horizontal swipe on the phone content: right is the page back, left is its
  // forward. The gesture is ignored on horizontal scrollers
  // (kanban, wide tables, the list's own pan) and on form controls, so it
  // never steals a drag the page owns.
  let swipeStart: { x: number; y: number; at: number; path: string } | null = null;
  let lastSwipeNavAt = 0;

  const onSwipeStart = (event: TouchEvent): void => {
    swipeStart = null;
    if (
      typeof window === "undefined" ||
      !window.matchMedia("(width < 48rem)").matches ||
      event.touches.length !== 1
    ) {
      return;
    }
    const touch = event.touches[0];
    if (touch === undefined) {
      return;
    }
    // Safari's edge-back gesture is decided from the first touch at the screen
    // edge, not from `overscroll-behavior`. Claim that touch explicitly so the
    // page never navigates first and the app handles the workspace back.
    const edge = 24;
    const atEdge =
      touch.clientX <= edge || touch.clientX >= window.innerWidth - edge;
    if (atEdge) {
      event.preventDefault();
    }
    if (!atEdge && startsOnHorizontalScroller(event.target)) {
      return;
    }
    swipeStart = {
      x: touch.clientX,
      y: touch.clientY,
      at: Date.now(),
      path: location.pathname,
    };
  };

  // Once the gesture is clearly horizontal, claim it: the browser's own
  // overscroll/history swipe must not navigate first and leave our handler to
  // navigate again. The listener is attached to the element (non-passive), so
  // this also covers the platforms that ignore `overscroll-behavior-x`.
  const onSwipeMove = (event: TouchEvent): void => {
    const start = swipeStart;
    if (start === null || event.touches.length !== 1) {
      return;
    }
    const touch = event.touches[0];
    if (touch === undefined) {
      return;
    }
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      event.preventDefault();
    }
  };

  const onSwipeEnd = (event: TouchEvent): void => {
    const start = swipeStart;
    swipeStart = null;
    if (start === null) {
      return;
    }
    // If the browser already moved (a native back that could not be
    // prevented), do not navigate a second time: that double transition is
    // what made the tab bar skip its animation and jump widths.
    if (location.pathname !== start.path) {
      return;
    }
    const touch = event.changedTouches[0];
    if (touch === undefined) {
      return;
    }
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const elapsed = Date.now() - start.at;
    if (elapsed > 700 || Math.abs(dx) < 72 || Math.abs(dx) < Math.abs(dy) * 1.4) {
      return;
    }
    lastSwipeNavAt = Date.now();
    if (dx > 0) {
      if (activeWorkspace() !== null) {
        goBack();
      }
      return;
    }
    goForward();
  };

  const startsOnHorizontalScroller = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element) || scrollBox === undefined) {
      return false;
    }
    if (
      target.closest(
        "input, textarea, select, [contenteditable='true'], [data-swipe-ignore], [role='slider']",
      ) !== null
    ) {
      return true;
    }
    let node: Element | null = target;
    while (node !== null) {
      // Read the cheap overflow sizes first: most ancestors are not scrollers,
      // so the gesture never forces a computed-style pass on them.
      if (node.scrollWidth > node.clientWidth + 4) {
        const style = window.getComputedStyle(node);
        if (style.overflowX === "auto" || style.overflowX === "scroll") {
          return true;
        }
      }
      if (node === scrollBox) {
        break;
      }
      node = node.parentElement;
    }
    return false;
  };

  const toggleNotifications = (mode: NotificationsPanelMode = "panel"): void => {
    const reopen = !notificationsOpen() || notificationsMode() !== mode;
    setNotificationsMode(mode);
    setNotificationsOpen(reopen);
    if (reopen) {
      void refreshNotifications();
    }
  };

  const markAll = (): void => {
    setFeed((current) => markAllReadLocally(current));
    void (async () => {
      if (!(await markAllRead())) {
        void refreshNotifications();
      }
    })();
  };

  /**
   * Mark one notification read without opening it. The panel calls this for
   * the rows that are actually on screen when it opens (and as they scroll in);
   * a row below the fold stays unread until the user reaches it.
   */
  const markRead = (item: Notification): void => {
    if (item.read) {
      return;
    }
    setFeed((current) => markReadLocally(current, item.id));
    void (async () => {
      if (!(await markOneRead(item.id))) {
        void refreshNotifications();
      }
    })();
  };

  const dismiss = (item: Notification): void => {
    setFeed((current) => dismissFromFeed(current, item.id));
    void (async () => {
      if (!(await dismissNotification(item.id))) {
        void refreshNotifications();
      }
    })();
  };

  const openNotification = (item: Notification): void => {
    setNotificationsOpen(false);
    setFeed((current) => markReadLocally(current, item.id));
    void (async () => {
      if (!(await markOneRead(item.id))) {
        void refreshNotifications();
      }
    })();
    if (item.route.trim() !== "") {
      navigate(item.route);
    }
  };

  // Dismissing the relogin dialog does not leave a dead session on screen:
  // the page goes to `/login?next=<here>`, which is the other half of the 401
  // contract (the dialog is the first half).
  const leaveToLogin = (): void => {
    session.clearExpired();
    session.goToLogin();
  };

  const helpLink = (): string | null => safeHref(session.site().help_link);

  // A route change starts at the top of the page, not at the previous page's
  // scroll offset. The keyed route wrapper already remounts the content; this
  // keeps the shared scroll box in sync without a smooth scroll (reduced
  // motion users get the same destination exactly).
  let scrollBox: HTMLDivElement | undefined;
  const [scrollReady, setScrollReady] = createSignal<HTMLDivElement | undefined>();

  createTrackedEffect(
    on(
      () => location.pathname,
      () => {
        if (scrollBox !== undefined) {
          scrollBox.scrollTop = 0;
        }
      },
      { defer: true },
    ),
  );

  // Attach the gesture natively with `passive: false`: Safari ignores
  // `preventDefault` on a passive listener, and the edge-back cancellation
  // depends on claiming the touch before the browser commits the gesture.
  // The effect waits for the shell to mount (the boot splash renders first).
  createEffect(
    () => scrollReady(),
    (el) => {
      if (el === undefined) {
        return;
      }
      const onPopState = (event: PopStateEvent): void => {
        if (!guardArmed) {
          return;
        }
        const state = event.state as Record<string, unknown> | null;
        if (state?.ferrisGuard === true) {
          // Forward navigation landed on a guard entry; keep it armed.
          guardHref = window.location.href;
          return;
        }
        if (window.location.href !== guardHref) {
          // A real browser back/forward to another route: let the router own it.
          guardArmed = false;
          return;
        }
        // A native edge-back popped our same-URL guard. If the touch handler
        // already navigated this gesture, do not navigate twice.
        guardArmed = false;
        if (Date.now() - lastSwipeNavAt < 600) {
          return;
        }
        swipeStart = null;
        goBack();
      };

      el.addEventListener("touchstart", onSwipeStart, { passive: false });
      el.addEventListener("touchmove", onSwipeMove, { passive: false });
      el.addEventListener("touchend", onSwipeEnd, { passive: false });
      el.addEventListener("touchstart", onPullStart, { passive: false });
      el.addEventListener("touchmove", onPullMove, { passive: false });
      el.addEventListener("touchend", onPullEnd, { passive: false });
      el.addEventListener("touchcancel", onPullEnd, { passive: false });
      window.addEventListener("popstate", onPopState);
      return () => {
        el.removeEventListener("touchstart", onSwipeStart);
        el.removeEventListener("touchmove", onSwipeMove);
        el.removeEventListener("touchend", onSwipeEnd);
        el.removeEventListener("touchstart", onPullStart);
        el.removeEventListener("touchmove", onPullMove);
        el.removeEventListener("touchend", onPullEnd);
        el.removeEventListener("touchcancel", onPullEnd);
        window.removeEventListener("popstate", onPopState);
      };
    },
  );

  const shell = () => (
    <>
      <a
        class="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground"
        href="#desk-main"
      >
        {st("common.skip_to_content")}
      </a>

      <div class="ferris-app-stack flex h-full min-h-0 flex-1 overflow-hidden bg-muted">
          <Show when={!bare() && !fullscreen()}>
            <Sidebar
              workspaces={workspaces()}
              site={session.site()}
              activeIndex={activeIndex()}
              pathname={location.pathname}
              onSelectWorkspace={selectWorkspace}
              onPinWorkspace={(name) => pinWorkspace(name)}
              onOpenSearch={() => setSearchOpen(true)}
              onOpenNotifications={() => toggleNotifications("panel")}
              onOpenTheme={() => setThemeOpen(true)}
              unread={unread()}
              loading={modulesLoading()}
              error={modulesError()}
              onRetry={() => void loadNavigation()}
              user={session.user()}
            />
          </Show>

          <SidebarInset
            id="desk-main"
            tabindex="-1"
            class="ferris-app-surface min-h-0 overflow-hidden bg-transparent"
          >
            {/* The route content publishes the form's status/actions and the
                bar above reads them: both must live under one provider. */}
            <TopBar
              user={session.user()}
              workspaces={workspaces()}
              activeWorkspace={activeWorkspace()}
              site={session.site()}
              crumbs={crumbs()}
              unread={unread()}
              onOpenNotifications={() => toggleNotifications("sheet")}
              onOpenTheme={() => setThemeOpen(true)}
              onOpenSearch={() => setSearchOpen(true)}
              onOpenProfile={() => setProfileOpen((open) => !open)}
              onBack={goBack}
              onToggleSidebar={() => sidebar.toggleSidebar()}
              notificationsOpen={notificationsOpen()}
              profileOpen={profileOpen()}
            />

            <Show when={session.status() === "offline"}>
              <div
                class="mx-3 mt-3 flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"
                role="status"
              >
                <span class="font-medium">{st("components.form.field.server_unavailable")}</span>
                <Show when={session.error() !== null}>
                  <span class="min-w-0 break-words">{session.error()}</span>
                </Show>
                <button
                  type="button"
                  class="ml-auto inline-flex h-8 items-center rounded-md border border-input px-2.5 text-xs font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  onClick={() => session.retry()}
                >
                  {st("views.common.reload")}
                </button>
              </div>
            </Show>

            <Show when={!fullscreen() && session.site().announcement.trim() !== ""}>
              <div class="flex items-center gap-3 border-b bg-muted px-4 py-2 text-sm" role="note">
                <span class="min-w-0 flex-1 truncate">{session.site().announcement}</span>
                <Show when={helpLink() !== null}>
                  <a
                    class="shrink-0 underline"
                    href={helpLink() ?? "#"}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {st("desk.header.help")}
                  </a>
                </Show>
              </div>
            </Show>

            {/* Keyed on the pathname so a route change inserts a fresh page
                wrapper and `@starting-style` replays the entry fade/rise. The
                key deliberately ignores `search`, so a query-string change
                keeps the mounted page (form state, scroll and overlays) and
                does not animate. The wrapper is full-height so a page's own
                `h-full`/`lg:h-full` still resolves against the scroll box. */}
            <div
              ref={(node) => {
                scrollBox = node;
                setScrollReady(node);
              }}
              class="ferris-app-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
            >
              <Show when={location.pathname} keyed>
                {(pathname) => {
                  // The first screen is already on display when the splash
                  // leaves: animating it would pop. Only a route created after
                  // the app settled earns the entrance.
                  const enters =
                    typeof document !== "undefined" &&
                    document.documentElement.dataset.appReady === "true" &&
                    !viewTransitionActive();
                  return (
                  <div
                    class={[
                      "ferris-route-page ferris-page h-full min-h-0",
                      { "ferris-route-enter": enters },
                    ]}
                    data-route={pathname}
                    data-bottom-nav={
                      prefs().bottom_nav && !fullscreen() && !documentFull()
                        ? "true"
                        : undefined
                    }
                  >
                    {props.children}
                  </div>
                  );
                }}
              </Show>
            </div>
          </SidebarInset>

        <MobileNav
          pathname={location.pathname}
          workspaces={workspaces()}
          activeWorkspace={activeWorkspace()}
          prefs={prefs()}
          closing={navClosing()}
          onNavigate={(href) => navigate(href)}
        />

        <Show when={!fullscreen()}>
          <MobileProfile
            open={profileOpen()}
            onClose={() => setProfileOpen(false)}
            workspaces={workspaces()}
            onOpenTheme={() => setThemeOpen(true)}
          />
        </Show>

        <Show when={!fullscreen()}>
          <GlobalOverlays
            searchOpen={searchOpen()}
            onCloseSearch={() => setSearchOpen(false)}
            workspaces={workspaces()}
            notificationsOpen={notificationsOpen()}
            notificationsMode={notificationsMode()}
            onCloseNotifications={() => setNotificationsOpen(false)}
            feed={feed()}
            settings={notificationSettings()}
            loading={notificationsLoading()}
            error={notificationsError()}
            onRefresh={() => void refreshNotifications()}
            onMarkAllRead={markAll}
            onMarkRead={markRead}
            onDismiss={dismiss}
            onOpenNotification={openNotification}
            onSaveSettings={saveNotifications}
            rail={!bare()}
            sidebarExpanded={sidebar.state() === "expanded"}
            themeOpen={themeOpen()}
            onCloseTheme={() => setThemeOpen(false)}
          />
        </Show>

        {/* A 401 can happen while a full-screen route owns the viewport (a
            dashboard saving in the background), so the re-login prompt stays
            mounted outside that gate: it is the only way back to a session. */}
        <ReloginDialog open={session.expired()} onClose={leaveToLogin} />

        {/* The one action dialog for the whole shell: every surface paints the
            same phases here; it renders nothing while closed. */}
        <ActionDialog runner={runner} />

        <Portal>
          <div
            class="ferris-refresh-logo"
            data-armed={reloading() ? "true" : undefined}
            style={{ "--pull": String(pull()) }}
            aria-hidden="true"
          >
            <img src="/icons/icon-192.png" alt="" decoding="async" />
          </div>
        </Portal>

        <Show when={bootMounted()}>
          <BootSplash closing={bootClosing()} />
        </Show>
      </div>
    </>
  );

  return (
    <Switch>
      {/* Boot owns the first paint: the catalogue is part of the session probe,
          so neither the shell nor `/login` can paint raw keys. */}
      <Match when={session.status() === "loading"}>
        <BootSplash closing={false} />
      </Match>
      <Match when={publicRoute()}>{props.children}</Match>
      <Match when={session.status() === "anonymous"}>
        <Redirect href={loginRedirect(currentTarget(location.pathname, location.search))} />
      </Match>
      <Match when={true}>{shell()}</Match>
    </Switch>
  );
}
