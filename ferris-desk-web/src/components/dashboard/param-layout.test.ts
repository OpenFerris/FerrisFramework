
import { describe, expect, it } from "vitest";

import type { WidgetParam } from "@/lib/dashboard";
import type { FieldState } from "@/types/bridge";

import {
  buildParamLayout,
  paintedParams,
  paramSectionFlags,
  validateParamValues,
  visibleParamNames,
  type RuleEvaluator,
} from "./param-layout";

function param(
  name: string,
  valueType: string,
  extra: Partial<WidgetParam> = {},
): WidgetParam {
  return {
    name,
    "value-type": valueType,
    options: [],
    required: false,
    read_only: false,
    hidden: false,
    ...extra,
  };
}

/**
 * Stands in for the wasm artifact. The condition language itself is the core's
 * (covered by its Rust tests); these stubs only say whether the draft matches,
 * and the assertions below check the panel handed them the expression verbatim
 * and the whole draft.
 */
function fakeCore(answers: Record<string, boolean>): RuleEvaluator {
  return (expression) => {
    const answer = answers[expression];
    if (answer === undefined) {
      throw new Error(`unexpected expression: ${expression}`);
    }
    return answer;
  };
}

describe("widget parameter conditions", () => {
  const params = [
    param("mode", "Data", { default: "basic" }),
    param("advanced", "Check", { depends_on: "doc.mode == 'advanced'" }),
    param("detail", "Data", {
      depends_on: "enabled && (doc.mode == 'advanced' || !doc.locked)",
    }),
    param("hidden-by-definition", "Data", { hidden: true }),
  ];

  it("filters a simple condition and hands the core the whole draft", () => {
    const seen: Array<{ expression: string; fields: string }> = [];
    const evaluate: RuleEvaluator = (expression, fields) => {
      seen.push({ expression, fields });
      return expression === "doc.mode == 'advanced'";
    };
    const visible = visibleParamNames(params, { mode: "advanced" }, evaluate);
    expect([...visible]).toEqual(["mode", "advanced"]);
    expect(seen.map((call) => call.expression)).toContain("doc.mode == 'advanced'");
    // Every parameter, hidden or not, is in the draft a condition may read;
    // only the ones that declare `depends_on` are evaluated.
    expect(JSON.parse(seen[0]!.fields).map((field: FieldState) => field.fieldname)).toEqual([
      "mode",
      "advanced",
      "detail",
      "hidden-by-definition",
    ]);
  });

  it("keeps a complex &&/||/! expression untouched", () => {
    const expressions: string[] = [];
    const evaluate: RuleEvaluator = (expression) => {
      expressions.push(expression);
      return expression === "enabled && (doc.mode == 'advanced' || !doc.locked)";
    };
    const visible = visibleParamNames(
      params,
      { mode: "advanced", enabled: "1", locked: "0" },
      evaluate,
    );
    expect(visible.has("detail")).toBe(true);
    expect(expressions).toContain("enabled && (doc.mode == 'advanced' || !doc.locked)");
  });

  it("hides the parameter when the core answers false", () => {
    const visible = visibleParamNames(
      params,
      { mode: "basic" },
      fakeCore({
        "doc.mode == 'advanced'": false,
        "enabled && (doc.mode == 'advanced' || !doc.locked)": false,
      }),
    );
    expect(visible.has("advanced")).toBe(false);
    expect(visible.has("mode")).toBe(true);
  });

  it("evaluates a bare negation", () => {
    const locked = [
      param("locked", "Check"),
      param("open", "Data", { depends_on: "!doc.locked" }),
    ];
    const visible = visibleParamNames(
      locked,
      { locked: "1" },
      fakeCore({ "!doc.locked": false }),
    );
    expect(visible.has("open")).toBe(false);
  });
});

describe("widget parameter layout", () => {
  it("keeps the group fallback when no marker is declared", () => {
    const params = [
      param("a", "Data", { group: "Datos" }),
      param("b", "Data", { group: "Datos" }),
      param("c", "Data", { group: "Avanzado" }),
      param("d", "Data"),
    ];
    const tabs = buildParamLayout(params, () => true);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.sections.map((section) => section.label)).toEqual([
      "Datos",
      "Avanzado",
      "",
    ]);
    expect(
      tabs[0]?.sections[0]?.entries.map((entry) =>
        entry.kind === "param" ? entry.param.name : "",
      ),
    ).toEqual(["a", "b"]);
  });

  it("builds tabs, sections and columns from the markers", () => {
    const params = [
      param("first-tab", "Tab Break", { label: "Datos" }),
      param("a", "Data"),
      param("break", "Column Break"),
      param("b", "Data"),
      param("advanced", "Section Break", {
        label: "Avanzado",
        options: ["collapsible", "collapsed"],
      }),
      param("c", "Data"),
      param("second-tab", "Tab Break", { label: "Estilo" }),
      param("d", "Data"),
    ];
    const tabs = buildParamLayout(params, () => true);
    expect(tabs.map((tab) => tab.label)).toEqual(["Datos", "Estilo"]);
    expect(tabs[0]?.key).toBe("first-tab");
    expect(tabs[0]?.sections).toHaveLength(2);
    expect(tabs[0]?.sections[0]?.columns).toBe(2);
    expect(tabs[0]?.sections[0]?.entries).toHaveLength(2);
    expect(tabs[0]?.sections[1]).toMatchObject({
      label: "Avanzado",
      collapsible: true,
      collapsed: true,
      columns: 1,
    });
    expect(
      tabs[1]?.sections[0]?.entries.map((entry) =>
        entry.kind === "param" ? entry.param.name : "",
      ),
    ).toEqual(["d"]);
  });

  it("keeps a lone tab's label on its implicit section", () => {
    const tabs = buildParamLayout(
      [param("only-tab", "Tab Break", { label: "Estilo" }), param("a", "Data")],
      () => true,
    );
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.sections[0]?.label).toBe("Estilo");
  });

  it("caps declared columns at the form grid's four", () => {
    const params = [
      param("s", "Section Break", { label: "S" }),
      param("a", "Data"),
      param("c1", "Column Break"),
      param("b", "Data"),
      param("c2", "Column Break"),
      param("c", "Data"),
      param("c3", "Column Break"),
      param("d", "Data"),
      param("c4", "Column Break"),
      param("e", "Data"),
    ];
    expect(buildParamLayout(params, () => true)[0]?.sections[0]?.columns).toBe(4);
  });

  it("keeps a Heading inside its section", () => {
    const params = [
      param("s", "Section Break", { label: "Datos" }),
      param("h", "Heading", { label: "Nota" }),
      param("a", "Data"),
    ];
    const entries = buildParamLayout(params, () => true)[0]?.sections[0]?.entries ?? [];
    expect(entries[0]).toEqual({ kind: "heading", label: "Nota" });
  });

  it("reads the collapsible convention from the marker's options", () => {
    expect(paramSectionFlags(param("s", "Section Break"))).toEqual({
      collapsible: false,
      collapsed: false,
    });
    expect(paramSectionFlags(param("s", "Section Break", { options: ["collapsible"] }))).toEqual({
      collapsible: true,
      collapsed: false,
    });
    expect(
      paramSectionFlags(param("s", "Section Break", { options: ["collapsed"] })),
    ).toEqual({ collapsible: true, collapsed: true });
  });
});

describe("widget parameter visibility and validation", () => {
  it("does not paint a section or its fields when the Section Break is hidden", () => {
    const params = [
      param("basic", "Data"),
      param("advanced", "Section Break", {
        label: "Avanzado",
        depends_on: "doc.level == 'advanced'",
      }),
      param("rate", "Data", { required: true }),
    ];
    const visible = visibleParamNames(
      params,
      {},
      fakeCore({ "doc.level == 'advanced'": false }),
    );
    const tabs = buildParamLayout(params, (current) => visible.has(current.name));
    expect(paintedParams(tabs).map((current) => current.name)).toEqual(["basic"]);
  });

  it("does not block Apply on a required parameter hidden by depends_on", () => {
    const params = [
      param("mode", "Data", { default: "basic" }),
      param("amount", "number", {
        required: true,
        depends_on: "doc.mode == 'advanced'",
      }),
    ];
    const visible = visibleParamNames(
      params,
      { mode: "basic", amount: "" },
      fakeCore({ "doc.mode == 'advanced'": false }),
    );
    const tabs = buildParamLayout(params, (current) => visible.has(current.name));
    expect(validateParamValues(paintedParams(tabs), { mode: "basic", amount: "" })).toEqual({});

    const shown = visibleParamNames(
      params,
      { mode: "advanced", amount: "" },
      fakeCore({ "doc.mode == 'advanced'": true }),
    );
    const shownTabs = buildParamLayout(params, (current) => shown.has(current.name));
    expect(
      validateParamValues(paintedParams(shownTabs), { mode: "advanced", amount: "" }),
    ).toEqual({ amount: "required" });
  });

  it("validates number and JSON controls only when they carry a value", () => {
    const params = [
      param("amount", "number"),
      param("payload", "JSON"),
      param("empty", "number"),
    ];
    expect(
      validateParamValues(params, { amount: "abc", payload: "{no", empty: "" }),
    ).toEqual({ amount: "number", payload: "json" });
    expect(validateParamValues(params, { amount: "12", payload: "{}", empty: "" })).toEqual({});
  });
});
