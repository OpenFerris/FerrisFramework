import { describe, expect, it } from "vitest";

import { readModuleCatalogue } from "./module-catalogue";

describe("readModuleCatalogue", () => {
  it("reads, trims, de-duplicates and sorts the declared modules", () => {
    expect(
      readModuleCatalogue({ modules: ["Sales", " HR ", "Sales", "", 42, null] }),
    ).toEqual(["HR", "Sales"]);
  });

  it("treats a malformed body as an empty catalogue", () => {
    expect(readModuleCatalogue(null)).toEqual([]);
    expect(readModuleCatalogue({})).toEqual([]);
    expect(readModuleCatalogue({ modules: "Sales" })).toEqual([]);
  });
});
