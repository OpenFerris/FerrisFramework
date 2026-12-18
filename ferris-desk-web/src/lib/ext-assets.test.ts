import { describe, expect, it } from "vitest";

import type { AppUi } from "@/components/dashboard/model";
import {
  assetKind,
  assetUrl,
  assetUrls,
  isScriptAsset,
  isStylesheetAsset,
  stylesheetUrlsForOwners,
  withRevision,
} from "./ext-assets";

function app(owner: string, assets: string[]): AppUi {
  return { owner, dashboards: [], widgets: [], assets };
}

describe("assetUrl", () => {
  it("anchors the asset at the plugin route", () => {
    expect(assetUrl("test", "ui/task-actions.js")).toBe(
      "/plugins/test/asset/ui/task-actions.js",
    );
  });
});

describe("asset classification", () => {
  it("recognises only js/mjs/cjs and css", () => {
    expect(assetKind("ui/app.js")).toBe("script");
    expect(assetKind("ui/app.mjs")).toBe("script");
    expect(assetKind("ui/app.cjs")).toBe("script");
    expect(assetKind("ui/app.JS")).toBe("script");
    expect(assetKind("ui/app.css")).toBe("stylesheet");
    expect(assetKind("ui/app.css?v=1")).toBe("stylesheet");
    expect(isScriptAsset("ui/app.js")).toBe(true);
    expect(isStylesheetAsset("ui/app.css")).toBe(true);
  });

  it("skips unknown or extensionless assets", () => {
    expect(assetKind("img/logo.png")).toBeNull();
    expect(assetKind("README")).toBeNull();
    expect(assetKind("ui/.js")).toBeNull();
    expect(assetKind("")).toBeNull();
    expect(isScriptAsset("ui/app.css")).toBe(false);
    expect(isStylesheetAsset("ui/app.js")).toBe(false);
  });
});

describe("asset URLs", () => {
  it("dedupes in declaration order and drops non-loadable entries", () => {
    const apps = [
      app("app-a", ["ui/a.js", "ui/shared.css", "img/logo.png"]),
      app("app-b", ["ui/b.js"]),
      app("app-a", ["ui/a.js", "ui/new.js"]),
    ];
    expect(assetUrls(apps)).toEqual([
      "/plugins/app-a/asset/ui/a.js",
      "/plugins/app-a/asset/ui/shared.css",
      "/plugins/app-b/asset/ui/b.js",
      "/plugins/app-a/asset/ui/new.js",
    ]);
  });

  it("an app without assets declares nothing", () => {
    expect(assetUrls([app("app-a", [])])).toEqual([]);
    expect(assetUrls([])).toEqual([]);
  });

  it("scopes stylesheets to the declaring owners and only CSS", () => {
    const apps = [
      app("app-a", ["ui/a.js", "ui/a.css"]),
      app("app-b", ["ui/b.css"]),
      app("app-c", ["ui/c.css", "ui/c.css"]),
    ];
    expect(stylesheetUrlsForOwners(apps, ["app-a", "app-c"])).toEqual([
      "/plugins/app-a/asset/ui/a.css",
      "/plugins/app-c/asset/ui/c.css",
    ]);
    expect(stylesheetUrlsForOwners(apps, ["app-b"])).toEqual([
      "/plugins/app-b/asset/ui/b.css",
    ]);
    expect(stylesheetUrlsForOwners(apps, ["nope"])).toEqual([]);
    expect(stylesheetUrlsForOwners(apps, [])).toEqual([]);
  });
});

describe("withRevision", () => {
  it("appends a version query so a plugin reload is not cached", () => {
    expect(withRevision("/plugins/a/asset/ui/a.js", "abc123")).toBe(
      "/plugins/a/asset/ui/a.js?v=abc123",
    );
    expect(withRevision("/plugins/a/asset/ui/a.js?x=1", "abc123")).toBe(
      "/plugins/a/asset/ui/a.js?x=1&v=abc123",
    );
  });

  it("leaves the URL untouched without a revision", () => {
    expect(withRevision("/plugins/a/asset/ui/a.js", "")).toBe("/plugins/a/asset/ui/a.js");
    expect(withRevision("/plugins/a/asset/ui/a.js", "  ")).toBe(
      "/plugins/a/asset/ui/a.js",
    );
  });

  it("keeps a row's own content version", () => {
    expect(withRevision("/api/widgets/app/kpi/script.js?v=abc", "feed123")).toBe(
      "/api/widgets/app/kpi/script.js?v=abc",
    );
    expect(withRevision("/api/widgets/app/kpi/script.js?x=1&v=abc", "feed123")).toBe(
      "/api/widgets/app/kpi/script.js?x=1&v=abc",
    );
  });

  it("percent-encodes the revision", () => {
    expect(withRevision("/x.js", "a b")).toBe("/x.js?v=a%20b");
  });
});
