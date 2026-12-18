/**
 * New-form prefill from the query string.
 *
 * The calendar links a day as `/<doctype>/new?<date_field>=YYYY-MM-DD` and the
 * tree links a child as `/<doctype>/new?<parent_field>=<name>`; both rely on
 * the form seeding the declared field that the query names. The reference Desk
 * reads the query when it opens a `new` document, and only there: a stored
 * document is never re-seeded from a URL, or a bookmarked form would overwrite
 * what the server holds.
 *
 * The parser is pure so the two rules that matter are testable without a
 * browser: an unknown parameter is ignored (never forwarded as a command), and
 * a layout break or an unsupported type is ignored too (it has no value to
 * seed).
 */

import type { FieldState } from "@/types/bridge";

/** Fields that render content or a container, not an editable value. */
const UNSETTABLE = new Set([
  "Tab Break",
  "Section Break",
  "Column Break",
  "Heading",
  "HTML",
  "HTML Editor",
  "Button",
  "Widget",
  "Table",
  "Table MultiSelect",
  "Attach",
  "Attach Image",
  "Image",
  "Attachment Gallery",
  "Geolocation",
  "Signature",
  "Barcode",
]);

/** One field the page should write after opening a new document. */
export interface Prefill {
  field: string;
  /** The text half of the value; unused for a `Check`. */
  text: string;
  /** The check half, present only for a `Check` field. */
  checked: boolean | null;
}

function isChecked(text: string): boolean {
  const value = text.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

/**
 * The seeds a query string asks for, in parameter order.
 *
 * `restore`, `doctype` and the route's own bookkeeping keys are not fields;
 * unknown keys are skipped instead of producing a command the core would drop.
 */
export function readPrefill(
  fields: readonly FieldState[],
  params: URLSearchParams | Record<string, string | string[] | undefined>,
): Prefill[] {
  const byName = new Map(fields.map((field) => [field.fieldname, field] as const));
  const pairs: Array<[string, string]> =
    params instanceof URLSearchParams
      ? [...params.entries()]
      : Object.entries(params).flatMap(([key, value]) => {
          if (value === undefined) {
            return [];
          }
          return (Array.isArray(value) ? value : [value]).map(
            (entry) => [key, entry] as [string, string],
          );
        });

  const out: Prefill[] = [];
  for (const [key, raw] of pairs) {
    const field = byName.get(key);
    if (field === undefined || UNSETTABLE.has(field.fieldtype)) {
      continue;
    }
    if (key === "restore" || raw.trim() === "") {
      continue;
    }
    out.push({
      field: key,
      text: raw,
      checked: field.fieldtype === "Check" ? isChecked(raw) : null,
    });
  }
  return out;
}

/** A query request only prefill a *new*, non-Single document. */
export function shouldPrefill(isNew: boolean, isSingle: boolean): boolean {
  return isNew && !isSingle;
}
