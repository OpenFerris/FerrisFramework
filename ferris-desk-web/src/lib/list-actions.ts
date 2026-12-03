/**
 * The list's side effects that are not a core command: CSV export of the page
 * or the selection, and the server-side export of the filtered set.
 *
 * They are plain functions over explicit arguments (the server one is async),
 * so the page keeps the state and only reports the outcome. Persistence is the
 * core's: every `SetFilters`, `SetQuickFilters`, `SetSearch`, `ToggleColumn`,
 * `SortBy`, `SetPage` and `SetPageSize` returns the effects the adapter runs,
 * so there is no client-side "save view" write to duplicate.
 */

import { apiRequest, errorText, isSuccess } from "./effects";
import {
  buildCsv,
  csvFilename,
  downloadText,
  exportFilename,
  filteredExportPath,
  type FilteredExportInput,
} from "./list-export";
import type { Row } from "./rows";
import type { ListColumn } from "@/types/bridge";

export type ExportOutcome =
  | { ok: true; count: number }
  | { ok: false; reason: "empty" | "download" };

/** Download the given rows as the doctype's CSV. */
export function exportDocuments(
  doctype: string,
  columns: readonly ListColumn[],
  rows: readonly Row[],
): ExportOutcome {
  if (rows.length === 0) {
    return { ok: false, reason: "empty" };
  }
  const csv = buildCsv(columns, rows);
  if (!downloadText(csvFilename(doctype), "text/csv", csv)) {
    return { ok: false, reason: "download" };
  }
  return { ok: true, count: rows.length };
}

export type FilteredExportOutcome =
  | { ok: true }
  | { ok: false; message: string; unavailable?: boolean };

/** The progress a bulk export job reports. */
export interface ExportJobProgress {
  state: "queued" | "running" | "completed" | "failed" | "cancelled";
  processed: number;
  failed: number;
}

/** How often the Desk asks for a job's progress, and for how long. */
const JOB_POLL_MS = 1_000;
const JOB_POLL_ATTEMPTS = 600;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Export the filtered set through a background job.
 *
 * A large export cannot hold the request open: `POST /api/data/export` stages
 * the work and answers `202` with a job id, then the Desk polls
 * `GET /api/data/jobs/{id}` and downloads the staged result when it completes.
 * The page stays interactive throughout — the request returns immediately.
 *
 * `unavailable` means this server has no job queue, so the caller should fall
 * back to the synchronous `GET` export instead of failing the action.
 */
export async function exportFilteredAsJob(
  doctype: string,
  input: FilteredExportInput,
  onProgress?: (progress: ExportJobProgress) => void,
): Promise<FilteredExportOutcome> {
  const filters =
    input.filters.length > 0
      ? JSON.stringify(
          input.filters.map((filter) => [filter.field, filter.op, filter.value, filter.or]),
        )
      : null;
  const search = input.search.trim();
  const order = (input.orderBy ?? "").trim();
  const queued = await apiRequest({
    method: "POST",
    path: `/api/data/export/${encodeURIComponent(doctype)}`,
    body: {
      format: input.format,
      filters,
      search: search === "" ? null : search,
      order_by: order === "" ? null : order,
      // No limit: a job exists to export the whole set, not a capped sample.
    },
  });
  // 503 is the route's "this build has no job queue" answer, which the caller
  // turns into the synchronous fallback.
  const unavailable = queued.ok && queued.status === 503;
  if (!isSuccess(queued)) {
    return {
      ok: false,
      message: errorText(queued, "The export could not be queued"),
      unavailable,
    };
  }
  const queuedBody = queued.body as { job_id?: unknown } | null;
  const jobId =
    queuedBody !== null && typeof queuedBody === "object" && typeof queuedBody.job_id === "string"
      ? queuedBody.job_id
      : "";
  if (jobId === "") {
    return { ok: false, message: "The server did not return a job id" };
  }

  let progress: ExportJobProgress = { state: "queued", processed: 0, failed: 0 };
  for (let attempt = 0; attempt < JOB_POLL_ATTEMPTS; attempt += 1) {
    await wait(JOB_POLL_MS);
    const status = await apiRequest({
      method: "GET",
      path: `/api/data/jobs/${encodeURIComponent(jobId)}`,
      body: null,
    });
    if (!isSuccess(status)) {
      return { ok: false, message: errorText(status, "The export progress was lost") };
    }
    const body = status.body as Partial<ExportJobProgress> | null;
    if (body === null || typeof body !== "object") {
      return { ok: false, message: "The server returned no progress" };
    }
    progress = {
      state: body.state ?? "running",
      processed: typeof body.processed === "number" ? body.processed : 0,
      failed: typeof body.failed === "number" ? body.failed : 0,
    };
    onProgress?.(progress);
    if (progress.state === "completed") {
      break;
    }
    if (progress.state === "failed" || progress.state === "cancelled") {
      return { ok: false, message: `The export ${progress.state}` };
    }
  }
  if (progress.state !== "completed") {
    return { ok: false, message: "The export is still running; try again shortly" };
  }

  const file = await apiRequest({
    method: "GET",
    path: `/api/data/jobs/${encodeURIComponent(jobId)}/download`,
    body: null,
  });
  if (!isSuccess(file)) {
    return { ok: false, message: errorText(file, "The export could not be downloaded") };
  }
  const content =
    input.format === "json"
      ? typeof file.body === "string"
        ? file.body
        : JSON.stringify(file.body, null, 2)
      : typeof file.body === "string"
        ? file.body
        : "";
  if (content === "") {
    return { ok: false, message: "The export is empty" };
  }
  const mime = input.format === "json" ? "application/json" : "text/csv";
  if (!downloadText(exportFilename(doctype, input.format), mime, content)) {
    return { ok: false, message: "The file could not be downloaded" };
  }
  return { ok: true };
}

/**
 * Export the **filtered** set through the server.
 *
 * This is one request (`GET /api/data/export/{doctype}`) with the list's own
 * filters, search and order, so the file contains the whole matching set — not
 * only the page that happens to be loaded. The server authorizes every row and
 * writes the CSV/JSON itself.
 */
export async function exportFiltered(
  doctype: string,
  input: FilteredExportInput,
): Promise<FilteredExportOutcome> {
  const outcome = await apiRequest({
    method: "GET",
    path: filteredExportPath(doctype, input),
    body: null,
  });
  if (!isSuccess(outcome)) {
    return { ok: false, message: errorText(outcome, "The export failed") };
  }
  const body = outcome.body;
  const content =
    input.format === "json"
      ? typeof body === "string"
        ? body
        : JSON.stringify(body, null, 2)
      : typeof body === "string"
        ? body
        : "";
  if (content === "") {
    return { ok: false, message: errorText(outcome, "The export is empty") };
  }
  const mime = input.format === "json" ? "application/json" : "text/csv";
  if (!downloadText(exportFilename(doctype, input.format), mime, content)) {
    return { ok: false, message: "The file could not be downloaded" };
  }
  return { ok: true };
}
