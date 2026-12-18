import { describe, expect, it } from "vitest";

import {
  docstatusFilter,
  docstatusWord,
  parseFilterRows,
  widgetFilters,
} from "./data";

describe("host widget filters", () => {
  it("maps docstatus ranks and words to the engine vocabulary", () => {
    expect(docstatusWord("0")).toBe("draft");
    expect(docstatusWord("1")).toBe("submitted");
    expect(docstatusWord("2")).toBe("cancelled");
    expect(docstatusWord("submitted")).toBe("submitted");
    expect(docstatusWord("all")).toBeUndefined();
    expect(docstatusFilter("0")).toBe(
      JSON.stringify([["docstatus", "equals", "draft", false]]),
    );
    expect(docstatusFilter("1")).toBe(
      JSON.stringify([["docstatus", "equals", "submitted", false]]),
    );
    expect(docstatusFilter("all")).toBeUndefined();
  });

  it("accepts structural rows, objects and equality maps", () => {
    expect(parseFilterRows('[["workflow_state","equals","Submitted"]]')).toEqual({
      ok: true,
      rows: [["workflow_state", "equals", "Submitted", false]],
    });
    expect(
      parseFilterRows('[{"field":"status","op":"in","value":["Draft","Issued"]}]'),
    ).toEqual({
      ok: true,
      rows: [["status", "in", "Draft,Issued", false]],
    });
    expect(parseFilterRows('{"workflow_state":"Submitted","billable":true}')).toEqual({
      ok: true,
      rows: [
        ["workflow_state", "equals", "Submitted", false],
        ["billable", "equals", "true", false],
      ],
    });
    expect(parseFilterRows("not json")).toEqual({ ok: false });
  });

  it("merges a widget filter JSON with its docstatus parameter", () => {
    const merged = widgetFilters('{"workflow_state":"Submitted"}', "0");
    expect(merged.ok).toBe(true);
    if (!merged.ok) {
      return;
    }
    expect(JSON.parse(merged.filters ?? "[]")).toEqual([
      ["workflow_state", "equals", "Submitted", false],
      ["docstatus", "equals", "draft", false],
    ]);
    expect(widgetFilters("[]", "all")).toEqual({ ok: true, filters: undefined });
  });
});
