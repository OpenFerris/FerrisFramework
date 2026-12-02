/**
 * **Prepared reports**: the server's asynchronous runner, read from the Desk.
 *
 * A large report is queued instead of run in the request:
 *
 *   POST   /api/report/{name}/prepare      `{ filters }` → the queued run
 *   GET    /api/report/prepared/{id}       status, progress and row count
 *   GET    /api/report/prepared/{id}/rows  one page of the stored result
 *   DELETE /api/report/prepared/{id}       cancel the run and forget its rows
 *
 * The preview and its pages never leave the server either: the definition is
 * the same one `lib/query-report.ts` reads, and the Desk only paints what the
 * server answers. The CSV the download anchor points at is served from the
 * stored pages, so it neither re-runs the report nor blocks the UI.
 *
 * Every request goes through `lib/effects.ts`; this module never calls `fetch`.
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
import { readColumn } from "@/lib/query-report";
import type { ReportColumn } from "@/lib/report";
import type { ReportLoad } from "@/lib/report-builder-data";

export type PreparedReportStatus = "queued" | "running" | "completed" | "failed";

/** One prepared run, as `GET /api/report/prepared/{id}` publishes it. */
export interface PreparedReport {
  id: string;
  report: string;
  status: PreparedReportStatus;
  /** Coarse stage percentage (0, 50 or 100); the server decides it. */
  progress: number;
  rowCount: number;
  totalPages: number;
  pageSize: number;
  createdBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

/** One page of a prepared result, already shaped for `ReportTable`. */
export interface PreparedReportPage {
  page: number;
  pageSize: number;
  totalRows: number;
  totalPages: number;
  columns: ReportColumn[];
  rows: Record<string, JsonValue>[];
}

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function failure(outcome: FetchOutcome, fallback: string): ReportLoad<never> {
  return { ok: false, message: errorText(outcome, fallback) };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asInteger(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function statusOf(value: unknown): PreparedReportStatus | null {
  switch (value) {
    case "queued":
    case "running":
    case "completed":
    case "failed":
      return value;
    default:
      return null;
  }
}

/** Read a prepared-run envelope; an unrecognised status is not guessed. */
export function parsePreparedReport(value: unknown): PreparedReport | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const id = asText(record.id);
  const status = statusOf(record.status);
  if (id === "" || status === null) {
    return null;
  }
  return {
    id,
    report: asText(record.report),
    status,
    progress: Math.min(100, Math.max(0, asInteger(record.progress))),
    rowCount: Math.max(0, asInteger(record.row_count)),
    totalPages: Math.max(0, asInteger(record.total_pages)),
    pageSize: Math.max(1, asInteger(record.page_size, 1)),
    createdBy: asText(record.created_by),
    createdAt: asText(record.created_at),
    startedAt: typeof record.started_at === "string" ? record.started_at : null,
    finishedAt: typeof record.finished_at === "string" ? record.finished_at : null,
    error: asText(record.error) === "" ? null : asText(record.error),
  };
}

/** Read one page: positional rows are zipped with the stored columns. */
export function parsePreparedPage(value: unknown): PreparedReportPage | null {
  const record = asRecord(value);
  if (record === null || !Array.isArray(record.columns) || !Array.isArray(record.rows)) {
    return null;
  }
  const columns: ReportColumn[] = [];
  for (const entry of record.columns) {
    const column = readColumn(entry);
    if (column !== null) {
      columns.push(column);
    }
  }
  const rows: Record<string, JsonValue>[] = [];
  for (const entry of record.rows) {
    if (!Array.isArray(entry)) {
      return null;
    }
    const row: Record<string, JsonValue> = {};
    columns.forEach((column, index) => {
      row[column.fieldname] = (entry[index] ?? null) as JsonValue;
    });
    rows.push(row);
  }
  return {
    page: Math.max(1, asInteger(record.page, 1)),
    pageSize: Math.max(1, asInteger(record.page_size, 1)),
    totalRows: Math.max(0, asInteger(record.total_rows)),
    totalPages: Math.max(0, asInteger(record.total_pages)),
    columns,
    rows,
  };
}

/** Queue a report and return the run the server stored. */
export async function prepareReport(
  name: string,
  filters: Record<string, JsonValue>,
): Promise<ReportLoad<PreparedReport>> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/report/${encodeURIComponent(name)}/prepare`,
    body: { filters } as unknown as JsonValue,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.prepare_failed", "Could not prepare the report."),
    );
  }
  const prepared = parsePreparedReport(outcome.body);
  if (prepared === null) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.prepare_invalid",
        "The server returned an unexpected prepared report.",
      ),
    };
  }
  return { ok: true, value: prepared };
}

/** Read the current status and progress of one prepared run. */
export async function fetchPreparedReport(
  id: string,
): Promise<ReportLoad<PreparedReport>> {
  const outcome = await apiGet(`/api/report/prepared/${encodeURIComponent(id)}`);
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.prepare_status_failed", "Could not read the prepared report."),
    );
  }
  const prepared = parsePreparedReport(outcome.body);
  if (prepared === null) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.prepare_status_invalid",
        "The server returned an unexpected prepared report.",
      ),
    };
  }
  return { ok: true, value: prepared };
}

/** Read one page of a completed prepared report. */
export async function fetchPreparedPage(
  id: string,
  page: number,
): Promise<ReportLoad<PreparedReportPage>> {
  const outcome = await apiGet(
    `/api/report/prepared/${encodeURIComponent(id)}/rows?page=${Math.max(1, Math.trunc(page))}`,
  );
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.prepare_page_failed", "Could not read the prepared page."),
    );
  }
  const result = parsePreparedPage(outcome.body);
  if (result === null) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.prepare_page_invalid",
        "The server returned an unexpected prepared page.",
      ),
    };
  }
  return { ok: true, value: result };
}

/** Cancel a queued/running run, or forget a finished one. */
export async function cancelPreparedReport(id: string): Promise<ReportLoad<null>> {
  const outcome = await apiRequest({
    method: "DELETE",
    path: `/api/report/prepared/${encodeURIComponent(id)}`,
    body: null,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.prepare_cancel_failed", "Could not cancel the prepared report."),
    );
  }
  return { ok: true, value: null };
}

/**
 * The download URL of the stored result.
 *
 * A plain link, not a fetch: the browser sends the session cookie and the
 * server's `Content-Disposition` starts the download.
 */
export function preparedExportUrl(id: string, format: "csv" | "json" = "csv"): string {
  return `/api/report/prepared/${encodeURIComponent(id)}/export?format=${format}`;
}
