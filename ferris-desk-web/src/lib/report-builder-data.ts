/**
 * Report Builder I/O. Every request goes through `lib/effects.ts`; this module
 * never calls `fetch` and never invents a response.
 *
 * The Report Docs are ordinary documents, so they are read and written through
 * the same generic resource API the rest of the Desk uses:
 *
 *   POST   /api/resource/Report/list
 *   POST   /api/resource/Report
 *   DELETE /api/resource/Report/{name}
 *   POST   /api/resource/{doctype}/list
 *
 * There is no second report store and no bespoke endpoint. `Report.query`
 * carries the List Report definition as documented in `lib/report-builder.ts`.
 */

import type { JsonValue } from "@bindings/serde_json/JsonValue";

import { tOr } from "@/app/text";
import {
  apiGet,
  apiRequest,
  errorText,
  type FetchOutcome,
  type FetchSuccess,
} from "@/lib/effects";
import {
  LIST_REPORT_TYPE,
  parseReportAggregateResult,
  parseSavedReport,
  serializeReportDefinition,
  type ReportAggregateRequest,
  type ReportAggregateResult,
  type ReportDefinition,
  type ReportListRequest,
  type SavedReport,
} from "./report-builder";

export type ReportLoad<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function failure(outcome: FetchOutcome, fallback: string): ReportLoad<never> {
  return { ok: false, message: errorText(outcome, fallback) };
}

/** The `Report` DocType metadata, read for its create/delete permissions. */
export async function fetchReportMeta(): Promise<ReportLoad<unknown>> {
  const outcome = await apiGet("/api/doctype/meta/Report");
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr(
        "views.report.builder.meta_failed",
        "Could not load the Report metadata.",
      ),
    );
  }
  return { ok: true, value: outcome.body };
}

/**
 * The current DocType metadata, used only when the page has not loaded it yet
 * (the Reports panel can mount before the generic report's first run lands).
 */
export async function fetchDocTypeMeta(
  doctype: string,
): Promise<ReportLoad<unknown>> {
  const outcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(doctype)}`);
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr(
        "views.report.builder.doctype_meta_failed",
        "Could not load the DocType metadata.",
      ),
    );
  }
  return { ok: true, value: outcome.body };
}

/**
 * Saved reports for one DocType.
 *
 * The server caps a page at 1000, which is far above the number of saved
 * definitions a DocType carries in practice; the panel is a list, not a feed,
 * so one page is the honest request.
 */
export async function fetchSavedReports(
  doctype: string,
): Promise<ReportLoad<SavedReport[]>> {
  const clean = doctype.trim();
  if (clean === "") {
    return { ok: true, value: [] };
  }
  const body = {
    limit_start: 0,
    limit_page_length: 1000,
    filters: JSON.stringify([["ref_doctype", "equals", clean, false]]),
    order_by: "modified desc",
    fields: ["name", "report_name", "report_type", "query", "modified", "owner"],
    search: null,
  } as unknown as JsonValue;
  const outcome = await apiRequest({
    method: "POST",
    path: "/api/resource/Report/list",
    body,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr(
        "views.report.builder.reports_load_failed",
        "Could not load the saved reports.",
      ),
    );
  }
  const value = outcome.body;
  if (
    value === null ||
    typeof value !== "object" ||
    !Array.isArray((value as { data?: unknown }).data)
  ) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.reports_invalid",
        "The server returned an unexpected list of reports.",
      ),
    };
  }
  const reports: SavedReport[] = [];
  for (const row of (value as { data: unknown[] }).data) {
    const report = parseSavedReport(row);
    if (report !== null) {
      reports.push(report);
    }
  }
  return { ok: true, value: reports };
}

export interface CreateListReportInput {
  /** The user-visible `report_name`. */
  name: string;
  doctype: string;
  definition: ReportDefinition;
}

/** Create one `Report` document whose type is `List Report`. */
export async function createListReport(
  input: CreateListReportInput,
): Promise<ReportLoad<SavedReport>> {
  const body = {
    report_name: input.name.trim(),
    ref_doctype: input.doctype,
    report_type: LIST_REPORT_TYPE,
    query: serializeReportDefinition(input.definition),
  } as unknown as JsonValue;
  const outcome = await apiRequest({
    method: "POST",
    path: "/api/resource/Report",
    body,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.save_failed", "Could not save the report."),
    );
  }
  const saved = parseSavedReport(outcome.body);
  if (saved === null) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.save_invalid",
        "The server saved the report but returned an unexpected document.",
      ),
    };
  }
  return { ok: true, value: saved };
}

export interface UpdateListReportInput {
  /** The `Report` document name. */
  name: string;
  /** The user-visible `report_name`. */
  reportName: string;
  doctype: string;
  definition: ReportDefinition;
}

/**
 * Update one saved `List Report` in place.
 *
 * The route is the generic resource update; the server authorizes the
 * individual document. The body repeats the DocType/type so an
 * administrator-authored row cannot be retyped by a partial update.
 */
export async function updateListReport(
  input: UpdateListReportInput,
): Promise<ReportLoad<SavedReport>> {
  const body = {
    report_name: input.reportName.trim(),
    ref_doctype: input.doctype,
    report_type: LIST_REPORT_TYPE,
    query: serializeReportDefinition(input.definition),
  } as unknown as JsonValue;
  const outcome = await apiRequest({
    method: "PUT",
    path: `/api/resource/Report/${encodeURIComponent(input.name)}`,
    body,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.update_failed", "Could not update the report."),
    );
  }
  const saved = parseSavedReport(outcome.body);
  if (saved === null) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.save_invalid",
        "The server saved the report but returned an unexpected document.",
      ),
    };
  }
  return { ok: true, value: saved };
}

/** Delete one saved report; the server authorizes the document. */
export async function deleteSavedReport(name: string): Promise<ReportLoad<null>> {
  const outcome = await apiRequest({
    method: "DELETE",
    path: `/api/resource/Report/${encodeURIComponent(name)}`,
    body: null,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.delete_failed", "Could not delete the report."),
    );
  }
  return { ok: true, value: null };
}

/** One page of rows for a saved definition. */
export interface ReportRows {
  data: JsonValue[];
  total: number;
}

function isRowsBody(value: unknown): value is ReportRows {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const candidate = value as { data?: unknown; total?: unknown };
  return Array.isArray(candidate.data) && typeof candidate.total === "number";
}

/** Run a saved definition through the existing list endpoint. */
export async function fetchReportRows(
  doctype: string,
  request: ReportListRequest,
): Promise<ReportLoad<ReportRows>> {
  const body = {
    limit_start: 0,
    limit_page_length: request.limit,
    filters: request.filters,
    order_by: request.orderBy,
    fields: request.fields,
    search: null,
  } as unknown as JsonValue;
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${encodeURIComponent(doctype)}/list`,
    body,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.run_failed", "Could not run the saved report."),
    );
  }
  if (!isRowsBody(outcome.body)) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.rows_invalid",
        "The server returned an unexpected report result.",
      ),
    };
  }
  return { ok: true, value: outcome.body };
}

/**
 * Run a grouped definition through `POST /api/resource/{doctype}/aggregate`.
 *
 * The body carries `group_by`/`aggregates` and the same filters/limit the list
 * path uses. The response is parsed into columns + rows + totals; the server
 * remains the only authority for permission, field validation and the scan
 * bound.
 */
export async function fetchReportAggregate(
  doctype: string,
  request: ReportAggregateRequest,
): Promise<ReportLoad<ReportAggregateResult>> {
  const body = {
    group_by: request.groupBy,
    aggregates: request.aggregates.map((aggregate) => ({
      func: aggregate.func,
      field: aggregate.field,
      alias: aggregate.alias,
    })),
    filters: request.filters,
    limit: request.limit,
    search: null,
  } as unknown as JsonValue;
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${encodeURIComponent(doctype)}/aggregate`,
    body,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.run_failed", "Could not run the saved report."),
    );
  }
  const result = parseReportAggregateResult(outcome.body);
  if (result === null) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.rows_invalid",
        "The server returned an unexpected report result.",
      ),
    };
  }
  return { ok: true, value: result };
}
