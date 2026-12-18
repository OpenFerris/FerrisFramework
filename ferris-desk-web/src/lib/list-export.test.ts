import { describe, expect, it } from "vitest";

import { exportFilename, filteredExportPath } from "./list-export";

describe("filteredExportPath", () => {
  it("carries the list's structural filters, search and order", () => {
    const path = filteredExportPath("Sales Invoice", {
      format: "csv",
      filters: [
        { field: "status", op: "equals", value: "Open", or: false },
        { field: "customer", op: "in", value: '["ACME","Globex"]', or: false },
      ],
      search: "march invoice",
      orderBy: "creation desc",
      limit: 500,
    });

    const url = new URL(path, "http://desk.local");
    expect(url.pathname).toBe("/api/data/export/Sales%20Invoice");
    expect(url.searchParams.get("format")).toBe("csv");
    expect(JSON.parse(url.searchParams.get("filters") ?? "null")).toEqual([
      ["status", "equals", "Open", false],
      ["customer", "in", '["ACME","Globex"]', false],
    ]);
    expect(url.searchParams.get("search")).toBe("march invoice");
    expect(url.searchParams.get("order_by")).toBe("creation desc");
    expect(url.searchParams.get("limit")).toBe("500");
  });

  it("omits an empty search and filter set", () => {
    const path = filteredExportPath("Task", {
      format: "json",
      filters: [],
      search: "   ",
      orderBy: null,
    });
    const url = new URL(path, "http://desk.local");
    expect(url.searchParams.get("format")).toBe("json");
    expect(url.searchParams.get("filters")).toBeNull();
    expect(url.searchParams.get("search")).toBeNull();
    expect(url.searchParams.get("order_by")).toBeNull();
    expect(url.searchParams.get("limit")).toBe("10000");
  });

  it("names the file after the doctype in the requested format", () => {
    expect(exportFilename("Sales Invoice", "csv")).toBe("Sales Invoice.csv");
    expect(exportFilename("Web Page", "json")).toBe("Web Page.json");
    expect(exportFilename("", "csv")).toBe("documents.csv");
  });
});
