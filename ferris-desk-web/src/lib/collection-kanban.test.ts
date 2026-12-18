import { describe, expect, it } from "vitest";

import {
  EMPTY_COLUMN,
  columnLabel,
  kanbanColumns,
  moveBody,
  moveTargets,
  neighbour,
  readKanbanMeta,
  staleKanbanGroupField,
} from "./collection-kanban";
import type { Row } from "./rows";

const taskMeta = {
  name: "Task",
  module: "Projects",
  label: "Task",
  title_field: "subject",
  search_fields: ["subject"],
  read_only: false,
  fields: [
    { fieldname: "subject", fieldtype: "Data" },
    { fieldname: "status", fieldtype: "Select", options: "Open\nIn Progress\nDone" },
    { fieldname: "project", fieldtype: "Link", options: "Project" },
    { fieldname: "priority", fieldtype: "Select", options: "Low\nHigh" },
  ],
  kanban_group_field: "status",
  kanban_card_fields: ["priority"],
};

const row = (name: string, fields: Record<string, unknown> = {}): Row => ({ name, ...fields });

describe("readKanbanMeta", () => {
  it("reads the declared grouping field and keeps its options in order", () => {
    const meta = readKanbanMeta(taskMeta);
    expect(meta.group).toEqual({
      field: "status",
      options: ["Open", "In Progress", "Done"],
      movable: true,
    });
    expect(meta.titleField).toBe("subject");
    expect(meta.cardFields.map((field) => field.fieldname)).toEqual(["priority"]);
  });

  it("lets the URL's group_by win while it names a real field", () => {
    expect(readKanbanMeta(taskMeta, "project").group).toEqual({
      field: "project",
      options: [],
      movable: true,
    });
    expect(readKanbanMeta(taskMeta, "gone").group.field).toBe("status");
  });

  it("falls back to the first multi-value Select, then to docstatus", () => {
    const { kanban_group_field: _ignored, ...withoutDeclaration } = taskMeta;
    expect(readKanbanMeta(withoutDeclaration).group.field).toBe("status");

    const bare = {
      name: "Note",
      fields: [{ fieldname: "title", fieldtype: "Data" }],
    };
    expect(readKanbanMeta(bare)).toMatchObject({
      group: { field: "docstatus", options: ["draft", "submitted", "cancelled"], movable: false },
      titleField: "name",
    });
  });

  it("reports a declared grouping field the metadata dropped", () => {
    expect(staleKanbanGroupField(readKanbanMeta(taskMeta))).toBeNull();
    const stale = { ...taskMeta, kanban_group_field: "gone" };
    const meta = readKanbanMeta(stale);
    expect(meta.group.field).toBe("status");
    expect(staleKanbanGroupField(meta)).toBe("gone");
    expect(staleKanbanGroupField(readKanbanMeta({ name: "Note", fields: [] }))).toBeNull();
  });

  it("fills the cards from the list columns when none are declared", () => {
    const { kanban_card_fields: _cards, ...withoutCards } = taskMeta;
    const listed = {
      ...withoutCards,
      fields: withoutCards.fields.map((field) => ({
        ...field,
        in_list_view: field.fieldname === "priority" || field.fieldname === "project",
      })),
    };
    expect(readKanbanMeta(listed).cardFields.map((field) => field.fieldname)).toEqual([
      "project",
      "priority",
    ]);
    expect(readKanbanMeta(taskMeta).cardFields.map((field) => field.fieldname)).toEqual([
      "priority",
    ]);
  });
});

describe("kanbanColumns", () => {
  const meta = readKanbanMeta(taskMeta);

  it("draws every declared option, then data the declaration misses, then empty", () => {
    const columns = kanbanColumns(
      [
        row("T1", { status: "Open" }),
        row("T2", { status: "Blocked" }),
        row("T3", { status: "" }),
        row("T4", { status: "Done" }),
      ],
      meta.group,
    );
    expect(columns.map((column) => column.key)).toEqual([
      "Open",
      "In Progress",
      "Done",
      "Blocked",
      EMPTY_COLUMN,
    ]);
    expect(columns[0]?.cards.map((card) => card.name)).toEqual(["T1"]);
    expect(columns[1]?.cards).toEqual([]);
    expect(columns[4]?.cards.map((card) => card.name)).toEqual(["T3"]);
  });

  it("moves a card with the optimistic overlay without touching the row", () => {
    const rows = [row("T1", { status: "Open" }), row("T2", { status: "Open" })];
    const columns = kanbanColumns(rows, meta.group, { T2: "Done" });
    const open = columns.find((column) => column.key === "Open");
    const done = columns.find((column) => column.key === "Done");
    expect(open?.cards.map((card) => card.name)).toEqual(["T1"]);
    expect(done?.cards.map((card) => card.name)).toEqual(["T2"]);
    expect(rows[1]?.status).toBe("Open");
  });

  it("derives a Link board's columns from the data, sorted, with empty last", () => {
    const linkMeta = readKanbanMeta(taskMeta, "project");
    const columns = kanbanColumns(
      [
        row("A", { project: "Zenith" }),
        row("B", { project: "Acme" }),
        row("C", { project: "" }),
        row("D", { project: null }),
      ],
      linkMeta.group,
    );
    expect(columns.map((column) => column.key)).toEqual(["Acme", "Zenith", EMPTY_COLUMN]);
  });

  it("groups docstatus by the engine's word, including legacy smallints", () => {
    const bare = readKanbanMeta({
      name: "Note",
      fields: [{ fieldname: "title", fieldtype: "Data" }],
    });
    const columns = kanbanColumns(
      [
        row("N1", { docstatus: 0 }),
        row("N2", { docstatus: "submitted" }),
        row("N3", { docstatus: "1" }),
        row("N4", { docstatus: "cancelled" }),
      ],
      bare.group,
    );
    expect(columns.map((column) => [column.key, column.cards.length])).toEqual([
      ["draft", 1],
      ["submitted", 2],
      ["cancelled", 1],
    ]);
  });
});

describe("moveTargets and moveBody", () => {
  it("offers every other column, the empty one included", () => {
    expect(moveTargets(["Open", "Done", EMPTY_COLUMN], "Open")).toEqual(["Done", EMPTY_COLUMN]);
  });

  it("writes the empty value for the empty column", () => {
    expect(moveBody("status", "Done")).toEqual({ status: "Done" });
    expect(moveBody("status", EMPTY_COLUMN)).toEqual({ status: "" });
  });

  it("labels the empty column with the Desk's own mark", () => {
    expect(columnLabel(EMPTY_COLUMN)).toBe("—");
    expect(columnLabel("Done")).toBe("Done");
  });

  it("walks the declared order one column at a time", () => {
    const labels = ["Nuevo", "En curso", "Hecho"];
    expect(neighbour("En curso", labels, false)).toBe("Nuevo");
    expect(neighbour("En curso", labels, true)).toBe("Hecho");
    expect(neighbour("Nuevo", labels, false)).toBeNull();
    expect(neighbour("Hecho", labels, true)).toBeNull();
    // A value outside the declared options has no arrow: guessing a neighbour
    // would move the card to an arbitrary column.
    expect(neighbour("Otro", labels, true)).toBeNull();
  });
});
