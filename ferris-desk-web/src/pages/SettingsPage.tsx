/**
 * `/settings` and `/settings/*rest`: the settings shell.
 *
 * The section is the URL, not local state, exactly like
 * `ferris-web/src/views/settings_view.rs`: every tab is a real link that can be
 * bookmarked and survives a reload, an unknown section lands on General, and a
 * section with no ported screen says so inside the content rather than drawing
 * an empty panel. Tab order is the Leptos order: General, Permissions,
 * DocTypes, Workspaces, Security, About.
 *
 * The tab list and the section rule live in `components/settings/tabs.ts`
 * (pure, tested).
 *
 * This screen has no DocType, so it publishes no `DocType Action` rows: there
 * is no metadata to declare them. The WIT contract has no top-bar slot, and a
 * native settings page does not invent one; an app that needs an action there
 * publishes a dashboard or a page of its own.
 */

import { useLocation } from "@solidjs/router";
import { useViewTransitionNavigate } from "@/app/view-transition";
import { createMemo, For, Match, Show, Switch } from "solid-js";

import { version } from "../../package.json";
import { useSession } from "@/app/session";
import { st, tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page";
import { canUseConsole } from "@/lib/console";
import DocTypeBuilder from "@/components/settings/DocTypeBuilder";
import GeneralSection from "@/components/settings/GeneralSection";
import PermissionsSection from "@/components/settings/PermissionsSection";
import SecuritySection from "@/components/settings/SecuritySection";
import WorkspacesSection from "@/components/settings/WorkspacesSection";
import { NotMigrated, SettingsPanel } from "@/components/settings/Section";
import { SETTINGS_TABS, settingsTabForPath, type SettingsTabId } from "@/components/settings/tabs";

export default function SettingsPage() {
  const location = useLocation();
  const navigate = useViewTransitionNavigate();
  const tab = createMemo<SettingsTabId>(() => settingsTabForPath(location.pathname));

  return (
    <div class="mx-auto flex h-full w-full max-w-6xl flex-col gap-4 overflow-y-auto p-4">
      <PageHeader
        id="settings-title"
        title={st("nav.settings")}
        description={tOr(
          "views.settings.description",
          "Site settings, account security, engine diagnostics and custom permissions.",
        )}
      />

      <nav
        class="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-background p-1"
        aria-label={tOr("views.settings.sections_aria", "Settings sections")}
      >
        <For each={SETTINGS_TABS}>
          {(definition) => {
            const active = () => tab() === definition.id;
            return (
              // A plain anchor, not the router's `A`: the router only sets
              // `aria-current` on an exact match, so General would not be
              // announced at `/settings/profile` (an unknown section that
              // renders General). The reference sets `"page"` explicitly.
              <a
                href={definition.path}
                aria-current={active() ? "page" : "false"}
                class={["inline-flex h-8 items-center rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-10", {
                  "bg-muted text-foreground": active(),
                  "text-muted-foreground hover:bg-accent hover:text-accent-foreground": !active(),
                }]}
                onClick={(event) => {
                  // Keep the browser's own behaviour for a new tab/window or a
                  // modified click; only an ordinary left click is a route.
                  if (
                    event.defaultPrevented ||
                    event.button !== 0 ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  ) {
                    return;
                  }
                  event.preventDefault();
                  void navigate(definition.path);
                }}
              >
                {tOr(definition.labelKey, definition.labelFallback)}
              </a>
            );
          }}
        </For>
      </nav>

      <Switch
        fallback={
          <NotMigrated
            view={tOr("nav.settings", "Settings")}
            note={tOr(
              "views.settings.not_migrated_note",
              "This settings section has no screen yet.",
            )}
            path={location.pathname}
          />
        }
      >
        <Match when={tab() === "general"}>
          <GeneralSection />
        </Match>
        <Match when={tab() === "permissions"}>
          <PermissionsSection />
        </Match>
        <Match when={tab() === "doctypes"}>
          <DocTypeBuilder />
        </Match>
        <Match when={tab() === "workspaces"}>
          <WorkspacesSection />
        </Match>
        <Match when={tab() === "security"}>
          <SecuritySection />
        </Match>
        <Match when={tab() === "about"}>
          <AboutSection />
        </Match>
      </Switch>
    </div>
  );
}

/** About: only values that are true by construction. */
function AboutSection() {
  const session = useSession();
  const consoleAllowed = createMemo(() => canUseConsole(session.user()?.roles ?? []));

  return (
    <SettingsPanel
      title={tOr("views.settings.about_title", "About Ferris")}
      description={tOr(
        "views.settings.about_description",
        "Metadata-driven application framework, written in Rust.",
      )}
    >
      <p class="text-sm text-foreground">
        <span class="text-muted-foreground">
          {tOr("views.settings.desk_version", "Desk version: ")}
        </span>
        {version}
      </p>
      <p class="text-sm text-muted-foreground">
        {tOr(
          "views.settings.about_note",
          "Build data does not describe the server; use «Check server» in General for that.",
        )}
      </p>
      <Show when={consoleAllowed()}>
        <div class="flex flex-col gap-2 border-t border-border pt-3">
          <p class="text-sm font-medium text-foreground">
            {tOr("views.console.title", "System Console")}
          </p>
          <p class="text-sm text-muted-foreground">
            {tOr(
              "views.console.description",
              "Run read-only SQL and inspect the registered server methods. System Manager or Administrator only.",
            )}
          </p>
          <Button as="a" href="/desk/console" variant="outline" size="sm" class="w-fit">
            {tOr("views.console.open", "Open System Console")}
          </Button>
        </div>
      </Show>
    </SettingsPanel>
  );
}
