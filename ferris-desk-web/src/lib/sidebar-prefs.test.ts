import { describe, expect, it } from "vitest";

import type { WorkspaceItem, WorkspaceItemKind } from "./modules";
import {
  applySidebarPrefs,
  emptySidebarPrefs,
  moveSidebarItem,
  parseSidebarPrefs,
  resetSidebarWorkspace,
  serializeSidebarPrefs,
  setSidebarItemHidden,
  setSidebarSectionCollapsed,
  sidebarGroupIds,
  sidebarItemId,
  sidebarRows,
  toggleSidebarItemHidden,
  withWorkspaceSidebarPrefs,
  workspaceSidebarPrefs,
} from "./sidebar-prefs";

function item(
  name: string,
  children: WorkspaceItem[] = [],
  kind: WorkspaceItemKind = children.length > 0 ? "group" : "doctype",
): WorkspaceItem {
  return {
    name,
    label: name,
    kind,
    doctype: kind === "doctype" ? name : null,
    icon: null,
    route: `/desk/${name}`,
    href: null,
    open_in_new_tab: false,
    children,
  };
}

function prefsFor(order: string[] = [], hidden: string[] = [], collapsed: string[] = []) {
  return { order, hidden, collapsed };
}

function names(items: readonly WorkspaceItem[]): string[] {
  return items.map((entry) => entry.name);
}

const navigation = [
  item("alpha"),
  item("beta"),
  item("section", [item("one"), item("two")]),
  item("gamma"),
];

describe("sidebarItemId", () => {
  it("builds a path that survives a reorder", () => {
    expect(sidebarItemId("", navigation[0] as WorkspaceItem)).toBe("alpha");
    expect(
      sidebarItemId("section", (navigation[2] as WorkspaceItem).children[0] as WorkspaceItem),
    ).toBe("section/one");
  });

  it("encodes a name so a slash cannot forge a path", () => {
    expect(sidebarItemId("", item("a/b"))).toBe("a%2Fb");
  });
});

describe("applySidebarPrefs", () => {
  it("reorders top-level entries and nested entries", () => {
    const applied = applySidebarPrefs(
      navigation,
      prefsFor(["gamma", "alpha", "section/two", "section/one", "beta"]),
    );
    expect(names(applied)).toEqual(["gamma", "alpha", "beta", "section"]);
    const section = applied.find((entry) => entry.name === "section");
    expect(names(section?.children ?? [])).toEqual(["two", "one"]);
  });

  it("appends new entries after the entries the user placed", () => {
    const applied = applySidebarPrefs(
      [...navigation, item("delta")],
      prefsFor(["gamma", "alpha", "beta", "section/one", "section/two"]),
    );
    expect(names(applied)).toEqual(["gamma", "alpha", "beta", "section", "delta"]);
  });

  it("ignores stale ids instead of dropping real entries", () => {
    const applied = applySidebarPrefs(
      navigation,
      prefsFor(["deleted", "beta", "alpha"], ["also-deleted"]),
    );
    expect(names(applied)).toEqual(["beta", "alpha", "section", "gamma"]);
  });

  it("hides entries and their subtrees", () => {
    const applied = applySidebarPrefs(navigation, prefsFor([], ["section"]));
    expect(names(applied)).toEqual(["alpha", "beta", "gamma"]);
    expect(applied.some((entry) => entry.children.length > 0)).toBe(false);
  });

  it("does not mutate the server navigation", () => {
    const before = JSON.stringify(navigation);
    applySidebarPrefs(navigation, prefsFor(["gamma", "alpha"], ["beta"]));
    expect(JSON.stringify(navigation)).toBe(before);
  });
});

describe("hide and show", () => {
  it("round-trips an entry through the hidden set", () => {
    const hidden = setSidebarItemHidden(prefsFor(), "beta", true);
    expect(applySidebarPrefs(navigation, hidden).map((entry) => entry.name)).toEqual([
      "alpha",
      "section",
      "gamma",
    ]);
    const shown = toggleSidebarItemHidden(hidden, "beta");
    expect(shown.hidden).toEqual([]);
    expect(applySidebarPrefs(navigation, shown).map((entry) => entry.name)).toEqual([
      "alpha",
      "beta",
      "section",
      "gamma",
    ]);
  });

  it("shows a nested entry again without touching the section", () => {
    const hidden = setSidebarItemHidden(prefsFor(), "section/one", true);
    const section = applySidebarPrefs(navigation, hidden).find(
      (entry) => entry.name === "section",
    );
    expect(names(section?.children ?? [])).toEqual(["two"]);
  });
});

describe("moveSidebarItem", () => {
  it("moves a top-level entry down one place", () => {
    const moved = moveSidebarItem(navigation, prefsFor(), "alpha", 1);
    expect(applySidebarPrefs(navigation, moved).map((entry) => entry.name)).toEqual([
      "beta",
      "alpha",
      "section",
      "gamma",
    ]);
  });

  it("moves a nested entry up one place without leaving its section", () => {
    const moved = moveSidebarItem(navigation, prefsFor(), "section/two", -1);
    const section = applySidebarPrefs(navigation, moved).find(
      (entry) => entry.name === "section",
    );
    expect(names(section?.children ?? [])).toEqual(["two", "one"]);
  });

  it("does nothing at an edge", () => {
    const moved = moveSidebarItem(navigation, prefsFor(), "alpha", -1);
    expect(moved.order).toEqual([]);
    const last = moveSidebarItem(navigation, prefsFor(), "gamma", 1);
    expect(last.order).toEqual([]);
  });

  it("moves a section past a top-level entry without reordering its children", () => {
    const moved = moveSidebarItem(navigation, prefsFor(), "section", 1);
    const applied = applySidebarPrefs(navigation, moved);
    expect(applied.map((entry) => entry.name)).toEqual([
      "alpha",
      "beta",
      "gamma",
      "section",
    ]);
    const section = applied.find((entry) => entry.name === "section");
    expect(names(section?.children ?? [])).toEqual(["one", "two"]);
  });
});

describe("sections", () => {
  it("records and clears a collapsed section", () => {
    const collapsed = setSidebarSectionCollapsed(prefsFor(), "section", true);
    expect(collapsed.collapsed).toEqual(["section"]);
    expect(setSidebarSectionCollapsed(collapsed, "section", false).collapsed).toEqual([]);
  });

  it("lists every group id in the declared tree", () => {
    expect(sidebarGroupIds(navigation)).toEqual(["section"]);
  });

  it("exposes rows in applied order, hidden entries included", () => {
    const rows = sidebarRows(
      navigation,
      prefsFor(["gamma", "alpha", "beta"], ["section/two"]),
    );
    expect(rows.map((row) => row.id)).toEqual([
      "gamma",
      "alpha",
      "beta",
      "section",
      "section/one",
      "section/two",
    ]);
    expect(rows.find((row) => row.id === "section/two")?.hidden).toBe(true);
    expect(rows.find((row) => row.id === "section/one")?.index).toBe(0);
  });
});

describe("stored shape", () => {
  it("round-trips through serialize/parse", () => {
    const prefs = withWorkspaceSidebarPrefs(
      emptySidebarPrefs(),
      "Operations",
      prefsFor(["beta", "alpha"], ["gamma"], ["section"]),
    );
    expect(parseSidebarPrefs(serializeSidebarPrefs(prefs))).toEqual(prefs);
  });

  it("treats corrupt or future data as no customization", () => {
    expect(parseSidebarPrefs("{not json")).toEqual(emptySidebarPrefs());
    expect(parseSidebarPrefs('{"version":99,"workspaces":{}}')).toEqual(
      emptySidebarPrefs(),
    );
    expect(parseSidebarPrefs('{"version":1,"workspaces":{"a":null}}')).toEqual(
      emptySidebarPrefs(),
    );
  });

  it("normalizes duplicates and non-string ids", () => {
    const parsed = parseSidebarPrefs(
      '{"version":1,"workspaces":{"a":{"order":["x","x",2,""],"hidden":"nope","collapsed":["s"]}}}',
    );
    expect(parsed.workspaces.a).toEqual({
      order: ["x"],
      hidden: [],
      collapsed: ["s"],
    });
  });

  it("returns an empty overlay for a workspace without preferences", () => {
    expect(workspaceSidebarPrefs(emptySidebarPrefs(), "Operations")).toEqual(
      prefsFor(),
    );
  });
});

describe("reset", () => {
  it("removes only the named workspace overlay", () => {
    const prefs = withWorkspaceSidebarPrefs(
      withWorkspaceSidebarPrefs(
        emptySidebarPrefs(),
        "Operations",
        prefsFor(["b", "a"]),
      ),
      "Sales",
      prefsFor(["z"]),
    );
    const reset = resetSidebarWorkspace(prefs, "Operations");
    expect(reset.workspaces.Operations).toBeUndefined();
    expect(reset.workspaces.Sales).toEqual(prefsFor(["z"]));
    expect(applySidebarPrefs(navigation, reset.workspaces.Operations).map((entry) => entry.name)).toEqual(
      ["alpha", "beta", "section", "gamma"],
    );
  });

  it("is a no-op for an unknown workspace", () => {
    const prefs = emptySidebarPrefs();
    expect(resetSidebarWorkspace(prefs, "Missing")).toBe(prefs);
  });
});
