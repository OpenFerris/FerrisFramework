import { describe, expect, it } from "vitest";

import type { ListFilter } from "@bindings/ListFilter";

import {
  docstatusWord,
  exportPath,
  filtersJson,
  mergeStatusCounts,
  reportColumns,
  reportFilters,
  withStatus,
} from "./report";

function filter(field: string, value: string): ListFilter {
  return { field, op: "equals", value, or: false };
}

describe("withStatus", () => {
  it("replaces the picked status filter with the split's own word", () => {
    const drafts = withStatus([filter("docstatus", "submitted"), filter("creation", "7d")], 0);
    expect(drafts).toHaveLength(2);
    expect(drafts.some((entry) => entry.field === "creation" && entry.value === "7d")).toBe(true);
    const status = drafts.filter((entry) => entry.field === "docstatus");
    expect(status).toHaveLength(1);
    expect(status[0]?.value).toBe("draft");
  });

  it("speaks the document's word, never the rank", () => {
    expect(docstatusWord(0)).toBe("draft");
    expect(docstatusWord(1)).toBe("submitted");
    expect(docstatusWord(2)).toBe("cancelled");
  });

  it("does not mutate the base filters", () => {
    const base = [filter("name", "%INV%")];
    withStatus(base, 2);
    expect(base).toEqual([filter("name", "%INV%")]);
  });
});

describe("reportFilters", () => {
  it("builds period, status and name filters like the Desk", () => {
    expect(reportFilters({ period: "7d", status: "submitted", keyword: " INV " })).toEqual([
      { field: "creation", op: "gte", value: "7d", or: false },
      { field: "docstatus", op: "equals", value: "submitted", or: false },
      { field: "name", op: "like", value: "%INV%", or: false },
    ]);
  });

  it("ignores an unknown selector value and an empty search", () => {
    expect(reportFilters({ period: "", status: "", keyword: "  " })).toEqual([]);
    expect(reportFilters({ period: "year", status: "open", keyword: "" })).toEqual([]);
  });

  it("serializes as the engine's 4-tuple rows", () => {
    const json = filtersJson([
      { field: "creation", op: "gte", value: "today", or: false },
      { field: "docstatus", op: "equals", value: "cancelled", or: false },
    ]);
    expect(json).toBe(
      '[["creation","gte","today",false],["docstatus","equals","cancelled",false]]',
    );
  });
});

describe("mergeStatusCounts", () => {
  it("indexes the answers by rank, not by arrival order", () => {
    expect(
      mergeStatusCounts([
        { rank: 2, total: 3 },
        { rank: 0, total: 7 },
        { rank: 1, total: 11 },
      ]),
    ).toEqual([7, 11, 3]);
  });

  it("refuses a missing counter instead of drawing a zero", () => {
    expect(() =>
      mergeStatusCounts([
        { rank: 0, total: 7 },
        { rank: 1, total: 11 },
      ]),
    ).toThrow(/three counters/);
  });

  it("refuses a duplicated or unknown rank", () => {
    expect(() =>
      mergeStatusCounts([
        { rank: 0, total: 7 },
        { rank: 0, total: 1 },
        { rank: 2, total: 3 },
      ]),
    ).toThrow(/duplicate/);
    expect(() =>
      mergeStatusCounts([{ rank: 3 as 0, total: 1 }]),
    ).toThrow(/unknown/);
  });
});

describe("exportPath", () => {
  it("targets the documented CSV endpoint with an escaped doctype", () => {
    expect(exportPath("Sales Invoice")).toBe("/api/data/export/Sales%20Invoice?format=csv");
  });
});

describe("reportColumns", () => {
  it("keeps in-list fields in declared order and appends creation and name", () => {
    const columns = reportColumns({
      name: "Task",
      fields: [
        { fieldname: "subject", fieldtype: "Data", in_list_view: true },
        { fieldname: "hidden", fieldtype: "Data", in_list_view: false },
        { fieldname: "status", fieldtype: "Select", in_list_view: true, label: "Estado" },
      ],
      indexes: [],
    });
    expect(columns.map((column) => column.fieldname)).toEqual(["name", "subject", "status", "creation"]);
    expect(columns[2]?.label).toBe("Estado");
  });

  it("includes an indexed field the doctype did not declare as a field", () => {
    const columns = reportColumns({
      name: "Task",
      fields: [],
      indexes: [{ fields: ["project"] }],
    });
    expect(columns.map((column) => column.fieldname)).toEqual(["name", "creation", "project"]);
  });

  it("survives a missing or foreign metadata body", () => {
    expect(reportColumns(null).map((column) => column.fieldname)).toEqual(["name", "creation"]);
  });
});
