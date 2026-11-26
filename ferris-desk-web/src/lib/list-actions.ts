/**
 * The list's side effect that is not a core command: CSV export.
 *
 * It is a plain function over explicit arguments, so the page keeps the state
 * and only reports the outcome. Persistence is the core's: every `SetFilters`,
 * `SetQuickFilters`, `ToggleColumn`, `SortBy` and `SetPageSize` returns a
 * `Persist` effect, so there is no client-side "save view" write to duplicate.
 */

import { buildCsv, csvFilename, downloadText } from "./list-export";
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
