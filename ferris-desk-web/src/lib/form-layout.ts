/**
 * Pure form helpers: the parts of M3 that can be tested without a DOM.
 *
 * `ferris-desk-core` owns the real layout, validation and payload. This module
 * only does what the renderer needs *around* that contract:
 *
 * - project `FormSection`s onto the fields that are currently visible (the
 *   `depends_on` expression is evaluated by the core's `eval_rule`, never
 *   reimplemented here);
 * - mirror the child-table and payload policies that the Leptos Desk applies
 *   in `field_types/number.rs`, `child_table.rs` and `form_service/payload.rs`;
 * - keep the small formatting rules (datetime-local, numeric separators,
 *   tags, lat/long) in one place so every widget agrees.
 *
 * Nothing here fetches, reads the clock or touches Solid.
 */

import type { FieldState, FormSection, JsonValue } from "@/types/bridge";

/** The three layout markers: they carry no value and never render a control. */
export const LAYOUT_BREAKS: ReadonlySet<string> = new Set([
  "Tab Break",
  "Section Break",
  "Column Break",
]);

/**
 * Fieldtypes that carry no editable value.
 *
 * The same list as `ferris-desk-core::form::layout::VALUELESS_TYPES`; the core
 * is still the one that decides what reaches the payload, and this copy only
 * keeps the export helper and the renderer honest.
 */
export const VALUELESS_TYPES: ReadonlySet<string> = new Set([
  "Tab Break",
  "Section Break",
  "Column Break",
  "HTML",
  "Button",
  "Attachment Gallery",
  "Heading",
  "Widget",
]);

/** Child-row bookkeeping columns: never shown, never edited. */
export const CHILD_BOOKKEEPING: ReadonlySet<string> = new Set([
  "name",
  "owner",
  "creation",
  "modified",
  "modified_by",
  "docstatus",
  "parent",
  "parentfield",
  "parenttype",
  "idx",
]);

export const NUMERIC_TYPES: ReadonlySet<string> = new Set([
  "Int",
  "Float",
  "Currency",
  "Percent",
  "Duration",
]);

export function isRecord(value: unknown): value is Record<string, JsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function fieldLabel(field: FieldState): string {
  return field.label.trim() !== "" ? field.label : field.fieldname;
}

/** `Select` options: newline separated, trimmed, empty entries dropped. */
export function fieldOptions(field: FieldState): string[] {
  return splitOptions(field.options);
}

export function splitOptions(raw: string | null | undefined): string[] {
  if (raw === null || raw === undefined) {
    return [];
  }
  return raw
    .split("\n")
    .map((option) => option.trim())
    .filter((option) => option !== "");
}

export function isNumericType(fieldtype: string): boolean {
  return NUMERIC_TYPES.has(fieldtype);
}

/** The `step` a numeric input gets; `Int` is the only integral one. */
export function numberStep(field: FieldState): string {
  if (field.fieldtype === "Int") {
    return "1";
  }
  if (field.precision !== null && field.precision > 0) {
    return `0.${"0".repeat(Math.max(0, field.precision - 1))}1`;
  }
  return "any";
}

/**
 * Keep only what a numeric field can hold.
 *
 * Mirrors `sanitize_number` in `field_types/number.rs`: an `Int` drops the
 * separator instead of truncating (`12,3` → `123`), a decimal field keeps the
 * first `.` or `,` the user typed. The wire side (`form-layout`'s payload and
 * the core) accepts either separator.
 */
export function sanitizeNumber(raw: string, allowDecimal: boolean): string {
  let out = "";
  let separator = false;
  for (const character of raw) {
    if (character >= "0" && character <= "9") {
      out += character;
    } else if ((character === "-" || character === "+") && out === "") {
      out += character;
    } else if ((character === "." || character === ",") && allowDecimal && !separator) {
      separator = true;
      out += character;
    }
  }
  return out;
}

/** The number a field's text represents, accepting the locale's comma. */
export function numberText(raw: string): number | null {
  const text = raw.trim().replace(",", ".");
  if (text === "") {
    return null;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/**
 * Stored datetime → the native `datetime-local` value.
 *
 * RFC 3339 offsets are dropped on purpose: the Desk edits the wall clock the
 * engine stores (same rule as `field_types/datetime.rs::to_local_input`).
 */
export function toDatetimeLocal(stored: string): string {
  const text = stored.trim();
  if (text === "") {
    return "";
  }
  const split = text.includes("T") ? text.split("T") : text.split(" ");
  const date = split[0] ?? "";
  const rest = split.slice(1).join("T");
  if (rest === "") {
    return date.replace(/Z$/, "");
  }
  const time = rest.replace(/Z$/, "").split(/[+-]/)[0] ?? "";
  const parts = time.split(":");
  const hour = parts[0] ?? "00";
  const minute = parts[1] ?? "00";
  const second = (parts[2] ?? "00").slice(0, 2);
  return `${date}T${hour}:${minute}:${second}`;
}

/**
 * The native input value → the naive wire spelling the engine accepts
 * (`YYYY-MM-DD HH:MM:SS`), same as `payload.rs::datetime_wire`.
 */
export function fromDatetimeLocal(local: string): string {
  const text = local.trim();
  if (text === "") {
    return "";
  }
  const [date = "", time = ""] = text.replace("T", " ").split(" ");
  if (time === "") {
    return date;
  }
  const clean = time.replace(/Z$/, "").split(/[+-]/)[0] ?? "";
  return clean.split(":").length >= 3 ? `${date} ${clean}` : `${date} ${clean}:00`;
}

export interface ProjectedEntry {
  kind: "field" | "table";
  /** Index into `fields`. */
  index: number;
  field: FieldState;
}

export interface ProjectedSection {
  section: FormSection;
  entries: ProjectedEntry[];
}

export function itemIndex(item: FormSection["items"][number]): number {
  return "Field" in item ? item.Field : item.Table;
}

export function itemKind(item: FormSection["items"][number]): "field" | "table" {
  return "Field" in item ? "field" : "table";
}

/**
 * Drop invisible fields and the sections they leave empty.
 *
 * The core already drops empty *tabs*; a section whose only field is hidden by
 * `depends_on` would still paint an empty card, which reads as a broken form.
 */
export function projectSections(
  sections: readonly FormSection[],
  fields: readonly FieldState[],
  visible: (field: FieldState) => boolean,
): ProjectedSection[] {
  const out: ProjectedSection[] = [];
  for (const section of sections) {
    const entries: ProjectedEntry[] = [];
    for (const item of section.items) {
      const index = itemIndex(item);
      const field = fields[index];
      if (field === undefined || !visible(field)) {
        continue;
      }
      entries.push({ kind: itemKind(item), index, field });
    }
    if (entries.length > 0) {
      out.push({ section, entries });
    }
  }
  return out;
}

/**
 * Whether a field takes the whole grid row. A table can never be squeezed into
 * a two-column section; a rich editor or a long text is equally unusable there.
 */
export function isWideField(field: FieldState, kind: "field" | "table" = "field"): boolean {
  if (kind === "table" || field.fieldtype === "Table") {
    return true;
  }
  return (
    field.fieldtype === "Text" ||
    field.fieldtype === "Long Text" ||
    field.fieldtype === "Text Editor" ||
    field.fieldtype === "Markdown Editor" ||
    field.fieldtype === "Code" ||
    field.fieldtype === "HTML Editor" ||
    field.fieldtype === "JSON" ||
    field.fieldtype === "Geolocation" ||
    field.fieldtype === "Signature" ||
    field.fieldtype === "Attachment Gallery" ||
    field.fieldtype === "HTML"
  );
}

/* -------------------------------------------------------------------------- */
/* Export payload                                                             */
/* -------------------------------------------------------------------------- */

/**
 * The document the current form would save, for the top bar's "Export JSON".
 *
 * A faithful copy of `ferris-desk-core::form::payload::build_payload`: the
 * same skips (layout markers, `HTML`, `Button`, `Widget`, the gallery), the
 * same typed conversions, and the same "omit an empty value" rule. The core's
 * `Save` remains the only write; this is a download of what it would send.
 */
export function exportPayload(fields: readonly FieldState[]): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const field of fields) {
    if (VALUELESS_TYPES.has(field.fieldtype)) {
      continue;
    }
    if (field.is_name) {
      const name = field.value.text.trim();
      if (name === "" || name.includes("#")) {
        continue;
      }
    }
    const text = field.value.text;
    switch (field.fieldtype) {
      case "Check":
        out[field.fieldname] = field.value.checked;
        break;
      case "Int": {
        const number = numberText(text);
        if (number !== null && Number.isInteger(number)) {
          out[field.fieldname] = number;
        }
        break;
      }
      case "Float":
      case "Currency":
      case "Percent": {
        const number = numberText(text);
        if (number !== null) {
          out[field.fieldname] = number;
        }
        break;
      }
      case "Table MultiSelect": {
        const names = parseNameList(text);
        if (names.length > 0) {
          out[field.fieldname] = names;
        }
        break;
      }
      case "Table": {
        const rows = parseTable(text);
        if (rows !== null) {
          out[field.fieldname] = rows;
        }
        break;
      }
      case "JSON": {
        const value = parseJsonDocument(text);
        if (value !== null) {
          out[field.fieldname] = value;
        }
        break;
      }
      case "Datetime": {
        const wire = fromDatetimeLocal(text);
        if (wire !== "") {
          out[field.fieldname] = wire;
        }
        break;
      }
      default:
        if (text !== "") {
          out[field.fieldname] = text;
        }
        break;
    }
  }
  return out;
}

function parseTable(raw: string): JsonValue[] | null {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? (value as JsonValue[]) : null;
  } catch {
    return null;
  }
}

/** A `JSON` field's wire value must be an object or an array. */
export function parseJsonDocument(raw: string): JsonValue | null {
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) || Array.isArray(value) ? (value as JsonValue) : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* Table MultiSelect                                                          */
/* -------------------------------------------------------------------------- */

/**
 * `Table MultiSelect`'s stored shape: a JSON array of names, or one bare name
 * for a value written before the first edit (see `payload.rs::parse_name_list`).
 */
export function parseNameList(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return [];
  }
  try {
    const value: unknown = JSON.parse(trimmed);
    if (Array.isArray(value)) {
      return value.filter((entry): entry is string => typeof entry === "string");
    }
  } catch {
    // A bare name, not JSON: the legacy shape.
  }
  return [trimmed];
}

export function encodeNameList(names: readonly string[]): string {
  return names.length === 0 ? "" : JSON.stringify(names);
}

/* -------------------------------------------------------------------------- */
/* Child tables                                                               */
/* -------------------------------------------------------------------------- */

export interface ParsedRows {
  rows: JsonValue[];
  /**
   * `null` when the value is a table (including empty); otherwise the catalogue
   * key of the diagnostic, translated by the renderer like a `MessageKey`.
   */
  error: string | null;
}

/**
 * Parse a `Table` field's stored JSON.
 *
 * A value that is not an array is an error, never an empty table: mirroring
 * `[]` back into a document whose rows failed to parse would erase them on the
 * next save (the same rule as `child_table.rs::parse_rows`).
 */
export function parseChildRows(raw: string): ParsedRows {
  const text = raw.trim();
  if (text === "") {
    return { rows: [], error: null };
  }
  try {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value)) {
      return { rows: value as JsonValue[], error: null };
    }
  } catch {
    // Fall through to the error below.
  }
  return { rows: [], error: "components.form.child_table.parse_error" };
}

export interface ChildColumn {
  fieldname: string;
  label: string;
  fieldtype: string;
  options: string | null;
  readOnly: boolean;
  required: boolean;
}

/**
 * The columns of a child table.
 *
 * `FormView` does not carry the child DocType's metadata yet, so the page
 * fetches `/api/doctype/meta/<options>` on demand and hands it here. Without
 * it (offline, an old server, a table whose rows have keys but no metadata) the
 * columns are derived from the row keys, which keeps the rows editable instead
 * of hiding them. The caller reports the gap; this function does not invent
 * labels beyond the stored fieldname.
 */
export function childColumns(meta: unknown, rows: readonly JsonValue[]): ChildColumn[] {
  const fields = metaFields(meta);
  if (fields.length > 0) {
    const editable = fields.filter((field) => {
      const fieldname = stringOf(field["fieldname"]);
      const fieldtype = stringOf(field["fieldtype"]);
      return (
        fieldname !== "" &&
        field["hidden"] !== true &&
        !LAYOUT_BREAKS.has(fieldtype) &&
        fieldtype !== "Heading" &&
        fieldtype !== "HTML" &&
        fieldtype !== "Button" &&
        fieldtype !== "Table" &&
        !CHILD_BOOKKEEPING.has(fieldname) &&
        fieldname !== "tags"
      );
    });
    const listed = editable.filter((field) => field["in_list_view"] === true);
    const chosen = listed.length > 0 ? listed : editable.slice(0, 8);
    return chosen.map((field) => {
      const fieldname = stringOf(field["fieldname"]);
      const label = field["label"];
      return {
        fieldname,
        label: typeof label === "string" && label.trim() !== "" ? label : fieldname,
        fieldtype: stringOf(field["fieldtype"]) || "Data",
        options: stringOf(field["options"]) || null,
        readOnly: field["read_only"] === true,
        required: field["reqd"] === true,
      };
    });
  }
  return derivedColumns(rows);
}

/**
 * A stable comparison for `createMemo(..., { equals })`.
 *
 * Without it the column list would be a new array on every keystroke and Solid
 * would rebuild every cell, losing focus exactly while the user types.
 */
export function childColumnsEqual(a: readonly ChildColumn[], b: readonly ChildColumn[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((column, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      column.fieldname === other.fieldname &&
      column.label === other.label &&
      column.fieldtype === other.fieldtype &&
      column.options === other.options &&
      column.readOnly === other.readOnly &&
      column.required === other.required
    );
  });
}

function metaFields(meta: unknown): Array<Record<string, JsonValue>> {
  if (!isRecord(meta)) {
    return [];
  }
  const fields = meta["fields"];
  if (!Array.isArray(fields)) {
    return [];
  }
  return fields.filter(isRecord);
}

function derivedColumns(rows: readonly JsonValue[]): ChildColumn[] {
  const seen = new Set<string>();
  const out: ChildColumn[] = [];
  for (const row of rows) {
    if (!isRecord(row)) {
      continue;
    }
    for (const [key, value] of Object.entries(row)) {
      if (seen.has(key) || CHILD_BOOKKEEPING.has(key)) {
        continue;
      }
      seen.add(key);
      out.push({
        fieldname: key,
        label: key,
        fieldtype: inferFieldtype(value),
        options: null,
        readOnly: false,
        required: false,
      });
    }
  }
  return out;
}

function inferFieldtype(value: JsonValue): string {
  if (typeof value === "boolean") {
    return "Check";
  }
  if (typeof value === "number") {
    return Number.isInteger(value) ? "Int" : "Float";
  }
  return "Data";
}

/** One cell as text, with an `Int` never showing a fractional part. */
export function childCellText(value: JsonValue | undefined, fieldtype: string): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    // An `Int` cell never shows a fractional part, even when an older save
    // stored it as `4.0` (the same rule as `child_table.rs::cell_text`).
    if (fieldtype === "Int") {
      return String(Math.trunc(value));
    }
    return String(value);
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  return JSON.stringify(value);
}

export function childCellBool(value: JsonValue | undefined): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  if (typeof value === "string") {
    return value === "1" || value.toLowerCase() === "true";
  }
  return false;
}

/** The typed JSON a cell editor writes for the text the user typed. */
export function toChildCell(text: string, fieldtype: string): JsonValue {
  if (fieldtype === "Int") {
    const number = numberText(text.replace(/[.,]/g, ""));
    return number !== null && Number.isInteger(number) ? number : null;
  }
  if (isNumericType(fieldtype)) {
    return numberText(text);
  }
  return text;
}

export function rowValue(row: JsonValue, fieldname: string): JsonValue | undefined {
  return isRecord(row) ? row[fieldname] : undefined;
}

/**
 * `insert_after` anchor that puts `name` immediately before `before`.
 * `null` means "no write": the field already sits there or the target is gone.
 * Mirrors `form_service/layout_ops.rs::drop_anchor`.
 */
export function dropAnchor(
  names: readonly string[],
  name: string,
  before: string,
): string | null {
  if (name === before) {
    return null;
  }
  const target = names.indexOf(before);
  if (target < 0 || !names.includes(name)) {
    return null;
  }
  const anchor = target === 0 ? "__first__" : (names[target - 1] ?? "");
  return anchor !== name && anchor !== "" ? anchor : null;
}

/* -------------------------------------------------------------------------- */
/* Misc formatting                                                            */
/* -------------------------------------------------------------------------- */

/** The document's `tags` field: comma separated, trimmed, empty entries out. */
export function splitTags(value: string): string[] {
  return value
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag !== "");
}

export function joinTags(tags: readonly string[]): string {
  return tags.join(", ");
}

export interface LatLon {
  lat: number;
  lon: number;
}

/** The historical `"lat,lon"` pair, validated against the coordinate ranges. */
export function parseLatLon(value: string): LatLon | null {
  const parts = value.trim().split(",");
  if (parts.length !== 2) {
    return null;
  }
  const lat = Number(parts[0]);
  const lon = Number(parts[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return null;
  }
  return { lat, lon };
}

export function formatLatLon(lat: string, lon: string): string {
  const trimmedLat = lat.trim();
  const trimmedLon = lon.trim();
  if (trimmedLat === "" || trimmedLon === "") {
    return "";
  }
  return `${trimmedLat}, ${trimmedLon}`;
}

/** The target DocType of a `Link`, or `""` when it cannot be known here. */
export function linkTarget(field: FieldState, fields: readonly FieldState[]): string {
  if (field.fieldtype === "Link") {
    return (field.options ?? "").trim();
  }
  if (field.fieldtype === "Dynamic Link") {
    const source = fields.find((candidate) => candidate.fieldname === field.options);
    return source === undefined ? "" : source.value.text.trim();
  }
  return "";
}

/** A short, human age for the activity feed (`3d`, `5h`, `2m`). */
export function relativeAge(at: string, now: number): string {
  const stamp = Date.parse(at);
  if (!Number.isFinite(stamp)) {
    return "";
  }
  const seconds = Math.max(0, Math.round((now - stamp) / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h`;
  }
  return `${Math.floor(hours / 24)}d`;
}

/** Safe text read from an untyped metadata object. */
export function stringOf(value: JsonValue | undefined): string {
  return typeof value === "string" ? value : "";
}
