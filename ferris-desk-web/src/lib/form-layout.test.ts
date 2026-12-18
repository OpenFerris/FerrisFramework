import { describe, expect, it } from "vitest";

import type { FieldState, FormSection, JsonValue } from "@/types/bridge";

import {
  canonicalDecimal,
  childCellText,
  childColumns,
  dropAnchor,
  encodeJsonNameList,
  exportPayload,
  formatDecimal,
  parseChildRows,
  parseJsonNameList,
  parseLatLon,
  projectSections,
  sanitizeNumber,
  visibleTabs,
  toChildCell,
  toDatetimeLocal,
} from "./form-layout";

function field(
  fieldname: string,
  fieldtype: string,
  text = "",
  extra: Partial<FieldState> = {},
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
    ...extra,
  };
}

function section(tab: string, indices: number[], cols = 2): FormSection {
  return {
    tab,
    heading: tab,
    cols,
    collapsible: false,
    collapsed: false,
    items: indices.map((index) => ({ Field: index })),
  };
}

describe("visibleTabs", () => {
  it("drops a tab whose Tab Break depends_on is false", () => {
    const fields = [
      field("general_tab", "Tab Break"),
      field("subject", "Data", "hola"),
      field("approval_tab", "Tab Break"),
      field("approved_by", "Data", ""),
    ];
    const sections = [section("general_tab", [1]), section("approval_tab", [3])];
    const tabs = visibleTabs(
      [
        ["general_tab", "General"],
        ["approval_tab", "Approval"],
      ],
      sections,
      fields,
      (candidate) => candidate.fieldname !== "approval_tab",
    );
    expect(tabs).toEqual([["general_tab", "General"]]);
  });

  it("drops a tab whose fields are all hidden", () => {
    const fields = [
      field("general_tab", "Tab Break"),
      field("subject", "Data", "hola"),
      field("totals_tab", "Tab Break"),
      field("total_hours", "Float", "8"),
    ];
    const sections = [section("general_tab", [1]), section("totals_tab", [3])];
    const tabs = visibleTabs(
      [
        ["general_tab", "General"],
        ["totals_tab", "Totals"],
      ],
      sections,
      fields,
      (candidate) => candidate.fieldname !== "total_hours",
    );
    expect(tabs).toEqual([["general_tab", "General"]]);
  });

  it("keeps the default tab when it has visible content and no Tab Break", () => {
    const fields = [field("subject", "Data", "hola")];
    const tabs = visibleTabs([["", "General"]], [section("", [0])], fields, () => true);
    expect(tabs).toEqual([["", "General"]]);
  });
});

describe("projectSections", () => {
  const fields = [
    field("title", "Data", "A"),
    field("status", "Select", "open"),
    field("notes", "Text", "hidden body"),
  ];

  it("drops fields whose depends_on evaluates false and keeps the rest in order", () => {
    const projected = projectSections(
      [section("General", [0, 1, 2])],
      fields,
      (current) => current.fieldname !== "status",
    );
    expect(projected).toHaveLength(1);
    expect(projected[0]?.entries.map((entry) => entry.field.fieldname)).toEqual([
      "title",
      "notes",
    ]);
  });

  it("drops a section that is left with no visible field", () => {
    const projected = projectSections(
      [section("General", [0]), section("Other", [1])],
      fields,
      (current) => current.fieldname === "title",
    );
    expect(projected.map((entry) => entry.section.heading)).toEqual(["General"]);
  });

  it("marks a Table item so the renderer can give it the full row", () => {
    const projected = projectSections(
      [
        {
          tab: "",
          heading: "",
          cols: 2,
          collapsible: false,
          collapsed: false,
          items: [{ Table: 2 }],
        },
      ],
      fields,
      () => true,
    );
    expect(projected[0]?.entries[0]).toMatchObject({ kind: "table", index: 2 });
  });
});

describe("exportPayload", () => {
  it("mirrors the core's typed payload and omits what the core omits", () => {
    const payload = exportPayload([
      field("title", "Data", "Quarterly"),
      field("done", "Check", "", { value: { text: "", checked: true } }),
      field("qty", "Int", "7"),
      field("elapsed", "Duration", "3661"),
      field("price", "Currency", "10,5"),
      field("when", "Datetime", "2026-11-25T09:30"),
      field("meta", "JSON", '{"a":1}'),
      field("rows", "Table", '[{"item":"A"}]'),
      field("tags_list", "Table MultiSelect", '["red","blue"]'),
      field("empty", "Data", ""),
      field("broken", "JSON", "not json"),
      field("html", "HTML", "<p>note</p>"),
      field("gallery", "Attachment Gallery", ""),
      field("photo", "Image", "/api/files/abc#photo.png"),
      field("heading", "Heading", "Title"),
      field("widget", "Widget", ""),
    ]);
    expect(payload).toEqual({
      title: "Quarterly",
      done: true,
      qty: 7,
      elapsed: 3661,
      price: "10.5",
      when: "2026-11-25 09:30:00",
      meta: { a: 1 },
      rows: [{ item: "A" }],
      tags_list: ["red", "blue"],
    });
  });

  it("never sends an untouched naming-series template or a fractional Int", () => {
    const payload = exportPayload([
      field("name", "Data", "TASK-.#####", { is_name: true }),
      field("amount", "Int", "7.5"),
    ]);
    expect(payload).toEqual({});
  });

  it("sends an empty table as [] so clearing the rows reaches the engine", () => {
    expect(exportPayload([field("rows", "Table", "[]")])).toEqual({ rows: [] });
  });
});

describe("exact decimal values", () => {
  it("keeps money and percent as canonical strings on the wire", () => {
    const payload = exportPayload([
      field("amount", "Currency", "100.00"),
      field("rate", "Percent", "0,10"),
      field("ratio", "Float", "2.5"),
    ]);
    expect(payload).toEqual({ amount: "100", rate: "0.1", ratio: 2.5 });
    expect(typeof payload["amount"]).toBe("string");
  });

  it("shows the declared scale without turning the value into a number", () => {
    expect(formatDecimal("100", 2)).toBe("100.00");
    expect(formatDecimal("0.10", 2)).toBe("0.10");
    expect(formatDecimal("0.1", 2)).toBe("0.10");
    expect(formatDecimal("0.105", 2)).toBe("0.11");
    expect(formatDecimal("-0.004", 2)).toBe("0.00");
    expect(canonicalDecimal("100.00")).toBe("100");
    expect(canonicalDecimal("0.10")).toBe("0.1");
    expect(canonicalDecimal("not a decimal")).toBeNull();
  });

  it("keeps a child currency cell exact and applies the column scale", () => {
    expect(toChildCell("100.00", "Currency")).toBe("100");
    expect(toChildCell("0,10", "Percent")).toBe("0.1");
    expect(toChildCell("2.5", "Float")).toBe(2.5);
    expect(childCellText("100", "Currency", 2)).toBe("100.00");
    expect(childCellText(100, "Currency", 2)).toBe("100.00");
  });
});

describe("child table helpers", () => {
  it("treats a non-array stored value as an error instead of an empty table", () => {
    expect(parseChildRows("").error).toBeNull();
    expect(parseChildRows("[]").rows).toEqual([]);
    expect(parseChildRows('{"nope":1}').error).not.toBeNull();
  });

  it("derives columns from the row keys when the child metadata is absent", () => {
    const rows: JsonValue[] = [
      { item: "A", qty: 2, done: false, idx: 1, parent: "T-1" },
      { item: "B", extra: "x" },
    ];
    const columns = childColumns(null, rows);
    expect(columns.map((column) => column.fieldname)).toEqual(["item", "qty", "done", "extra"]);
    expect(columns[1]?.fieldtype).toBe("Int");
    expect(columns[2]?.fieldtype).toBe("Check");
  });

  it("prefers the child DocType's listed fields when metadata is available", () => {
    const meta = {
      name: "Task Line",
      fields: [
        { fieldname: "item", label: "Item", fieldtype: "Data", in_list_view: true },
        { fieldname: "qty", label: "Qty", fieldtype: "Int", in_list_view: true },
        { fieldname: "secret", label: "Secret", fieldtype: "Data", hidden: true },
        { fieldname: "section", fieldtype: "Section Break" },
        { fieldname: "idx", fieldtype: "Int" },
      ],
    };
    expect(childColumns(meta, []).map((column) => column.label)).toEqual(["Item", "Qty"]);
  });

  it("keeps an Int cell integral and converts text the way the wire expects", () => {
    expect(childCellText(4, "Int")).toBe("4");
    expect(toChildCell("2,5", "Float")).toBe(2.5);
    expect(toChildCell("2,5", "Int")).toBe(25);
    expect(toChildCell("", "Float")).toBeNull();
    expect(toChildCell("hello", "Data")).toBe("hello");
  });
});

describe("number and datetime formatting", () => {
  it("an Int drops separators instead of truncating", () => {
    expect(sanitizeNumber("12,3", false)).toBe("123");
    expect(sanitizeNumber("12.34", true)).toBe("12.34");
    expect(sanitizeNumber("abc-12x", true)).toBe("-12");
  });

  it("reads the stored datetime shapes the engine returns", () => {
    expect(toDatetimeLocal("2026-11-25 09:30:00")).toBe("2026-11-25T09:30:00");
    expect(toDatetimeLocal("2026-11-25T09:30:00+02:00")).toBe("2026-11-25T09:30:00");
    expect(toDatetimeLocal("2026-11-25T09:30:00Z")).toBe("2026-11-25T09:30:00");
  });

  it("validates the legacy lat/long pair", () => {
    expect(parseLatLon("41.38, 2.17")).toEqual({ lat: 41.38, lon: 2.17 });
    expect(parseLatLon("91, 2")).toBeNull();
    expect(parseLatLon("41.38")).toBeNull();
  });
});

describe("JSON name lists", () => {
  it("reads only a JSON string array, trimming blanks and duplicates", () => {
    expect(parseJsonNameList('["Sales", " HR ", "Sales", "", 3, null]')).toEqual([
      "Sales",
      "HR",
    ]);
    expect(parseJsonNameList("Sales")).toEqual([]);
    expect(parseJsonNameList('{"module":"Sales"}')).toEqual([]);
    expect(parseJsonNameList("not json")).toEqual([]);
    expect(parseJsonNameList("")).toEqual([]);
  });

  it("always writes an array, including the empty one", () => {
    expect(encodeJsonNameList([])).toBe("[]");
    expect(encodeJsonNameList(["Sales", "HR"])).toBe('["Sales","HR"]');
    expect(parseJsonNameList(encodeJsonNameList(["Sales"]))).toEqual(["Sales"]);
  });
});

describe("dropAnchor", () => {
  const names = ["a", "b", "c"];

  it("anchors on the predecessor, or __first__ at the top", () => {
    expect(dropAnchor(names, "c", "a")).toBe("__first__");
    expect(dropAnchor(names, "a", "b")).toBeNull();
    expect(dropAnchor(names, "c", "b")).toBe("a");
  });

  it("refuses an unknown target and a no-op move", () => {
    expect(dropAnchor(names, "a", "missing")).toBeNull();
    expect(dropAnchor(names, "a", "a")).toBeNull();
  });
});
