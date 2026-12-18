import { describe, expect, it } from "vitest";

import type { Workspace, WorkspaceItem, WorkspaceItemKind } from "./modules";
import {
  defaultWorkspaceTabs,
  globalTabs,
  leafItems,
  tabKey,
  workspaceTabItems,
} from "./mobile-tabs";
import { applySidebarPrefs } from "./sidebar-prefs";

function item(
  name: string,
  kind: WorkspaceItemKind = "doctype",
  children: WorkspaceItem[] = [],
): WorkspaceItem {
  return {
    name,
    label: name,
    kind: children.length > 0 ? "group" : kind,
    doctype: kind === "doctype" ? name : null,
    icon: null,
    route: kind === "route" ? `/desk/${name}` : null,
    href: null,
    open_in_new_tab: false,
    children,
  };
}

const workspace: Workspace = {
  name: "time_tracking",
  label: "Time Tracking",
  module: "solmec-app",
  icon: null,
  dashboard: "solmec-time",
  defaultRoute: null,
  items: [
    item("Dashboard", "route"),
    item("Work Part"),
    item("Hours report", "route"),
    item("Catalog", "group", [item("Client"), item("Project")]),
    item("Time Tracking Settings"),
  ],
};

describe("mobile tabs", () => {
  it("treats a group as its leaves, not as a tab", () => {
    expect(leafItems(workspace.items).map((entry) => entry.name)).toEqual([
      "Dashboard",
      "Work Part",
      "Hours report",
      "Client",
      "Project",
      "Time Tracking Settings",
    ]);
    expect(defaultWorkspaceTabs(workspace)).toEqual([
      "/desk/Dashboard",
      "Work Part",
      "/desk/Hours report",
      "Client",
    ]);
  });

  it("picks tabs from the links the sidebar overlay leaves visible", () => {
    const visible = applySidebarPrefs(workspace.items, {
      order: [],
      hidden: ["Dashboard", "Hours%20report", "Catalog", "Time%20Tracking%20Settings"],
      collapsed: [],
    });

    expect(leafItems(visible).map(tabKey)).toEqual(["Work Part"]);
    expect(
      workspaceTabItems(
        { ...workspace, items: visible },
        { global: [], workspaces: {} },
      ).map((tab) => tab.key),
    ).toEqual(["Work Part"]);
  });

  it("drops a saved tab whose link is now hidden", () => {
    const visible = applySidebarPrefs(workspace.items, {
      order: [],
      hidden: ["Hours%20report"],
      collapsed: [],
    });

    expect(
      workspaceTabItems(
        { ...workspace, items: visible },
        {
          global: [],
          workspaces: { time_tracking: ["/desk/Hours report", "Work Part"] },
        },
      ).map((tab) => tab.key),
    ).toEqual(["Work Part"]);
  });

  it("resolves DocTypes, routes and URLs added by hand", () => {
    const tabs = workspaceTabItems(workspace, {
      global: [],
      workspaces: {
        time_tracking: [
          "doctype:Invoice",
          "route:/desk/settings",
          "url:https://example.com/docs",
        ],
      },
    });
    expect(tabs.map((tab) => [tab.key, tab.href, tab.external, tab.link])).toEqual([
      [
        "doctype:Invoice",
        "/desk/workspace/time_tracking/Invoice",
        false,
        false,
      ],
      ["route:/desk/settings", "/desk/settings", false, false],
      ["url:https://example.com/docs", "https://example.com/docs", true, false],
    ]);
  });

  it("accepts routes and URLs in the global bar and keeps Home first", () => {
    const tabs = globalTabs([workspace], {
      global: ["route:/settings", "url:https://example.com", "time_tracking"],
      workspaces: {},
    });
    expect(tabs.map((tab) => [tab.key, tab.href, tab.external])).toEqual([
      ["desk", "/desk", false],
      ["route:/settings", "/settings", false],
      ["url:https://example.com", "https://example.com", true],
      ["time_tracking", "/desk/workspace/time_tracking", false],
    ]);
  });
});
