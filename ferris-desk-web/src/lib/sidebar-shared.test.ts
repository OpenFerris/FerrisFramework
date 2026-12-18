import { describe, expect, it } from "vitest";

import type { Workspace, WorkspaceItem } from "./modules";
import { sharedModuleSection, moduleLabel, workspaceDestination } from "./sidebar-shared";

function item(route: string | null, children: WorkspaceItem[] = []): WorkspaceItem {
  return {
    name: route ?? "group",
    label: route ?? "group",
    kind: children.length > 0 ? "group" : "doctype",
    doctype: null,
    icon: null,
    route,
    href: null,
    open_in_new_tab: false,
    children,
  };
}

function workspace(
  name: string,
  module: string,
  options: { label?: string; icon?: string | null; items?: WorkspaceItem[] } = {},
): Workspace {
  return {
    name,
    label: options.label ?? name,
    module,
    icon: options.icon ?? null,
    items: options.items ?? [item(`/desk/${name}`)],
    dashboard: null,
    defaultRoute: null,
  };
}

describe("sharedModuleSection", () => {
  it("lists the sibling workspaces of the active workspace's module", () => {
    const section = sharedModuleSection(
      [
        workspace("selling", "Selling", { label: "Selling", icon: "ShoppingCart" }),
        workspace("selling-settings", "Selling", { label: "Selling Settings" }),
        workspace("build", "Build"),
      ],
      "selling",
    );

    expect(section).toEqual({
      module: "Selling",
      entries: [
        {
          name: "selling-settings",
          label: "Selling Settings",
          icon: null,
          href: "/desk/workspace/selling-settings",
        },
      ],
    });
  });

  it("keeps every sibling in declared order and never repeats a name", () => {
    const section = sharedModuleSection(
      [
        workspace("selling", "Selling"),
        workspace("orders", "Selling"),
        workspace("settings", "Selling"),
        workspace("orders", "Selling"),
      ],
      "selling",
    );

    expect(section?.entries.map((entry) => entry.name)).toEqual(["orders", "settings"]);
  });

  it("does not list the active workspace, even when it is the only one", () => {
    expect(sharedModuleSection([workspace("build", "Build")], "build")).toBeNull();
  });

  it("returns null when the active workspace is missing or has no module", () => {
    expect(sharedModuleSection([workspace("build", "Build")], "missing")).toBeNull();
    expect(sharedModuleSection([workspace("build", "  "), workspace("other", " ")], "build")).toBeNull();
  });

  it("compares modules trimmed and case-insensitively", () => {
    const section = sharedModuleSection(
      [workspace("build", "Build"), workspace("tools", " build ")],
      "build",
    );

    expect(section?.module).toBe("Build");
    expect(section?.entries.map((entry) => entry.name)).toEqual(["tools"]);
  });

  it("falls back to the name when a label is blank", () => {
    const section = sharedModuleSection(
      [workspace("build", "Build"), workspace("tools", "Build", { label: "  " })],
      "build",
    );

    expect(section?.entries[0]?.label).toBe("tools");
  });
});

describe("moduleLabel", () => {
  it("keeps a declared label as written", () => {
    expect(moduleLabel("Build")).toBe("Build");
    expect(moduleLabel("GEO")).toBe("GEO");
  });

  it("humanises an all-lowercase identifier", () => {
    expect(moduleLabel("selling")).toBe("Selling");
    expect(moduleLabel("hr_settings")).toBe("Hr Settings");
    expect(moduleLabel("my-module")).toBe("My Module");
    expect(moduleLabel("  ")).toBe("");
  });
});

describe("workspaceDestination", () => {
  it("opens the workspace's native page", () => {
    const workspaceWithGroup = workspace("selling", "Selling", {
      items: [
        item(null, [item("/desk/selling/Sales Order")]),
        item("/desk/selling/Customer"),
      ],
    });

    expect(workspaceDestination(workspaceWithGroup)).toBe("/desk/workspace/selling");
  });

  it("skips URL shortcuts", () => {
    const external: WorkspaceItem = {
      ...item(null),
      kind: "url",
      href: "https://example.com",
    };
    expect(workspaceDestination(workspace("docs", "Docs", { items: [external] }))).toBe(
      "/desk/workspace/docs",
    );
  });

  it("falls back to the canonical page when there is no internal route", () => {
    expect(workspaceDestination(workspace("docs", "Docs", { items: [] }))).toBe(
      "/desk/workspace/docs",
    );
  });

  it("encodes the workspace name in the fallback", () => {
    expect(workspaceDestination(workspace("my page", "Docs", { items: [] }))).toBe(
      "/desk/workspace/my%20page",
    );
  });
});
