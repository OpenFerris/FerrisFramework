/**
 * Print helpers: the format list, the render and the preview.
 *
 * `ferris-print` exposes three routes (`ferris-print/src/http/mod.rs`):
 *
 * - `GET  /api/print/formats/{doctype}` lists the stored `Print Format` rows
 *   plus the builtin layout;
 * - `POST /api/print/{doctype}/{name}` renders one document;
 * - `POST /api/print/preview/{doctype}` renders a stored or inline format
 *   against sample data.
 *
 * The first is JSON, the other two answer binary bodies, so they share
 * `effects.ts` (`apiGet`/`rawRequest`) instead of opening a second transport.
 * The pure parsers and option mappers live here so the dialog stays a view and
 * the rules can be pinned by `print.test.ts`.
 */

import type { JsonValue } from "@/types/bridge";

import { apiGet, apiRequest, errorText, rawRequest } from "./effects";
import { responseMessage } from "./files";

/** The name the server gives the generic layout when a DocType has no format. */
export const BUILTIN_PRINT_FORMAT = "builtin";

/** The DocType the builder reads and writes. */
export const PRINT_FORMAT_DOCTYPE = "Print Format";

/** The output formats the dialog offers. The server also accepts svg/png. */
export type PrintOutput = "pdf" | "html";

/** `""` leaves the format's own paper size in charge. */
export type PrintPaperSize = "" | "a3" | "a4" | "a5" | "letter" | "legal" | "tabloid";

/** `""` leaves the format's own orientation in charge. */
export type PrintOrientation = "" | "portrait" | "landscape";

/** One entry of `GET /api/print/formats/{doctype}`. */
export interface PrintFormatSummary {
  /** The row's document name, sent back as `print_format`. */
  name: string;
  /** The human title (`format_name`), falling back to `name`. */
  formatName: string;
  source: "db" | "builtin";
  engine: string;
  enabled: boolean;
  valid: boolean;
  description: string;
  /** Why the server rejected a stored row, when it did. */
  error: string | null;
}

/** What the dialog sends to the render and preview routes. */
export interface PrintSelection {
  format: PrintOutput;
  printFormat: string;
  paperSize: PrintPaperSize;
  orientation: PrintOrientation;
}

const OUTPUTS: readonly PrintOutput[] = ["pdf", "html"];

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Project the format list, dropping entries that cannot name a format.
 *
 * The server marks a malformed stored row `valid: false` and keeps it in the
 * list, so the shape is kept and the caller decides whether to show it.
 */
export function parsePrintFormats(body: unknown): PrintFormatSummary[] {
  if (!Array.isArray(body)) {
    return [];
  }
  const out: PrintFormatSummary[] = [];
  for (const raw of body) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      continue;
    }
    const record = raw as Record<string, unknown>;
    const name = text(record.name);
    if (name === "") {
      continue;
    }
    const formatName = text(record.format_name) || name;
    const source = record.source === "builtin" ? "builtin" : "db";
    const error = text(record.error);
    out.push({
      name,
      formatName,
      source,
      engine: text(record.engine),
      enabled: bool(record.enabled, true),
      valid: bool(record.valid, true),
      description: text(record.description),
      error: error === "" ? null : error,
    });
  }
  return out;
}

/** The synthetic builtin entry used when the list request failed. */
export function builtinPrintFormat(): PrintFormatSummary {
  return {
    name: BUILTIN_PRINT_FORMAT,
    formatName: BUILTIN_PRINT_FORMAT,
    source: "builtin",
    engine: "typst",
    enabled: true,
    valid: true,
    description: "",
    error: null,
  };
}

export function isBuiltinFormat(entry: PrintFormatSummary): boolean {
  return entry.source === "builtin" || entry.name === BUILTIN_PRINT_FORMAT;
}

/**
 * The stored formats that will actually render: enabled, valid and not the
 * reserved builtin name (the server resolves that name to the fallback).
 */
export function usableStoredFormats(
  formats: readonly PrintFormatSummary[],
): PrintFormatSummary[] {
  return formats.filter(
    (entry) =>
      !isBuiltinFormat(entry) &&
      entry.enabled &&
      entry.valid &&
      entry.name !== BUILTIN_PRINT_FORMAT,
  );
}

/** Stored rows the server rejected or that were disabled. */
export function invalidStoredFormats(
  formats: readonly PrintFormatSummary[],
): PrintFormatSummary[] {
  return formats.filter(
    (entry) =>
      entry.source === "db" &&
      entry.name !== BUILTIN_PRINT_FORMAT &&
      (!entry.enabled || !entry.valid),
  );
}

/**
 * The default selection: the first usable stored format, else the builtin.
 *
 * This mirrors `load_format` with no `print_format` (`formats.rs`): the first
 * enabled row wins, and a DocType with no rows prints the generic table.
 */
export function defaultFormatName(formats: readonly PrintFormatSummary[]): string {
  return usableStoredFormats(formats)[0]?.name ?? BUILTIN_PRINT_FORMAT;
}

/** The JSON body of `POST /api/print/{doctype}/{name}`. */
export function buildPrintRequest(selection: PrintSelection): Record<string, unknown> {
  const body: Record<string, unknown> = { format: selection.format };
  const formatName = selection.printFormat.trim();
  if (formatName !== "") {
    body.print_format = formatName;
  }
  if (selection.paperSize !== "") {
    body.paper_size = selection.paperSize;
  }
  if (selection.orientation !== "") {
    body.orientation = selection.orientation;
  }
  return body;
}

/**
 * The JSON body of `POST /api/print/preview/{doctype}`.
 *
 * Only a real JSON object is forwarded as `data`; a null or array value would
 * be an invented sample, so the format's own `sample_data` is used instead.
 */
export function buildPreviewRequest(
  selection: PrintSelection,
  data?: JsonValue,
): Record<string, unknown> {
  const body = buildPrintRequest(selection);
  if (data !== undefined && data !== null && typeof data === "object" && !Array.isArray(data)) {
    body.data = data;
  }
  return body;
}

/** `<doctype>-<name>.<extension>`, with path separators made harmless. */
export function printFilename(
  doctype: string,
  name: string,
  output: PrintOutput,
): string {
  const safe = (raw: string): string => {
    const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, "_");
    return cleaned === "" ? "document" : cleaned;
  };
  return `${safe(doctype)}-${safe(name)}.${output}`;
}

/** `GET /api/print/formats/{doctype}`. */
export async function fetchPrintFormats(doctype: string): Promise<PrintFormatSummary[]> {
  const outcome = await apiGet(`/api/print/formats/${encodeURIComponent(doctype)}`);
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    throw new Error(errorText(outcome));
  }
  return parsePrintFormats(outcome.body);
}

async function printBlob(path: string, body: Record<string, unknown>): Promise<Blob> {
  const response = await rawRequest(path, {
    method: "POST",
    accept: "application/pdf, text/html, image/svg+xml, image/png",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(await responseMessage(response));
  }
  return response.blob();
}

/** `POST /api/print/{doctype}/{name}`: the document, rendered by the server. */
export async function renderPrint(
  doctype: string,
  name: string,
  selection: PrintSelection,
): Promise<Blob> {
  return printBlob(
    `/api/print/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`,
    buildPrintRequest(selection),
  );
}

/** `POST /api/print/preview/{doctype}`: the format against sample data. */
export async function previewPrint(
  doctype: string,
  selection: PrintSelection,
  data?: JsonValue,
): Promise<Blob> {
  return printBlob(
    `/api/print/preview/${encodeURIComponent(doctype)}`,
    buildPreviewRequest(selection, data),
  );
}

/**
 * The same preview route with a body the Print Format builder assembled.
 *
 * The builder sends an inline `template`/`engine`/`data` pair (or a stored
 * `print_format`); the shape is `PreviewRequest`, so it shares `printBlob` and
 * the one `rawRequest` transport instead of opening a second renderer.
 */
export async function previewPrintInline(
  doctype: string,
  body: Record<string, JsonValue>,
): Promise<Blob> {
  return printBlob(
    `/api/print/preview/${encodeURIComponent(doctype)}`,
    body,
  );
}

/**
 * `PUT /api/resource/Print Format/{name}`: the builder's only write path.
 *
 * The answer is the stored document (`DocStore::update`). A refusal is thrown
 * with the server's own text, so the dialog can show it verbatim.
 */
export async function savePrintFormatDocument(
  name: string,
  payload: Record<string, JsonValue>,
): Promise<JsonValue> {
  const outcome = await apiRequest({
    method: "PUT",
    path: `/api/resource/${encodeURIComponent(PRINT_FORMAT_DOCTYPE)}/${encodeURIComponent(name)}`,
    body: payload,
  });
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    throw new Error(errorText(outcome, "Could not save the print format"));
  }
  return outcome.body as JsonValue;
}

/** Blob helpers used by the dialog's Print/Download actions. */
export function openPrintBlob(blob: Blob, filename: string): void {
  showPrintBlob(blob, filename, true);
}

export function downloadPrintBlob(blob: Blob, filename: string): void {
  showPrintBlob(blob, filename, false);
}

function showPrintBlob(blob: Blob, filename: string, newTab: boolean): void {
  if (typeof URL === "undefined" || typeof document === "undefined") {
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.rel = "noopener";
  if (newTab) {
    // No `download` here: the browser's viewer decides how to display the
    // rendered document, which is the print path.
    anchor.target = "_blank";
  } else {
    anchor.download = filename;
  }
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** `true` for the two outputs the dialog exposes. */
export function isPrintOutput(value: string): value is PrintOutput {
  return (OUTPUTS as readonly string[]).includes(value);
}
