/**
 * The filter wire-format contract, tested without a DOM.
 *
 * The rows these functions build are the engine's `[[field, op, value, or], …]`
 * grammar (`ferris_schema::contract::list::or_groups`). A regression here is a
 * silently different query, not a visible glitch, so the cases below pin the
 * empty-row, OR-group and `in` behaviours one by one.
 */

import { describe, expect, it } from "vitest";

import {
  buildSavedView,
  filterValue,
  operatorsFor,
  parseSavedView,
  toDrafts,
  toFilters,
  withQuickFilter,
  withoutSavedSearch,
  type FilterDraft,
} from "./list-filters";
import { buildCsv } from "./list-export";

const draft = (over: Partial<FilterDraft> = {}): FilterDraft => ({
  field: "status",
  op: "equals",
  value: "Open",
  or: false,
  ...over,
});

describe("filter serialisation", () => {
  it("keeps the Desk's wire value for a plain row", () => {
    expect(toFilters([draft()])).toEqual([
      { field: "status", op: "equals", value: "Open", or: false },
    ]);
  });

  it("splits an `in` row into the JSON array the engine parses", () => {
    const [filter] = toFilters([draft({ op: "in", value: " Pending, Open ,, " })]);
    expect(filter?.value).toBe('["Pending","Open"]');
  });

  it("drops empty rows instead of sending `field equals \"\"`", () => {
    expect(toFilters([draft({ value: "   " })])).toEqual([]);
    expect(toFilters([draft({ op: "in", value: " , , " })])).toEqual([]);
  });

  it("never starts a group on the first kept row", () => {
    const [filter] = toFilters([draft({ or: true })]);
    expect(filter?.or).toBe(false);
  });

  it("drops a blank row's group boundary with the row", () => {
    // The reference builder (`filter_group.rs`) filters empty rows out and
    // keeps each remaining row's own `or`; it does not move a boundary onto
    // the next row. Sending a different tuple set than the Desk is the bug.
    const filters = toFilters([
      draft({ field: "name", value: "" }),
      draft({ field: "status", value: "Open", or: false }),
    ]);
    expect(filters).toEqual([
      { field: "status", op: "equals", value: "Open", or: false },
    ]);

    const withFirstKept = toFilters([
      draft({ field: "owner", value: "ana", or: false }),
      draft({ field: "name", value: "", or: true }),
      draft({ field: "status", value: "Open", or: true }),
    ]);
    expect(withFirstKept.map((filter) => [filter.field, filter.or])).toEqual([
      ["owner", false],
      ["status", true],
    ]);
  });

  it("does not inherit a boundary from a blank row that did not start one", () => {
    const filters = toFilters([
      draft({ field: "owner", value: "ana" }),
      draft({ field: "status", value: "" }),
      draft({ field: "name", value: "TASK-1", op: "like" }),
    ]);
    expect(filters.map((filter) => filter.or)).toEqual([false, false]);
  });

  it("round-trips a saved filter list through drafts", () => {
    const drafts = [
      draft({ field: "owner", value: "ana" }),
      draft({ field: "status", value: "Open", or: true }),
      draft({ field: "docstatus", op: "equals", value: "draft" }),
    ];
    expect(toDrafts(toFilters(drafts))).toEqual(toFilters(drafts));
  });

  it("offers the seven operators across the field types", () => {
    const all = new Set(
      [...operatorsFor("Data"), ...operatorsFor("Select"), ...operatorsFor("Date")],
    );
    expect([...all].sort()).toEqual(
      ["equals", "gt", "gte", "in", "like", "lt", "lte"].sort(),
    );
    expect(operatorsFor("Check")).toEqual(["equals"]);
  });

  it("keeps the raw text of a range value", () => {
    expect(filterValue("gt", " 10 ")).toBe(" 10 ");
    expect(filterValue("gt", "  ")).toBeNull();
  });

  it("replaces one quick filter and leaves the others alone", () => {
    const filters = toFilters([
      draft({ field: "status", value: "Open" }),
      draft({ field: "owner", value: "ana" }),
    ]);
    const next = withQuickFilter(filters, "status", {
      field: "status",
      op: "equals",
      value: "Closed",
      or: false,
    });
    expect(next.map((filter) => [filter.field, filter.value])).toEqual([
      ["owner", "ana"],
      ["status", "Closed"],
    ]);
  });
});

describe("saved view state", () => {
  it("writes the same shape the Desk persists", () => {
    const saved = buildSavedView({
      filters: [{ field: "status", op: "equals", value: "Open", or: false }],
      quickFilters: [],
      search: "",
      orderBy: "creation desc",
      visibleColumns: ["status", "name"],
    });
    expect(saved).toEqual({
      filters: [{ field: "status", op: "equals", value: "Open", or: false }],
      search: "",
      extra: {
        order_by: "creation desc",
        visible_columns: ["name", "status"],
        quick_filters: [],
      },
    });
  });

  it("reads an entry written by the hosted Desk", () => {
    const saved = parseSavedView(
      JSON.stringify({
        filters: [["ignored"], { field: "status", op: "equals", value: "Open" }],
        search: "invoice",
        extra: {
          order_by: "modified desc",
          visible_columns: ["name"],
          quick_filters: [{ field: "owner", op: "equals", value: "ana", or: false }],
        },
      }),
    );
    expect(saved?.filters).toEqual([
      { field: "status", op: "equals", value: "Open", or: false },
    ]);
    expect(saved?.extra.order_by).toBe("modified desc");
    expect(saved?.extra.quick_filters?.length).toBe(1);
  });

  it("returns null for a payload the list cannot restore", () => {
    expect(parseSavedView("{not json")).toBeNull();
    expect(parseSavedView("[]")).toBeNull();
    expect(parseSavedView("")).toBeNull();
  });

  it("drops a saved search term but keeps the rest of the entry", () => {
    const text = JSON.stringify({
      filters: [{ field: "status", op: "equals", value: "Open", or: false }],
      search: "invoice",
      extra: { order_by: "modified desc", visible_columns: ["name"] },
    });
    const cleaned = parseSavedView(withoutSavedSearch(text));
    expect(cleaned?.search).toBe("");
    expect(cleaned?.filters).toHaveLength(1);
    expect(cleaned?.extra.order_by).toBe("modified desc");
    // No term, an empty entry or malformed JSON are returned untouched.
    const plain = JSON.stringify({ filters: [], search: "", extra: {} });
    expect(withoutSavedSearch(plain)).toBe(plain);
    expect(withoutSavedSearch("")).toBe("");
    expect(withoutSavedSearch("{not json")).toBe("{not json");
  });
});

describe("csv export", () => {
  const columns = [
    { fieldname: "name", label: "Name", width: null, sortable: true, fieldtype: "Data", options: null },
    { fieldname: "active", label: "Active", width: null, sortable: true, fieldtype: "Check", options: null },
  ];

  it("quotes the header and cells and answers booleans as the list does", () => {
    const csv = buildCsv(columns, [{ name: 'say "hi"', active: true }]);
    expect(csv).toBe('"Name","Active"\n"say ""hi""","Yes"\n');
  });

  it("neutralises a spreadsheet formula", () => {
    const csv = buildCsv([columns[0]!], [{ name: "=1+1" }]);
    expect(csv).toBe('"Name"\n"\'=1+1"\n');
  });

  it("exports nothing when there is no column", () => {
    expect(buildCsv([], [{ name: "x" }])).toBe("");
  });
});
