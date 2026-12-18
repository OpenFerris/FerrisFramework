/**
 * The module crumb follows the workspace the rail is showing, not the first
 * workspace in the feed that happens to declare the route's module. Two
 * workspaces may share a module, so this rule is pure and pinned here.
 */

import { describe, expect, it } from "vitest";

import { navLabels, toWorkspaces } from "@/lib/modules";

import { trail } from "./crumbs";

const shared = {
  kind: "doctype",
  label: "Item",
  doctype: "Item",
  route: "/desk/Selling/Item",
};

const workspaces = toWorkspaces([
  { name: "sales", label: "Sales", module: "Selling", items: [shared] },
  { name: "ops", label: "Operations", module: "Selling", items: [shared] },
  {
    name: "build",
    label: "Build",
    module: "Build",
    items: [{ kind: "doctype", label: "Task", doctype: "Task", route: "/desk/Build/Task" }],
  },
]);

const labels = navLabels(workspaces);

describe("trail", () => {
  it("labels the module with the active workspace", () => {
    expect(trail("/desk/Selling/Item", labels, workspaces[1]!)[1]?.label).toBe(
      "Operations",
    );
    expect(trail("/desk/Selling/Item", labels, workspaces[0]!)[1]?.label).toBe("Sales");
  });

  it("falls back to the feed's module label without an active workspace", () => {
    expect(trail("/desk/Selling/Item", labels)[1]?.label).toBe("Sales");
    // An active workspace from another module cannot rename this route.
    expect(trail("/desk/Selling/Item", labels, workspaces[2]!)[1]?.label).toBe("Sales");
  });
});
