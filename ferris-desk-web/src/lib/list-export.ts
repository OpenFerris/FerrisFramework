/**
 * Export of the list, in the browser.
 *
 * The page and the selected rows are CSV built client-side exactly like
 * `ferris-web/src/api/export.rs::build_csv`. `filteredExportPath` is the other
 * half: the whole matching set, in CSV or JSON, is exported by
 * `GET /api/data/export/{doctype}` with the list's own filters, search and
 * order.
 * Quoting and the formula guard are part of that contract — a field starting
 * with `=`, `+`, `-` or `@` is prefixed with `'` so a spreadsheet does not run
 * it.
 *
 * There is no list-wide print: the only print endpoint renders **one**
 * document (`ferris-print/src/http/mod.rs`), and the reference list
 * (`list_view.rs`) exposes no print action at all. A list print button would
 * invent a route, so the list offers export only.
 */

import type { JsonValue } from "@/types/bridge";
import type { ListColumn, ListFilter } from "@/types/bridge";

import { tOr } from "@/app/text";
import { displayValue } from "./list-meta";

type Row = Record<string, JsonValue>;

/** The formats the server's `/api/data/export/{doctype}` understands. */
export type ExportFormat = "csv" | "json";

/** The server export inputs; the same query the visible list runs. */
export interface FilteredExportInput {
  format: ExportFormat;
  filters: readonly ListFilter[];
  search: string;
  orderBy: string | null;
  /** Row cap; the server clamps it to its own maximum. */
  limit?: number;
}

/**
 * The text of one cell.
 *
 * A boolean is the only value the pure reader leaves to the caller: the
 * catalogue, not a hardcoded `Sí`, decides the word (`Yes`/`No` in English,
 * `Sí`/`No` in Spanish). The same rule the list paints applies to the export.
 */
function cellText(column: ListColumn, value: JsonValue | undefined): string {
  if (column.fieldtype === "Check" && typeof value === "boolean") {
    return value
      ? tOr("components.list.filter.yes", "Yes")
      : tOr("components.list.filter.no", "No");
  }
  return displayValue(column.fieldtype, value);
}

/** Append one quoted CSV field, with the spreadsheet formula guard. */
function pushCsvField(out: string[], raw: string): void {
  let field = '"';
  if (/^[=+\-@\t\r]/.test(raw.trimStart())) {
    field += "'";
  }
  field += raw.replaceAll('"', '""');
  field += '"';
  out.push(field);
}

/**
 * Render rows as a CSV document.
 *
 * Header labels first, one quoted line per row; an absent field becomes an
 * empty cell. No columns means no document, which is also what the Desk
 * returns (an empty table exports an empty file, not a bare newline).
 */
export function buildCsv(columns: readonly ListColumn[], rows: readonly Row[]): string {
  if (columns.length === 0) {
    return "";
  }
  const lines: string[] = [];
  const header: string[] = [];
  for (const column of columns) {
    pushCsvField(header, column.label);
  }
  lines.push(header.join(","));

  for (const row of rows) {
    const cells: string[] = [];
    for (const column of columns) {
      pushCsvField(cells, cellText(column, row[column.fieldname]));
    }
    lines.push(cells.join(","));
  }
  return `${lines.join("\n")}\n`;
}

/** The file name the Desk uses for a doctype's export. */
export function csvFilename(doctype: string): string {
  const clean = doctype.trim().replaceAll("/", "-").replaceAll("\\", "-");
  return `${clean === "" ? "documents" : clean}.csv`;
}

/** The file name for a full, filtered export in either format. */
export function exportFilename(doctype: string, format: ExportFormat): string {
  const clean = doctype.trim().replaceAll("/", "-").replaceAll("\\", "-");
  return `${clean === "" ? "documents" : clean}.${format}`;
}

/**
 * The URL of the filtered server export.
 *
 * The filters are the list's structural tuples — `[field, op, value, or]` — so
 * the endpoint applies exactly the rows `POST /api/resource/{doctype}/list`
 * applies, with the same order and search. Everything is URL-encoded; the
 * server parses and validates the expression with the engine.
 */
export function filteredExportPath(
  doctype: string,
  input: FilteredExportInput,
): string {
  const params = new URLSearchParams();
  params.set("format", input.format);
  if (input.filters.length > 0) {
    params.set(
      "filters",
      JSON.stringify(
        input.filters.map((filter) => [filter.field, filter.op, filter.value, filter.or]),
      ),
    );
  }
  const search = input.search.trim();
  if (search !== "") {
    params.set("search", search);
  }
  const order = (input.orderBy ?? "").trim();
  if (order !== "") {
    params.set("order_by", order);
  }
  params.set("limit", String(input.limit ?? 10_000));
  return `/api/data/export/${encodeURIComponent(doctype)}?${params.toString()}`;
}

/**
 * Download one text file.
 *
 * The object URL is revoked on the next task: revoking it in the same one
 * cancels the download before the browser has read the blob.
 */
export function downloadText(filename: string, mime: string, content: string): boolean {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") {
    return false;
  }
  try {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    return true;
  } catch {
    return false;
  }
}
