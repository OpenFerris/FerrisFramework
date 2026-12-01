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
  | { ok: false; message: string };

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
