/**
 * The prepared-report wire shapes: the Desk must read the server's snake_case
 * fields and never invent a status it does not recognise.
 */

import { describe, expect, it } from "vitest";

import {
  parsePreparedPage,
  parsePreparedReport,
  preparedExportUrl,
} from "./prepared-report";

describe("parsePreparedReport", () => {
  it("reads the stored run and its coarse progress", () => {
    const prepared = parsePreparedReport({
      id: "prep-1",
      report: "Open Items",
      status: "running",
      progress: 50,
      row_count: 12,
      total_pages: 1,
      page_size: 500,
      created_by: "ada@example.com",
      created_at: "2026-01-01T00:00:00Z",
      started_at: "2026-01-01T00:00:01Z",
      finished_at: null,
      error: null,
    });
    expect(prepared).not.toBeNull();
    expect(prepared?.status).toBe("running");
    expect(prepared?.progress).toBe(50);
    expect(prepared?.rowCount).toBe(12);
    expect(prepared?.totalPages).toBe(1);
    expect(prepared?.startedAt).toBe("2026-01-01T00:00:01Z");
  });

  it("rejects an unknown status instead of guessing completed", () => {
    expect(parsePreparedReport({ id: "prep-1", status: "weird" })).toBeNull();
  });

  it("keeps a failure message", () => {
    const prepared = parsePreparedReport({
      id: "prep-1",
      report: "Open Items",
      status: "failed",
      progress: 100,
      error: "no such table",
    });
    expect(prepared?.status).toBe("failed");
    expect(prepared?.error).toBe("no such table");
  });
});

describe("parsePreparedPage", () => {
  it("zips positional rows with the stored columns", () => {
    const page = parsePreparedPage({
      page: 2,
      page_size: 500,
      total_rows: 501,
      total_pages: 2,
      columns: [
        { fieldname: "name", label: "Name", fieldtype: "Data" },
        { fieldname: "status", label: "Status", fieldtype: "Data" },
      ],
      rows: [["r500", "open"], ["r501"]],
    });
    expect(page?.page).toBe(2);
    expect(page?.totalRows).toBe(501);
    expect(page?.rows[0]).toEqual({ name: "r500", status: "open" });
    expect(page?.rows[1]).toEqual({ name: "r501", status: null });
  });

  it("rejects a row that is not an array", () => {
    expect(
      parsePreparedPage({ columns: [], rows: [{ name: "x" }] }),
    ).toBeNull();
  });
});

describe("preparedExportUrl", () => {
  it("encodes the id and keeps the format", () => {
    expect(preparedExportUrl("a/b", "csv")).toBe(
      "/api/report/prepared/a%2Fb/export?format=csv",
    );
  });
});
