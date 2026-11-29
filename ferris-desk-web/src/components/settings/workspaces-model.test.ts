import { describe, expect, it } from "vitest";

import type { DeskModule, DeskSidebarEntry } from "@/app/types";
import {
  WORKSPACE_FORM_FALLBACK,
  canManageWorkspaces,
  parseWorkspacePages,
  workspaceFormBase,
  workspaceFormRoute,
  workspaceVisibility,
  type WorkspacePageRow,
} from "./workspaces-model";

function row(overrides: Partial<WorkspacePageRow> = {}): WorkspacePageRow {
  return {
    name: "build",
    label: "Build",
    module: "Build",
    icon: null,
    kind: "Workspace",
    standard: false,
    public: false,
    for_user: null,
    roles: [],
    sequence_id: 0,
    hidden: false,
    parent_page: null,
    ...overrides,
  };
}

function link(route: string, children: DeskSidebarEntry[] = []): DeskSidebarEntry {
  return { kind: "doctype", label: "Workspace", doctype: "Workspace", route, items: children };
}

function group(children: DeskSidebarEntry[]): DeskSidebarEntry {
  return { kind: "group", label: "Views", items: children };
}

describe("parseWorkspacePages", () => {
  it("reads the page flags and keeps the server's order", () => {
    const rows = parseWorkspacePages([
      {
        name: "build",
        label: "Build",
        module: "Build",
        standard: true,
        public: true,
        sequence_id: 2,
        roles: ["Desk User", " "],
      },
      { name: "notes", label: "", kind: "Link", hidden: true },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      name: "build",
      label: "Build",
      module: "Build",
      icon: null,
      kind: "Workspace",
      standard: true,
      public: true,
      for_user: null,
      roles: ["Desk User"],
      sequence_id: 2,
      hidden: false,
      parent_page: null,
    });
    // A missing label and kind fall back to the name and `Workspace`.
    expect(rows[1]?.label).toBe("notes");
    expect(rows[1]?.kind).toBe("Link");
    expect(rows[1]?.hidden).toBe(true);
  });

  it("drops rows that cannot be addressed and non-array bodies", () => {
    expect(parseWorkspacePages(null)).toEqual([]);
    expect(parseWorkspacePages({ workspaces: [] })).toEqual([]);
    expect(parseWorkspacePages([{ label: "No name" }, 7])).toEqual([]);
  });
});

describe("workspaceVisibility", () => {
  it("prefers the owner over every wider audience", () => {
    expect(
      workspaceVisibility(row({ for_user: "ana", public: true, roles: ["Desk User"] })),
    ).toEqual({ kind: "for_user", user: "ana" });
  });

  it("reads public, then roles, then the restricted default", () => {
    expect(workspaceVisibility(row({ public: true }))).toEqual({ kind: "public" });
    expect(workspaceVisibility(row({ roles: ["Desk User", "System Manager"] }))).toEqual({
      kind: "roles",
      roles: ["Desk User", "System Manager"],
    });
    expect(workspaceVisibility(row())).toEqual({ kind: "none" });
  });
});

describe("canManageWorkspaces", () => {
  it("accepts the two workspace administrator roles", () => {
    expect(canManageWorkspaces(["System Manager"])).toBe(true);
    expect(canManageWorkspaces(["Administrator"])).toBe(true);
    expect(canManageWorkspaces(["Desk User", " Administrator "])).toBe(true);
  });

  it("does not treat a desk role as an administrator", () => {
    expect(canManageWorkspaces(["Desk User", "Workspace Manager"])).toBe(false);
    expect(canManageWorkspaces([])).toBe(false);
  });
});

describe("workspaceFormBase", () => {
  it("finds the Workspace DocType link inside a group", () => {
    const pages: DeskModule[] = [
      { name: "build", label: "Build", module: "Build", items: [group([link("/desk/Build/Workspace/")])] },
    ];

    expect(workspaceFormBase(pages)).toBe("/desk/Build/Workspace");
  });

  it("falls back when no layout links the Workspace DocType", () => {
    expect(workspaceFormBase([])).toBe(WORKSPACE_FORM_FALLBACK);
    expect(
      workspaceFormBase([{ name: "data", label: "Data", module: "Data", items: [] }]),
    ).toBe(WORKSPACE_FORM_FALLBACK);
  });
});

describe("workspaceFormRoute", () => {
  it("opens the new-document form when there is no name", () => {
    expect(workspaceFormRoute("/desk/Build/Workspace")).toBe("/desk/Build/Workspace/new");
    expect(workspaceFormRoute("/desk/Build/Workspace/", null)).toBe(
      "/desk/Build/Workspace/new",
    );
  });

  it("opens the existing document, encoding the name", () => {
    expect(workspaceFormRoute("/desk/Build/Workspace", "selling settings")).toBe(
      "/desk/Build/Workspace/selling%20settings",
    );
  });
});
