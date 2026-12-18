import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DeskIcon } from "@/app/types";
import {
  fetchNavigation,
  invalidateNavigation,
  workspaceCollectionRoute,
  workspaceDocumentRoute,
  routeIsActive,
  workspaceGroups,
  workspacePageName,
  workspacePageRoute,
  type Workspace,
} from "./modules";

function workspace(name: string): Workspace {
  return { name, label: name, module: name, icon: null, items: [], dashboard: null, defaultRoute: null };
}

function workspaceIcon(name: string): DeskIcon {
  return { id: name, kind: "workspace", label: name, icon: null, items: [] };
}

function stubModules(status = 200): { calls: string[] } {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(
      JSON.stringify({
        icons: [],
        workspaces: [{ name: "Desk", label: "Desk", module: "Desk", items: [] }],
      }),
      { status },
    );
  });
  return { calls };
}

beforeEach(() => {
  invalidateNavigation();
});

afterEach(() => {
  vi.unstubAllGlobals();
  invalidateNavigation();
});

describe("fetchNavigation", () => {
  it("shares one /api/modules request between concurrent readers", async () => {
    const stub = stubModules();
    const [shell, desktop, calendar] = await Promise.all([
      fetchNavigation(),
      fetchNavigation(),
      fetchNavigation(),
    ]);

    expect(stub.calls).toEqual(["/api/modules"]);
    expect(shell?.workspaces[0]?.name).toBe("Desk");
    expect(desktop).toEqual(shell);
    expect(calendar).toEqual(shell);
  });

  it("reuses the answer on a later route until it is invalidated", async () => {
    const stub = stubModules();

    await fetchNavigation();
    await fetchNavigation();
    expect(stub.calls).toHaveLength(1);

    invalidateNavigation();
    await fetchNavigation();
    expect(stub.calls).toHaveLength(2);
  });

  it("does not cache a failure, so the shell's retry reaches the server", async () => {
    const stub = stubModules(500);

    expect(await fetchNavigation()).toBeNull();
    expect(await fetchNavigation()).toBeNull();
    expect(stub.calls).toHaveLength(2);
  });
});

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

describe("workspace routes", () => {
  it("mounts the workspace page under /desk/workspace", () => {
    expect(workspacePageRoute("time tracking")).toBe("/desk/workspace/time%20tracking");
  });

  it("recognises the workspace on the page and its nested routes", () => {
    expect(workspacePageName("/desk/workspace/time_tracking")).toBe("time_tracking");
    expect(workspacePageName("/desk/workspace/time_tracking/Work%20Part")).toBe("time_tracking");
    expect(workspacePageName("/desk/workspace/time_tracking/Work%20Part/PT-1")).toBe(
      "time_tracking",
    );
    expect(workspacePageName("/desk/time_tracking/Work%20Part")).toBeNull();
  });

  it("keeps the collection mode in the query, not in a path segment", () => {
    expect(workspaceCollectionRoute("time_tracking", "Work Part")).toBe(
      "/desk/workspace/time_tracking/Work%20Part",
    );
    expect(workspaceCollectionRoute("time_tracking", "Work Part", "kanban")).toBe(
      "/desk/workspace/time_tracking/Work%20Part?view=kanban",
    );
    expect(workspaceCollectionRoute("time_tracking", "Work Part", "list")).toBe(
      "/desk/workspace/time_tracking/Work%20Part?view=list",
    );
    expect(workspaceDocumentRoute("time_tracking", "Work Part", "PT-1")).toBe(
      "/desk/workspace/time_tracking/Work%20Part/PT-1",
    );
  });
});

describe("routeIsActive", () => {
  it("ignores a link's query when comparing paths", () => {
    expect(
      routeIsActive(
        "/desk/workspace/payroll/Work Part",
        "/desk/workspace/payroll/Work Part?filters=%5B%5D",
      ),
    ).toBe(true);
    expect(routeIsActive("/desk/workspace/payroll/Work Part/PT-1", "/desk/workspace/payroll/Work Part")).toBe(true);
    expect(routeIsActive("/desk/workspace/payroll/Payslip", "/desk/workspace/payroll/Work Part")).toBe(false);
  });

  it("matches a percent-encoded address to the readable navigation route", () => {
    expect(
      routeIsActive(
        "/desk/workspace/payroll/Work%20Part/PT-1",
        "/desk/workspace/payroll/Work Part",
      ),
    ).toBe(true);
    expect(
      routeIsActive("/desk/workspace/payroll/Work%20Part", "/desk/workspace/payroll/Work Part"),
    ).toBe(true);
  });
});
