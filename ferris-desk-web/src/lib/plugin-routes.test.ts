import { describe, expect, it } from "vitest";

import type { AppUi, Dashboard, WebsiteRoute } from "@/components/dashboard/model";
import {
  declaredBarePath,
  findDashboard,
  findWebsiteRoute,
  resolvePluginRoute,
  routeMatches,
} from "./plugin-routes";

function app(owner: string): AppUi {
  return { owner, extensions: [], dashboards: [], widgets: [] };
}

function dashboard(id: string, route: string): Dashboard {
  return { id, label: id, route, default: false, widgets: [] };
}

function website(routes: WebsiteRoute[]): { routes: WebsiteRoute[] } {
  return { routes };
}

describe("routeMatches", () => {
  it("matches by segment shape, not string equality", () => {
    expect(routeMatches("/status", "/status")).toBe(true);
    expect(routeMatches("/blog/:slug", "/blog/hoy")).toBe(true);
    expect(routeMatches("/status/", "/status")).toBe(true);
    expect(routeMatches("/blog/:slug", "/blog/hoy/extra")).toBe(false);
    expect(routeMatches("/blog/:slug", "/docs/hoy")).toBe(false);
    expect(routeMatches("/", "/")).toBe(true);
    expect(routeMatches("/", "/status")).toBe(false);
  });
});

describe("dashboard resolution", () => {
  it("finds a dashboard by its exact declared route", () => {
    const apps = [app("a")];
    apps[0]!.dashboards.push(dashboard("ops", "/ops"));
    apps[0]!.dashboards.push(dashboard("routeless", ""));

    expect(findDashboard(apps, "/ops")?.dashboard.id).toBe("ops");
    expect(findDashboard(apps, "/nope")).toBeNull();
    expect(findDashboard(apps, "/routeless")).toBeNull();
    expect(findDashboard(apps, "")).toBeNull();
  });

  it("does not let a dashboard swallow a website pattern", () => {
    const apps = [app("a")];
    apps[0]!.dashboards.push(dashboard("ops", "/ops"));
    apps[0]!.website = website([
      { path: "/ops/:id", component: "ops-detail", type: "page" },
    ]);

    expect(resolvePluginRoute(apps, "/ops").kind).toBe("dashboard");
    expect(resolvePluginRoute(apps, "/ops/7").kind).toBe("website");
  });
});

describe("website resolution", () => {
  it("finds a parameterised route and its owner", () => {
    const apps = [app("site")];
    apps[0]!.website = website([
      { path: "/blog/:slug", component: "blog-post", type: "page" },
    ]);

    const found = findWebsiteRoute(apps, "/blog/hola");
    expect(found?.owner).toBe("site");
    expect(found?.route.component).toBe("blog-post");
    expect(findWebsiteRoute(apps, "/blog")).toBeNull();
    expect(findWebsiteRoute(apps, "/nothing")).toBeNull();
  });

  it("falls through to `none` for a real 404", () => {
    expect(resolvePluginRoute([], "/x").kind).toBe("none");
    expect(resolvePluginRoute([app("a")], "/x").kind).toBe("none");
  });
});

describe("bare website routes", () => {
  it("marks only a `type: \"bare\"` route, by shape and case-insensitively", () => {
    const apps = [app("site")];
    apps[0]!.website = website([
      { path: "/canvas", component: "canvas-app", type: "bare" },
      { path: "/board/:id", component: "board", type: "BARE" },
      { path: "/blog/:slug", component: "blog-post", type: "page" },
    ]);

    expect(declaredBarePath(apps, "/canvas")).toBe(true);
    expect(declaredBarePath(apps, "/canvas/")).toBe(true);
    expect(declaredBarePath(apps, "/board/7")).toBe(true);
    expect(declaredBarePath(apps, "/blog/hoy")).toBe(false);
    expect(declaredBarePath(apps, "/status")).toBe(false);
    expect(declaredBarePath([], "/canvas")).toBe(false);
  });
});
