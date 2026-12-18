/**
 * Pure value helpers for the Desk form: the parts of M3 that turn a field's
 * stored text into the value the engine (or a child cell) understands, and the
 * small formatting rules the widgets agree on.
 *
 * `ferris-desk-core` owns the real payload and validation. This module only
 * mirrors what the renderer needs *around* that contract:
 *
 * - numeric coercion (`sanitize_number`, the locale's comma, `Int` vs decimal);
 * - the `datetime-local` pair (`to_local_input` / `datetime_wire`);
 * - `Table MultiSelect` and `Table` JSON shapes;
 * - tags, lat/long and the activity-feed age.
 *
 * Nothing here fetches, reads the clock or touches Solid. The section/column
 * projection stays in `form-layout`, which re-exports this module so
 * `@/lib/form-layout` keeps working as the single entry point.
 */

import type { FieldState, JsonValue } from "@/types/bridge";

import { canonicalDecimal, formatDecimal, isDecimalType } from "./decimal";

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

export function isNumericType(fieldtype: string): boolean {
  return NUMERIC_TYPES.has(fieldtype);
}

/** The `step` a numeric input gets; `Int` and `Duration` are integral. */
export function numberStep(field: FieldState): string {
  if (field.fieldtype === "Int" || field.fieldtype === "Duration") {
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
 * first `.` or `,` the user typed. The wire side (`exportPayload` and the
 * core) accepts either separator.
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
 * Read `HH:MM:SS` (or `MM:SS`) as the integer seconds the engine stores.
 *
 * A bare integer is a duration in seconds, the value the wire already carries.
 * Fractional seconds, negative values, a seconds field of 60 or more and a
 * minutes field of 60 or more in `HH:MM:SS` are invalid. `null` means "do not
 * write", never zero.
 */
export function parseDuration(raw: string): number | null {
  const text = raw.trim();
  if (text === "") {
    return null;
  }
  if (/^\d+$/.test(text)) {
    const seconds = Number(text);
    return Number.isSafeInteger(seconds) ? seconds : null;
  }
  const parts = text.split(":");
  if (parts.length !== 2 && parts.length !== 3) {
    return null;
  }
  if (!parts.every((part) => /^\d+$/.test(part))) {
    return null;
  }
  const hours = parts.length === 3 ? Number(parts[0]) : 0;
  const minutes = Number(parts[parts.length - 2]);
  const seconds = Number(parts[parts.length - 1]);
  if (![hours, minutes, seconds].every(Number.isSafeInteger)) {
    return null;
  }
  if (seconds >= 60) {
    return null;
  }
  // `MM:SS` lets the minutes field exceed 59 (`90:00` is 5400 s); the
  // three-part form uses a real clock field, where 60 minutes is a new hour.
  if (parts.length === 3 && minutes >= 60) {
    return null;
  }
  return hours * 3600 + minutes * 60 + seconds;
}

/** The stored integer seconds as the `HH:MM:SS` the Duration control edits. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "";
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return [hours, minutes, remainder]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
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

/* -------------------------------------------------------------------------- */
/* Export payload                                                             */
/* -------------------------------------------------------------------------- */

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
  // A display-only field: the value belongs to the field `options` names.
  "Image",
]);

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
    // A default the user never touched is resolved by the server; exporting (or
    // handing to a Client Script) the value the Desk happened to paint would
    // freeze a dynamic default it cannot know (`Today`, `Now`, `:Company`).
    if (field.defaulted) {
      continue;
    }
    const text = field.value.text;
    switch (field.fieldtype) {
      case "Check":
        out[field.fieldname] = field.value.checked;
        break;
      case "Int":
      // `Duration` keeps the canonical value in seconds and travels as an
      // integer, exactly like `Int`.
      case "Duration": {
        const number = numberText(text);
        if (number !== null && Number.isInteger(number)) {
          out[field.fieldname] = number;
        }
        break;
      }
      // Money and percentages travel as their canonical decimal string: a
      // JSON number would be re-read as an `f64` and lose cents. `Float` stays
      // the approximate number it always was.
      case "Currency":
      case "Percent": {
        const decimal = canonicalDecimal(text);
        if (decimal !== null) {
          out[field.fieldname] = decimal;
        }
        break;
      }
      case "Float": {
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
/* JSON name lists                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A declared `JSON` field that holds a JSON array of names (`User.allow_modules`,
 * `Report.allowed_roles`). Unlike `parseNameList`, a bare name is not a legacy
 * shape here: a JSON column stores an array or nothing, so anything else reads
 * as empty rather than as a one-element list.
 */
export function parseJsonNameList(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return [];
  }
  try {
    const value: unknown = JSON.parse(trimmed);
    if (!Array.isArray(value)) {
      return [];
    }
    const names = value
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "");
    return [...new Set(names)];
  } catch {
    return [];
  }
}

/** The wire shape of a JSON name list: always an array, never `""`. */
export function encodeJsonNameList(names: readonly string[]): string {
  return JSON.stringify(names);
}

/* -------------------------------------------------------------------------- */
/* Child-table values                                                         */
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

/** One cell as text, with an `Int` never showing a fractional part. */
export function childCellText(
  value: JsonValue | undefined,
  fieldtype: string,
  precision: number | null = null,
): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return isDecimalType(fieldtype) ? formatDecimal(value, precision) : value;
  }
  if (typeof value === "number") {
    // An `Int` cell never shows a fractional part, even when an older save
    // stored it as `4.0` (the same rule as `child_table.rs::cell_text`).
    if (fieldtype === "Int") {
      return String(Math.trunc(value));
    }
    return isDecimalType(fieldtype)
      ? formatDecimal(String(value), precision)
      : String(value);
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
  // A child `Currency`/`Percent` cell keeps the exact decimal string; only an
  // approximate `Float` becomes a number.
  if (isDecimalType(fieldtype)) {
    return canonicalDecimal(text);
  }
  if (isNumericType(fieldtype)) {
    return numberText(text);
  }
  return text;
}

export function rowValue(row: JsonValue, fieldname: string): JsonValue | undefined {
  return isRecord(row) ? row[fieldname] : undefined;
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
