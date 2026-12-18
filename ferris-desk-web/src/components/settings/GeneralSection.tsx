
/**
 * Settings -> General: the site's presentation, the theme list, the account
 * language and the notification flags.
 *
 * The site values come from the shell's already-loaded `SiteSettings` (the same
 * `/api/site-settings` read the tab title uses), so General does not issue a
 * second copy of a request the frame owns. Themes come from `useTheme()`
 * (`/api/themes`) and notification flags from `/api/notification-settings`;
 * both writes go through `lib/effects.ts` and show the server's refusal
 * verbatim.
 */

import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import { tOr } from "@/app/text";
import { useSession } from "@/app/session";
import { usePreferences } from "@/app/preferences";
import { useTheme } from "@/app/theme";
import type { NotificationSettings } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Select } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { MobilePrefs } from "@/app/mobile";
import { fetchNavigation, userFormRoute, type Workspace } from "@/lib/modules";
import { applySidebarPrefs, workspaceSidebarPrefs } from "@/lib/sidebar-prefs";
import {
  defaultGlobalTabs,
  fetchMobileNavigation,
  leafItems,
  mergeMobileTabs,
  parseTabKey,
  saveMobileNavigation,
  tabKey,
  workspaceTabItems,
  type MobileTabsOverride,
} from "@/lib/mobile-tabs";

import {
  fetchDeskCatalogue,
  fetchHealthStatus,
  fetchNotificationSettings,
  saveNotificationSettings,
} from "./api";
import DashboardAppearanceCard from "./DashboardAppearanceCard";
import { Feedback, LoadingBlock, SettingsPanel } from "./Section";

function valueOrDash(value: string): string {
  const trimmed = value.trim();
  return trimmed === "" ? "—" : trimmed;
}

export default function GeneralSection() {
  return (
    <div class="flex flex-col gap-4">
      <div class="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        <SiteCard />
        <DiagnosticsCard />
      </div>
      <AppearanceCard />
      <DashboardAppearanceCard />
      <MobileCard />
      <MobileTabsCard />
      <NotificationsCard />
    </div>
  );
}

/**
 * Per-device presentation prefs (`settings_view.rs`'s `MobileCard`): they apply
 * immediately, are cached in the browser and are saved to the account once the
 * session is signed in.
 */
function MobileCard() {
  const preferences = usePreferences();
  const prefs = (): MobilePrefs => preferences.preferences().mobile_preferences;
  const update = (next: MobilePrefs): void => {
    preferences.setMobilePrefs(next);
  };
  return (
    <SettingsPanel
      title={tOr("views.settings.mobile_title", "Mobile")}
      description={tOr(
        "views.settings.mobile_description",
        "Preferences for this device. They are stored in the browser and applied instantly.",
      )}
    >
      <div class="flex flex-col gap-4">
        <PrefRow
          id="mobile-bottom-nav"
          label={tOr("views.settings.mobile_bottom_nav", "Bottom navigation")}
          description={tOr("views.settings.mobile_bottom_nav_desc", "Shows the bottom bar on small screens.")}
          checked={prefs().bottom_nav}
          onChange={(value) => update({ ...prefs(), bottom_nav: value })}
        />
        <PrefRow
          id="mobile-sidebar"
          label={tOr("views.settings.mobile_sidebar", "Slide-out sidebar")}
          description={tOr("views.settings.mobile_sidebar_desc", "Lets the sidebar open as a panel on mobile.")}
          checked={prefs().sidebar_drawer}
          onChange={(value) => update({ ...prefs(), sidebar_drawer: value })}
        />
        <PrefRow
          id="mobile-form-sidebar"
          label={tOr("views.settings.mobile_form_sidebar", "Form sidebar")}
          description={tOr("views.settings.mobile_form_sidebar_desc", "Shows the form information panel on mobile.")}
          checked={prefs().form_sidebar}
          onChange={(value) => update({ ...prefs(), form_sidebar: value })}
        />
      </div>
    </SettingsPanel>
  );
}

/**
 * The mobile tab bar: the user's selection and, for an administrator, the
 * installation defaults every account inherits.
 *
 * Two layers, one editor. A toggle writes the user's `mobile_preferences.tabs`
 * (optimistic, like the switches above); "Save defaults" writes the
 * `Mobile Navigation` Single from the selection currently on screen. Inicio is
 * fixed first in the global bar, and a workspace's unselected list falls back
 * to its first four links, so a fresh install already has useful tabs.
 */
function MobileTabsCard() {
  const preferences = usePreferences();
  const session = useSession();
  const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
  const [defaults, setDefaults] = createSignal<MobileTabsOverride>({});
  const [selected, setSelected] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [message, setMessage] = createSignal<string | null>(null);
  const [failed, setFailed] = createSignal(false);

  const prefs = (): MobilePrefs => preferences.preferences().mobile_preferences;
  const override = (): MobileTabsOverride => prefs().tabs ?? {};
  const config = createMemo(() => mergeMobileTabs(defaults(), override()));
  // The editor offers the same entries the bar will draw: an entry the user's
  // sidebar overlay hides is not a tab candidate.
  const visibleItems = (workspace: Workspace): Workspace["items"] =>
    applySidebarPrefs(
      workspace.items,
      workspaceSidebarPrefs(
        preferences.preferences().sidebar_preferences,
        workspace.name,
      ),
    );
  const visibleWorkspace = (workspace: Workspace): Workspace => ({
    ...workspace,
    items: visibleItems(workspace),
  });
  const globalKeys = createMemo(() => {
    const keys = config().global;
    const base = keys.length > 0 ? keys : defaultGlobalTabs(workspaces());
    return base.includes("desk") ? base : ["desk", ...base];
  });
  const current = createMemo<Workspace | null>(() => {
    const list = workspaces();
    return list.find((workspace) => workspace.name === selected()) ?? list[0] ?? null;
  });
  const currentKeys = createMemo(() => {
    const workspace = current();
    return workspace === null
      ? []
      : workspaceTabItems(visibleWorkspace(workspace), config()).map((tab) => tab.key);
  });
  // Keys the editor cannot draw as a checkbox: a route, URL or DocType the user
  // added by hand. They stay listed with their own remove action.
  const customGlobalKeys = createMemo(() =>
    globalKeys().filter(
      (key) => key !== "desk" && !workspaces().some((workspace) => workspace.name === key),
    ),
  );
  const customWorkspaceKeys = createMemo(() => {
    const workspace = current();
    if (workspace === null) {
      return [];
    }
    const known = new Set(leafItems(visibleItems(workspace)).map(tabKey));
    return currentKeys().filter((key) => !known.has(key));
  });
  const isManager = (): boolean => {
    const roles = session.user()?.roles ?? [];
    return roles.includes("System Manager") || roles.includes("Administrator");
  };

  onSettled(() => {
    void fetchNavigation().then((navigation) => {
      if (navigation !== null) {
        setWorkspaces(navigation.workspaces);
        if (selected() === "" && navigation.workspaces[0] !== undefined) {
          setSelected(navigation.workspaces[0].name);
        }
      }
    });
    void fetchMobileNavigation().then((value) => {
      if (value !== null) {
        setDefaults(value);
      }
    });
  });

  const writeTabs = (next: MobileTabsOverride): void => {
    preferences.setMobilePrefs({ ...prefs(), tabs: next });
  };

  const toggleGlobal = (name: string, checked: boolean): void => {
    const rest = globalKeys().filter((key) => key !== "desk" && key !== name);
    writeTabs({
      ...override(),
      global: checked ? ["desk", ...rest, name] : ["desk", ...rest],
    });
  };

  const clearGlobal = (): void => {
    const next = { ...override() };
    delete next.global;
    writeTabs(next);
  };

  const toggleLink = (workspace: Workspace, key: string, checked: boolean): void => {
    const keys = checked
      ? [...currentKeys(), key]
      : currentKeys().filter((entry) => entry !== key);
    writeTabs({
      ...override(),
      workspaces: { ...(override().workspaces ?? {}), [workspace.name]: keys },
    });
  };

  const clearWorkspace = (workspace: Workspace): void => {
    const next = { ...(override().workspaces ?? {}) };
    delete next[workspace.name];
    writeTabs({ ...override(), workspaces: next });
  };

  const saveDefaults = async (): Promise<void> => {
    setSaving(true);
    setMessage(null);
    const workspaceDefaults: Record<string, string[]> = {};
    for (const workspace of workspaces()) {
      workspaceDefaults[workspace.name] = workspaceTabItems(
        visibleWorkspace(workspace),
        config(),
      ).map((tab) => tab.key);
    }
    const saved = await saveMobileNavigation({
      global: globalKeys(),
      workspaces: workspaceDefaults,
    });
    setSaving(false);
    setFailed(!saved);
    if (saved) {
      setDefaults({ global: globalKeys(), workspaces: workspaceDefaults });
      setMessage(
        tOr("views.settings.mobile_tabs_saved", "Installation defaults saved."),
      );
    } else {
      setMessage(
        tOr(
          "views.settings.mobile_tabs_save_error",
          "The server rejected the defaults.",
        ),
      );
    }
  };

  return (
    <SettingsPanel
      title={tOr("views.settings.mobile_tabs_title", "Tab bar")}
      description={tOr(
        "views.settings.mobile_tabs_description",
        "Choose the tabs the phone shows. Home is always first and a workspace defaults to its first four links.",
      )}
    >
      <Show
        when={workspaces().length > 0}
        fallback={
          <p class="text-sm text-muted-foreground" role="status">
            {tOr("views.settings.mobile_tabs_loading", "Loading workspaces…")}
          </p>
        }
      >
        <section class="flex flex-col gap-2" aria-labelledby="mobile-tabs-global">
          <h3 id="mobile-tabs-global" class="text-sm font-medium text-foreground">
            {tOr("views.settings.mobile_tabs_global", "Global tabs")}
          </h3>
          <p class="text-xs text-muted-foreground">
            {tOr(
              "views.settings.mobile_tabs_global_hint",
              "Shown outside a workspace. Home is always the first tab.",
            )}
          </p>
          <ul class="flex flex-col">
            <li>
              <label class="flex min-h-8 items-center gap-2 px-1 py-1 text-sm text-muted-foreground">
                <Checkbox checked={true} disabled />
                <span class="min-w-0 flex-1 truncate">{tOr("desk.nav.home", "Home")}</span>
              </label>
            </li>
            <For each={workspaces()}>
              {(workspace) => (
                <li>
                  <label class="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent hover:text-accent-foreground">
                    <Checkbox
                      checked={globalKeys().includes(workspace.name)}
                      onCheckedChange={(checked) => toggleGlobal(workspace.name, checked)}
                    />
                    <span class="min-w-0 flex-1 truncate">{workspace.label}</span>
                  </label>
                </li>
              )}
            </For>
            <For each={customGlobalKeys()}>
              {(key) => (
                <li class="flex min-h-8 items-center gap-2 rounded-sm px-1 py-1 text-sm">
                  <span class="min-w-0 flex-1 truncate text-muted-foreground">
                    {describeTabKey(key)}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      writeTabs({
                        ...override(),
                        global: globalKeys().filter((entry) => entry !== key),
                      })
                    }
                  >
                    {tOr("views.settings.mobile_tabs_remove", "Remove")}
                  </Button>
                </li>
              )}
            </For>
          </ul>
          <AddTabLink
            onAdd={(key) => {
              const rest = globalKeys().filter((entry) => entry !== key);
              writeTabs({ ...override(), global: ["desk", ...rest, key] });
            }}
          />
          <Button variant="ghost" size="sm" class="self-start" onClick={clearGlobal}>
            {tOr("views.settings.mobile_tabs_reset_global", "Use default tabs")}
          </Button>
        </section>

        <section class="flex flex-col gap-2 border-t border-border pt-4" aria-labelledby="mobile-tabs-workspace">
          <h3 id="mobile-tabs-workspace" class="text-sm font-medium text-foreground">
            {tOr("views.settings.mobile_tabs_workspace", "Workspace tabs")}
          </h3>
          <p class="text-xs text-muted-foreground">
            {tOr(
              "views.settings.mobile_tabs_workspace_hint",
              "The selected links appear as tabs; the last tab opens the rest.",
            )}
          </p>
          <Show when={current()}>
            {(workspace) => (
              <>
                <Select
                  class="h-8 max-w-xs"
                  aria-label={tOr(
                    "views.settings.mobile_tabs_workspace_label",
                    "Workspace",
                  )}
                  value={workspace().name}
                  onChange={(event) => setSelected(event.currentTarget.value)}
                >
                  <For each={workspaces()}>
                    {(entry) => <option value={entry.name}>{entry.label}</option>}
                  </For>
                </Select>
                <ul class="flex flex-col">
                  <For each={leafItems(visibleItems(workspace()))}>
                    {(item) => {
                      const key = tabKey(item);
                      return (
                        <li>
                          <label class="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent hover:text-accent-foreground">
                            <Checkbox
                              checked={currentKeys().includes(key)}
                              onCheckedChange={(checked) =>
                                toggleLink(workspace(), key, checked)
                              }
                            />
                            <span class="min-w-0 flex-1 truncate">
                              {item.label || item.doctype || key}
                            </span>
                          </label>
                        </li>
                      );
                    }}
                  </For>
                  <For each={customWorkspaceKeys()}>
                    {(key) => (
                      <li class="flex min-h-8 items-center gap-2 rounded-sm px-1 py-1 text-sm">
                        <span class="min-w-0 flex-1 truncate text-muted-foreground">
                          {describeTabKey(key)}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => toggleLink(workspace(), key, false)}
                        >
                          {tOr("views.settings.mobile_tabs_remove", "Remove")}
                        </Button>
                      </li>
                    )}
                  </For>
                </ul>
                <AddTabLink onAdd={(key) => toggleLink(workspace(), key, true)} />
                <Button
                  variant="ghost"
                  size="sm"
                  class="self-start"
                  onClick={() => clearWorkspace(workspace())}
                >
                  {tOr("views.settings.mobile_tabs_reset_workspace", "Use default links")}
                </Button>
              </>
            )}
          </Show>
        </section>

        <Show when={isManager()}>
          <section class="flex flex-col gap-2 border-t border-border pt-4">
            <h3 class="text-sm font-medium text-foreground">
              {tOr("views.settings.mobile_tabs_defaults_title", "Installation defaults")}
            </h3>
            <p class="text-xs text-muted-foreground">
              {tOr(
                "views.settings.mobile_tabs_defaults_hint",
                "Save the current selection as the default every user inherits until they choose their own tabs.",
              )}
            </p>
            <Button
              variant="outline"
              size="sm"
              class="self-start"
              disabled={saving()}
              onClick={() => void saveDefaults()}
            >
              {saving()
                ? tOr("desk.topbar.saving", "Saving…")
                : tOr("views.settings.mobile_tabs_save_defaults", "Save defaults")}
            </Button>
            <Feedback kind={failed() ? "error" : "success"} message={message()} />
          </section>
        </Show>
      </Show>
    </SettingsPanel>
  );
}

/** A saved custom key, printed as the target the user typed. */
function describeTabKey(key: string): string {
  return parseTabKey(key).target;
}

/**
 * Add one link that is not a workspace or one of its stored links: a DocType,
 * a Desk route or an external URL. The key carries its type prefix so the bar
 * can resolve it without another request.
 */
function AddTabLink(props: { onAdd: (key: string) => void }) {
  const [kind, setKind] = createSignal<"doctype" | "route" | "url">("doctype");
  const [target, setTarget] = createSignal("");
  const add = (): void => {
    const value = target().trim();
    if (value === "") {
      return;
    }
    const key =
      kind() === "doctype"
        ? `doctype:${value}`
        : kind() === "route"
          ? `route:${value.startsWith("/") ? value : `/${value}`}`
          : `url:${/^https?:\/\//i.test(value) ? value : `https://${value}`}`;
    props.onAdd(key);
    setTarget("");
  };
  return (
    <div class="flex flex-wrap items-center gap-2">
      <Select
        class="h-8 w-32"
        aria-label={tOr("views.settings.mobile_tabs_link_type", "Link type")}
        value={kind()}
        onChange={(event) =>
          setKind(event.currentTarget.value as "doctype" | "route" | "url")
        }
      >
        <option value="doctype">
          {tOr("views.settings.mobile_tabs_link_doctype", "DocType")}
        </option>
        <option value="route">
          {tOr("views.settings.mobile_tabs_link_route", "Desk route")}
        </option>
        <option value="url">
          {tOr("views.settings.mobile_tabs_link_url", "URL")}
        </option>
      </Select>
      <Input
        class="h-8 min-w-0 flex-1"
        aria-label={tOr("views.settings.mobile_tabs_link_target", "Target")}
        placeholder={tOr(
          "views.settings.mobile_tabs_link_placeholder",
          "Work Part, /desk/settings, https://…",
        )}
        value={target()}
        onInput={(event) => setTarget(event.currentTarget.value)}
      />
      <Button variant="outline" size="sm" onClick={add}>
        {tOr("views.settings.mobile_tabs_add", "Add")}
      </Button>
    </div>
  );
}

function PrefRow(props: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div class="flex items-start justify-between gap-4">
      <div class="min-w-0">
        <p id={`${props.id}-label`} class="text-sm font-medium text-foreground">
          {props.label}
        </p>
        <p class="text-xs text-muted-foreground">{props.description}</p>
      </div>
      <Switch
        aria-labelledby={`${props.id}-label`}
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
    </div>
  );
}

function SiteCard() {
  const session = useSession();
  const rows = createMemo<Array<[string, string]>>(() => {
    const site = session.site();
    return [
      [tOr("views.settings.field_name", "Name"), site.title_prefix],
      [tOr("views.settings.field_home", "Home page"), site.home_page],
      [tOr("views.settings.field_language", "Language"), site.language],
      [tOr("views.settings.field_help", "Help"), site.help_link],
      [tOr("views.settings.field_announcement", "Announcement"), site.announcement],
    ];
  });

  return (
    <SettingsPanel
      title={tOr("views.settings.site_title", "Site")}
      description={tOr(
        "views.settings.site_description",
        "Website Settings and Navbar Settings values used by the Desk.",
      )}
    >
      <dl class="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(7rem,1fr)_2fr]">
        <For each={rows()}>
          {([label, value]) => (
            <>
              <dt class="text-muted-foreground">{label}</dt>
              <dd class="break-words text-foreground">{valueOrDash(value)}</dd>
            </>
          )}
        </For>
      </dl>
    </SettingsPanel>
  );
}

function DiagnosticsCard() {
  const [checking, setChecking] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [result, setResult] = createSignal<string | null>(null);

  const check = async (): Promise<void> => {
    setChecking(true);
    setError(null);
    setResult(null);
    // `/health` first, exactly like `settings_view.rs`: when the server is not
    // there, that is the answer worth showing, and the layout read is skipped.
    const health = await fetchHealthStatus();
    if (!health.ok) {
      setChecking(false);
      setError(
        tOr("views.settings.health_failed", "/health did not respond: {message}", [
          ["message", health.message],
        ]),
      );
      return;
    }
    const catalogue = await fetchDeskCatalogue();
    setChecking(false);
    if (!catalogue.ok) {
      setError(catalogue.message);
      return;
    }
    setResult(
      tOr(
        "views.settings.check_result",
        "Server: {status} · {workspaces} workspaces · {entries} entries",
        [
          ["status", health.value],
          ["workspaces", String(catalogue.value.workspaces)],
          ["entries", String(catalogue.value.entries)],
        ],
      ),
    );
  };

  return (
    <SettingsPanel
      title={tOr("views.settings.diagnostics_title", "Diagnostics")}
      description={tOr(
        "views.settings.diagnostics_description",
        "Calls /health and checks that the workspaces catalogue responds.",
      )}
    >
      <div class="flex flex-wrap items-center gap-2">
        <Button variant="default" size="sm" disabled={checking()} onClick={() => void check()}>
          {tOr("views.settings.check_server", "Check server")}
        </Button>
        <Show when={checking()}>
          <span class="text-sm text-muted-foreground">
            {tOr("views.settings.checking", "Checking…")}
          </span>
        </Show>
      </div>
      <Show when={checking()}>
        <LoadingBlock lines={2} label={tOr("views.settings.checking", "Checking…")} />
      </Show>
      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={result()} />
    </SettingsPanel>
  );
}

function AppearanceCard() {
  const session = useSession();
  const theme = useTheme();
  // The User form's module comes from the feed; the shell already fetched it,
  // so this reads the cached navigation. The fallback keeps the link usable
  // while the feed is offline.
  const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
  onSettled(() => {
    void (async () => {
      const navigation = await fetchNavigation();
      if (navigation !== null) {
        setWorkspaces(navigation.workspaces);
      }
    })();
  });
  const profileRoute = (): string => {
    const me = session.user();
    return me === null ? "/desk/Users/User" : userFormRoute(workspaces(), me);
  };

  return (
    <SettingsPanel
      title={tOr("views.settings.appearance_title", "Appearance")}
      description={tOr(
        "views.settings.appearance_description",
        "The theme applies instantly and is kept between sessions.",
      )}
    >
      <fieldset class="flex flex-col gap-2">
        <legend class="text-xs font-medium text-foreground">
          {tOr("desk.theme.choose", "Choose a theme:")}
        </legend>
        <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <For each={theme.themes()}>
            {(spec) => {
              const active = () => theme.current() === spec.id;
              const label = tOr(
                `theme.${spec.id}.label`,
                spec.label !== undefined && spec.label !== "" ? spec.label : spec.id,
              );
              return (
                <label
                  class={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${
                    active() ? "border-primary bg-accent" : "border-border"
                  }`}
                >
                  <input
                    type="radio"
                    name="ferris-settings-theme"
                    class="size-4 accent-primary"
                    checked={active()}
                    onChange={() => theme.select(spec.id)}
                  />
                  <span class="min-w-0 flex-1 truncate text-foreground">{label}</span>
                  <span class="text-xs text-muted-foreground">{spec.id}</span>
                </label>
              );
            }}
          </For>
        </div>
        <p class="text-xs text-muted-foreground">
          {tOr("views.settings.appearance_hint", "Light, dark or whatever the system prefers.")}
        </p>
      </fieldset>

      {/* Language is a field on the `User` record, not a settings preference:
          the generic User form is its only editor. This panel links there
          instead of keeping a second control that could disagree with it. */}
      <div class="flex flex-col gap-2 border-t border-border pt-3">
        <p class="text-sm font-medium text-foreground">
          {tOr("desk.language.label", "Language")}
        </p>
        <p class="text-xs text-muted-foreground">
          {tOr(
            "views.settings.language_hint",
            "The account language; the page reloads so every label follows.",
          )}
        </p>
        <Button as="a" href={profileRoute()} variant="outline" size="sm" class="w-fit">
          {tOr("desk.user_menu.profile", "My profile")}
        </Button>
      </div>
    </SettingsPanel>
  );
}

function NotificationsCard() {
  const [settings, setSettings] = createSignal<NotificationSettings | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);

  const load = async (): Promise<void> => {
    setLoading(true);
    setError(null);
    const result = await fetchNotificationSettings();
    setLoading(false);
    if (result.ok) {
      setSettings(result.value);
    } else {
      setError(result.message);
    }
  };

  onSettled(() => {
    void load();
  });

  const update = async (next: NotificationSettings): Promise<void> => {
    const previous = settings();
    // Optimistic: the switch responds on the click; a refusal rolls it back
    // and keeps the server's own sentence on screen.
    setSettings(next);
    setSaving(true);
    setError(null);
    setNotice(null);
    const result = await saveNotificationSettings(next);
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      if (previous !== null) {
        setSettings(previous);
      }
      return;
    }
    setSettings(result.value);
    setNotice(
      tOr("views.settings.notifications_saved", "Notification settings saved."),
    );
  };

  return (
    <SettingsPanel
      title={tOr("desk.notifications.settings", "Notification settings")}
      description={tOr(
        "desk.notifications.settings_description",
        "Choose how the desk keeps you up to date.",
      )}
    >
      <Show when={loading()}>
        <LoadingBlock lines={2} label={tOr("common.loading", "Loading…")} />
      </Show>

      <Show when={settings()}>
        {(current) => (
          <div class="flex flex-col gap-3">
            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <p id="notification-desktop-label" class="text-sm font-medium text-foreground">
                  {tOr("desk.notifications.setting.badge_label", "Show the unread badge")}
                </p>
                <p class="text-xs text-muted-foreground">
                  {tOr(
                    "desk.notifications.setting.badge_help",
                    "Marks the bell with how many notifications you have not read yet.",
                  )}
                </p>
              </div>
              <Switch
                aria-labelledby="notification-desktop-label"
                checked={current().desktop}
                disabled={saving()}
                onCheckedChange={(value) => void update({ ...current(), desktop: value })}
              />
            </div>

            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <p id="notification-login-label" class="text-sm font-medium text-foreground">
                  {tOr("desk.notifications.setting.welcome_label", "Welcome me on sign-in")}
                </p>
                <p class="text-xs text-muted-foreground">
                  {tOr(
                    "desk.notifications.setting.welcome_help",
                    "Adds a notification confirming you signed in to the desk.",
                  )}
                </p>
              </div>
              <Switch
                aria-labelledby="notification-login-label"
                checked={current().notify_on_login}
                disabled={saving()}
                onCheckedChange={(value) => void update({ ...current(), notify_on_login: value })}
              />
            </div>
          </div>
        )}
      </Show>

      <Feedback kind="error" message={error()} />
      <Feedback kind="success" message={notice()} />

      <Show when={!loading() && settings() === null}>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          {tOr("views.common.retry", "Retry")}
        </Button>
      </Show>
    </SettingsPanel>
  );
}
