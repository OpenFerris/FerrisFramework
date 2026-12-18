import { describe, expect, it } from "vitest";

import {
  DESKTOP_STAGE,
  MAX_ITEMS,
  MOBILE_STAGE,
  applyParams,
  boardStyle,
  catalogByCategory,
  dashboardBinding,
  findDashboard,
  findWidgetInTree,
  formatLabel,
  formatWidgets,
  freshInstanceId,
  gridSizeForKind,
  nestedTileStyle,
  normalizeForCatalog,
  normalizeWidgets,
  paramControl,
  paramFieldtype,
  placementIsFree,
  placementOf,
  placeWidgetInTree,
  removeWidgetFromTree,
  resolveRefIn,
  resolveSizing,
  sizingFor,
  tileStyle,
  tileVars,
  updateWidgetInTree,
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

const generic = (stage = DESKTOP_STAGE) => resolveSizing(stage, "chart");
const genericSizing = (stage = DESKTOP_STAGE) => (_reference: string) =>
  resolveSizing(stage, "chart");

describe("grid placement", () => {
  it("uses the documented kind defaults on the desktop stage", () => {
    expect(gridSizeForKind(DESKTOP_STAGE, "stat")).toEqual({ span: 16, rows: 9 });
    expect(gridSizeForKind(DESKTOP_STAGE, "table")).toEqual({ span: 64, rows: 9 });
    expect(gridSizeForKind(DESKTOP_STAGE, "chart")).toEqual({ span: 32, rows: 9 });
  });

  it("uses the documented kind defaults on the mobile stage", () => {
    expect(gridSizeForKind(MOBILE_STAGE, "stat")).toEqual({ span: 9, rows: 16 });
    expect(gridSizeForKind(MOBILE_STAGE, "table")).toEqual({ span: 36, rows: 16 });
    expect(gridSizeForKind(MOBILE_STAGE, "chart")).toEqual({ span: 18, rows: 16 });
  });

  it("floors an absent minimum at one grid cell", () => {
    expect(resolveSizing(DESKTOP_STAGE, "stat").min).toEqual({ span: 1, rows: 1 });
    expect(resolveSizing(MOBILE_STAGE, "action").min).toEqual({ span: 1, rows: 1 });
  });

  it("floors a host action at 2×2 cells and lets it grow taller", () => {
    const widgets = normalizeWidgets(
      [{ ...instance("act", "host.action"), span: 1, rows: 6 }],
      () => ({ size: { span: 16, rows: 3 }, min: { span: 1, rows: 1 } }),
      DESKTOP_STAGE,
    );
    expect(widgets[0]?.rows).toBe(6);
    expect(widgets[0]?.span).toBe(2);
    const small = normalizeWidgets(
      [{ ...instance("act", "host.action"), span: 1, rows: 1 }],
      () => ({ size: { span: 16, rows: 3 }, min: { span: 1, rows: 1 } }),
      DESKTOP_STAGE,
    );
    expect(small[0]?.rows).toBe(2);
    expect(small[0]?.span).toBe(2);
  });

  it("floors the host KPI at 3×3 cells and the action at 2×2 regardless of feed", () => {
    const apps: AppUi[] = [
      {
        owner: "host",
        dashboards: [],
        widgets: [
          { ...def("stat", "stat"), size: { span: 3, rows: 1 }, min: { span: 1, rows: 1 } },
          { ...def("action", "action"), size: { span: 3, rows: 1 }, min: { span: 1, rows: 1 } },
        ],
      },
    ];
    for (const stage of [DESKTOP_STAGE, MOBILE_STAGE]) {
      expect(sizingFor(apps, "host", "host.stat", stage).min).toEqual({ span: 3, rows: 3 });
      expect(sizingFor(apps, "host", "host.action", stage).min).toEqual({ span: 2, rows: 2 });
      // The floor survives an unresolved catalog entry too.
      expect(sizingFor([], "host", "host.stat", stage).min).toEqual({ span: 3, rows: 3 });
      expect(sizingFor([], "host", "host.action", stage).min).toEqual({ span: 2, rows: 2 });
    }
    for (const stage of [DESKTOP_STAGE, MOBILE_STAGE]) {
      const normalized = normalizeWidgets(
        [
          { ...instance("kpi", "host.stat"), span: 1, rows: 1 },
          { ...instance("act", "host.action"), span: 1, rows: 1 },
        ],
        () => ({ size: { span: 16, rows: 3 }, min: { span: 1, rows: 1 } }),
        stage,
      );
      const kpi = normalized.find((widget) => widget.id === "kpi");
      const act = normalized.find((widget) => widget.id === "act");
      expect([kpi?.span, kpi?.rows]).toEqual([3, 3]);
      expect([act?.span, act?.rows]).toEqual([2, 2]);
    }
  });

  it("clamps impossible geometry exactly like contract::layout", () => {
    const widget = { ...instance("a"), span: 99, col: 50, rows: 200 };
    expect(placementOf(widget, generic(), DESKTOP_STAGE)).toEqual({
      col: 0,
      row: 0,
      span: 64,
      rows: 36,
    });
    expect(placementOf(widget, generic(MOBILE_STAGE), MOBILE_STAGE)).toEqual({
      col: 0,
      row: 0,
      span: 36,
      rows: 64,
    });
  });

  it("floors a footprint to the definition's min", () => {
    const sizing = resolveSizing(
      DESKTOP_STAGE,
      "stat",
      { span: 2, rows: 1 },
      { span: 4, rows: 2 },
    );
    expect(placementOf({ ...instance("a"), span: 1, rows: 1 }, sizing, DESKTOP_STAGE)).toEqual({
      col: 0,
      row: 0,
      span: 4,
      rows: 2,
    });
  });

  it("keeps a wide span within the fixed 64-column desktop stage", () => {
    // Footprints are stage cells directly; only values past the stage clamp.
    const sizing = resolveSizing(
      DESKTOP_STAGE,
      "chart",
      { span: 20, rows: 3 },
      { span: 3, rows: 2 },
    );
    const widget = { ...instance("wide"), span: 20, col: 4 };
    expect(placementOf(widget, sizing, DESKTOP_STAGE)).toEqual({
      col: 4,
      row: 0,
      span: 20,
      rows: 3,
    });
    const over = { ...instance("over"), span: 99, col: 40 };
    expect(placementOf(over, sizing, DESKTOP_STAGE)).toEqual({
      col: 0,
      row: 0,
      span: 64,
      rows: 3,
    });
  });

  it("flows absent cells left to right, then down", () => {
    const widgets = normalizeWidgets(
      [instance("a", "acme.one"), instance("b", "acme.two"), instance("c", "acme.three")],
      genericSizing(),
      DESKTOP_STAGE,
    );
    expect(widgets.map((widget) => [widget.col, widget.row])).toEqual([
      [0, 0],
      [32, 0],
      [0, 9],
    ]);

    const mobile = normalizeWidgets(
      [instance("a", "acme.one"), instance("b", "acme.two"), instance("c", "acme.three")],
      genericSizing(MOBILE_STAGE),
      MOBILE_STAGE,
    );
    expect(mobile.map((widget) => [widget.col, widget.row])).toEqual([
      [0, 0],
      [18, 0],
      [0, 16],
    ]);
  });

  it("accepts only an in-grid placement clear of the other widgets", () => {
    const occupied = [{ col: 4, row: 4, span: 4, rows: 4 }];
    expect(placementIsFree({ col: 0, row: 0, span: 3, rows: 3 }, occupied, DESKTOP_STAGE)).toBe(true);
    expect(placementIsFree({ col: 4, row: 4, span: 3, rows: 3 }, occupied, DESKTOP_STAGE)).toBe(false);
    expect(placementIsFree({ col: -1, row: 0, span: 3, rows: 3 }, occupied, DESKTOP_STAGE)).toBe(false);
    expect(placementIsFree({ col: 62, row: 0, span: 3, rows: 3 }, occupied, DESKTOP_STAGE)).toBe(false);
    expect(placementIsFree({ col: 0, row: 34, span: 3, rows: 3 }, occupied, DESKTOP_STAGE)).toBe(false);
  });

  it("pushes an overlapping box to the first free cell", () => {
    const widgets = normalizeWidgets(
      [
        { ...instance("a"), col: 0, row: 0 },
        { ...instance("b"), col: 0, row: 0 },
      ],
      genericSizing(),
      DESKTOP_STAGE,
    );
    expect([widgets[1]?.col, widgets[1]?.row]).toEqual([32, 0]);
  });

  it("is idempotent, dedupes ids, drops empty refs and caps the list", () => {
    const once = normalizeWidgets(
      [instance("a"), instance("a"), instance("", "acme.two"), instance("blank", "  ")],
      genericSizing(),
      DESKTOP_STAGE,
    );
    expect(once[1]?.id).toBe("a-2");
    expect(once[2]?.id).toBe("item-3");
    expect(once).toHaveLength(3);
    expect(normalizeWidgets(once, genericSizing(), DESKTOP_STAGE)).toEqual(once);

    const many = Array.from({ length: MAX_ITEMS + 4 }, (_, index) => instance(`w${index}`));
    const tiny = () => ({ size: { span: 1, rows: 1 }, min: { span: 1, rows: 1 } });
    expect(normalizeWidgets(many, tiny, DESKTOP_STAGE)).toHaveLength(MAX_ITEMS);
  });

  it("drops a widget when the stage has no free cell left", () => {
    const widgets = Array.from({ length: 9 }, (_, index) =>
      instance(`w${index}`, "acme.one"),
    );
    expect(normalizeWidgets(widgets, genericSizing(), DESKTOP_STAGE)).toHaveLength(8);
  });

  it("turns a placement into the pixel box of the square grid", () => {
    expect(tileStyle({ col: 6, row: 4, span: 3, rows: 2 }, 4, 20)).toBe(
      "left: 120px; top: 80px; width: 56px; height: 36px;",
    );
  });

  it("uses explicit mobile_size and mobile_min on the mobile stage", () => {
    const apps: AppUi[] = [
      {
        owner: "acme",
        dashboards: [],
        widgets: [
          {
            ...def("chart", "chart"),
            size: { span: 32, rows: 6 },
            min: { span: 16, rows: 6 },
            mobile_size: { span: 18, rows: 11 },
            mobile_min: { span: 9, rows: 9 },
          },
        ],
      },
    ];
    expect(sizingFor(apps, "acme", "acme.chart", DESKTOP_STAGE)).toEqual({
      size: { span: 32, rows: 6 },
      min: { span: 16, rows: 6 },
    });
    expect(sizingFor(apps, "acme", "acme.chart", MOBILE_STAGE)).toEqual({
      size: { span: 18, rows: 11 },
      min: { span: 9, rows: 9 },
    });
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
    expect(sizingFor(apps, "host", "host.stat", DESKTOP_STAGE).size).toEqual({
      span: 4,
      rows: 3,
    });
    expect(sizingFor(apps, "host", "host.gone", DESKTOP_STAGE).size).toEqual({
      span: 32,
      rows: 9,
    });
    expect(sizingFor(apps, "host", "host.stat", MOBILE_STAGE).size).toEqual({
      span: 4,
      rows: 3,
    });
    expect(sizingFor(apps, "host", "host.gone", MOBILE_STAGE).size).toEqual({
      span: 18,
      rows: 16,
    });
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
      { background: "secondary", title_full_screen: true, expandable: false },
      { background: "muted" },
      { style: { title_full_screen: false } },
    );
    expect(style.background).toBe("muted");
    expect(style.title_full_screen).toBe(false);
    expect(style.expandable).toBe(false);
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

describe("findDashboard", () => {
  it("resolves a declared dashboard by id across the feed", () => {
    const apps = [
      { owner: "host-boards", dashboards: [{ id: "build", label: "Build", route: "/board/build", default: false, widgets: [] }], widgets: [] },
      { owner: "solmec-app", dashboards: [{ id: "solmec-time", label: "Time Tracking", route: "/time-dashboard", default: false, widgets: [] }], widgets: [] },
    ];
    expect(findDashboard(apps, "solmec-time")?.owner).toBe("solmec-app");
    expect(findDashboard(apps, "build")?.dashboard.label).toBe("Build");
    expect(findDashboard(apps, "missing")).toBeNull();
    expect(findDashboard(apps, "  ")).toBeNull();
  });
});


describe("container nested grid", () => {
  const containerApps: AppUi[] = [
    {
      owner: "host",
      dashboards: [],
      widgets: [
        { ...def("container", "container"), size: { span: 6, rows: 4 }, min: { span: 1, rows: 1 } },
        { ...def("stat", "stat"), size: { span: 3, rows: 1 }, min: { span: 1, rows: 1 } },
        { ...def("chart", "chart"), size: { span: 6, rows: 4 }, min: { span: 1, rows: 1 } },
      ],
    },
  ];

  it("normalizes children on the inner stage and caps depth", () => {
    const normalized = normalizeForCatalog(
      containerApps,
      "host",
      [
        {
          id: "box",
          widget: "host.container",
          span: 32,
          rows: 16,
          col: 0,
          row: 0,
          params: [],
          children: [
            {
              id: "kpi",
              widget: "host.stat",
              span: 1,
              rows: 1,
              col: 40,
              row: 40,
              params: [],
              children: [{ id: "orphan", widget: "host.chart", params: [] }],
            },
            {
              id: "kpi",
              widget: "host.chart",
              span: 10,
              rows: 5,
              col: 0,
              row: 0,
              params: [],
            },
          ],
        },
      ],
      DESKTOP_STAGE,
    );
    const box = normalized[0];
    expect(box?.children?.map((child) => child.id)).toEqual(["kpi", "kpi-2"]);
    expect(box?.children?.[0]).toMatchObject({
      id: "kpi",
      col: 0,
      row: 0,
      span: 3,
      rows: 3,
    });
    expect(box?.children?.[0]?.children).toBeUndefined();
    expect(box?.children?.[1]).toMatchObject({ col: 3, row: 0, span: 10, rows: 5 });
    expect(normalizeForCatalog(containerApps, "host", normalized, DESKTOP_STAGE)).toEqual(normalized);

    // A child larger than the inner stage is clamped/re-placed inside it.
    const shrunk = normalizeForCatalog(
      containerApps,
      "host",
      [
        {
          id: "small",
          widget: "host.container",
          span: 16,
          rows: 8,
          col: 0,
          row: 0,
          params: [],
          children: [
            { id: "wide", widget: "host.chart", span: 99, rows: 99, col: 30, row: 20, params: [] },
          ],
        },
      ],
      DESKTOP_STAGE,
    );
    expect(shrunk[0]?.children?.[0]).toMatchObject({
      col: 0,
      row: 0,
      span: 16,
      rows: 8,
    });
  });

  it("clears children on non-container widgets", () => {
    const normalized = normalizeForCatalog(
      containerApps,
      "host",
      [
        {
          id: "plain",
          widget: "host.chart",
          params: [],
          children: [{ id: "lost", widget: "host.stat", params: [] }],
        },
      ],
      DESKTOP_STAGE,
    );
    expect(normalized[0]?.children).toBeUndefined();
  });

  it("places a child only inside its container's inner grid", () => {
    const tree = normalizeForCatalog(
      containerApps,
      "host",
      [
        {
          id: "box",
          widget: "host.container",
          span: 16,
          rows: 8,
          col: 0,
          row: 0,
          params: [],
          children: [
            { id: "a", widget: "host.stat", col: 0, row: 0, span: 3, rows: 3, params: [] },
            { id: "b", widget: "host.stat", col: 3, row: 0, span: 3, rows: 3, params: [] },
          ],
        },
      ],
      DESKTOP_STAGE,
    );
    const sizing = (reference: string, stage: typeof DESKTOP_STAGE) =>
      sizingFor(containerApps, "host", reference, stage);
    const moved = placeWidgetInTree(
      tree,
      "a",
      { col: 6, row: 0, span: 3, rows: 3 },
      sizing,
      DESKTOP_STAGE,
    );
    expect(moved).not.toBeNull();
    expect(findWidgetInTree(moved ?? [], "a")).toMatchObject({ col: 6, row: 0 });
    expect(findWidgetInTree(moved ?? [], "box")).toMatchObject({ col: 0, row: 0 });
    // Overlapping a sibling, out of the inner grid or below the host floor is rejected.
    expect(
      placeWidgetInTree(tree, "a", { col: 3, row: 0, span: 3, rows: 3 }, sizing, DESKTOP_STAGE),
    ).toBeNull();
    expect(
      placeWidgetInTree(tree, "a", { col: 14, row: 0, span: 3, rows: 3 }, sizing, DESKTOP_STAGE),
    ).toBeNull();
    expect(
      placeWidgetInTree(tree, "a", { col: 0, row: 0, span: 2, rows: 2 }, sizing, DESKTOP_STAGE),
    ).toBeNull();
  });

  it("updates, removes and names instances across the whole tree", () => {
    const tree: WidgetInstance[] = [
      {
        id: "box",
        widget: "host.container",
        params: [],
        children: [{ id: "kpi", widget: "host.stat", params: [] }],
      },
    ];
    expect(freshInstanceId(tree, "kpi")).toBe("kpi-1");
    expect(freshInstanceId(tree, "box")).toBe("box-1");
    const updated = updateWidgetInTree(tree, "kpi", (widget) => ({ ...widget, label: "KPI" }));
    expect(findWidgetInTree(updated, "kpi")?.label).toBe("KPI");
    const oneRemoved = removeWidgetFromTree(
      updateWidgetInTree(updated, "box", (widget) => ({
        ...widget,
        children: [...(widget.children ?? []), { id: "second", widget: "host.stat", params: [] }],
      })),
      "kpi",
    );
    expect(findWidgetInTree(oneRemoved, "kpi")).toBeUndefined();
    expect(findWidgetInTree(oneRemoved, "second")).toBeDefined();
    const nestedRemoved = removeWidgetFromTree(oneRemoved, "second");
    expect(nestedRemoved[0]?.children).toBeUndefined();
    expect(removeWidgetFromTree(updated, "box")).toEqual([]);
  });

  it("formats nested tile boxes as percentages with the logical gap", () => {
    expect(nestedTileStyle({ col: 1, row: 1, span: 2, rows: 2 }, 4, 4, 4)).toBe(
      "left: calc(25% + 1px); top: calc(25% + 1px); width: calc(50% - 2px); height: calc(50% - 2px);",
    );
    expect(nestedTileStyle({ col: 0, row: 0, span: 4, rows: 4 }, 4, 4, 4)).toBe(
      "left: 0%; top: 0%; width: 100%; height: 100%;",
    );
  });

  it("keeps hidden definitions resolvable but out of the editor palette", () => {
    const apps: AppUi[] = [
      {
        owner: "acme",
        dashboards: [],
        widgets: [
          { ...def("public", "chart"), category: "Charts" },
          { ...def("private", "chart"), category: "Charts", visible_in_editor: false },
        ],
      },
    ];
    expect(catalogByCategory(apps)[0]?.entries.map((entry) => entry.def.name)).toEqual(["public"]);
    expect(resolveRefIn(apps, "acme", "acme.private")?.def.name).toBe("private");
    const normalized = normalizeForCatalog(
      apps,
      "acme",
      [{ id: "explicit", widget: "acme.private", params: [] }],
      DESKTOP_STAGE,
    );
    expect(normalized[0]?.widget).toBe("acme.private");
  });
});
