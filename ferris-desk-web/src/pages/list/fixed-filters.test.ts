import { describe, expect, it } from "vitest";

import { readFixedFilters } from "./use-list-view";

describe("readFixedFilters", () => {
  it("reads the structural filters a workspace link carries", () => {
    const search =
      "?filters=" +
      encodeURIComponent(
        JSON.stringify([{ field: "workflow_state", op: "equals", value: "Approved" }]),
      );
    expect(readFixedFilters(search)).toEqual([
      { field: "workflow_state", op: "equals", value: "Approved", or: false },
    ]);
  });

  it("drops malformed rows, unknown operators and missing fields", () => {
    const search =
      "?filters=" +
      encodeURIComponent(
        JSON.stringify([
          { field: "status", op: "=", value: "Open" },
          { field: "", op: "equals", value: "x" },
          null,
          { field: "status", op: "equals", value: "Open", or: true },
        ]),
      );
    expect(readFixedFilters(search)).toEqual([
      { field: "status", op: "equals", value: "Open", or: false },
    ]);
  });

  it("ignores a missing or non-JSON value", () => {
    expect(readFixedFilters("")).toEqual([]);
    expect(readFixedFilters("?filters=not-json")).toEqual([]);
    expect(readFixedFilters("?filters=%5B%5D")).toEqual([]);
  });
});
