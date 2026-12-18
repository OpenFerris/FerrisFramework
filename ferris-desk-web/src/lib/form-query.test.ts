import { describe, expect, it } from "vitest";

import type { FieldState } from "@/types/bridge";

import { readPrefill, shouldPrefill } from "./form-query";

function field(
  fieldname: string,
  fieldtype: string,
  text = "",
): FieldState {
  return {
    fieldname,
    label: fieldname,
    fieldtype,
    options: null,
    link_filters: null,
    reqd: false,
    read_only: false,
    placeholder: null,
    description: null,
    placeholder_key: null,
    description_key: null,
    min_value: null,
    max_value: null,
    bold: false,
    max_length: null,
    precision: null,
    fetch_from: null,
    fetch_if_empty: false,
    is_name: false,
    depends_on: null,
    mandatory_depends_on: null,
    read_only_depends_on: null,
    collapsible_depends_on: null,
    collapsible: false,
    no_copy: false,
    set_only_once: false,
    allow_on_submit: false,
    defaulted: false,
    value: { text, checked: false },
    error: null,
  };
}

describe("new-form query prefill", () => {
  it("seeds a declared Date field from the calendar's link", () => {
    const seeds = readPrefill(
      [field("date", "Date"), field("title", "Data")],
      new URLSearchParams("date=2026-11-27"),
    );
    expect(seeds).toEqual([{ field: "date", text: "2026-11-27", checked: null }]);
  });

  it("seeds a declared Link field from the tree's parent link", () => {
    const seeds = readPrefill(
      [field("parent_task", "Link")],
      new URLSearchParams("parent_task=TASK-0001"),
    );
    expect(seeds).toEqual([
      { field: "parent_task", text: "TASK-0001", checked: null },
    ]);
  });

  it("ignores an unknown parameter instead of forwarding it", () => {
    expect(
      readPrefill([field("date", "Date")], new URLSearchParams("nope=1")),
    ).toEqual([]);
  });

  it("ignores layout breaks, containers and the route's own keys", () => {
    const seeds = readPrefill(
      [
        field("section", "Section Break"),
        field("rows", "Table"),
        field("tags", "Table MultiSelect"),
        field("photo", "Image"),
        field("date", "Date"),
      ],
      new URLSearchParams("section=x&rows=1&tags=a&photo=p&restore=r1&date=2026-01-01"),
    );
    expect(seeds.map((seed) => seed.field)).toEqual(["date"]);
  });

  it("turns a Check's textual spelling into its checked half", () => {
    expect(
      readPrefill([field("enabled", "Check")], new URLSearchParams("enabled=true")),
    ).toEqual([{ field: "enabled", text: "true", checked: true }]);
    expect(
      readPrefill([field("enabled", "Check")], new URLSearchParams("enabled=0")),
    ).toEqual([{ field: "enabled", text: "0", checked: false }]);
  });

  it("never seeds a stored document or a Single", () => {
    expect(shouldPrefill(false, false)).toBe(false);
    expect(shouldPrefill(true, true)).toBe(false);
    expect(shouldPrefill(true, false)).toBe(true);
  });
});
