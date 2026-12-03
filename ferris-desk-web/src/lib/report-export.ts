/**
 * Export of a saved report result.
 *
 * List reports are exported from the rows the Desk already paints (CSV keeps
 * the same columns; JSON carries columns, rows and the grouped totals). Query
 * and Script reports are re-run by the server's export route, so the same
 * read-only guard, row cap and deadline apply to the file.
 */

import type { JsonValue } from "@/types/bridge";

import { tOr } from "@/app/text";
import { pushToast } from "@/lib/effects";
import { buildCsv, csvFilename, downloadText } from "@/lib/list-export";
import type { ListMetaField } from "@/lib/list-meta";
import {
  exportQueryReport,
  missingDeclaredFilters,
  queryReportFields,
  queryReportPayload,
  type QueryReportDefinition,
} from "@/lib/query-report";
import type { ReportColumn } from "@/lib/report";
import {
  isQueryReport,
  isScriptReport,
  type ReportExportFormat,
  type SavedReport,
} from "@/lib/report-builder";
import { reportResultJson } from "@/lib/report-aggregate";

export interface SavedReportExportInput {
  report: SavedReport;
  format: ReportExportFormat;
  columns: readonly ReportColumn[];
  rows: readonly JsonValue[];
  totals: Record<string, JsonValue> | null;
  /** The list's `allow_export`; Query/Script reports use the server's right. */
  allowExport: boolean;
  queryDefinition: QueryReportDefinition | null;
  queryValues: Readonly<Record<string, string>>;
  fields: readonly ListMetaField[];
}

function filename(reportName: string, format: ReportExportFormat): string {
  const base = csvFilename(reportName).replace(/\.csv$/i, "");
  return `${base}.${format}`;
}

function notifyDownload(failed: boolean): void {
  if (failed) {
    pushToast(
      "error",
      tOr(
        "views.report.builder.export_failed",
        "The browser could not start the download.",
      ),
    );
  }
}

async function downloadServerExport(
  report: SavedReport,
  filters: Record<string, JsonValue>,
  format: ReportExportFormat,
): Promise<void> {
  const result = await exportQueryReport(report.name, filters, format);
  if (!result.ok) {
    pushToast("error", result.message);
    return;
  }
  if (result.value.trim() === "") {
    pushToast("error", tOr("views.report.export_empty", "There is nothing to export."));
    return;
  }
  const mime = format === "json" ? "application/json" : "text/csv";
  notifyDownload(!downloadText(filename(report.reportName, format), mime, result.value));
}

async function exportDeclared(
  input: SavedReportExportInput,
): Promise<void> {
  const definition = input.queryDefinition;
  if (definition === null) {
    return;
  }
  const resolved = queryReportFields(definition, input.fields);
  const missing = missingDeclaredFilters(
    input.report.reportType,
    resolved,
    input.queryValues,
  );
  if (missing.length > 0) {
    pushToast(
      "error",
      tOr(
        "views.report.builder.query_filter_required",
        "A value is required for: {fields}.",
        [["fields", missing.map((field) => field.label ?? field.fieldname).join(", ")]],
      ),
    );
    return;
  }
  await downloadServerExport(
    input.report,
    queryReportPayload(resolved, input.queryValues),
    input.format,
  );
}

/** Export the selected report in `format`, or explain why it cannot. */
export async function exportSavedReport(
  input: SavedReportExportInput,
): Promise<void> {
  const { report, format } = input;
  if (isQueryReport(report.reportType) || isScriptReport(report.reportType)) {
    // Both publish a declaration; export re-runs the report server-side, so it
    // must post the same values a run would.
    await exportDeclared(input);
    return;
  }
  if (!input.allowExport) {
    return;
  }
  const records = input.rows.filter(
    (row): row is Record<string, JsonValue> =>
      row !== null && typeof row === "object" && !Array.isArray(row),
  );
  if (records.length === 0) {
    pushToast("error", tOr("views.report.export_empty", "There is nothing to export."));
    return;
  }
  let exportRows = records;
  if (input.totals !== null) {
    const totalRow: Record<string, JsonValue> = { ...input.totals };
    const firstGroup = input.columns.find((column) => column.kind === "group");
    if (firstGroup !== undefined) {
      totalRow[firstGroup.fieldname] = tOr("views.report.builder.totals", "Total");
    }
    exportRows = [...records, totalRow];
  }
  const content =
    format === "json"
      ? reportResultJson(input.columns, records, input.totals)
      : buildCsv(
          input.columns.map((column) => ({
            ...column,
            width: null,
            sortable: false,
            options: null,
          })),
          exportRows,
        );
  if (content === "") {
    pushToast("error", tOr("views.report.export_empty", "There is nothing to export."));
    return;
  }
  const mime = format === "json" ? "application/json" : "text/csv";
  notifyDownload(!downloadText(filename(report.reportName, format), mime, content));
}
