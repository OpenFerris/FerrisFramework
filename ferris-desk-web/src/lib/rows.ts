/**
 * Turning `ListView.rows` (opaque JSON) into what a row renderer needs.
 *
 * The list view is deliberately untyped data: `JsonValue[]`, because a DocType
 * is metadata, not a Rust struct. These helpers are the single place that
 * assumes a rows is an object with a `name`; everything else is formatted
 * generically.
 */

import type { JsonValue } from "@/types/bridge";

export type Row = Record<string, JsonValue>;

export function asRow(value: JsonValue): Row {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Row;
  }
  return {};
}

export function rowName(row: Row): string {
  const name = row["name"];
  return typeof name === "string" ? name : "";
}

export function cellText(row: Row, fieldname: string): string {
  const value = row[fieldname];
  if (value === undefined || value === null) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

export function documentPath(module: string, doctype: string, name: string): string {
  return `/desk/${encodeURIComponent(module)}/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`;
}

/**
 * A metadata column width (`120px`, `20%`, `8rem`, `10ch`) or a safe default.
 * Widths come from server metadata, so they are validated before becoming CSS.
 */
export function safeWidth(width: string | null): string {
  if (width !== null && /^\d+(\.\d+)?(px|rem|em|%|ch)$/.test(width)) {
    return width;
  }
  return "minmax(8rem, 1fr)";
}
