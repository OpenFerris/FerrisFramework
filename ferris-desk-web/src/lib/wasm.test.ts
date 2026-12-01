import { describe, expect, it } from "vitest";

import { missingExports } from "./wasm";

const noop = (): void => {};
const text = (): string => "";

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
