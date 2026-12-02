import { describe, expect, it } from "vitest";

import { missingExports, readFormView } from "./wasm";
import type { FormArtifact } from "./wasm";

const noop = (): void => {};
const text = (): string => "";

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
