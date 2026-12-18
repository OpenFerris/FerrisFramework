
/**
 * The shell's top bar: breadcrumbs, global search, notifications and the user
 * menu.
 *
 * The pieces are the Desk's own: the same `h-12` bar, the same search button
 * that opens the palette, the same bell with the unread count (honouring the
 * `desktop` notification preference) and the same user menu with profile,
 * settings, theme and sign-out. The sidebar offers the search and bell again as
 * quick actions, exactly like the rail does.
 *
 * A route can replace the middle and the right of the bar through the registry
 * in `components/form/form-bar.tsx`. It paints the Desk's own order —
 * breadcrumbs → status → secondary icons → view switcher → "⋯" menu → primary
 * action — so the list and the form share one bar, the primary sits at the far
 * right, and no page grows a second toolbar.
 */

import { For, Show } from "solid-js";
import { useLocation } from "@solidjs/router";

import { useViewTransitionNavigate } from "./view-transition";

import { useFormBar, type FormBarMenuItem } from "@/components/form/form-bar";
import { ListIcon } from "@/components/list/icons";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { Spinner } from "@/components/ui/spinner";
import { ariaBool } from "@/lib/aria";
import { isDocumentViewPath, safeHref, type Workspace } from "@/lib/modules";

import type { Crumb } from "./crumbs";
import { BarActionButton, BarMenuRowView, useGlobalActionBar } from "./global-actions";
import { Icon } from "./icons";
import { isDeskHome } from "./routing";
import { SwitcherMenu } from "./switcher-menu";
import { st } from "./text";
import {
  backCrumb,
  currentCrumbLabel,
  isFullscreen,
  parentCrumb,
  visibleActions,
  visibleButtons,
} from "./top-bar-nav";
import type { SiteSettings, WebUser } from "./types";
import { UserMenu } from "./user-menu";

// The account menu lives beside the shell chrome; the sidebar imports it from
// this module.
export { UserMenu } from "./user-menu";
export type { UserMenuProps } from "./user-menu";

export interface TopBarProps {
  user: WebUser | null;
  workspaces: Workspace[];
  /** The workspace the route belongs to; `null` on the grid and Settings. */
  activeWorkspace: Workspace | null;
  site: SiteSettings;
  crumbs: Crumb[];
  unread: number;
  onOpenNotifications: () => void;
  onOpenTheme: () => void;
  onOpenSearch: () => void;
  onOpenProfile: () => void;
  /** Go back in the current workspace's page history. */
  onBack: () => void;
  onToggleSidebar: () => void;
  notificationsOpen: boolean;
  profileOpen: boolean;
}

export function TopBar(props: TopBarProps) {
  const location = useLocation();
  const navigate = useViewTransitionNavigate();
  const formBar = useFormBar();
  // `null` everywhere except while a document form is mounted. The form route
  // has one bar: the form's breadcrumbs/status/actions replace the global
  // search and the personal shortcuts, exactly as the Leptos shared top bar
  // does (the search palette and the user menu stay in the rail).
  const form = () => formBar?.state() ?? null;
  const fullscreen = () => isFullscreen(form());
  // A document bar (form or collection) names its DocType; a dashboard and the
  // desk grid do not. The latter keep the site mark on desktop and no route
  // title on the phone; a document keeps its back + title row.
  const dashboardBar = (): boolean => form()?.doctype === undefined;
  const helpLink = () => safeHref(props.site.help_link);
  const siteLogo = () => safeHref(props.site.logo);
  const currentCrumb = () => currentCrumbLabel(props.crumbs, form()?.title ?? null);
  // The workspace whose links the route is inside. The phone's navigation row
  // shows the back button only there; every other route keeps the site mark
  // that opens the drawer.
  const barWorkspace = (): Workspace | null => props.activeWorkspace;
  const documentFull = (): boolean => isDocumentViewPath(location.pathname);
  const siteName = (): string => {
    const prefix = props.site.title_prefix.trim();
    return prefix === "" ? "Ferris Desk" : prefix;
  };

  // The shell's global rows: the runner decides what is available, the hook
  // paints the three slots. A route's own primary wins the slot (see below).
  const globalBar = useGlobalActionBar(() => (form()?.primary ?? null) !== null);
  // The phone's second row belongs to the view. It is painted only when at
  // least one real element survives on a phone: a route crumb/back row, an
  // action/button/primary, a switcher or the more menu. A read-only dashboard
  // with no expand button (or Settings/plugin page with no shell action) has
  // nothing there, so the row is dropped instead of painting an empty band;
  // the navigation row above stays.
  const mobileViewBar = (): boolean => {
    const state = form();
    const isFullscreen = fullscreen();
    const hasMobileCrumbs =
      !isFullscreen &&
      (documentFull() || !dashboardBar()) &&
      !isDeskHome(location.pathname) &&
      props.crumbs.length > 0;
    if (state !== null) {
      const hasRouteActions =
        visibleActions(state).length > 0 || visibleButtons(state).length > 0;
      // Full screen drops the crumbs, the switcher, the primary action, the
      // menus and the shell's global rows: only the chrome title and the
      // `keepInFullscreen` actions survive there.
      if (isFullscreen) {
        const hasFullscreenTitle = (state.chrome?.title ?? "") !== "";
        return hasRouteActions || hasFullscreenTitle;
      }
      const hasRoutePrimary = state.primary !== undefined && state.primary !== null;
      const hasSwitcher = state.switcher !== undefined && state.switcher !== null;
      const hasMore = state.groups.length > 0 || globalBar.menu().length > 0;
      const hasGlobal =
        globalBar.toolbar().length > 0 ||
        globalBar.menu().length > 0 ||
        globalBar.primary() !== null;
      return (
        hasMobileCrumbs ||
        hasRouteActions ||
        hasRoutePrimary ||
        hasSwitcher ||
        hasMore ||
        hasGlobal
      );
    }
    const hasFallbackActions =
      !isFullscreen &&
      (helpLink() !== null ||
        globalBar.toolbar().length > 0 ||
        globalBar.menu().length > 0 ||
        globalBar.primary() !== null);
    return hasMobileCrumbs || hasFallbackActions;
  };

  return (
    <div class="ferris-topbar-shell sticky top-0 z-30 flex flex-col">
      {/* The phone's navigation bar: back (inside a workspace) or the site
          mark, then search, notifications and the account. It is its own row
          above the route's bar, never merged with the view's breadcrumbs and
          actions. */}
      <div
        class="ferris-mobile-topbar-slot md:hidden"
        data-hidden={fullscreen() || documentFull() ? "true" : undefined}
      >
        <header
          class="ferris-topbar ferris-mobile-topbar text-foreground md:hidden"
          aria-hidden={fullscreen() || documentFull() ? "true" : undefined}
          inert={fullscreen() || documentFull() ? "" : undefined}
        >
          <div class="flex h-14 items-center gap-1 px-3">
            <div class="flex min-w-0 flex-1 items-center">
              <Show
                when={barWorkspace() !== null}
                fallback={
                  <button
                    type="button"
                    class="flex min-w-0 items-center gap-2 rounded-lg py-1 pl-1 pr-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    aria-label={st("desk.nav.menu")}
                    onClick={props.onToggleSidebar}
                  >
                    <span class="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary text-xs font-bold text-primary-foreground">
                      <Show when={siteLogo()} fallback={<span aria-hidden="true">F</span>}>
                        {(logo) => (
                          <img
                            src={logo()}
                            alt=""
                            class="size-full object-cover"
                            decoding="async"
                          />
                        )}
                      </Show>
                    </span>
                    <span class="min-w-0 flex-1 truncate text-sm font-semibold">
                      {siteName()}
                    </span>
                  </button>
                }
              >
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="size-11 shrink-0"
                  aria-label={st("common.back")}
                  title={st("common.back")}
                  onClick={props.onBack}
                >
                  <Icon name="chevron-left" class="size-4" />
                </Button>
              </Show>
            </div>
            <MobileAccountActions
              user={props.user}
              unread={props.unread}
              notificationsOpen={props.notificationsOpen}
              profileOpen={props.profileOpen}
              onOpenSearch={props.onOpenSearch}
              onOpenNotifications={props.onOpenNotifications}
              onOpenProfile={props.onOpenProfile}
            />
          </div>
        </header>
      </div>

      <header
        class={["ferris-topbar border-b text-foreground", { "max-md:hidden": !mobileViewBar() }]}
        data-safe={fullscreen() || documentFull() ? "true" : undefined}
      >
      <div class="grid h-12 grid-cols-[minmax(0,1fr)_minmax(0,auto)] items-center gap-3 px-3 max-md:h-14 max-md:gap-1 max-md:px-3">
        <div class="flex min-w-0 max-w-[45vw] items-center gap-1 md:max-w-none max-md:max-w-none">
          <Show
            when={!fullscreen()}
            fallback={
              <Show when={form()?.chrome?.title ?? null}>
                {(title) => (
                  <span class="min-w-0 truncate text-sm font-semibold">{title()}</span>
                )}
              </Show>
            }
          >
          <Show when={form() === null || isDeskHome(location.pathname)}>
            <a
              href="/desk"
              class="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary text-sm font-bold text-primary-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:hidden"
              title="Ferris Desk"
              aria-label={st("desk.topbar.home")}
            >
              <Show when={siteLogo()} fallback={<span aria-hidden="true">F</span>}>
                {(logo) => (
                  <img
                    src={logo()}
                    alt=""
                    class="size-full object-cover"
                    decoding="async"
                  />
                )}
              </Show>
            </a>
          </Show>
          <Show
            when={
              (documentFull() || !dashboardBar()) &&
              !isDeskHome(location.pathname) &&
              props.crumbs.length > 0
            }
          >
            <div class="flex min-w-0 flex-1 items-center gap-1.5 md:hidden">
              <Show when={documentFull()}>
                <button
                  type="button"
                  class="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:size-11"
                  aria-label={st("common.back")}
                  onClick={props.onBack}
                >
                  <Icon name="chevron-left" class="size-4 max-md:size-[1.125rem]" />
                </button>
              </Show>
              <Show
                when={
                  documentFull()
                    ? null
                    : barWorkspace() === null
                      ? backCrumb(props.crumbs)
                      : null
                }
              >
                {(crumb) => (
                  <a
                    href={crumb().href ?? "/"}
                    class="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:size-11"
                    aria-label={st("common.back")}
                  >
                    <Icon name="chevron-left" class="size-4 max-md:size-[1.125rem]" />
                  </a>
                )}
              </Show>
              <span class="flex min-w-0 flex-1 flex-col justify-center leading-tight">
                <Show when={form() === null && parentCrumb(props.crumbs)}>
                  {(parent) => (
                    <span class="truncate text-xs text-muted-foreground">
                      {parent().label}
                    </span>
                  )}
                </Show>
                <span class="truncate text-sm font-medium text-foreground">
                  {currentCrumb()}
                </span>
              </span>
            </div>
          </Show>
          <Show when={!isDeskHome(location.pathname) && props.crumbs.length > 0}>
            <Breadcrumb class="hidden min-w-0 pl-1 md:block" aria-label={st("nav.desk")}>
              <BreadcrumbList>
                <For each={props.crumbs}>
                  {(crumb, index) => (
                    <BreadcrumbItem>
                      <Show when={index() > 0}>
                        <BreadcrumbSeparator />
                      </Show>
                      <Show when={index() === 0 && crumb.href === "/desk"}>
                        <BreadcrumbLink
                          href="/desk"
                          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
                          aria-label={st("desk.topbar.home")}
                          title={st("desk.topbar.home")}
                        >
                          <Icon name="home" class="size-4 max-md:size-[1.125rem]" />
                        </BreadcrumbLink>
                      </Show>
                      <Show when={index() !== 0 || crumb.href !== "/desk"}>
                        <Show
                          when={crumb.href !== undefined && !crumb.current}
                          fallback={
                            <BreadcrumbPage class="max-w-[18rem] truncate">
                              {crumb.current ? (form()?.title ?? crumb.label) : crumb.label}
                            </BreadcrumbPage>
                          }
                        >
                          <BreadcrumbLink
                            href={crumb.href ?? "/"}
                            class="max-w-[14rem] truncate"
                          >
                            {crumb.label}
                          </BreadcrumbLink>
                        </Show>
                      </Show>
                    </BreadcrumbItem>
                  )}
                </For>
              </BreadcrumbList>
            </Breadcrumb>
          </Show>
          <Show when={form()}>
            {(state) => (
              <span
                class="hidden min-w-0 shrink-0 items-center gap-1.5 pl-1 md:flex"
                aria-live="polite"
              >
                <Show when={state().status}>
                  {(status) => (
                    <Badge
                      variant={status().variant}
                      style={
                        status().color !== undefined &&
                        typeof CSS !== "undefined" &&
                        typeof CSS.supports === "function" &&
                        CSS.supports("color", status().color as string)
                          ? { color: status().color }
                          : undefined
                      }
                      class="max-md:h-4 max-md:max-w-[8rem] max-md:px-1.5 max-md:text-[10px]"
                    >
                      <span class="min-w-0 truncate">{status().label}</span>
                    </Badge>
                  )}
                </Show>
                <Show when={state().saving}>
                  <Badge
                    variant="secondary"
                    class="max-md:h-4 max-md:px-1.5 max-md:text-[10px]"
                  >
                    {st("desk.topbar.saving")}
                  </Badge>
                </Show>
              </span>
            )}
          </Show>
          </Show>
        </div>

        <div class="flex min-w-0 items-center justify-end gap-1">
        <Show
          when={form()}
          fallback={
            <div class="flex min-w-0 items-center gap-1">
              <Show when={!fullscreen()}>
              <Show when={helpLink() !== null}>
                <Button
                  as="a"
                  variant="ghost"
                  size="icon-sm"
                  class="max-md:size-11"
                  href={helpLink() ?? "#"}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={st("desk.header.help")}
                  aria-label={st("desk.header.help")}
                >
                  <Icon name="book" class="size-4 max-md:size-[1.125rem]" />
                </Button>
              </Show>

              {/* Global actions belong to the shell, not to a route: a page
                  that publishes no bar still offers them. */}
              <For each={globalBar.toolbar()}>
                {(button) => <BarActionButton button={button} primary={false} />}
              </For>
              <Show when={globalBar.menu().length > 0}>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    class="h-8 w-8 shrink-0 px-0 max-md:h-11 max-md:w-11"
                    aria-label={st("desk.topbar.more_actions")}
                    title={st("desk.topbar.more_actions")}
                  >
                    <ListIcon name="more" class="size-4 max-md:size-[1.125rem]" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <For each={globalBar.menu()}>
                      {(item) => <BarMenuRowView item={item} />}
                    </For>
                  </DropdownMenuContent>
                </DropdownMenu>
              </Show>
              <Show when={globalBar.primary()}>
                {(button) => <BarActionButton button={button()} primary={true} />}
              </Show>

              <Show when={isDeskHome(location.pathname)}>
                <DeskAccountActions
                  user={props.user}
                  workspaces={props.workspaces}
                  unread={props.unread}
                  notificationsOpen={props.notificationsOpen}
                  onOpenNotifications={props.onOpenNotifications}
                  onOpenTheme={props.onOpenTheme}
                  fullscreen={fullscreen()}
                />
              </Show>
              </Show>
            </div>
          }
        >
          {(state) => (
            <div class="flex min-w-0 items-center gap-1.5 max-md:overflow-x-auto max-md:pb-0.5 [scrollbar-width:none]">
              {/* The route's own icon actions (a list's reload), in the place
                  the Desk paints them: between the breadcrumbs and the primary
                  action, never a second toolbar inside the page. An action with
                  a menu (the export) opens a dropdown from the same glyph. */}
              <For each={visibleActions(form())}>
                {(action) => (
                  <Show
                    when={action.menu}
                    fallback={
                      <Button
                        variant="outline"
                        size="icon-sm"
                        class="max-md:size-11"
                        aria-label={action.label}
                        title={action.label}
                        onClick={() => action.run?.()}
                      >
                        <ListIcon name={action.icon} class="size-4 max-md:size-[1.125rem]" />
                      </Button>
                    }
                  >
                    {(menu) => (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          class="size-8 shrink-0 px-0 max-md:h-11 max-md:w-11"
                          aria-label={action.label}
                          title={action.label}
                        >
                          <ListIcon name={action.icon} class="size-4 max-md:size-[1.125rem]" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <For each={menu()}>
                            {(item) => <BarMenuRowView item={item} />}
                          </For>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </Show>
                )}
              </For>

              {/* The dashboard's labelled actions (Save/Cancel/Add/…), in the
                  reference order: buttons first, then the switcher and the
                  primary. In full screen only a button marked for it survives. */}
              <For each={visibleButtons(form())}>
                {(button) => {
                  const iconOnly = button.iconOnly === true;
                  // A button that carries an icon collapses to it on a phone:
                  // the labelled set would otherwise push the primary action
                  // off-screen and force a hidden horizontal swipe to save.
                  const compact = iconOnly || button.icon !== undefined;
                  return (
                    <Button
                      variant={button.variant ?? "outline"}
                      size={iconOnly ? "icon-sm" : "sm"}
                      class={iconOnly ? "max-md:size-11" : compact ? "max-md:h-11 max-md:w-11 max-md:px-0" : "max-md:h-11"}
                      disabled={button.disabled === true || button.busy === true}
                      aria-busy={ariaBool(button.busy)}
                      title={button.title ?? button.label}
                      aria-label={compact ? button.label : undefined}
                      onClick={() => button.run()}
                    >
                      <Show
                        when={button.busy === true}
                        fallback={
                          <Show when={button.icon}>
                            {(icon) => <ListIcon name={icon()} class="size-4 max-md:size-[1.125rem]" />}
                          </Show>
                        }
                      >
                        <Spinner class="size-3.5" aria-hidden="true" />
                      </Show>
                      <Show when={!iconOnly}>
                        <span class={compact ? "max-md:sr-only" : undefined}>{button.label}</span>
                      </Show>
                    </Button>
                  );
                }}
              </For>

              {/* Global actions painted as labelled buttons. They are the
                  shell's, so they survive across routes but not full screen:
                  the board owns the viewport there. */}
              <Show when={!fullscreen()}>
                <For each={globalBar.toolbar()}>
                  {(button) => <BarActionButton button={button} primary={false} />}
                </For>
              </Show>

              {/* Full screen keeps only the toggle (the board owns the
                  screen), so the switcher, the primary action and the menu are
                  not painted while the chrome flag is set. */}
              <Show when={!fullscreen()}>
              {/* The collection-mode switcher (`TopBarAction::view_switcher`):
                  the trigger names the current mode, the menu moves to the
                  others. Only published when the DocType offers a choice. */}
              <Show when={state().switcher}>
                {(switcher) => (
                  <SwitcherMenu switcher={switcher()} onNavigate={navigate} />
                )}
              </Show>

              <Show when={state().groups.length > 0 || globalBar.menu().length > 0}>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    class="h-8 w-8 shrink-0 px-0 max-md:h-11 max-md:w-11"
                    aria-label={st("desk.topbar.more_actions")}
                    title={st("desk.topbar.more_actions")}
                  >
                    <ListIcon name="more" class="size-4 max-md:size-[1.125rem]" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <For each={state().groups}>
                      {(group, groupIndex) => (
                        <>
                          <Show when={groupIndex() > 0}>
                            <DropdownMenuSeparator />
                          </Show>
                          <For each={group.items}>
                            {(item) => <BarMenuRowView item={item} />}
                          </For>
                        </>
                      )}
                    </For>
                    {/* Global actions always come after the route's own
                        groups: the page's actions are the more specific ones. */}
                    <Show when={globalBar.menu().length > 0}>
                      <Show when={state().groups.length > 0}>
                        <DropdownMenuSeparator />
                      </Show>
                      <For each={globalBar.menu()}>
                        {(item) => <BarMenuRowView item={item} />}
                      </For>
                    </Show>
                  </DropdownMenuContent>
                </DropdownMenu>
              </Show>

              <Show when={state().primary}>
                {(primary) => (
                  <Show
                    when={primary().menu}
                    fallback={
                      <Button
                        variant="default"
                        size="sm"
                        class="max-md:h-11"
                        disabled={primary().disabled}
                        onClick={() => primary().run?.()}
                      >
                        <Show when={primary().icon}>
                          {(icon) => <ListIcon name={icon()} class="size-4 max-md:size-[1.125rem]" />}
                        </Show>
                        <span class={primary().icon === undefined ? undefined : "max-md:sr-only"}>
                          {primary().label}
                        </span>
                      </Button>
                    }
                  >
                    {(menu) => (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          disabled={primary().disabled}
                          class="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-11"
                        >
                          <span class={primary().icon === undefined ? undefined : "max-md:sr-only"}>
                            {primary().label}
                          </span>
                          <Icon name="chevron-down" class="size-3.5" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <For each={menu()}>
                            {(item: FormBarMenuItem) => <BarMenuRowView item={item} />}
                          </For>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </Show>
                )}
              </Show>

              {/* A global `primary` takes the slot only while the route
                  published none; otherwise `paintGlobalActions` moved it into
                  the menu, so this never competes with the page's own action. */}
              <Show when={globalBar.primary()}>
                {(button) => <BarActionButton button={button()} primary={true} />}
              </Show>

              <Show when={isDeskHome(location.pathname)}>
                <DeskAccountActions
                  user={props.user}
                  workspaces={props.workspaces}
                  unread={props.unread}
                  notificationsOpen={props.notificationsOpen}
                  onOpenNotifications={props.onOpenNotifications}
                  onOpenTheme={props.onOpenTheme}
                  fullscreen={fullscreen()}
                />
              </Show>
              </Show>
            </div>
          )}
        </Show>
        </div>
      </div>
      </header>
    </div>
  );
}

/**
 * The phone's persistent account cluster: search, the bell and the avatar.
 *
 * It belongs to the top bar on every route (forms included) because the rail
 * is a drawer there; the search icon replaces the old dock's primary action.
 */
function MobileAccountActions(props: {
  user: WebUser | null;
  unread: number;
  notificationsOpen: boolean;
  profileOpen: boolean;
  onOpenSearch: () => void;
  onOpenNotifications: () => void;
  onOpenProfile: () => void;
}) {
  const notificationLabel = () =>
    props.unread > 0
      ? st("desk.notifications.label_unread", [["count", String(props.unread)]])
      : st("desk.notifications.title");

  const initial = (): string => {
    const current = props.user;
    if (current === null) {
      return "U";
    }
    const name =
      current.full_name.trim() !== "" ? current.full_name : current.email.trim();
    return name.slice(0, 1).toUpperCase() || "U";
  };

  return (
    <div class="flex shrink-0 items-center gap-1 md:hidden">
      <Button
        variant="ghost"
        size="icon-sm"
        class="size-11"
        aria-label={st("desk.nav.search")}
        title={st("desk.nav.search")}
        onClick={props.onOpenSearch}
      >
        <Icon name="search" class="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        class="relative size-11"
        title={notificationLabel()}
        aria-label={notificationLabel()}
        aria-expanded={props.notificationsOpen ? "true" : "false"}
        onClick={props.onOpenNotifications}
      >
        <Icon name="bell" class="size-4" />
        <Show when={props.unread > 0}>
          <span
            class="absolute right-1 top-1 size-2 rounded-full bg-primary"
            aria-hidden="true"
          />
        </Show>
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        class="size-11"
        aria-label={st("desk.topbar.user_menu")}
        aria-expanded={props.profileOpen ? "true" : "false"}
        title={props.user?.full_name ?? st("desk.topbar.user_menu")}
        onClick={props.onOpenProfile}
      >
        <span
          class="flex size-8 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
          aria-hidden="true"
        >
          {initial()}
        </span>
      </Button>
    </div>
  );
}

/**
 * The personal actions shared by the default and the route-owned bar: the
 * account menu and the bell. They belong to the desk grid only (the caller
 * scopes them with `isDeskHome`); every other route keeps them in the rail, and
 * only the avatar leaves when a dashboard owns the viewport.
 */
function DeskAccountActions(props: {
  user: WebUser | null;
  workspaces: Workspace[];
  unread: number;
  notificationsOpen: boolean;
  onOpenNotifications: () => void;
  onOpenTheme: () => void;
  fullscreen: boolean;
}) {
  const label = () =>
    props.unread > 0
      ? st("desk.notifications.label_unread", [["count", String(props.unread)]])
      : st("desk.notifications.title");

  return (
    <>
      <Show when={!props.fullscreen && props.user !== null}>
        <span class="max-md:hidden">
          <UserMenu
            user={props.user as WebUser}
            workspaces={props.workspaces}
            onOpenTheme={props.onOpenTheme}
          />
        </span>
      </Show>
      <Button
        variant="ghost"
        size="icon-sm"
        class="relative max-md:hidden"
        title={label()}
        aria-label={label()}
        aria-expanded={props.notificationsOpen ? "true" : "false"}
        onClick={props.onOpenNotifications}
      >
        <Icon name="bell" class="size-4 max-md:size-[1.125rem]" />
        <Show when={props.unread > 0}>
          <span
            class="absolute right-1.5 top-1.5 size-2 rounded-full bg-primary"
            aria-hidden="true"
          />
        </Show>
      </Button>
    </>
  );
}
