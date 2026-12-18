import { describe, expect, it } from "vitest";

import {
  evaluateActionCondition,
  labelPlaceholders,
  parseActionConditions,
  resolveActionField,
  resolveActionState,
  type ActionCondition,
  type ActionQueryContext,
} from "./action-conditions";

const latest: ActionQueryContext = {
  kind: "list",
  count: 3,
  exists: true,
  latest: { name: "WP-3", workflow_state: "Submitted", total_hours: "4.5" },
};
const pending: ActionQueryContext = {
  kind: "aggregate",
  value: 2,
  count: 2,
  total: 2,
  exists: true,
};

describe("host.action conditions", () => {
  it("parses complex conditions and carries referenced fields into the query", () => {
    const parsed = parseActionConditions(JSON.stringify({
      queries: {
        latest: {
          doctype: "Work Part",
          filters: [["workflow_state", "equals", "Submitted"]],
          limit: 1,
        },
        pending: {
          doctype: "Payslip",
          filters: { status: "Draft" },
          operation: "count",
        },
      },
      disabled_when: {
        all: [
          { query: "latest", field: "workflow_state", op: "in", value: ["Submitted", "Approved"] },
          { not: { query: "pending", op: "gt", value: 5 } },
        ],
      },
      variant_when: [
        {
          when: { query: "pending", field: "value", op: "gte", value: 1 },
          variant: "danger",
        },
      ],
    }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.value === null) {
      throw new Error("conditions should parse");
    }
    const value = parsed.value;
    expect(value.queries.latest?.fields).toEqual(["workflow_state"]);
    expect(value.queries.latest?.orderBy).toBe("creation desc");
    expect(value.queries.pending?.filters).toBe(
      JSON.stringify([["status", "equals", "Draft", false]]),
    );
    expect(value.disabledWhen).toBeDefined();
    expect(value.variantWhen[0]?.variant).toBe("danger");
  });

  it("rejects malformed conditions instead of guessing", () => {
    expect(parseActionConditions("not json").ok).toBe(false);
    expect(parseActionConditions(JSON.stringify({ disabled_when: { query: "missing" } })).ok).toBe(
      false,
    );
    expect(parseActionConditions(JSON.stringify({
      queries: { q: { doctype: "Work Part" } },
      disabled_when: { query: "q", op: "unknown", value: 1 },
    })).ok).toBe(false);
  });

  it("evaluates and/or/not, numeric comparisons, workflows and variant rules", () => {
    const parsed = parseActionConditions(JSON.stringify({
      queries: {
        latest: { doctype: "Work Part", limit: 1 },
        pending: { doctype: "Payslip", operation: "count" },
      },
      disabled_when: {
        any: [
          { query: "latest", field: "workflow_state", op: "equals", value: "Paid" },
          { all: [
            { query: "latest", field: "workflow_state", op: "in", value: ["Submitted", "Approved"] },
            { query: "pending", field: "value", op: "gt", value: 1 },
          ] },
        ],
      },
      hidden_when: { not: { query: "latest", field: "workflow_state", op: "exists" } },
      variant_when: [
        { when: { query: "pending", field: "value", op: "gte", value: 1 }, variant: "danger" },
      ],
    }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.value === null) {
      throw new Error("conditions should parse");
    }
    const value = parsed.value;
    const contexts = { latest, pending };
    expect(evaluateActionCondition(
      { query: "latest", field: "workflow_state", op: "equals", value: "Submitted" },
      contexts,
    )).toBe(true);
    expect(resolveActionState(value, contexts, false)).toEqual({
      disabled: true,
      hidden: false,
      variant: "danger",
    });
    expect(resolveActionState(value, {}, true)).toEqual({
      disabled: true,
      hidden: false,
    });
  });

  it("fails open when a query context is missing", () => {
    const condition: ActionCondition = { query: "latest", field: "workflow_state", op: "equals", value: "Paid" };
    expect(evaluateActionCondition(condition, {})).toBe(false);
  });

  it("projects and resolves dynamic label placeholders through child tables", () => {
    const parsed = parseActionConditions(
      JSON.stringify({
        queries: { last: { doctype: "Work Part", limit: 1 } },
        disabled_when: { not: { query: "last", field: "latest", op: "exists" } },
      }),
      "Repeat last: {last.client_name} / {last.lines.0.project}",
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok || parsed.value === null) {
      throw new Error("conditions should parse");
    }
    expect([...(parsed.value.queries.last?.fields ?? [])].sort()).toEqual([
      "client_name",
      "lines",
    ]);
    expect(
      labelPlaceholders("Repeat last: {last.client_name} / {last.lines.0.project}").map(
        (placeholder) => placeholder.token,
      ),
    ).toEqual(["last.client_name", "last.lines.0.project"]);
    // A plain `{title}` is not a query placeholder.
    expect(labelPlaceholders("{title}")).toEqual([]);

    const context: ActionQueryContext = {
      kind: "list",
      count: 1,
      exists: true,
      latest: {
        client_name: "Centro",
        lines: [{ project: "P-003" }, { project: "P-004" }],
      },
    };
    expect(resolveActionField(context, "client_name")).toBe("Centro");
    expect(resolveActionField(context, "lines.0.project")).toBe("P-003");
    expect(resolveActionField(context, "lines.5.project")).toBeUndefined();
    expect(resolveActionField(context, "lines.0.missing")).toBeUndefined();
  });
});
