/**
 * The workspace rail, rebuilt on Solid UI's Sidebar block.
 *
 * `SidebarProvider` owns expanded/collapsed and the mobile sheet;
 * `SidebarHeader` holds the workspace switcher, `SidebarContent` the quick
 * actions and the active workspace's links, `SidebarFooter` the account card,
 * and `SidebarRail` the collapse handle. The menu labels disappear in icon
 * mode and the tooltips come from `SidebarMenuButton`.
 */

import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import {
  Sidebar as UISidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import type { Workspace } from "@/lib/modules";
import { workspaceOpenRoute } from "@/lib/workspaces";
import { moduleLabel, sharedModuleSection } from "@/lib/sidebar-shared";
import {
  applySidebarPrefs,
  resetSidebarWorkspace,
  sidebarGroupIds,
  withWorkspaceSidebarPrefs,
  workspaceSidebarPrefs,
  writeSidebarPrefs,
  type SidebarPrefs,
  type SidebarWorkspacePrefs,
} from "@/lib/sidebar-prefs";

import { Icon } from "./icons";
import { usePreferences } from "./preferences";
import { st, tOr } from "./text";
import { UserMenu } from "./top-bar";
import { ItemList, SharedWorkspaceList } from "./sidebar-items";
import { SidebarCustomizeDialog } from "./sidebar-customize";
import { WorkspaceSwitcher } from "./workspace-switcher";
import type { DeskIcon, SiteSettings, WebUser } from "./types";

export interface SidebarProps {
  workspaces: Workspace[];
  /** The user's arranged desk; folders group the switcher the same way. */
  icons?: DeskIcon[];
  /** Install-wide links (`Website Settings.home_page`, `help_link`). */
  site?: SiteSettings;
  activeIndex: number;
  pathname: string;
  onSelectWorkspace: (name: string) => void;
  /** Pin a workspace without navigating (the dropdown's own links). */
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

export function Sidebar(props: SidebarProps) {
  const preferences = usePreferences();
  const prefs = (): SidebarPrefs => preferences.preferences().sidebar_preferences;
  const [customizeOpen, setCustomizeOpen] = createSignal(false);
  const sidebar = useSidebar();
  const active = (): Workspace | undefined => props.workspaces[props.activeIndex];
  const activeName = (): string => active()?.name ?? "";
  const expanded = (): boolean => sidebar.isMobile() || sidebar.state() === "expanded";

  /**
   * The open sections for one workspace.
   *
   * No stored overlay means "not customized": sections start collapsed, the
   * behaviour the rail has always had. Once an overlay exists, sections are
   * open unless the user listed them as collapsed, so a stored order is not
   * hidden behind a closed section on the next visit.
   */
  const seedGroups = (name: string): Set<string> => {
    const workspace = props.workspaces.find((candidate) => candidate.name === name);
    if (workspace === undefined) {
      return new Set();
    }
    const entry = prefs().workspaces[name];
    if (entry === undefined) {
      return new Set();
    }
    const prefix = `${name}::`;
    const collapsed = new Set(entry.collapsed);
    return new Set(
      sidebarGroupIds(workspace.items)
        .filter((id) => !collapsed.has(id))
        .map((id) => `${prefix}${id}`),
    );
  };

  const [groups, setGroups] = createSignal<Set<string>>(seedGroups(activeName()));

  // A new workspace has its own overlay; reseed the open sections after the
  // switch instead of carrying the previous workspace's keys. The server
  // envelope landing is the same event: its collapse state replaces the cache.
  createEffect(
    () => ({ name: activeName(), prefs: prefs() }),
    ({ name }) => {
      setGroups(seedGroups(name));
    },
  );

  const activePrefs = createMemo<SidebarWorkspacePrefs>(() =>
    workspaceSidebarPrefs(prefs(), activeName()),
  );
  const view = createMemo(() => applySidebarPrefs(active()?.items ?? [], activePrefs()));
  // The sibling pages of the same module, painted under the active tree. The
  // overlay above is deliberately not applied: it keys the active workspace's
  // own links, and a shared row is navigation, not a customizable entry.
  const shared = createMemo(() => sharedModuleSection(props.workspaces, activeName()));

  const saveEntry = (entry: SidebarWorkspacePrefs): void => {
    const name = activeName();
    if (name === "") {
      return;
    }
    const next = withWorkspaceSidebarPrefs(prefs(), name, entry);
    preferences.setSidebarPrefs(next);
    // Keep the instant-paint cache even if the provider's write is queued.
    writeSidebarPrefs(next);
  };

  const persistCollapsed = (open: Set<string>): void => {
    const name = activeName();
    if (name === "") {
      return;
    }
    const prefix = `${name}::`;
    const collapsed = sidebarGroupIds(active()?.items ?? []).filter(
      (id) => !open.has(`${prefix}${id}`),
    );
    saveEntry({ ...workspaceSidebarPrefs(prefs(), name), collapsed });
  };

  const toggleGroup = (key: string): void => {
    const next = new Set(groups());
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setGroups(next);
    persistCollapsed(next);
  };

  const resetCustomization = (): void => {
    const name = activeName();
    if (name === "") {
      return;
    }
    const next = resetSidebarWorkspace(prefs(), name);
    preferences.setSidebarPrefs(next);
    writeSidebarPrefs(next);
    setGroups(new Set<string>());
  };

  return (
    <>
      <UISidebar collapsible="icon" side="left">
        <SidebarHeader class="flex-row items-center gap-1 p-2">
          <div class="min-w-0 flex-1">
            <WorkspaceSwitcher
              workspaces={props.workspaces}
              icons={props.icons ?? []}
              site={props.site}
              activeIndex={props.activeIndex}
              expanded={expanded()}
              onSelect={props.onSelectWorkspace}
              onPin={(name) => props.onPinWorkspace?.(name)}
              onToggleExpanded={() => sidebar.toggleSidebar()}
              onOpenTheme={props.onOpenTheme}
              onCustomizeSidebar={() => setCustomizeOpen(true)}
            />
          </div>
          <Show when={sidebar.isMobile()}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={st("common.close")}
              title={st("common.close")}
              onClick={() => sidebar.setOpenMobile(false)}
            >
              <Icon name="x" class="size-4" />
            </Button>
          </Show>
        </SidebarHeader>

        <SidebarContent class="overflow-x-hidden">
          <SidebarGroup class="py-0">
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={st("desk.sidebar.search_title")}
                  onClick={props.onOpenSearch}
                >
                  <Icon name="search" class="size-4" />
                  <span>{st("desk.nav.search")}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={st("desk.notifications.title")}
                  onClick={props.onOpenNotifications}
                >
                  <Icon name="bell" class="size-4" />
                  <span>{st("desk.notifications.title")}</span>
                </SidebarMenuButton>
                <Show when={props.unread > 0}>
                  <SidebarMenuBadge>{props.unread}</SidebarMenuBadge>
                </Show>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>

          <SidebarSeparator />

          <SidebarGroup class="min-h-0 min-w-0 flex-1">
            <SidebarGroupLabel>{active()?.label ?? st("nav.workspaces")}</SidebarGroupLabel>
            <SidebarGroupContent class="min-w-0 overflow-x-hidden overflow-y-auto">
              <Show when={props.loading}>
                <div class="flex flex-col gap-1.5 px-1.5 py-1.5" aria-hidden="true">
                  <For each={[0, 1, 2, 3, 4]}>
                    {() => <Skeleton class="h-6 w-full" />}
                  </For>
                </div>
              </Show>
              <Show when={!props.loading && props.error !== null}>
                <div class="px-2 py-2" role="alert">
                  <p class="text-xs text-destructive">
                    {st("components.form.field.server_unavailable")}
                  </p>
                  <Button variant="outline" size="sm" class="mt-2" onClick={props.onRetry}>
                    {st("views.common.reload")}
                  </Button>
                </div>
              </Show>
              <Show when={!props.loading && props.error === null && props.workspaces.length === 0}>
                <p class="px-2 py-2 text-xs text-muted-foreground">{st("desk.desktop.empty")}</p>
              </Show>
              <Show when={!props.loading && props.error === null && active()}>
                {(workspace) => (
                  <ItemList
                    items={view()}
                    pathname={props.pathname}
                    collapsed={!expanded()}
                    groups={groups()}
                    onToggleGroup={toggleGroup}
                    prefix={workspace().name}
                    depth={0}
                  />
                )}
              </Show>
              <Show when={!props.loading && props.error === null && shared()}>
                {(section) => (
                  <div class="mt-3 border-t border-sidebar-border pt-2">
                    <SidebarGroupLabel class="px-2">
                      {tOr("desk.sidebar.more_in_module", "More in {module}", [
                        ["module", moduleLabel(section().module)],
                      ])}
                    </SidebarGroupLabel>
                    <SharedWorkspaceList
                      entries={section().entries}
                      pathname={props.pathname}
                    />
                  </div>
                )}
              </Show>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter class="gap-1 p-2">
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton as="a" href="/settings/about" tooltip={st("desk.sidebar.getting_started")}>
                <Icon name="book" class="size-4" />
                <span>{st("desk.sidebar.getting_started")}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
          <Show when={props.user !== null}>
            <UserMenu
              user={props.user as WebUser}
              workspaces={props.workspaces}
              onOpenTheme={props.onOpenTheme}
              placement={expanded() ? "up" : "right"}
              identity={expanded()}
              rail={!expanded()}
            />
          </Show>
        </SidebarFooter>

        <SidebarRail />
      </UISidebar>

      <SidebarCustomizeDialog
        open={customizeOpen()}
        workspace={active() ?? null}
        prefs={activePrefs()}
        onClose={() => setCustomizeOpen(false)}
        onChange={saveEntry}
        onReset={resetCustomization}
      />
    </>
  );
}

/** Where selecting a workspace navigates: its resolved default link. */
export function workspaceTarget(workspaces: Workspace[], name: string): string | null {
  const workspace = workspaces.find((candidate) => candidate.name === name);
  return workspace === undefined ? null : workspaceOpenRoute(workspace);
}
