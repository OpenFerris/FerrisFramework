/**
 * App-declared routes: dashboards and website pages.
 *
 * The Solid counterpart of `ferris-web/src/views/plugin_page.rs`. The Desk's
 * catch-all route hands every unclaimed path to these pure resolvers, so the
 * decision can be unit-tested without a router or a DOM:
 *
 *   1. an **exact** dashboard `route` wins (a dashboard with an empty route is
 *      unreachable, never a catch-all);
 *   2. then a website route matched by shape (`:segment` matches one segment);
 *   3. otherwise the path is a real 404.
 *
 * `declaredBarePath` is the same bare check the reference's `DeskApp` reads to
 * drop the sidebar and top bar for a `type: "bare"` website route.
 */

import type { AppUi, Dashboard, WebsiteRoute } from "@/components/dashboard/model";

export type PluginRoute =
  | { kind: "none" }
  | { kind: "dashboard"; owner: string; dashboard: Dashboard }
  | { kind: "website"; owner: string; route: WebsiteRoute };

/** Split a path into its significant segments (leading/trailing/doubled `/` ignored). */
function segments(value: string): string[] {
  return value.split("/").filter((part) => part !== "");
}

/**
 * `/blog/:slug` matches `/blog/hoy`: a `:param` segment swallows exactly one
 * value, every other segment must be byte-equal.
 */
export function routeMatches(pattern: string, path: string): boolean {
  const declared = segments(pattern);
  const actual = segments(path);
  return (
    declared.length === actual.length &&
    declared.every((param, index) => param.startsWith(":") || param === actual[index])
  );
}

/** The first dashboard whose declared route is exactly `path`. */
export function findDashboard(
  apps: readonly AppUi[],
  path: string,
): { owner: string; dashboard: Dashboard } | null {
  for (const app of apps) {
    for (const dashboard of app.dashboards) {
      if (dashboard.route !== "" && dashboard.route === path) {
        return { owner: app.owner, dashboard };
      }
    }
  }
  return null;
}

/** The first website route matching `path`, with the app that published it. */
export function findWebsiteRoute(
  apps: readonly AppUi[],
  path: string,
): { owner: string; route: WebsiteRoute } | null {
  for (const app of apps) {
    for (const route of app.website?.routes ?? []) {
      if (routeMatches(route.path, path)) {
        return { owner: app.owner, route };
      }
    }
  }
  return null;
}

/** Dashboard first, then website patterns, then `none` (a real 404). */
export function resolvePluginRoute(apps: readonly AppUi[], path: string): PluginRoute {
  const dashboard = findDashboard(apps, path);
  if (dashboard !== null) {
    return { kind: "dashboard", ...dashboard };
  }
  const website = findWebsiteRoute(apps, path);
  if (website !== null) {
    return { kind: "website", ...website };
  }
  return { kind: "none" };
}

/**
 * Whether `path` resolves to a website route that asked to own the whole
 * viewport (`type: "bare"`, case-insensitive). Shape matching means a bare
 * `:param` route is bare for every concrete path it resolves.
 */
export function declaredBarePath(apps: readonly AppUi[], path: string): boolean {
  return apps.some((app) =>
    (app.website?.routes ?? []).some(
      (route) => route.type.toLowerCase() === "bare" && routeMatches(route.path, path),
    ),
  );
}
