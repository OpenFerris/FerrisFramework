
/**
 * The shell's top bar: breadcrumbs, global search, notifications and the user
 * menu.
 *
 * The pieces are the Desk's own: the same `h-12` bar, the same search button
 * that opens the palette, the same bell with the unread count (honouring the
 * `desktop` notification preference) and the same user menu with profile,
 * settings, theme, language and sign-out. The sidebar offers the search and
 * bell again as quick actions, exactly like the rail does.
 *
 * A route can replace the middle and the right of the bar through the registry
 * in `components/form/form-bar.tsx`. It paints the Desk's own order —
 * breadcrumbs → status → secondary icons → view switcher → primary action →
 * "⋯" menu — so the list and the form share one bar and no page grows a second
 * toolbar.
 */

import { For, Show } from "solid-js";
import { useLocation, useNavigate } from "@solidjs/router";

import {
  useFormBar,
  type FormBarMenuItem,
  type FormBarSwitcher,
} from "@/components/form/form-bar";
import { ListIcon } from "@/components/list/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

import type { Crumb } from "./crumbs";
import { Icon } from "./icons";
import { st } from "./text";
import type { SiteSettings, WebUser } from "./types";
import { UserMenu } from "./user-menu";
import { safeHref, type Workspace } from "@/lib/modules";

// The account menu and its language picker live beside the shell chrome; the
// sidebar imports them from this module.
export { LanguagePicker, UserMenu } from "./user-menu";
export type { UserMenuProps } from "./user-menu";

export interface TopBarProps {
  user: WebUser | null;
  workspaces: Workspace[];
  site: SiteSettings;
  crumbs: Crumb[];
  unread: number;
  onOpenNotifications: () => void;
  onOpenTheme: () => void;
  notificationsOpen: boolean;
}

export function TopBar(props: TopBarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const formBar = useFormBar();
  // `null` everywhere except while a document form is mounted. The form route
  // has one bar: the form's breadcrumbs/status/actions replace the global
  // search and the personal shortcuts, exactly as the Leptos shared top bar
  // does (the search palette and the user menu stay in the rail).
  const form = () => formBar?.state() ?? null;
  /** The dashboard-style full-screen mode (`TopBarChromeSpec`). */
  const fullscreen = () => form()?.chrome?.fullscreen === true;
  // The account menu and the bell are Desk chrome: they belong to `/desk` and
  // its workspaces, never to the website or the sibling client routes.
  const onDesk = (): boolean => {
    const path = location.pathname.replace(/\/+$/, "");
    return path === "/desk" || path.startsWith("/desk/");
  };
  /** Actions the route keeps on screen while full-screen is active. */
  const visibleActions = () =>
    fullscreen()
      ? (form()?.actions ?? []).filter((action) => action.keepInFullscreen === true)
      : (form()?.actions ?? []);
  const visibleButtons = () =>
    fullscreen()
      ? (form()?.buttons ?? []).filter((button) => button.keepInFullscreen === true)
      : (form()?.buttons ?? []);
  const isDeskHome = () => location.pathname.replace(/\/+$/, "") === "/desk";
  const notificationLabel = () =>
    props.unread > 0
      ? st("desk.notifications.label_unread", [["count", String(props.unread)]])
      : st("desk.notifications.title");
  const helpLink = () => safeHref(props.site.help_link);
  const siteLogo = () => safeHref(props.site.logo);
  const currentCrumb = (): string => {
    const crumbs = props.crumbs;
    for (let index = crumbs.length - 1; index >= 0; index -= 1) {
      const crumb = crumbs[index];
      if (crumb !== undefined && crumb.current) {
        return form()?.title ?? crumb.label;
      }
    }
    return form()?.title ?? crumbs[crumbs.length - 1]?.label ?? "";
  };
  const currentIndex = (): number => {
    for (let index = props.crumbs.length - 1; index >= 0; index -= 1) {
      if (props.crumbs[index]?.current === true) {
        return index;
      }
    }
    return props.crumbs.length - 1;
  };
  // The phone trail: the nearest ancestor with a real page is the way back, and
  // the immediate parent (the DocType list of a form) names the document's
  // home above its own id — `desk/top_bar` in the Leptos `TopBar`.
  const backCrumb = (): Crumb | null => {
    for (let index = currentIndex() - 1; index >= 0; index -= 1) {
      const crumb = props.crumbs[index];
      if (crumb?.href !== undefined) {
        return crumb;
      }
    }
    return null;
  };
  const parentCrumb = (): Crumb | null => {
    const index = currentIndex();
    if (index < 2) {
      return null;
    }
    const previous = props.crumbs[index - 1];
    return previous?.href !== undefined ? previous : null;
  };

  return (
    <header class="ferris-topbar sticky top-0 z-30 border-b text-foreground">
      <div class="grid h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-3">
        <div class="flex min-w-0 max-w-[45vw] items-center gap-1 md:max-w-none">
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
          <Show when={form() === null || isDeskHome()}>
            <a
              href="/desk"
              class="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary text-sm font-bold text-primary-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:size-10"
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
          <Show when={!isDeskHome() && props.crumbs.length > 0}>
            <div class="flex min-w-0 flex-1 items-center gap-1.5 md:hidden">
              <Show when={backCrumb()}>
                {(crumb) => (
                  <a
                    href={crumb().href ?? "/"}
                    class="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-10"
                    aria-label={st("common.back")}
                  >
                    <Icon name="chevron-left" class="size-4" />
                  </a>
                )}
              </Show>
              <span class="flex min-w-0 flex-1 flex-col justify-center leading-tight">
                <Show when={form() === null && parentCrumb()}>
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
          <Show when={!isDeskHome() && props.crumbs.length > 0}>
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
                          class="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:size-10"
                          aria-label={st("desk.topbar.home")}
                          title={st("desk.topbar.home")}
                        >
                          <Icon name="home" class="size-4" />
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

        <Show
          when={form()}
          fallback={
            <div class="flex items-center gap-1">
              <Show when={!fullscreen()}>
              <Show when={helpLink() !== null}>
                <Button
                  as="a"
                  variant="ghost"
                  size="icon-sm"
                  href={helpLink() ?? "#"}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={st("desk.header.help")}
                  aria-label={st("desk.header.help")}
                >
                  <Icon name="book" class="size-4" />
                </Button>
              </Show>

              <Show when={onDesk() && !fullscreen()}>
                <Show when={props.user !== null}>
                  <span class="max-md:hidden">
                    <UserMenu
                      user={props.user as WebUser}
                      workspaces={props.workspaces}
                      onOpenTheme={props.onOpenTheme}
                    />
                  </span>
                </Show>
              </Show>
              <Show when={onDesk()}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="relative max-md:hidden"
                  title={notificationLabel()}
                  aria-label={notificationLabel()}
                  aria-expanded={props.notificationsOpen ? "true" : "false"}
                  onClick={props.onOpenNotifications}
                >
                  <Icon name="bell" class="size-4" />
                  <Show when={props.unread > 0}>
                    <span
                      class="absolute right-1.5 top-1.5 size-2 rounded-full bg-primary"
                      aria-hidden="true"
                    />
                  </Show>
                </Button>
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
              <For each={visibleActions()}>
                {(action) => (
                  <Show
                    when={action.menu}
                    fallback={
                      <Button
                        variant="outline"
                        size="icon-sm"
                        class="max-md:size-10"
                        aria-label={action.label}
                        title={action.label}
                        onClick={() => action.run?.()}
                      >
                        <ListIcon name={action.icon} class="size-4" />
                      </Button>
                    }
                  >
                    {(menu) => (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          class="size-8 shrink-0 px-0 max-md:h-10 max-md:w-10"
                          aria-label={action.label}
                          title={action.label}
                        >
                          <ListIcon name={action.icon} class="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <For each={menu()}>
                            {(item) => (
                              <DropdownMenuItem
                                disabled={item.disabled}
                                class={item.destructive ? "text-destructive" : undefined}
                                onSelect={() => item.run?.()}
                              >
                                {item.label}
                              </DropdownMenuItem>
                            )}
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
              <For each={visibleButtons()}>
                {(button) => (
                  <Button
                    variant={button.variant ?? "outline"}
                    size={button.iconOnly === true ? "icon-sm" : "sm"}
                    class={button.iconOnly === true ? "max-md:size-10" : "max-md:h-10"}
                    disabled={button.disabled}
                    title={button.title ?? button.label}
                    aria-label={button.iconOnly === true ? button.label : undefined}
                    onClick={() => button.run()}
                  >
                    <Show when={button.icon}>
                      {(icon) => <ListIcon name={icon()} class="size-4" />}
                    </Show>
                    <Show when={button.iconOnly !== true}>{button.label}</Show>
                  </Button>
                )}
              </For>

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

              <Show when={state().primary}>
                {(primary) => (
                  <Show
                    when={primary().menu}
                    fallback={
                      <Button
                        variant="default"
                        size="sm"
                        class="max-md:h-10"
                        disabled={primary().disabled}
                        onClick={() => primary().run?.()}
                      >
                        <Show when={primary().icon}>
                          {(icon) => <ListIcon name={icon()} class="size-4" />}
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
                          class="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-10"
                        >
                          <span class={primary().icon === undefined ? undefined : "max-md:sr-only"}>
                            {primary().label}
                          </span>
                          <Icon name="chevron-down" class="size-3.5" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <For each={menu()}>
                            {(item: FormBarMenuItem) => (
                              <DropdownMenuItem
                                disabled={item.disabled}
                                class={item.destructive ? "text-destructive" : undefined}
                                onSelect={() => item.run?.()}
                              >
                                {item.label}
                              </DropdownMenuItem>
                            )}
                          </For>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </Show>
                )}
              </Show>

              <Show when={state().groups.length > 0}>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    class="h-8 w-8 shrink-0 px-0 max-md:h-10 max-md:w-10"
                    aria-label={st("desk.topbar.more_actions")}
                    title={st("desk.topbar.more_actions")}
                  >
                    <ListIcon name="more" class="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <For each={state().groups}>
                      {(group, groupIndex) => (
                        <>
                          <Show when={groupIndex() > 0}>
                            <DropdownMenuSeparator />
                          </Show>
                          <For each={group.items}>
                            {(item) => (
                              <Show
                                when={item.href}
                                fallback={
                                  <DropdownMenuItem
                                    disabled={item.disabled}
                                    class={item.destructive ? "text-destructive" : undefined}
                                    onSelect={() => item.run?.()}
                                  >
                                    {item.label}
                                  </DropdownMenuItem>
                                }
                              >
                                {(href) => (
                                  <DropdownMenuItem
                                    disabled={item.disabled}
                                    class={item.destructive ? "text-destructive" : undefined}
                                    render={(partProps) => (
                                      <a
                                        {...partProps}
                                        href={href()}
                                        target={item.newTab === false ? undefined : "_blank"}
                                        rel={item.newTab === false ? undefined : "noopener noreferrer"}
                                      >
                                        {item.label}
                                      </a>
                                    )}
                                  />
                                )}
                              </Show>
                            )}
                          </For>
                        </>
                      )}
                    </For>
                  </DropdownMenuContent>
                </DropdownMenu>
              </Show>

              <Show when={onDesk() && !fullscreen()}>
                <Show when={props.user !== null}>
                  <span class="max-md:hidden">
                    <UserMenu
                      user={props.user as WebUser}
                      workspaces={props.workspaces}
                      onOpenTheme={props.onOpenTheme}
                    />
                  </span>
                </Show>
              </Show>
              <Show when={onDesk()}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="relative max-md:hidden"
                  title={notificationLabel()}
                  aria-label={notificationLabel()}
                  aria-expanded={props.notificationsOpen ? "true" : "false"}
                  onClick={props.onOpenNotifications}
                >
                  <Icon name="bell" class="size-4" />
                  <Show when={props.unread > 0}>
                    <span
                      class="absolute right-1.5 top-1.5 size-2 rounded-full bg-primary"
                      aria-hidden="true"
                    />
                  </Show>
                </Button>
              </Show>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </header>
  );
}

/**
 * The switcher as a dropdown.
 *
 * The current mode is the trigger (not a menu item): `view_switcher` filters
 * it out of the items, so choosing the mode already on screen is not offered.
 */
function SwitcherMenu(props: {
  switcher: FormBarSwitcher;
  onNavigate: (href: string) => void;
}) {
  const others = () =>
    props.switcher.options.filter((option) => option.href !== props.switcher.current.href);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        class="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-10"
        aria-label={props.switcher.label}
        title={props.switcher.label}
      >
        <Show when={props.switcher.current.icon}>
          {(icon) => <Icon name={icon()} class="size-4 shrink-0" />}
        </Show>
        <span class="max-md:sr-only">{props.switcher.current.label}</span>
        <Icon name="chevron-down" class="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <For each={others()}>
          {(option) => (
            <DropdownMenuItem onSelect={() => props.onNavigate(option.href)}>
              <Show when={option.icon}>
                {(icon) => (
                  <Icon name={icon()} class="size-4 shrink-0 text-muted-foreground" />
                )}
              </Show>
              {option.label}
            </DropdownMenuItem>
          )}
        </For>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
