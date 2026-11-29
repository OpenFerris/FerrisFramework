/**
 * Settings tab resolution: which section a `/settings/*rest` URL opens.
 *
 * Pure (no Solid, DOM or network) so the URL cases can be tested with plain
 * Node, and mirroring `ferris-web/src/views/settings_view.rs`: the section is
 * the URL, an unknown section lands on General, and the tab order is the
 * Leptos one.
 */

export type SettingsTabId =
  | "general"
  | "permissions"
  | "doctypes"
  | "workspaces"
  | "security"
  | "about";

export interface SettingsTabDefinition {
  id: SettingsTabId;
  /** The URL the tab links to, byte-for-byte the Leptos one. */
  path: string;
  /** Catalogue key; the Core catalogue may not carry it yet. */
  labelKey: string;
  labelFallback: string;
}

/**
 * The settings sections, in `settings_view.rs`'s order: General, Permissions,
 * DocTypes, Workspaces, Security, About. `/settings` *is* General (`general`
 * has no path of its own, exactly like the Leptos tab).
 */
export const SETTINGS_TABS: readonly SettingsTabDefinition[] = [
  {
    id: "general",
    path: "/settings",
    labelKey: "views.settings.tab_general",
    labelFallback: "General",
  },
  {
    id: "permissions",
    path: "/settings/permissions",
    labelKey: "views.settings.tab_permissions",
    labelFallback: "Permissions",
  },
  {
    id: "doctypes",
    path: "/settings/doctypes",
    // Not in the Core catalogue yet: the Leptos page uses `tr_or` for it.
    labelKey: "views.settings.tab_doctypes",
    labelFallback: "DocTypes",
  },
  {
    id: "workspaces",
    path: "/settings/workspaces",
    labelKey: "views.settings.tab_workspaces",
    labelFallback: "Workspaces",
  },
  {
    id: "security",
    path: "/settings/security",
    labelKey: "views.settings.tab_security",
    labelFallback: "Security",
  },
  {
    id: "about",
    path: "/settings/about",
    labelKey: "views.settings.tab_about",
    labelFallback: "About",
  },
];

const TAB_BY_SECTION: Record<string, SettingsTabId> = {
  general: "general",
  permissions: "permissions",
  doctypes: "doctypes",
  workspaces: "workspaces",
  security: "security",
  about: "about",
};

/**
 * The `*rest` part of `/settings/*rest`, with the trailing slash dropped.
 *
 * `/settings` and `/settings/` are the empty section; anything outside
 * `/settings` is treated as empty rather than mistaken for a section.
 */
export function settingsSection(pathname: string): string {
  const clean = (pathname ?? "").replace(/\/+$/, "");
  if (clean === "" || clean === "/settings") {
    return "";
  }
  if (clean.startsWith("/settings/")) {
    return clean.slice("/settings/".length);
  }
  return "";
}

/**
 * Which tab the URL opens, mirroring `settings_view.rs::is`.
 *
 * `""`, `general` and every unrecognised section (an old bookmark such as
 * `/settings/profile`) land on General; the real sections match only exactly,
 * so a typo never opens a half-empty permissions screen.
 */
export function resolveSettingsTab(section: string | null | undefined): SettingsTabId {
  const value = (section ?? "").replace(/\/+$/, "");
  return TAB_BY_SECTION[value] ?? "general";
}

/** The tab for a full pathname (`/settings/security/` -> `security`). */
export function settingsTabForPath(pathname: string): SettingsTabId {
  return resolveSettingsTab(settingsSection(pathname));
}
