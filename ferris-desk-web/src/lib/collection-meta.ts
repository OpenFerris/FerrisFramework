/**
 * The DocType metadata a collection view reads, as pure functions.
 *
 * `DynMeta` lives in Core and has no `ts-rs` export, so the shell keeps the
 * server's object untouched and reads only the flags it needs — the same rule
 * as `lib/meta.ts` and the documented exception in ADR 0003. Nothing here
 * decides permissions or validation: `read_only`, the group field and the
 * date fields are declarations the engine already enforces.
 *
 * `prettify` / `displayValue` mirror
 * `FerrisCore/ferris-web-shared/src/meta/columns.rs` so a card, a calendar
 * event and a list cell spell the same value the same way.
 */

import type { JsonValue } from "@bindings/serde_json/JsonValue";

/** One field of `DynMeta.fields`, limited to what the views paint. */
export interface MetaField {
  fieldname: string;
  fieldtype: string;
  /** Raw `Select` options, newline separated, exactly as declared. */
  options: string | null;
  label: string | null;
  /** The DocType put this field in its list view (`in_list_view`). */
  inListView: boolean;
}

export interface MetaView {
  /** The DocType's module, as the metadata declares it. */
  module: string;
  /** The human label, already resolved for the request's locale. */
  label: string;
  readOnly: boolean;
  /** `title_field`, else the first search field, else `name`. */
  titleField: string;
  fields: MetaField[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readField(value: unknown): MetaField | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const fieldname = asString(record.fieldname);
  if (fieldname === "") {
    return null;
  }
  const label = asString(record.label);
  return {
    fieldname,
    fieldtype: asString(record.fieldtype),
    options: typeof record.options === "string" ? record.options : null,
    label: label === "" ? null : label,
    inListView: record.in_list_view === true,
  };
}

/**
 * The parts of `DynMeta` a collection view needs, read defensively.
 *
 * A missing or malformed payload yields an empty view rather than throwing:
 * the metadata endpoint failing is already reported by the caller, and a
 * half-built object must not crash the page that is about to say so.
 */
export function readMeta(value: unknown): MetaView {
  const record = asRecord(value);
  if (record === null) {
    return { module: "", label: "", readOnly: false, titleField: "name", fields: [] };
  }
  const fields: MetaField[] = [];
  if (Array.isArray(record.fields)) {
    for (const raw of record.fields) {
      const field = readField(raw);
      if (field !== null) {
        fields.push(field);
      }
    }
  }
  const searchFields = Array.isArray(record.search_fields)
    ? record.search_fields.filter((entry): entry is string => typeof entry === "string")
    : [];
  const declaredTitle = asString(record.title_field);
  const titleField =
    declaredTitle !== "" ? declaredTitle : (searchFields[0] ?? "name") || "name";
  const name = asString(record.name);
  const label = asString(record.label);
  return {
    module: asString(record.module),
    label: label !== "" ? label : name,
    readOnly: record.read_only === true,
    titleField,
    fields,
  };
}

export function fieldByName(fields: MetaField[], fieldname: string): MetaField | null {
  return fields.find((field) => field.fieldname === fieldname) ?? null;
}

/** A top-level string property of a raw metadata object ("" when absent). */
export function readString(value: unknown, key: string): string {
  return asString(asRecord(value)?.[key]);
}

/** A top-level `string[]` property of a raw metadata object, blanks dropped. */
export function readStringList(value: unknown, key: string): string[] {
  const list = asRecord(value)?.[key];
  if (!Array.isArray(list)) {
    return [];
  }
  return list.filter((entry): entry is string => typeof entry === "string" && entry !== "");
}

/** `Select` options in declared order, trimmed and without blanks. */
export function selectOptions(field: MetaField): string[] {
  if (field.fieldtype !== "Select" || field.options === null) {
    return [];
  }
  return field.options
    .split("\n")
    .map((option) => option.trim())
    .filter((option) => option !== "");
}

/** `field.label`, else the fieldname humanised (`total_amount` → `Total Amount`). */
export function fieldLabel(field: MetaField): string {
  return field.label !== null && field.label.trim() !== ""
    ? field.label
    : prettify(field.fieldname);
}

/**
 * Turn a fieldname into a human label when the doctype declares none.
 *
 * A word boundary is a lower→upper transition or an underscore, so a run of
 * capitals stays one word (`URLValue` → `URL Value`).
 */
export function prettify(name: string): string {
  const chars = Array.from(name);
  const words: string[] = [];
  let current = "";
  const isUpper = (char: string): boolean =>
    char !== char.toLowerCase() && char === char.toUpperCase();
  const isLower = (char: string): boolean =>
    char !== char.toUpperCase() && char === char.toLowerCase();

  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index] ?? "";
    if (char === "_") {
      if (current !== "") {
        words.push(current);
        current = "";
      }
      continue;
    }
    if (current !== "" && isUpper(char)) {
      const previous = chars[index - 1] ?? "";
      const next = chars[index + 1];
      const nextIsLower = next !== undefined && isLower(next);
      const boundary =
        isLower(previous) ||
        (previous >= "0" && previous <= "9") ||
        (isUpper(previous) && nextIsLower);
      if (boundary) {
        words.push(current);
        current = "";
      }
    }
    current += char;
  }
  if (current !== "") {
    words.push(current);
  }
  return words.map((word) => word.slice(0, 1).toUpperCase() + word.slice(1)).join(" ");
}

/**
 * A cell value as text, without inventing one for a missing value.
 *
 * A boolean stays the JSON literal: this reader is pure, and the surface
 * translates it (`components.list.filter.yes`/`no`) exactly like the list.
 * A hardcoded `Sí`/`No` would ignore the account's locale.
 */
export function displayValue(value: JsonValue | undefined): string {
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return String(value);
  }
  return JSON.stringify(value);
}
