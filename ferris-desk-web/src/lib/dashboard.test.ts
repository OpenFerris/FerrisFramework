import { describe, expect, it } from "vitest";

import {
  COLUMN,
  MAX_COLUMNS,
  MAX_ITEMS,
  MAX_ROWS,
  applyParams,
  boardStyle,
  catalogByCategory,
  dashboardBinding,
  formatLabel,
  formatWidgets,
  gridSizeForKind,
  normalizeWidgets,
  paramControl,
  paramFieldtype,
  placementOf,
  resolveSizing,
  sizingFor,
  tileStyle,
  tileVars,
  widgetInstances,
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
  it("uses the documented kind defaults on the 48-cell grid", () => {
    expect(gridSizeForKind("stat")).toEqual({ span: 12, rows: 12 });
    expect(gridSizeForKind("table")).toEqual({ span: 48, rows: 12 });
    expect(gridSizeForKind("chart")).toEqual({ span: 24, rows: 12 });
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
      span: 16,
      rows: 8,
    });
  });

  it("keeps a wide span within the fixed 48-column grid", () => {
    // Declarations author in 12 columns; a 20-column span scales to 80 and is
    // clamped to the 48-cell grid.
    const sizing = resolveSizing("chart", { span: 20, rows: 3 }, { span: 3, rows: 2 });
    const widget = { ...instance("wide"), span: 20, col: 4 };
    expect(placementOf(widget, sizing, MAX_COLUMNS)).toEqual({
      col: 4,
      row: 0,
      span: 20,
      rows: 12,
    });
    const over = { ...instance("over"), span: 99, col: 40 };
    expect(placementOf(over, sizing, COLUMN)).toEqual({
      col: 0,
      row: 0,
      span: 48,
      rows: 12,
    });
  });

  it("flows absent cells left to right, then down", () => {
    const widgets = normalizeWidgets(
      [instance("a", "acme.one"), instance("b", "acme.two"), instance("c", "acme.three")],
      generic,
    );
    expect(widgets.map((widget) => [widget.col, widget.row])).toEqual([
      [0, 0],
      [24, 0],
      [0, 12],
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
    expect([widgets[1]?.col, widgets[1]?.row]).toEqual([24, 0]);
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

  it("turns a placement into the pixel box of the square grid", () => {
    expect(tileStyle({ col: 6, row: 4, span: 3, rows: 2 }, 4, 20)).toBe(
      "left: 144px; top: 96px; width: 68px; height: 44px;",
    );
  });
  it("resolves a tile's sizing from its catalog definition", () => {
    const apps: AppUi[] = [
      {
        owner: "host",
        dashboards: [],
        widgets: [
          {
            ...def("stat", "stat"),
            size: { span: 4, rows: 2 },
            min: { span: 2, rows: 2 },
          },
        ],
      },
    ];
    expect(sizingFor(apps, "host", "host.stat").size).toEqual({ span: 16, rows: 8 });
    expect(sizingFor(apps, "host", "host.gone").size).toEqual({ span: 24, rows: 12 });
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
      { background: "secondary", title_full_screen: true },
      { background: "muted" },
      { style: { title_full_screen: false } },
    );
    expect(style.background).toBe("muted");
    expect(style.title_full_screen).toBe(false);
  });
});

describe("widget parameters", () => {
  function param(
    name: string,
    valueType: string,
    extra: Partial<WidgetParam> = {},
  ): WidgetParam {
    return {
      name,
      "value-type": valueType,
      default: extra.default,
      options: extra.options ?? [],
      required: extra.required ?? false,
      read_only: extra.read_only ?? false,
      hidden: extra.hidden ?? false,
      ...extra,
    };
  }

  const params: WidgetParam[] = [
    param("doctype", "doctype", { default: "Task", required: true }),
    param("enabled", "bool", { default: "1" }),
  ];

  it("does not freeze an untouched non-check default", () => {
    const next = applyParams(instance("a"), { doctype: "Task", enabled: "0" }, [params[0]!]);
    expect(next.params).toEqual([]);
  });

  it("stores changed values and removes cleared ones", () => {
    const changed = applyParams(instance("a"), { doctype: "Invoice", enabled: "0" }, params);
    expect(changed.params).toContainEqual(["doctype", "Invoice"]);
    expect(changed.params).toContainEqual(["enabled", "0"]);

    const stored = { ...instance("a"), params: [["doctype", "Task"]] as Array<[string, string]> };
    const cleared = applyParams(stored, { doctype: "", enabled: "1" }, params);
    expect(cleared.params).toContainEqual(["enabled", "1"]);
    expect(cleared.params.some(([key]) => key === "doctype")).toBe(false);
  });

  it("stores a checked Check (sync_params rules)", () => {
    const next = applyParams(instance("a"), { doctype: "", enabled: "1" }, params);
    expect(next.params).toContainEqual(["enabled", "1"]);
  });

  it("only writes \"0\" when that overrides a default of \"1\"", () => {
    const noDefault = param("dense", "bool");
    const unchecked = applyParams(instance("a"), { dense: "0" }, [noDefault]);
    expect(unchecked.params).toEqual([]);
    const overridden = applyParams(instance("a"), { enabled: "0" }, [params[1]!]);
    expect(overridden.params).toEqual([["enabled", "0"]]);
  });

  it("skips layout markers and display-only fields", () => {
    const defs = [
      param("datos", "Section Break", { default: "stray" }),
      param("nota", "Heading", { default: "stray" }),
      param("mirror", "Read Only", { default: "stray" }),
      param("page-size", "number"),
    ];
    const next = applyParams(
      instance("a"),
      { datos: "x", nota: "y", mirror: "z", "page-size": "25" },
      defs,
    );
    expect(next.params).toEqual([["page-size", "25"]]);
  });

  it("maps value types to the same controls as the form renderer", () => {
    expect(paramFieldtype(param("x", "bool"))).toBe("Check");
    expect(paramControl(param("x", "bool"))).toBe("check");
    expect(paramControl(param("x", "number"))).toBe("number");
    expect(paramControl(param("x", "doctype"))).toBe("link");
    expect(paramControl(param("x", "JSON"))).toBe("json");
    expect(paramControl(param("x", "Code"))).toBe("json");
    expect(paramControl(param("x", "Text"))).toBe("textarea");
    expect(paramControl(param("x", "Date"))).toBe("date");
    expect(paramControl(param("x", "Datetime"))).toBe("datetime");
    expect(paramControl(param("x", "Week"))).toBe("week");
    expect(paramControl(param("x", "Color"))).toBe("color");
    expect(paramControl(param("x", "Select", { options: ["a", "b"] }))).toBe("select");
    expect(paramControl(param("x", "Section Break"))).toBe("layout");
    expect(paramControl(param("x", "not-a-fieldtype"))).toBe("text");
  });
});

describe("tile appearance", () => {
  it("prefers a semantic token and validates a free-form colour", () => {
    const token = tileVars({ background: "card", background_custom: "#123456" });
    expect(token).toContain("--ferris-tile-bg: var(--card);");
    expect(token).not.toContain("#123456");

    expect(tileVars({ background_custom: "#123456" })).toContain("#123456");
    expect(tileVars({ background_custom: "red; background-image: url(x)" })).toBe("");
  });
});

describe("document dashboard bindings", () => {
  it("resolves wrapper, document, fixed and native in that order", () => {
    expect(
      dashboardBinding(
        { view: "dashboard", dashboard: { link_field: "panel", dashboard: "fixed" } },
        "PANEL-1",
      ),
    ).toEqual({ kind: "link", field: "panel" });

    expect(
      dashboardBinding(
        { view: "dashboard", dashboard: { document: { widgets: "rows" } } },
        "PANEL-1",
      ),
    ).toEqual({ kind: "document", format: { widgets: "rows" } });

    expect(
      dashboardBinding({ view: "dashboard", dashboard: { dashboard: "sales" } }, "PANEL-1"),
    ).toEqual({ kind: "direct", id: "sales", native: false });

    expect(dashboardBinding({ view: "dashboard" }, "PANEL-1")).toEqual({
      kind: "direct",
      id: "PANEL-1",
      native: true,
    });
  });

  it("uses the canonical field names when the format leaves them unbound", () => {
    expect(formatLabel({})).toBe("label");
    expect(formatWidgets({})).toBe("widgets");
    expect(formatLabel({ label: "titulo" })).toBe("titulo");
    expect(formatWidgets({ widgets: "" })).toBe("widgets");
  });

  it("reads a document's widgets as an array or as JSON text", () => {
    expect(widgetInstances([{ id: "a", widget: "host.stat", params: [] }])).toHaveLength(1);
    expect(widgetInstances('[{"id":"b","widget":"host.table","params":[]}]')).toHaveLength(1);
    expect(widgetInstances("{not json")).toEqual([]);
  });
});
