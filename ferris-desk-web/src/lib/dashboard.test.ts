import { describe, expect, it } from "vitest";

import {
  COLUMN,
  MAX_ITEMS,
  MAX_ROWS,
  applyParams,
  boardHeight,
  boardStyle,
  catalogByCategory,
  gridSizeForKind,
  normalizeWidgets,
  placementOf,
  resolveSizing,
  tileStyle,
  type AppUi,
  type WidgetDef,
  type WidgetInstance,
  type WidgetParam,
} from "./dashboard";

function instance(id: string, widget = "acme.chart"): WidgetInstance {
  return { id, widget, params: [] };
}

function def(name: string, type: string): WidgetDef {
  return {
    name,
    label: name,
    component: name,
    type,
    params: [],
    events: [],
  };
}

const generic = () => resolveSizing("chart");

describe("grid placement", () => {
  it("uses the documented kind defaults", () => {
    expect(gridSizeForKind("stat")).toEqual({ span: 3, rows: 3 });
    expect(gridSizeForKind("table")).toEqual({ span: 12, rows: 3 });
    expect(gridSizeForKind("chart")).toEqual({ span: 6, rows: 3 });
  });

  it("clamps impossible geometry exactly like contract::layout", () => {
    const widget = { ...instance("a"), span: 99, col: 50, rows: 200 };
    expect(placementOf(widget, generic())).toEqual({
      col: 0,
      row: 0,
      span: COLUMN,
      rows: MAX_ROWS,
    });
  });

  it("floors a footprint to the definition's min", () => {
    const sizing = resolveSizing("stat", { span: 2, rows: 1 }, { span: 4, rows: 2 });
    expect(placementOf({ ...instance("a"), span: 1, rows: 1 }, sizing)).toEqual({
      col: 0,
      row: 0,
      span: 4,
      rows: 2,
    });
  });

  it("flows absent cells left to right, then down", () => {
    const widgets = normalizeWidgets(
      [instance("a", "acme.one"), instance("b", "acme.two"), instance("c", "acme.three")],
      generic,
    );
    expect(widgets.map((widget) => [widget.col, widget.row])).toEqual([
      [0, 0],
      [6, 0],
      [0, 3],
    ]);
  });

  it("pushes an overlapping box to the first free cell", () => {
    const widgets = normalizeWidgets(
      [
        { ...instance("a"), col: 0, row: 0 },
        { ...instance("b"), col: 0, row: 0 },
      ],
      generic,
    );
    expect([widgets[1]?.col, widgets[1]?.row]).toEqual([6, 0]);
  });

  it("is idempotent, dedupes ids, drops empty refs and caps the list", () => {
    const once = normalizeWidgets(
      [instance("a"), instance("a"), instance("", "acme.two"), instance("blank", "  ")],
      generic,
    );
    expect(once[1]?.id).toBe("a-2");
    expect(once[2]?.id).toBe("item-3");
    expect(once).toHaveLength(3);
    expect(normalizeWidgets(once, generic)).toEqual(once);

    const many = Array.from({ length: MAX_ITEMS + 4 }, (_, index) => instance(`w${index}`));
    expect(normalizeWidgets(many, generic)).toHaveLength(MAX_ITEMS);
  });

  it("turns a placement into the same calc() box as the Rust desk", () => {
    expect(tileStyle({ col: 6, row: 4, span: 3, rows: 2 }, 12)).toBe(
      "left: calc((100% - 132px) / 12 * 6 + 6 * 12px); " +
        "top: calc(4 * 84px); " +
        "width: calc((100% - 132px) / 12 * 3 + 2 * 12px); " +
        "height: calc(2 * 84px - 12px);",
    );
    expect(boardHeight(0, 12)).toBe("height: calc(1 * 84px - 12px);");
  });
});

describe("catalogue", () => {
  function app(owner: string, defs: WidgetDef[]): AppUi {
    return { owner, dashboards: [], widgets: defs };
  }

  it("groups by category, alphabetical, untagged last", () => {
    const metrics = { ...def("z", "stat"), category: "Metrics" };
    const charts = { ...def("a", "chart"), category: "Charts" };
    const untagged = def("raw", "table");
    const groups = catalogByCategory([app("zeta", [metrics]), app("alpha", [charts, untagged])]);
    expect(groups.map((group) => group.key)).toEqual([
      "Charts",
      "Metrics",
      "views.dashboard.palette.others",
    ]);
  });
});

describe("appearance precedence", () => {
  it("resolves override over declared over global", () => {
    const style = boardStyle(
      { gap_px: 12 },
      { gap_px: 20, background: "muted" },
      { style: { gap_px: 28 } },
    );
    expect(style.gap_px).toBe(28);
    expect(style.background).toBe("muted");
  });
});

describe("widget parameters", () => {
  const params: WidgetParam[] = [
    {
      name: "doctype",
      "value-type": "doctype",
      default: "Task",
      options: [],
      required: true,
      read_only: false,
      hidden: false,
    },
    {
      name: "enabled",
      "value-type": "bool",
      default: "1",
      options: [],
      required: false,
      read_only: false,
      hidden: false,
    },
  ];

  it("does not freeze an untouched default", () => {
    const next = applyParams(instance("a"), { doctype: "Task", enabled: "1" }, params);
    expect(next.params).toEqual([]);
  });

  it("stores changed values and removes cleared ones", () => {
    const changed = applyParams(instance("a"), { doctype: "Invoice", enabled: "0" }, params);
    expect(changed.params).toContainEqual(["doctype", "Invoice"]);
    expect(changed.params).toContainEqual(["enabled", "0"]);

    const stored = { ...instance("a"), params: [["doctype", "Task"]] as Array<[string, string]> };
    const cleared = applyParams(stored, { doctype: "", enabled: "1" }, params);
    expect(cleared.params).toEqual([]);
  });
});
