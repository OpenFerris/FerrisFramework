// @vitest-environment jsdom
/**
 * The pure half of the action parameter form: the draft it seeds and the args
 * it submits. Layout markers never reach either, because the server validates
 * `args` against the declared parameters and rejects unknown keys.
 */

import { describe, expect, it } from "vitest";

import type { WidgetParam } from "@/lib/params";

import { actionArgs, defaultParamValues } from "./ActionParams";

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

describe("action parameter values", () => {
  it("seeds carry-value declarations and skips layout markers", () => {
    const params = [
      param("tab", "Tab Break", { label: "Data" }),
      param("note", "Data", { default: "hello" }),
      param("column", "Column Break"),
      param("flag", "bool", { default: "1" }),
      param("heading", "Heading", { label: "More" }),
      param("blueprint", "Read Only", { default: "computed" }),
      param("html", "HTML"),
    ];
    expect(defaultParamValues(params)).toEqual({ note: "hello", flag: "1" });
  });

  it("builds args from the declared values only", () => {
    const params = [
      param("tab", "Tab Break"),
      param("mode", "Data", { default: "basic" }),
      param("amount", "number"),
      param("section", "Section Break"),
    ];
    expect(actionArgs(params, { mode: "advanced", amount: "12" })).toEqual({
      mode: "advanced",
      amount: "12",
    });
    // A value the draft never touched still carries its declared default.
    expect(actionArgs(params, {})).toEqual({ mode: "basic", amount: "" });
  });
});
