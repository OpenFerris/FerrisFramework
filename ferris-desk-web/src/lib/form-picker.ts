/**
 * The document-picker search, away from the control.
 *
 * `DocPicker` is the universal reference for a `Link`, a `Table MultiSelect`,
 * the tags row, assignments and shares. It searches **one** DocType with the
 * server's own substring filter (`GET /api/resource/{doctype}?search=`), not
 * the global `/api/search`: a picker offers the target DocType's documents,
 * including the ones `in_global_search` deliberately leaves out.
 *
 * The response decoding is pure so the label rule is testable without a
 * browser: a document is shown by its human name (`full_name` for a user, the
 * usual `subject`/`title`/… heuristic for the rest) while the wire value stays
 * the document name.
 */

import { apiGet, type FetchOutcome } from "./effects";
import { loadMeta } from "./meta-cache";
import { readListMeta } from "./list-meta";
import { record } from "./form-doctype";

export interface PickerHit {
  /** Wire value: the document name. */
  name: string;
  /** Human label. */
  label: string;
  /** Whether the raw name is worth showing next to the label. */
  suffix: boolean;
}

/** The `link_display` heuristic the Desk uses, in its preference order. */
const LABEL_KEYS = [
  "full_name",
  "display_name",
  "email",
  "subject",
  "project_name",
  "title",
  "task",
  "short_text",
  "label",
  "description",
];

/** Whether a name is an opaque id and not worth echoing. */
export function isOpaqueName(name: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name);
}

/** The label a row shows: the declared field, else the shared heuristic. */
export function pickerLabel(
  doc: Record<string, unknown>,
  displayField?: string | null,
): string {
  const name = typeof doc["name"] === "string" ? doc["name"] : "";
  if (displayField !== undefined && displayField !== null && displayField !== "") {
    const value = doc[displayField];
    if (typeof value === "string" && value.trim() !== "") {
      return value;
    }
  }
  for (const key of LABEL_KEYS) {
    const value = doc[key];
    if (typeof value === "string" && value.trim() !== "") {
      return value;
    }
  }
  return name;
}

/** Decode a `/api/resource/{doctype}` page into picker rows. */
export function readPickerHits(body: unknown, displayField?: string | null): PickerHit[] {
  const source = record(body);
  const rows = source === null ? null : source["data"];
  if (!Array.isArray(rows)) {
    return [];
  }
  const out: PickerHit[] = [];
  for (const entry of rows) {
    const doc = record(entry);
    if (doc === null) {
      continue;
    }
    const name = typeof doc["name"] === "string" ? doc["name"] : "";
    if (name === "") {
      continue;
    }
    const label = pickerLabel(doc, displayField);
    out.push({
      name,
      label,
      suffix:
        displayField !== undefined &&
        displayField !== null &&
        displayField !== "" &&
        !isOpaqueName(name) &&
        label !== name,
    });
  }
  return out;
}

function path(target: string, query: string, limit: number): string {
  const params = new URLSearchParams();
  const trimmed = query.trim();
  if (trimmed !== "") {
    params.set("search", trimmed);
  }
  params.set("limit", String(Math.max(1, limit)));
  return `/api/resource/${encodeURIComponent(target)}?${params.toString()}`;
}

/**
 * The field a picker shows: the caller's explicit `displayField`, else the
 * target DocType's `link_label_field` (`title_field` only when
 * `show_title_field_in_link` allows it, otherwise `name`).
 *
 * The metadata read is shared through `lib/meta-cache`, so a form with five
 * links to the same DocType pays one request. A failed read falls back to the
 * label heuristic rather than blanking the picker.
 */
async function displayFieldFor(
  target: string,
  explicit?: string | null,
): Promise<string | null> {
  if (explicit !== undefined && explicit !== null && explicit !== "") {
    return explicit;
  }
  const body = await loadMeta(target);
  if (body === null) {
    return null;
  }
  const labelField = readListMeta(body).linkLabelField;
  return labelField === "" || labelField === "name" ? null : labelField;
}

/** Search one DocType. An empty query lists the first page, like the Desk. */
export async function searchDocuments(
  target: string,
  query: string,
  limit = 5,
  displayField?: string | null,
): Promise<PickerHit[]> {
  const doctype = target.trim();
  if (doctype === "") {
    return [];
  }
  const field = await displayFieldFor(doctype, displayField);
  const outcome: FetchOutcome = await apiGet(path(doctype, query, limit));
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return [];
  }
  return readPickerHits(outcome.body, field);
}

/** Resolve one selected name's label, for a chip no search has seen yet. */
export async function loadDocumentLabel(
  target: string,
  name: string,
  displayField?: string | null,
): Promise<string | null> {
  const doctype = target.trim();
  const trimmed = name.trim();
  if (doctype === "" || trimmed === "") {
    return null;
  }
  const field = await displayFieldFor(doctype, displayField);
  const outcome = await apiGet(
    `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(trimmed)}`,
  );
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return null;
  }
  const doc = record(outcome.body);
  return doc === null ? null : pickerLabel(doc, field);
}
