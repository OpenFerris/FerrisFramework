import { describe, expect, it } from "vitest";

import {
  evaluateFormRule,
  evaluateFormRuleStrict,
  evaluateRule,
  evaluateRuleStrict,
  missingExports,
  readFormView,
} from "./wasm";
import type { FormArtifact, RulesArtifact } from "./wasm";

const noop = (): void => {};
const text = (): string => "";

function rules(overrides: Partial<RulesArtifact> = {}): RulesArtifact {
  return {
    default: async () => undefined,
    eval_rule: () => true,
    version: text,
    ...overrides,
  };
}

describe("evaluateRule", () => {
  it("treats an empty expression, no module and a stale artifact as visible", () => {
    expect(evaluateRule(null, "doc.a == 1", "[]")).toBe(true);
    expect(evaluateRule(rules(), "", "[]")).toBe(true);
    expect(evaluateRule(rules(), null, "[]")).toBe(true);
    expect(evaluateRule(rules(), undefined, "[]")).toBe(true);
  });

  it("hands the expression and the serialized fields to the core unchanged", () => {
    const calls: Array<[string, string]> = [];
    const module = rules({
      eval_rule: (expression, fields) => {
        calls.push([expression, fields]);
        return false;
      },
    });
    expect(evaluateRule(module, "enabled && (doc.mode == 'advanced' || !doc.locked)", '[{"a":1}]')).toBe(false);
    expect(calls).toEqual([
      ["enabled && (doc.mode == 'advanced' || !doc.locked)", '[{"a":1}]'],
    ]);
  });

  it("fails open when the artifact throws", () => {
    const module = rules({
      eval_rule: () => {
        throw new Error("boom");
      },
    });
    expect(evaluateRule(module, "doc.a == 1", "[]")).toBe(true);
  });

  it("keeps the parse failure apart in the strict variant", () => {
    const module = rules({ eval_rule_strict: () => undefined });
    expect(evaluateRuleStrict(module, "doc.a ==", "[]")).toBeNull();

    const broken = rules({
      eval_rule_strict: () => {
        throw new Error("boom");
      },
    });
    expect(evaluateRuleStrict(broken, "doc.a ==", "[]")).toBeNull();
  });

  it("falls back to eval_rule when the artifact predates the strict export", () => {
    expect(evaluateRuleStrict(rules({ eval_rule: () => false }), "doc.a == 1", "[]")).toBe(false);
  });
});

describe("evaluateFormRule", () => {
  it("passes is_new/is_dirty so __islocal is answered", () => {
    const calls: Array<[string, string, boolean, boolean]> = [];
    const module = rules({
      eval_rule_ctx: (expression, fields, isNew, isDirty) => {
        calls.push([expression, fields, isNew, isDirty]);
        return !isNew;
      },
    });

    expect(evaluateFormRule(module, "__islocal", "[]", true, false)).toBe(false);
    expect(evaluateFormRule(module, "!__islocal", "[]", false, true)).toBe(true);
    expect(calls).toEqual([
      ["__islocal", "[]", true, false],
      ["!__islocal", "[]", false, true],
    ]);
  });

  it("keeps the old fail-open behaviour on an artifact without the context export", () => {
    expect(evaluateFormRule(rules({ eval_rule: () => true }), "__islocal", "[]", true, false)).toBe(
      true,
    );
  });

  it("keeps the parse failure apart in the context-aware strict variant", () => {
    const module = rules({ eval_rule_strict_ctx: () => undefined });
    expect(evaluateFormRuleStrict(module, "__islocal ==", "[]", true, false)).toBeNull();
    expect(
      evaluateFormRuleStrict(rules({ eval_rule_strict: () => false }), "!__islocal", "[]", false, false),
    ).toBe(false);
  });
});

function formView(json: string): FormArtifact {
  return { form_view: () => json } as unknown as FormArtifact;
}

describe("missingExports", () => {
  it("accepts a complete form artifact", () => {
    expect(
      missingExports("form", {
        version: text,
        form_open: text,
        form_dispatch: text,
        form_view: text,
        form_close: noop,
      }),
    ).toEqual([]);
  });

  it("accepts a complete list artifact", () => {
    expect(
      missingExports("list", {
        version: text,
        list_open: text,
        list_dispatch: text,
        list_view: text,
        list_close: noop,
      }),
    ).toEqual([]);
  });

  it("names one missing form export", () => {
    expect(
      missingExports("form", {
        form_open: text,
        form_dispatch: text,
        form_close: noop,
      }),
    ).toEqual(["form_view"]);
  });

  it("reports every list export a form artifact lacks", () => {
    expect(missingExports("list", { version: text, eval_rule: text })).toEqual([
      "list_open",
      "list_dispatch",
      "list_view",
      "list_close",
    ]);
  });

  it("treats a non-function property as missing", () => {
    expect(
      missingExports("form", {
        form_open: "form_open",
        form_dispatch: text,
        form_view: text,
        form_close: null,
      }),
    ).toEqual(["form_open", "form_close"]);
  });

  it("reads a bare FormView whose own `error` field is not a facade failure", () => {
    const view = readFormView(
      formView('{"doctype":"Task","error":null,"fields":[]}'),
      1,
    );
    expect(view.ok).toBe(true);
    if (view.ok) {
      expect(view.value.doctype).toBe("Task");
    }

    const keyed = readFormView(
      formView('{"doctype":"Task","error":{"key":"x","args":[]},"fields":[]}'),
      1,
    );
    expect(keyed.ok).toBe(true);
  });

  it("recognises the form_view failure envelope", () => {
    const failure = readFormView(
      formView('{"error":{"code":"handle","message":"unknown form handle"}}'),
      1,
    );
    expect(failure).toEqual({
      ok: false,
      error: { code: "handle", message: "unknown form handle" },
    });
    expect(readFormView(formView("{not json"), 1).ok).toBe(false);
  });

  it("does not require `version` here (load() checks it separately)", () => {
    expect(
      missingExports("form", {
        form_open: text,
        form_dispatch: text,
        form_view: text,
        form_close: noop,
      }),
    ).toEqual([]);
  });
});
