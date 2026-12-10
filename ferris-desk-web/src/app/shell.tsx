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
import { useLocation, useNavigate } from "@solidjs/router";

import { ActionDialog } from "@/components/actions/ActionDialog";
import { FormBarProvider, useFormBar } from "@/components/form/form-bar";
import { SidebarInset, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { ActionRunnerProvider, useActionRunner } from "@/lib/action-runner";
import { pushToast } from "@/lib/effects";
import {
  activeWorkspaceIndex,
  fetchNavigation,
  navLabels,
  safeHref,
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
  const navigate = useNavigate();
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
          class="ferris-app-shell h-dvh min-h-0"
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
  const navigate = useNavigate();
  const bar = useFormBar();
  const runner = useActionRunner();
  const uiFeed = useUiFeed();
  // Dashboard full screen: the board owns the viewport, so the shell removes
  // the navigation and the bar keeps only the exit action (`app/mod.rs:438`).
  const fullscreen = () => bar?.state()?.chrome?.fullscreen === true;

  const sidebar = useSidebar();
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [notificationsOpen, setNotificationsOpen] = createSignal(false);
  // The trigger decides the presentation: the Desk top bar opens the right
  // sheet, the rail and the mobile bar reopen the anchored panel they always
  // had. One panel, two ways in.
  const [notificationsMode, setNotificationsMode] =
    createSignal<NotificationsPanelMode>("panel");
  const [themeOpen, setThemeOpen] = createSignal(false);

  const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
  const [icons, setIcons] = createSignal<DeskIcon[]>([]);
  const [modulesLoading, setModulesLoading] = createSignal(false);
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

  const publicRoute = (): boolean => isPublicAuthPath(location.pathname);
  // `declaredBarePath` is the feed-driven half: a `type: "bare"` website route
  // owns the whole viewport, exactly like `/login` (page_wants_bare_chrome).
  const bare = (): boolean =>
    isBareChrome(location.pathname) || declaredBarePath(uiFeed.apps(), location.pathname);

  const activeIndex = createMemo(() =>
    activeWorkspaceIndex(workspaces(), location.pathname, pickedWorkspace()),
  );
  const labels = createMemo(() => navLabels(workspaces()));
  const crumbs = createMemo(() =>
    trail(location.pathname, labels(), workspaces()[activeIndex()] ?? null),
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
      }
    }),
  );

  createTrackedEffect(
    on(
      () => location.pathname,
      () => sidebar.setOpenMobile(false),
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

  const shell = () => (
    <>
      <a
        class="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground"
        href="#desk-main"
      >
        {st("common.skip_to_content")}
      </a>

      <div class="flex h-dvh min-h-0 flex-1 overflow-hidden bg-muted">
          <Show when={!bare() && !fullscreen()}>
            <Sidebar
              workspaces={workspaces()}
              icons={icons()}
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
            class={["ferris-app-surface min-h-0 overflow-hidden bg-transparent md:pb-0", { "pb-[calc(5rem+env(safe-area-inset-bottom))]": prefs().bottom_nav && !fullscreen() }]}
          >
            {/* The route content publishes the form's status/actions and the
                bar above reads them: both must live under one provider. */}
            <TopBar
              user={session.user()}
              workspaces={workspaces()}
              site={session.site()}
              crumbs={crumbs()}
              unread={unread()}
              onOpenNotifications={() => toggleNotifications("sheet")}
              onOpenTheme={() => setThemeOpen(true)}
              notificationsOpen={notificationsOpen()}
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
              ref={(node) => (scrollBox = node)}
              class="ferris-app-scroll min-h-0 flex-1 overflow-auto"
            >
              <Show when={location.pathname} keyed>
                {(pathname) => (
                  <div class="ferris-route-page ferris-page h-full min-h-0" data-route={pathname}>
                    {props.children}
                  </div>
                )}
              </Show>
            </div>
          </SidebarInset>

        <Show when={!fullscreen()}>
        <MobileNav
          pathname={location.pathname}
          unread={unread()}
          prefs={prefs()}
          onGoDesk={() => navigate("/desk")}
          onGoSettings={() => navigate("/settings")}
          onOpenSearch={() => setSearchOpen(true)}
          onOpenNotifications={() => toggleNotifications("panel")}
          onOpenMenu={() => sidebar.toggleSidebar()}
          notificationsOpen={notificationsOpen()}
          menuOpen={sidebar.openMobile()}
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
      </div>
    </>
  );

  return (
    <Switch>
      {/* Boot owns the first paint: the catalogue is part of the session probe,
          so neither the shell nor `/login` can paint raw keys. */}
      <Match when={session.status() === "loading"}>
        <div class="flex min-h-dvh items-center justify-center bg-muted" role="status">
          <p class="text-sm text-muted-foreground">{tOr("common.loading", "Loading…")}</p>
        </div>
      </Match>
      <Match when={publicRoute()}>{props.children}</Match>
      <Match when={session.status() === "anonymous"}>
        <Redirect href={loginRedirect(currentTarget(location.pathname, location.search))} />
      </Match>
      <Match when={true}>{shell()}</Match>
    </Switch>
  );
}
