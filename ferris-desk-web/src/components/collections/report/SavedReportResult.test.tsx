// @vitest-environment jsdom
/**
 * A Script Report is not run with a hard-coded `{}`: its declared filters are
 * painted, their values reach the controller and the Run button posts them.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { QueryReportField } from "@/lib/query-report";
import type { PreparedReport } from "@/lib/prepared-report";
import type { SavedReport } from "@/lib/report-builder";

import {
  SavedReportResult,
  type SavedReportResultProps,
} from "./SavedReportResult";

const report: SavedReport = {
  name: "rpt-script",
  reportName: "By status",
  reportType: "Script Report",
  refDoctype: "Task",
  query: "",
  modified: "2026-01-01 00:00:00",
  owner: "admin@local",
};

const fields: QueryReportField[] = [
  {
    fieldname: "status",
    label: "Status",
    fieldtype: "Select",
    options: "Open\nClosed",
    inListView: false,
    inStandardFilter: false,
    required: true,
    defaultValue: "Open",
  },
  {
    fieldname: "min_amount",
    label: "Minimum",
    fieldtype: "Currency",
    options: null,
    inListView: false,
    inStandardFilter: false,
    required: false,
    defaultValue: null,
  },
];

function renderResult(overrides: Partial<SavedReportResultProps> = {}) {
  const props = {
    report,
    doctype: "Task",
    columns: [],
    rows: [],
    total: 0,
    totals: null,
    grouped: false,
    scanned: 0,
    truncated: false,
    loading: false,
    failure: null,
    definitionError: null,
    allowExport: true,
    queryFields: fields,
    queryValues: { status: "Open", min_amount: "" },
    queryHasRun: false,
    prepared: null,
    preparing: false,
    preparedPage: 1,
    preparedPages: 0,
    onQueryFilter: vi.fn(),
    onQueryClear: vi.fn(),
    onRun: vi.fn(),
    onPrepare: vi.fn(),
    onCancelPrepared: vi.fn(),
    onPreparedPage: vi.fn(),
    onExport: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  };
  render(() => <SavedReportResult {...props} />);
  return props;
}

afterEach(() => {
  cleanup();
});

describe("SavedReportResult for a Script Report", () => {
  it("paints one control per declared filter", () => {
    renderResult();
    expect(screen.getByText("Report filters")).toBeTruthy();
    expect(screen.getByText("Values for the filters the script declares, then run the report.")).toBeTruthy();
    expect(screen.getByLabelText(/Status/)).toBeTruthy();
    expect(screen.getByLabelText(/Minimum/)).toBeTruthy();
    expect(screen.getByText("Set the report filters and run it to see rows.")).toBeTruthy();
  });

  it("reports a control value and runs with it", () => {
    const props = renderResult();
    fireEvent.input(screen.getByLabelText(/Minimum/), { target: { value: "12.5" } });
    expect(props.onQueryFilter).toHaveBeenCalledWith("min_amount", "12.5");
    fireEvent.click(screen.getByRole("button", { name: "Run report" }));
    expect(props.onRun).toHaveBeenCalledTimes(1);
  });

  it("shows the server's validation failure", () => {
    renderResult({ failure: "invalid value for status: is required" });
    expect(screen.getByText("invalid value for status: is required")).toBeTruthy();
  });
});

function prepared(overrides: Partial<PreparedReport> = {}): PreparedReport {
  return {
    id: "prep-1",
    report: "rpt-script",
    status: "running",
    progress: 50,
    rowCount: 0,
    totalPages: 0,
    pageSize: 500,
    createdBy: "user-1",
    createdAt: "2026-01-01T00:00:00Z",
    startedAt: "2026-01-01T00:00:01Z",
    finishedAt: null,
    error: null,
    ...overrides,
  };
}

describe("SavedReportResult prepared reports", () => {
  it("offers Prepare and reports the click", () => {
    const props = renderResult();
    fireEvent.click(screen.getByRole("button", { name: "Prepare" }));
    expect(props.onPrepare).toHaveBeenCalledTimes(1);
  });

  it("shows a running run with progress and lets the user cancel it", () => {
    const props = renderResult({ prepared: prepared(), preparing: true });
    expect(screen.getByText("Preparing…", { selector: "span, div" })).toBeTruthy();
    expect(
      screen.getByLabelText("Preparing the report: 50%"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onCancelPrepared).toHaveBeenCalledTimes(1);
  });

  it("downloads a completed run and pages its stored rows", () => {
    const props = renderResult({
      prepared: prepared({
        status: "completed",
        progress: 100,
        rowCount: 501,
        totalPages: 2,
        finishedAt: "2026-01-01T00:00:02Z",
      }),
      preparedPage: 1,
      preparedPages: 2,
      columns: [{ fieldname: "name", label: "Name", fieldtype: "Data" }],
      rows: [{ name: "r001" }],
      total: 501,
      queryHasRun: true,
    });

    expect(screen.getByText("Prepared")).toBeTruthy();
    expect(screen.getByText("501 rows stored.")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Download CSV" }).getAttribute("href"),
    ).toBe("/api/report/prepared/prep-1/export?format=csv");
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(props.onPreparedPage).toHaveBeenCalledWith(2);
  });

  it("shows the failure the worker stored", () => {
    renderResult({
      prepared: prepared({
        status: "failed",
        progress: 100,
        error: "table report_fixture does not exist",
      }),
      preparing: false,
    });
    expect(screen.getByText("Preparation failed")).toBeTruthy();
    expect(screen.getByText("table report_fixture does not exist")).toBeTruthy();
  });
});
