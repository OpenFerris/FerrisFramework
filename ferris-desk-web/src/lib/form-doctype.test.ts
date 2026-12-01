import { describe, expect, it } from "vitest";

import {
  actionKind,
  actionLabel,
  availableViews,
  labelFields,
  metaFlag,
  readActions,
  readConnections,
  selfLinkFields,
  visibleActions,
} from "./form-doctype";

describe("DocType actions", () => {
  const meta = {
    actions: [
      {
        name: "a1",
        label: "Open report",
        action_type: "Route",
        action: "/desk/Build/Task",
        hidden: false,
      },
      {
        name: "a2",
        label: "",
        action_type: "Server Action",
        action: "myapp.tasks.close",
        hidden: false,
      },
      {
        name: "a3",
        label: "Hidden",
        action_type: "Route",
        action: "/x",
        hidden: true,
      },
      {
        name: "a4",
        label: "Widget",
        action_type: "Widget",
        action: "crm/task-card",
        hidden: false,
      },
    ],
  };

  it("keeps hidden rows in the raw list and filters them for the UI", () => {
    expect(readActions(meta)).toHaveLength(4);
    expect(visibleActions(meta).map((action) => action.name)).toEqual([
      "a1",
      "a2",
      "a4",
    ]);
  });

  it("classifies route, method and widget rows like the reference", () => {
    expect(actionKind(readActions(meta)[0]!)).toEqual({
      kind: "route",
      href: "/desk/Build/Task",
    });
    expect(actionKind(readActions(meta)[1]!)).toEqual({
      kind: "method",
      name: "myapp.tasks.close",
    });
    expect(actionKind(readActions(meta)[3]!)).toEqual({
      kind: "widget",
      app: "crm",
      widget: "task-card",
    });
  });

  it("labels a row by its own text, else by what it invokes", () => {
    const [first, second] = readActions(meta);
    expect(actionLabel(first!)).toBe("Open report");
    expect(actionLabel(second!)).toBe("myapp.tasks.close");
  });
});

describe("connections", () => {
  it("reads the server's grouped payload", () => {
    const groups = readConnections({
      connections: [
        {
          link_doctype: "Task",
          link_fieldname: "project",
          group: "Work",
          count: 2,
          documents: [
            { name: "T-1", title: "First" },
            { name: "T-2", title: null },
            { title: "no name" },
          ],
        },
      ],
    });
    expect(groups).toEqual([
      {
        linkDoctype: "Task",
        linkFieldname: "project",
        group: "Work",
        count: 2,
        documents: [
          { name: "T-1", title: "First" },
          { name: "T-2", title: null },
        ],
      },
    ]);
  });

  it("treats a missing payload as no connections", () => {
    expect(readConnections(null)).toEqual([]);
    expect(readConnections({})).toEqual([]);
  });
});

describe("effective metadata", () => {
  const meta = {
    name: "Task",
    in_kanban: true,
    in_calendar: true,
    in_tree_view: true,
    in_gantt: false,
    in_report_view: false,
    fields: [
      { fieldname: "title", fieldtype: "Data", label: "Title" },
      { fieldname: "section", fieldtype: "Section Break" },
      { fieldname: "parent_task", fieldtype: "Link", options: "Task", label: "Parent" },
      { fieldname: "project", fieldtype: "Link", options: "Project" },
      { fieldname: "progress", fieldtype: "Percent" },
      { fieldname: "global", fieldtype: "Data", in_global_search: true, permlevel: 2 },
    ],
  };

  it("derives the view tabs from the declaration, not a hardcoded list", () => {
    expect(availableViews(meta)).toEqual(["list", "kanban", "calendar", "tree"]);
    expect(availableViews({})).toEqual(["list"]);
  });

  it("offers only label-capable fields and self links", () => {
    expect(labelFields(meta).map((option) => option.name)).toEqual([
      "title",
      "parent_task",
      "project",
      "progress",
      "global",
    ]);
    expect(selfLinkFields(meta).map((option) => option.name)).toEqual([
      "parent_task",
    ]);
  });

  it("reads advanced flags and numbers defensively", () => {
    expect(metaFlag(meta, "global", "in_global_search")).toBe(true);
    expect(metaFlag(meta, "global", "mask")).toBe(false);
    expect(metaFlag(meta, "missing", "mask")).toBe(false);
  });
});
