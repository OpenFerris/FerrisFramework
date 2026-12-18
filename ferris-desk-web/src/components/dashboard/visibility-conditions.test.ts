import { describe, expect, it } from "vitest";

import {
  evaluateVisibilityCondition,
  parseVisibilityCondition,
  visibilityMethodKey,
  type VisibilityCondition,
  type VisibilityContext,
} from "./visibility-conditions";

const baseContext = (): VisibilityContext => ({
  doc: { status: "Open", assignee: "ada", meta: { team: "ops" } },
  methods: {},
  queries: {},
});

describe("visibility conditions", () => {
  it("parses doc, method and query leaves with the shared operators", () => {
    const parsed = parseVisibilityCondition(
      JSON.stringify({
        queries: {
          pending: {
            doctype: "Payslip",
            filters: { status: "Draft" },
            operation: "count",
          },
        },
        visible_when: {
          all: [
            { doc: "status", op: "equals", value: "Open" },
            { doc: "meta.team", op: "equals", value: "ops" },
            { method: "myapp.can_see", args: { team: "ops" }, field: "allowed" },
            { query: "pending", field: "value", op: "gt", value: 0 },
          ],
        },
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.value === null) {
      throw new Error("condition should parse");
    }
    const value = parsed.value;
    expect(value.methods).toHaveLength(1);
    expect(value.methods[0]).toMatchObject({ method: "myapp.can_see", args: { team: "ops" } });
    expect(value.allQueries[0]?.filters).toBe(
      JSON.stringify([["status", "equals", "Draft", false]]),
    );
    const tree = value.condition as { all: VisibilityCondition[] };
    expect(tree.all[0]).toEqual({ doc: "status", op: "equals", value: "Open" });
    expect(tree.all[2]).toMatchObject({ op: "equals", field: "allowed", value: true });
  });

  it("evaluates doc and method leaves and boolean composition", () => {
    const methodKey = visibilityMethodKey("myapp.can_see", { team: "ops" });
    const context: VisibilityContext = {
      ...baseContext(),
      methods: { [methodKey]: { ok: true, value: { allowed: true } } },
    };
    const condition: VisibilityCondition = {
      all: [
        { doc: "status", op: "equals", value: "Open" },
        { doc: "meta.team", op: "equals", value: "ops" },
        { doc: "assignee", op: "exists" },
        { method: "myapp.can_see", args: { team: "ops" }, field: "allowed", op: "equals", value: true },
        { not: { doc: "closed", op: "exists" } },
      ],
    };
    expect(evaluateVisibilityCondition(condition, context)).toBe(true);
    expect(
      evaluateVisibilityCondition(
        { doc: "status", op: "equals", value: "Closed" },
        context,
      ),
    ).toBe(false);
    expect(
      evaluateVisibilityCondition({ doc: "missing", op: "exists" }, context),
    ).toBe(false);
    expect(
      evaluateVisibilityCondition({ doc: "status", op: "in", value: ["Open", "Pending"] }, context),
    ).toBe(true);
  });

  it("is tri-state for failed methods and queries and fails open at the caller", () => {
    const failed: VisibilityCondition = {
      method: "myapp.fail",
      args: {},
      op: "equals",
      value: true,
    };
    expect(evaluateVisibilityCondition(failed, baseContext())).toBeNull();
    expect(evaluateVisibilityCondition({ not: failed }, baseContext())).toBeNull();
    expect(
      evaluateVisibilityCondition({ all: [{ doc: "status", op: "equals", value: "Open" }, failed] }, baseContext()),
    ).toBeNull();
    expect(
      evaluateVisibilityCondition({ any: [{ doc: "status", op: "equals", value: "Open" }, failed] }, baseContext()),
    ).toBe(true);
    expect(evaluateVisibilityCondition({ all: [{ doc: "status", op: "equals", value: "Closed" }, failed] }, baseContext())).toBe(false);
  });

  it("evaluates named query leaves", () => {
    const context: VisibilityContext = {
      ...baseContext(),
      queries: {
        pending: { kind: "aggregate", value: 2, count: 2, total: 2, exists: true },
      },
    };
    expect(
      evaluateVisibilityCondition(
        { query: "pending", field: "value", op: "gt", value: 0 },
        context,
      ),
    ).toBe(true);
    expect(
      evaluateVisibilityCondition({ query: "pending", field: "exists", op: "equals", value: true }, {
        ...baseContext(),
        queries: {},
      }),
    ).toBeNull();
  });

  it("rejects malformed JSON, operators, method args and unknown queries", () => {
    expect(parseVisibilityCondition("not json")).toEqual({ ok: false, error: "invalid_json" });
    expect(parseVisibilityCondition("[]")).toEqual({ ok: false, error: "invalid_condition" });
    expect(parseVisibilityCondition('{"doc":"x","op":"nope","value":1}')).toEqual({
      ok: false,
      error: "invalid_operator",
    });
    expect(parseVisibilityCondition('{"method":"x","args":"bad"}')).toEqual({
      ok: false,
      error: "invalid_method",
    });
    expect(parseVisibilityCondition('{"queries":"bad","visible_when":true}')).toEqual({
      ok: false,
      error: "invalid_query",
    });
    expect(parseVisibilityCondition('{"query":"missing","op":"exists"}')).toEqual({
      ok: false,
      error: "unknown_query",
    });
  });

  it("treats blank as no condition (always visible)", () => {
    expect(parseVisibilityCondition("   ")).toEqual({ ok: true, value: null });
  });
});
