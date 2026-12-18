/**
 * The mobile tab bar's configuration and its resolution against the workspace
 * navigation.
 *
 * Two layers: the installation defaults (`Mobile Navigation` Single, read by
 * everyone) and the user's own `mobile_preferences.tabs` override. The global
 * bar always starts with `desk`; a workspace bar is the selected links plus the
 * final "More" tab that opens the rest.
 *
 * Keys are routes (`/desk/workspace/...`) or workspace names, so a saved tab
 * survives a label change and a filtered DocType link keeps its fixed filters.
 */

import { apiGet, apiRequest, type FetchOutcome } from "./effects";
import { workspaceCollectionRoute, workspacePageRoute, type Workspace, type WorkspaceItem } from "./modules";
import { workspaceOpenRoute } from "./workspaces";

export interface MobileTabsConfig {
  /** Global bar keys: `"desk"` or a workspace name. */
  global: string[];
  /** Per-workspace selected link keys. */
  workspaces: Record<string, string[]>;
}

export type MobileTabsOverride = Partial<MobileTabsConfig>;

export const EMPTY_MOBILE_TABS: MobileTabsConfig = { global: [], workspaces: {} };

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      continue;
    }
    const clean = entry.trim();
    if (clean !== "" && !out.includes(clean)) {
      out.push(clean);
    }
  }
  return out;
}

/** Read one configuration object from a JSON value or a stored JSON string. */
export function parseMobileTabs(value: unknown): MobileTabsOverride {
  let record: unknown = value;
  if (typeof value === "string") {
    if (value.trim() === "") {
      return {};
    }
    try {
      record = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (record === null || typeof record !== "object" || Array.isArray(record)) {
    return {};
  }
  const source = record as Record<string, unknown>;
  const global = stringList(source.global);
  const workspaces: Record<string, string[]> = {};
  if (
    source.workspaces !== null &&
    typeof source.workspaces === "object" &&
    !Array.isArray(source.workspaces)
  ) {
    for (const [name, list] of Object.entries(source.workspaces as Record<string, unknown>)) {
      const key = name.trim();
      if (key !== "") {
        workspaces[key] = stringList(list);
      }
    }
  }
  return {
    ...(source.global === undefined ? {} : { global }),
    ...(source.workspaces === undefined ? {} : { workspaces }),
  };
}

/** Layer a user override over the installation defaults. */
export function mergeMobileTabs(
  defaults: MobileTabsOverride,
  override: MobileTabsOverride,
): MobileTabsConfig {
  return {
    global: override.global !== undefined ? override.global : (defaults.global ?? []),
    workspaces: { ...(defaults.workspaces ?? {}), ...(override.workspaces ?? {}) },
  };
}

/** The first four workspaces, after the fixed `Inicio` tab. */
export function defaultGlobalTabs(workspaces: readonly Workspace[]): string[] {
  return ["desk", ...workspaces.slice(0, 4).map((workspace) => workspace.name)];
}

/** One leaf link as a tab key: its route, its URL, or its name. */
export function tabKey(item: WorkspaceItem): string {
  if (item.kind === "url") {
    return item.href ?? item.name;
  }
  return item.route ?? item.name;
}

/** Every leaf link of a workspace, walking groups depth-first. */
export function leafItems(items: readonly WorkspaceItem[]): WorkspaceItem[] {
  const out: WorkspaceItem[] = [];
  for (const item of items) {
    if (item.kind === "group") {
      out.push(...leafItems(item.children));
    } else {
      out.push(item);
    }
  }
  return out;
}

/** The default workspace tabs: the first four leaf links (Dashboard first). */
export function defaultWorkspaceTabs(workspace: Workspace): string[] {
  return leafItems(workspace.items)
    .slice(0, 4)
    .map(tabKey)
    .filter((key) => key !== "");
}

/**
 * A tab, already resolved against the workspace catalogue.
 *
 * `key` is the value the settings editor stores: a workspace name, a workspace
 * link key (route/URL/name), or a prefixed key (`doctype:…`, `route:…`,
 * `url:…`, `workspace:…`).
 */
export interface DockTab {
  key: string;
  label: string;
  icon: string;
  href: string;
  external: boolean;
  /** Active only on the exact route (the workspace dashboard). */
  exact: boolean;
  /** True when the tab is one of the workspace's own links. */
  link: boolean;
}

export type MobileTabKind = "link" | "workspace" | "doctype" | "route" | "url";

/** Parse the type prefix a saved key may carry. */
export function parseTabKey(key: string): { kind: MobileTabKind; target: string } {
  const value = key.trim();
  const prefixed = (prefix: string): string | null =>
    value.toLowerCase().startsWith(prefix) ? value.slice(prefix.length).trim() : null;
  const doctype = prefixed("doctype:");
  if (doctype !== null) {
    return { kind: "doctype", target: doctype };
  }
  const route = prefixed("route:");
  if (route !== null) {
    return { kind: "route", target: route };
  }
  const url = prefixed("url:");
  if (url !== null) {
    return { kind: "url", target: url };
  }
  const workspace = prefixed("workspace:");
  if (workspace !== null) {
    return { kind: "workspace", target: workspace };
  }
  // A bare value is a workspace link key (its route, URL or name). Free links
  // carry an explicit `route:`/`url:` prefix, so a hidden workspace link can
  // never come back as an unrelated route with the same href.
  return { kind: "link", target: value };
}

function humanizeRoute(route: string): string {
  const clean = (route.split("?")[0] ?? "").replace(/\/+$/, "");
  const segment = clean.split("/").filter((part) => part !== "").pop() ?? "";
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    // Keep the raw segment when it is not valid percent-encoding.
  }
  const label = decoded.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
  return label === "" ? route : label;
}

function urlLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function itemTab(item: WorkspaceItem, key: string, workspace: Workspace): DockTab {
  const href =
    item.kind === "url"
      ? (item.href ?? "")
      : (item.route ??
        (item.doctype === null || item.doctype === ""
          ? ""
          : workspaceCollectionRoute(workspace.name, item.doctype)));
  return {
    key,
    label: item.label || item.doctype || key,
    icon: item.icon ?? "file",
    href,
    external: item.kind === "url" || item.open_in_new_tab,
    exact: href !== "" && href === workspacePageRoute(workspace.name),
    link: true,
  };
}

/** The selected tabs of one workspace, falling back to the first four links. */
export function workspaceTabItems(
  workspace: Workspace,
  config: MobileTabsConfig,
): DockTab[] {
  const selected = config.workspaces[workspace.name];
  const keys = selected !== undefined ? selected : defaultWorkspaceTabs(workspace);
  const leaves = leafItems(workspace.items);
  const byKey = new Map(leaves.map((item) => [tabKey(item), item]));
  const byDoctype = new Map(
    leaves
      .filter((item) => item.doctype !== null && item.doctype !== "")
      .map((item) => [(item.doctype ?? "").toLowerCase(), item]),
  );
  const out: DockTab[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const parsed = parseTabKey(key);
    let tab: DockTab | null = null;
    switch (parsed.kind) {
      case "link": {
        const item =
          byKey.get(parsed.target) ?? byDoctype.get(parsed.target.toLowerCase());
        tab = item === undefined ? null : itemTab(item, key, workspace);
        break;
      }
      case "doctype": {
        const item = byDoctype.get(parsed.target.toLowerCase());
        tab =
          item === undefined
            ? {
                key,
                label: parsed.target,
                icon: "file",
                href: workspaceCollectionRoute(workspace.name, parsed.target),
                external: false,
                exact: false,
                link: false,
              }
            : itemTab(item, key, workspace);
        break;
      }
      case "route":
        tab = {
          key,
          label: humanizeRoute(parsed.target),
          icon: "link",
          href: parsed.target,
          external: false,
          exact: false,
          link: false,
        };
        break;
      case "url":
        tab = {
          key,
          label: urlLabel(parsed.target),
          icon: "external-link",
          href: parsed.target,
          external: true,
          exact: false,
          link: false,
        };
        break;
      case "workspace":
        // A workspace tab is a global-bar concept; inside a workspace the
        // link to another workspace is just a route the user can add.
        break;
    }
    if (tab !== null && tab.href !== "" && !seen.has(tab.href)) {
      seen.add(tab.href);
      out.push(tab);
    }
  }
  return out;
}

/** The global bar: Inicio followed by the configured entries that resolve. */
export function globalTabs(
  workspaces: readonly Workspace[],
  config: MobileTabsConfig,
): DockTab[] {
  const configured = config.global.length > 0 ? config.global : defaultGlobalTabs(workspaces);
  // Home is the one fixed tab: a saved list that omits it still starts there.
  const keys = configured.includes("desk") ? configured : ["desk", ...configured];
  const byName = new Map(workspaces.map((workspace) => [workspace.name, workspace]));
  const out: DockTab[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const parsed = parseTabKey(key);
    let tab: DockTab | null = null;
    if (parsed.kind === "link" && parsed.target === "desk") {
      tab = {
        key: "desk",
        label: "Desk",
        icon: "home",
        href: "/desk",
        external: false,
        exact: true,
        link: false,
      };
    } else if (parsed.kind === "workspace") {
      const workspace = byName.get(parsed.target);
      tab = workspace === undefined ? null : workspaceTab(workspace);
    } else if (parsed.kind === "link" && byName.has(parsed.target)) {
      tab = workspaceTab(byName.get(parsed.target)!);
    } else if (parsed.kind === "doctype") {
      tab = globalDoctypeTab(parsed.target, key, workspaces);
    } else if (parsed.kind === "route") {
      tab = {
        key,
        label: humanizeRoute(parsed.target),
        icon: "link",
        href: parsed.target,
        external: false,
        exact: false,
        link: false,
      };
    } else if (parsed.kind === "url") {
      tab = {
        key,
        label: urlLabel(parsed.target),
        icon: "external-link",
        href: parsed.target,
        external: true,
        exact: false,
        link: false,
      };
    }
    if (tab !== null && !seen.has(tab.href)) {
      seen.add(tab.href);
      out.push(tab);
    }
  }
  return out;
}

function workspaceTab(workspace: Workspace): DockTab {
  return {
    key: workspace.name,
    label: workspace.label,
    icon: workspace.icon ?? "grid",
    href: workspaceOpenRoute(workspace),
    external: false,
    exact: false,
    link: false,
  };
}

/**
 * Resolve a `doctype:` key for the global bar. A `module/doctype` target builds
 * the global route; a bare name reuses a workspace link that exposes it, so the
 * tab keeps that workspace's filters and label.
 */
function globalDoctypeTab(
  target: string,
  key: string,
  workspaces: readonly Workspace[],
): DockTab | null {
  const [first, second] = target.split("/").map((part) => part.trim());
  const doctype = (second ?? first) ?? "";
  if (doctype === "") {
    return null;
  }
  for (const workspace of workspaces) {
    const item = leafItems(workspace.items).find(
      (entry) => (entry.doctype ?? "").toLowerCase() === doctype.toLowerCase(),
    );
    if (item !== undefined && item.route !== null && item.route !== "") {
      return {
        key,
        label: item.label || doctype,
        icon: item.icon ?? "file",
        href: item.route,
        external: false,
        exact: false,
        link: false,
      };
    }
  }
  if (second === undefined || first === undefined || first === "") {
    return null;
  }
  return {
    key,
    label: doctype,
    icon: "file",
    href: `/desk/${encodeURIComponent(first)}/${encodeURIComponent(doctype)}`,
    external: false,
    exact: false,
    link: false,
  };
}

/* -------------------------------------------------------------------------- */
/* Installation defaults                                                      */
/* -------------------------------------------------------------------------- */

/** Fired after an installation save so a mounted bar refetches the defaults. */
export const MOBILE_NAVIGATION_EVENT = "ferris:mobile-navigation";

let cached: MobileTabsOverride | null = null;
let inFlight: Promise<MobileTabsOverride | null> | null = null;

/** Forget the cached installation defaults (after an admin save). */
export function invalidateMobileNavigation(): void {
  cached = null;
  inFlight = null;
}

/** `GET /api/single/Mobile Navigation`; `null` when it cannot be read. */
export async function fetchMobileNavigation(): Promise<MobileTabsOverride | null> {
  if (cached !== null) {
    return cached;
  }
  if (inFlight !== null) {
    return inFlight;
  }
  const request = requestMobileNavigation();
  inFlight = request;
  try {
    const value = await request;
    if (value !== null && inFlight === request) {
      cached = value;
    }
    return value;
  } finally {
    if (inFlight === request) {
      inFlight = null;
    }
  }
}

async function requestMobileNavigation(): Promise<MobileTabsOverride | null> {
  const outcome: FetchOutcome = await apiGet("/api/single/Mobile%20Navigation");
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return null;
  }
  if (outcome.body === null || typeof outcome.body !== "object" || Array.isArray(outcome.body)) {
    return null;
  }
  const body = outcome.body as Record<string, unknown>;
  const global = parseMobileTabs(body.global_tabs);
  const workspaces = parseMobileTabs(body.workspace_tabs);
  return {
    ...(global.global === undefined ? {} : { global: global.global }),
    ...(workspaces.workspaces === undefined ? {} : { workspaces: workspaces.workspaces }),
  };
}

/** Save the installation defaults (System Manager; the server enforces it). */
export async function saveMobileNavigation(
  config: MobileTabsConfig,
): Promise<boolean> {
  const outcome = await apiPostSingle({
    global_tabs: JSON.stringify(config.global),
    workspace_tabs: JSON.stringify(config.workspaces),
  });
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return false;
  }
  invalidateMobileNavigation();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(MOBILE_NAVIGATION_EVENT));
  }
  return true;
}

async function apiPostSingle(body: Record<string, string>): Promise<FetchOutcome> {
  return apiRequest({
    method: "PUT",
    path: "/api/single/Mobile%20Navigation",
    body,
  });
}
