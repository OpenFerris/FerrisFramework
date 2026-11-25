/**
 * The list's side effects that are not core commands: CSV export, one
 * document's print render, copying a document link and writing "save view".
 *
 * Each one is a plain function over explicit arguments, so the page keeps the
 * state and only reports the outcome. The network goes through the shared
 * transport in `lib/effects.ts`; nothing here opens a second `fetch`.
 */

import { apiRequest, errorText, writePersisted } from "@/lib/effects";
import {
  buildCsv,
  csvFilename,
  downloadText,
  openBlankTab,
  printPath,
  showHtmlInTab,
} from "./list-export";
import { buildSavedView, type SavedViewInput } from "./list-filters";
import { documentPath, type Row } from "./rows";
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

export type PrintOutcome =
  | { ok: true }
  | { ok: false; reason: "request"; message: string }
  | { ok: false; reason: "open" };

/**
 * Ask the server to render one document and show it in a tab.
 *
 * The tab is reserved synchronously, before the request, because a `window.open`
 * after an `await` has lost the click's user gesture. `format: "html"` is what
 * the print module's `PrintRequest` accepts and what the shared transport can
 * hand back as text; the PDF form would arrive as a lossy string.
 */
export async function printDocument(doctype: string, name: string): Promise<PrintOutcome> {
  const tab = openBlankTab();
  const outcome = await apiRequest({
    method: "POST",
    path: printPath(doctype, name),
    body: { format: "html" },
  });
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    tab?.close();
    return {
      ok: false,
      reason: "request",
      message: errorText(outcome, "Could not render the document"),
    };
  }
  if (typeof outcome.body !== "string" || !showHtmlInTab(tab, outcome.body)) {
    tab?.close();
    return { ok: false, reason: "open" };
  }
  return { ok: true };
}

/** Copy the absolute link to one document. */
export async function copyDocumentLink(
  module: string,
  doctype: string,
  name: string,
): Promise<boolean> {
  const url = `${window.location.origin}${documentPath(module, doctype, name)}`;
  try {
    await navigator.clipboard.writeText(url);
    return true;
  } catch {
    return false;
  }
}

/** Write the current view to the core's own storage key. */
export function saveListView(key: string, input: SavedViewInput): void {
  writePersisted(key, JSON.stringify(buildSavedView(input)));
}
