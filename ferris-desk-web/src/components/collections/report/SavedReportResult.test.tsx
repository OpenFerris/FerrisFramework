// @vitest-environment jsdom
/**
 * A Script Report is not run with a hard-coded `{}`: its declared filters are
 * painted, their values reach the controller and the Run button posts them.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { QueryReportField } from "@/lib/query-report";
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
    onQueryFilter: vi.fn(),
    onQueryClear: vi.fn(),
    onRun: vi.fn(),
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
