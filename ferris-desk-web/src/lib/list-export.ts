/**
 * Export and print of the list, in the browser.
 *
 * Export is the current page (or the selected rows) as CSV, built client-side
 * exactly like `ferris-web/src/api/export.rs::build_csv`: the engine has no
 * `/api/data/export/{doctype}` route, and the hosted Desk has never used one.
 * Quoting and the formula guard are part of that contract — a field starting
 * with `=`, `+`, `-` or `@` is prefixed with `'` so a spreadsheet does not run
 * it.
 *
 * Print has one endpoint, `POST /api/print/{doctype}/{name}`, and it renders
 * **one** document (`ferris-print/src/http/mod.rs`). There is no list-wide
 * print route, so a row is the largest unit the UI may offer. It asks the
 * renderer for `format: "html"` because the transport in `lib/effects.ts`
 * decodes every response as text; asking for a PDF there would hand the page a
 * lossy string instead of bytes.
 */

import type { JsonValue } from "@/types/bridge";
import type { ListColumn } from "@/types/bridge";

import { displayValue } from "./list-meta";
import { pathSegment } from "@/app/routing";

type Row = Record<string, JsonValue>;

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
      pushCsvField(cells, displayValue(column.fieldtype, row[column.fieldname]));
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

/** The print endpoint's path for one document. */
export function printPath(doctype: string, name: string): string {
  return `/api/print/${pathSegment(doctype)}/${pathSegment(name)}`;
}

/**
 * Open the tab that will show the print render.
 *
 * Called synchronously from the click: a `window.open` after an `await` has
 * lost the user gesture and browsers block it. The caller closes the tab if the
 * render fails.
 */
export function openBlankTab(): Window | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const tab = window.open("", "_blank");
    if (tab !== null) {
      // `window.open` with `noopener` returns `null`, so sever the link here.
      tab.opener = null;
    }
    return tab;
  } catch {
    return null;
  }
}

/**
 * Show rendered print HTML in the tab `openBlankTab` returned.
 *
 * Returns `false` when no tab could be used; the caller then reports the
 * failure instead of pretending a document opened.
 */
export function showHtmlInTab(tab: Window | null, html: string): boolean {
  if (tab === null || tab.closed) {
    return false;
  }
  try {
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    tab.location.replace(url);
    // The tab reads the blob after this task; one minute is well past that and
    // keeps a long-lived view from accumulating object URLs.
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return true;
  } catch {
    return false;
  }
}
