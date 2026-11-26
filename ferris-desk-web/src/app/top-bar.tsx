/**
 * The shell's top bar: breadcrumbs, global search, notifications and the user
 * menu.
 *
 * The pieces are the Desk's own: the same `h-12` bar, the same search button
 * that opens the palette, the same bell with the unread count (honouring the
 * `desktop` notification preference) and the same user menu with profile,
 * settings, theme, language and sign-out. The sidebar offers the search and
 * bell again as quick actions, exactly like the rail does.
 */

import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { A, useLocation } from "@solidjs/router";

import { useFormBar, type FormBarMenuItem } from "@/components/form/form-bar";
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
import { Select } from "@/components/ui/input";

import { useSession } from "./session";
import type { Crumb } from "./crumbs";
import { Icon } from "./icons";
import { st } from "./text";
import type { SiteSettings, WebUser } from "./types";
import { safeHref, userFormRoute, type Workspace } from "@/lib/modules";

export interface TopBarProps {
  user: WebUser | null;
  workspaces: Workspace[];
  site: SiteSettings;
  crumbs: Crumb[];
  unread: number;
  onOpenSearch: () => void;
  onOpenNotifications: () => void;
  onOpenTheme: () => void;
  onOpenDrawer: () => void;
  drawerAvailable: boolean;
  notificationsOpen: boolean;
}

export function TopBar(props: TopBarProps) {
  const location = useLocation();
  const formBar = useFormBar();
  // `null` everywhere except while a document form is mounted. The form route
  // has one bar: the form's breadcrumbs/status/actions replace the global
  // search and the personal shortcuts, exactly as the Leptos shared top bar
  // does (the search palette and the user menu stay in the rail).
  const form = () => formBar?.state() ?? null;
  const isDeskHome = () => location.pathname.replace(/\/+$/, "") === "/desk";
  const notificationLabel = () =>
    props.unread > 0
      ? st("desk.notifications.label_unread", [["count", String(props.unread)]])
      : st("desk.notifications.title");
  const helpLink = () => safeHref(props.site.help_link);
  const currentCrumb = (): string => {
    const crumbs = props.crumbs;
    for (let index = crumbs.length - 1; index >= 0; index -= 1) {
      const crumb = crumbs[index];
      if (crumb !== undefined && crumb.current) {
        return crumb.label;
      }
    }
    return crumbs[crumbs.length - 1]?.label ?? "";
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
    <header class="ferris-topbar sticky top-0 z-30 border-b border-topbar-border bg-topbar text-topbar-foreground">
      <div class="grid h-12 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-3">
        <div class="flex min-w-0 max-w-[45vw] items-center gap-1 md:max-w-none">
          <Show when={props.drawerAvailable}>
            <button
              type="button"
              aria-label={st("desk.topbar.open_menu")}
              class="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:hidden"
              onClick={props.onOpenDrawer}
            >
              <Icon name="menu" class="size-5" />
            </button>
          </Show>
          <Show when={form() === null}>
            <A
              href="/desk"
              class="flex size-9 items-center justify-center rounded-lg bg-primary text-sm font-bold text-primary-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              title="Ferris Desk"
              aria-label={st("desk.topbar.home")}
            >
              F
            </A>
          </Show>
          <Show when={!isDeskHome() && props.crumbs.length > 0}>
            <div class="flex min-w-0 flex-1 items-center gap-1.5 md:hidden">
              <Show when={backCrumb()}>
                {(crumb) => (
                  <A
                    href={crumb().href ?? "/"}
                    class="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={st("common.back")}
                  >
                    <Icon name="chevron-left" class="size-4" />
                  </A>
                )}
              </Show>
              <span class="flex min-w-0 flex-1 flex-col justify-center leading-tight">
                <Show when={parentCrumb()}>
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
            <nav
              aria-label={st("nav.desk")}
              class="hidden min-w-0 items-center gap-1.5 pl-1 text-sm md:flex"
            >
              <For each={props.crumbs}>
                {(crumb, index) => (
                  <>
                    <Show when={index() > 0}>
                      <span class="text-muted-foreground/70" aria-hidden="true">
                        /
                      </span>
                    </Show>
                    <Show
                      when={crumb.href !== undefined}
                      fallback={
                        <span
                          class="min-w-0 truncate"
                          classList={{ "font-medium text-foreground": crumb.current }}
                          aria-current={crumb.current ? "page" : undefined}
                        >
                          {crumb.label}
                        </span>
                      }
                    >
                      <A
                        class="min-w-0 truncate text-muted-foreground transition-colors hover:text-foreground"
                        href={crumb.href ?? "/"}
                      >
                        {crumb.label}
                      </A>
                    </Show>
                  </>
                )}
              </For>
            </nav>
          </Show>
          <Show when={form()}>
            {(state) => (
              <span
                class="hidden shrink-0 items-center gap-2 pl-1 md:flex"
                aria-live="polite"
              >
                <Show when={state().status}>
                  {(status) => (
                    <Badge variant={status().variant}>{status().label}</Badge>
                  )}
                </Show>
                <Show when={state().saving}>
                  <Badge variant="secondary">{st("desk.topbar.saving")}</Badge>
                </Show>
              </span>
            )}
          </Show>
        </div>

        <div class="flex min-w-0 justify-center px-1">
          <Show when={form() === null}>
            <button
              type="button"
              class="flex h-9 w-full max-w-md items-center gap-2 rounded-md border border-input bg-background px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-10"
              aria-label={st("desk.topbar.search")}
              onClick={props.onOpenSearch}
            >
              <Icon name="search" class="size-4 shrink-0" />
              <span class="min-w-0 flex-1 truncate text-left">
                {st("desk.topbar.search_placeholder")}
              </span>
              <kbd class="hidden shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline">
                Ctrl K
              </kbd>
            </button>
          </Show>
        </div>

        <Show
          when={form()}
          fallback={
            <div class="flex items-center gap-1">
              <Show when={helpLink() !== null}>
                <a
                  class="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  href={helpLink() ?? "#"}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={st("desk.header.help")}
                  aria-label={st("desk.header.help")}
                >
                  <Icon name="book" class="size-5" />
                </a>
              </Show>

              <button
                type="button"
                class="relative inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                title={notificationLabel()}
                aria-label={notificationLabel()}
                aria-expanded={props.notificationsOpen ? "true" : "false"}
                onClick={props.onOpenNotifications}
              >
                <Icon name="bell" class="size-5" />
                <Show when={props.unread > 0}>
                  {/* The dot the rail and the bottom bar draw; the count stays in
                      the button's aria-label for anyone who cannot see it. */}
                  <span
                    class="absolute right-2 top-2 size-2 rounded-full bg-primary"
                    aria-hidden="true"
                  />
                </Show>
              </button>

              <Show when={props.user !== null}>
                <UserMenu
                  user={props.user as WebUser}
                  workspaces={props.workspaces}
                  onOpenTheme={props.onOpenTheme}
                />
              </Show>
            </div>
          }
        >
          {(state) => (
            <div class="flex min-w-0 items-center gap-1.5">
              {/* The route's own icon actions (a list's reload/export), in the
                  place the Desk paints them: between the breadcrumbs and the
                  primary action, never a second toolbar inside the page. */}
              <For each={state().actions ?? []}>
                {(action) => (
                  <Button
                    variant="outline"
                    size="icon-sm"
                    aria-label={action.label}
                    title={action.label}
                    onClick={() => action.run()}
                  >
                    <ListIcon name={action.icon} class="size-4" />
                  </Button>
                )}
              </For>

              <Show when={state().primary}>
                {(primary) => (
                  <Show
                    when={primary().menu}
                    fallback={
                      <Button
                        variant="default"
                        size="sm"
                        disabled={primary().disabled}
                        onClick={() => primary().run?.()}
                      >
                        <Show when={primary().icon}>
                          {(icon) => <ListIcon name={icon()} class="size-4" />}
                        </Show>
                        {primary().label}
                      </Button>
                    }
                  >
                    {(menu) => (
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          disabled={primary().disabled}
                          class="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-10"
                        >
                          {primary().label}
                          <Icon name="chevron-down" class="size-3.5" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <For each={menu()}>
                            {(item: FormBarMenuItem) => (
                              <DropdownMenuItem
                                disabled={item.disabled}
                                class={item.destructive ? "text-destructive" : undefined}
                                onSelect={() => item.run()}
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
                    class="h-8 w-8 shrink-0 px-0"
                    aria-label={st("desk.topbar.more_actions")}
                    title={st("desk.topbar.more_actions")}
                  >
                    <span aria-hidden="true">⋯</span>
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
                              <DropdownMenuItem
                                disabled={item.disabled}
                                class={item.destructive ? "text-destructive" : undefined}
                                onSelect={() => item.run()}
                              >
                                {item.label}
                              </DropdownMenuItem>
                            )}
                          </For>
                        </>
                      )}
                    </For>
                  </DropdownMenuContent>
                </DropdownMenu>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </header>
  );
}

export interface UserMenuProps {
  user: WebUser;
  workspaces: Workspace[];
  /** Only the desk-home menu offers the theme dialog; the rail reaches it
   * through the workspace dropdown, like the Leptos `UserMenu`. */
  onOpenTheme?: () => void;
  /** Where the menu opens; the sidebar footer opens upward/rightward. */
  placement?: "down" | "up" | "right";
  /** Draw the name and email beside the avatar (the expanded sidebar card). */
  identity?: boolean;
  /** The collapsed rail's square tile instead of the top bar's round avatar. */
  rail?: boolean;
}

export function UserMenu(props: UserMenuProps) {
  const session = useSession();
  const [open, setOpen] = createSignal(false);
  let wrapper: HTMLDivElement | undefined;

  const close = (): void => {
    setOpen(false);
  };
  const placement = (): "down" | "up" | "right" => props.placement ?? "down";
  const menuClass = (): string => {
    switch (placement()) {
      case "up":
        return "absolute bottom-full left-0 z-50 mb-2 w-64 rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-lg";
      case "right":
        return "absolute left-full top-1/2 z-50 ml-2 w-64 -translate-y-1/2 rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-lg";
      default:
        return "absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-border bg-popover py-1 text-popover-foreground shadow-lg";
    }
  };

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

  const initial = (): string => {
    const name = props.user.full_name.trim() !== "" ? props.user.full_name : props.user.email;
    return name.trim().slice(0, 1).toUpperCase() || "U";
  };

  const profile = (): string => userFormRoute(props.workspaces, props.user);

  return (
    <div class="relative" ref={(element) => (wrapper = element)}>
      <button
        type="button"
        class="flex items-center rounded-lg transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        classList={{
          "size-9 justify-center rounded-full":
            props.identity !== true && props.rail !== true,
          "mx-auto h-10 w-10 justify-center": props.rail === true,
          "w-full gap-3 p-2 text-left": props.identity === true,
        }}
        title={props.user.full_name}
        aria-label={st("desk.topbar.user_menu")}
        aria-haspopup="menu"
        aria-expanded={open() ? "true" : "false"}
        onClick={() => setOpen((value) => !value)}
      >
        <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
          {initial()}
        </span>
        <Show when={props.identity === true}>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">{props.user.full_name}</span>
            <span class="block truncate text-xs text-muted-foreground">{props.user.email}</span>
          </span>
          <span aria-hidden="true" class="text-muted-foreground">
            <Icon name="chevron-down" class="size-3.5" />
          </span>
        </Show>
      </button>

      <Show when={open()}>
        <div role="menu" class={menuClass()}>

          <div class="border-b border-border px-4 py-2">
            <p class="truncate text-sm font-medium">{props.user.full_name}</p>
            <p class="truncate text-xs text-muted-foreground">{props.user.email}</p>
          </div>
          <A
            href={profile()}
            role="menuitem"
            class="block px-4 py-2 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={close}
          >
            {st("desk.user_menu.profile")}
          </A>
          <A
            href="/settings"
            role="menuitem"
            class="block px-4 py-2 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={close}
          >
            {st("nav.settings")}
          </A>
          <Show when={props.onOpenTheme !== undefined}>
            <button
              type="button"
              role="menuitem"
              class="flex w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              onClick={() => {
                close();
                props.onOpenTheme?.();
              }}
            >
              <Icon name="palette" class="size-4" />
              {st("desk.theme.change")}
            </button>
          </Show>
          <LanguagePicker />
          <div class="my-1 border-t border-border" />
          <button
            type="button"
            role="menuitem"
            class="flex w-full items-center gap-2 px-4 py-2 text-left text-sm text-destructive hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={() => {
              close();
              void session.signOut();
            }}
          >
            <Icon name="logout" class="size-4" />
            {st("nav.logout")}
          </button>
        </div>
      </Show>
    </div>
  );
}

/**
 * Per-account language picker.
 *
 * The server stores the choice on the `User` row and applies it on the next
 * render, so the provider reloads the page after a successful `PUT
 * /api/auth/language` — the same behaviour as the Desk picker.
 */
export function LanguagePicker() {
  const session = useSession();
  const [error, setError] = createSignal<string | null>(null);
  const options = (): string[] => {
    const supported = session.locales()?.supported ?? [];
    if (supported.length > 0) {
      return supported;
    }
    const current = session.locale();
    return current === "" ? [] : [current];
  };
  const current = (): string => session.user()?.language ?? session.locale();

  return (
    <div class="px-2 py-1.5">
      <label class="mb-1 block text-xs font-medium text-muted-foreground" for="desk-language">
        {st("desk.language.label")}
      </label>
      <Select
        id="desk-language"
        aria-label={st("desk.language.label")}
        value={current()}
        onChange={(event) => {
          const next = event.currentTarget.value;
          if (next === "" || next === current()) {
            return;
          }
          setError(null);
          void (async () => {
            const message = await session.changeLocale(next);
            if (message !== null) {
              setError(message);
            }
          })();
        }}
      >
        <For each={options()}>
          {(code) => {
            const key = `desk.language.${code}`;
            const label = createMemo(() => {
              const text = st(key);
              return text === key ? code : text;
            });
            return <option value={code}>{label()}</option>;
          }}
        </For>
      </Select>
      <Show when={error() !== null}>
        <p class="mt-1 text-xs text-destructive" role="alert">
          {error()}
        </p>
      </Show>
    </div>
  );
}
