import { describe, expect, it } from "vitest";

import type { DeskIcon } from "@/app/types";
import { workspaceGroups, type Workspace } from "./modules";

function workspace(name: string): Workspace {
  return { name, label: name, module: name, icon: null, items: [] };
}

function workspaceIcon(name: string): DeskIcon {
  return { id: name, kind: "workspace", label: name, icon: null, items: [] };
}

describe("workspaceGroups", () => {
  it("follows the arranged folders and their member order", () => {
    const icons: DeskIcon[] = [
      {
        id: "ops",
        kind: "folder",
        label: "Operations",
        icon: "folder",
        color: "blue",
        items: [workspaceIcon("support"), workspaceIcon("sales")],
      },
      workspaceIcon("users"),
    ];
    const groups = workspaceGroups(icons, [
      workspace("users"),
      workspace("sales"),
      workspace("support"),
    ]);

    expect(groups.map((group) => group.folder?.id ?? null)).toEqual([
      "ops",
      null,
    ]);
    expect(groups[0]?.workspaces.map((entry) => entry.name)).toEqual([
      "support",
      "sales",
    ]);
    expect(groups[1]?.workspaces.map((entry) => entry.name)).toEqual(["users"]);
  });

  it("appends workspaces the arrangement does not mention", () => {
    const groups = workspaceGroups(
      [workspaceIcon("users")],
      [workspace("users"), workspace("support")],
    );
    expect(groups.map((group) => group.workspaces[0]?.name)).toEqual([
      "users",
      "support",
    ]);
  });

  it("keeps an empty folder visible instead of dropping it", () => {
    const groups = workspaceGroups(
      [{ id: "empty", kind: "folder", label: "Empty", items: [] }],
      [workspace("users")],
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]?.folder?.label).toBe("Empty");
    expect(groups[0]?.workspaces).toEqual([]);
    expect(groups[1]?.workspaces[0]?.name).toBe("users");
  });
});
