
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
import { Select } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { MobilePrefs } from "@/app/mobile";

import {
  fetchDeskCatalogue,
  fetchHealthStatus,
  fetchNotificationSettings,
  saveNotificationSettings,
} from "./api";
import { Feedback, LoadingBlock, SettingsField, SettingsPanel } from "./Section";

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
      <MobileCard />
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
  const [languageBusy, setLanguageBusy] = createSignal(false);
  const [languageError, setLanguageError] = createSignal<string | null>(null);

  const supported = createMemo(() => {
    const policy = session.locales();
    const current = session.locale() !== "" ? session.locale() : (policy?.default ?? "");
    const locales = policy?.supported ?? [];
    const list = [...locales];
    if (current !== "" && !list.includes(current)) {
      list.push(current);
    }
    return list;
  });

  const selectedLanguage = (): string =>
    session.locale() !== "" ? session.locale() : (session.locales()?.default ?? "");

  const changeLanguage = async (language: string): Promise<void> => {
    setLanguageBusy(true);
    setLanguageError(null);
    const failure = await session.changeLocale(language);
    setLanguageBusy(false);
    if (failure !== null) {
      setLanguageError(failure);
    }
  };

  const languageLabel = (tag: string): string => tOr(`desk.language.${tag}`, tag);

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

      <SettingsField
        id="settings-language"
        class="sm:max-w-xs"
        label={tOr("desk.language.label", "Language")}
        hint={tOr(
          "views.settings.language_hint",
          "The account language; the page reloads so every label follows.",
        )}
      >
        <Select
          id="settings-language"
          class="h-8"
          value={selectedLanguage()}
          disabled={languageBusy()}
          aria-describedby="settings-language-hint"
          onChange={(event) => void changeLanguage(event.currentTarget.value)}
        >
          <Show when={supported().length === 0}>
            <option value={selectedLanguage()}>{languageLabel(selectedLanguage())}</option>
          </Show>
          <For each={supported()}>
            {(tag) => <option value={tag}>{languageLabel(tag)}</option>}
          </For>
        </Select>
      </SettingsField>
      <Feedback kind="error" message={languageError()} />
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
