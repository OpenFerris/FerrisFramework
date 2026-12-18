/**
 * Pure form layout helpers: the parts of M3 that can be tested without a DOM.
 *
 * `ferris-desk-core` owns the real layout, validation and payload. This module
 * only does what the renderer needs *around* that contract:
 *
 * - project `FormSection`s onto the fields that are currently visible (the
 *   `depends_on` expression is evaluated by the core's `eval_rule`, never
 *   reimplemented here);
 * - decide the columns of a child table and whether a field is wide;
 * - mirror the `insert_after` anchor the layout editor needs.
 *
 * The value/coercion half (numbers, `datetime-local`, tags, child cells and the
 * export payload) lives in `form-values`; this module re-exports it so
 * `@/lib/form-layout` stays the single entry point every consumer imports.
 *
 * Nothing here fetches, reads the clock or touches Solid.
 */

import type { FieldState, FormSection, JsonValue } from "@/types/bridge";
import { isRecord, stringOf } from "./form-values";

/** The three layout markers: they carry no value and never render a control. */
const LAYOUT_BREAKS: ReadonlySet<string> = new Set([
  "Tab Break",
  "Section Break",
  "Column Break",
]);

/** Child-row bookkeeping columns: never shown, never edited. */
const CHILD_BOOKKEEPING: ReadonlySet<string> = new Set([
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

export function fieldLabel(field: FieldState): string {
  return field.label.trim() !== "" ? field.label : field.fieldname;
}

/** `Select` options: newline separated, trimmed, empty entries dropped. */
export function fieldOptions(field: FieldState): string[] {
  return splitOptions(field.options);
}

function splitOptions(raw: string | null | undefined): string[] {
  if (raw === null || raw === undefined) {
    return [];
  }
  return raw
    .split("\n")
    .map((option) => option.trim())
    .filter((option) => option !== "");
}

interface ProjectedEntry {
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

function itemKind(item: FormSection["items"][number]): "field" | "table" {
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
 * Drop tabs with nothing to paint.
 *
 * A `Tab Break`'s own `depends_on` hides the tab (e.g. an approval tab that is
 * only meaningful once the document exists). A tab whose fields are all hidden
 * by their own conditions is dropped as well: the body already drops empty
 * sections, and an empty tab is the same dead end one level up.
 */
export function visibleTabs(
  tabs: readonly (readonly [string, string])[],
  sections: readonly FormSection[],
  fields: readonly FieldState[],
  visible: (field: FieldState) => boolean,
): [string, string][] {
  return tabs
    .filter(([value]) => {
      const tabBreak = fields.find(
        (field) => field.fieldtype === "Tab Break" && field.fieldname.trim() === value,
      );
      if (tabBreak !== undefined && !visible(tabBreak)) {
        return false;
      }
      return sections.some(
        (section) =>
          section.tab === value &&
          section.items.some((item) => {
            const field = fields["Field" in item ? item.Field : item.Table];
            return field !== undefined && visible(field);
          }),
      );
    })
    .map(([value, label]) => [value, label]);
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
/* Child tables                                                               */
/* -------------------------------------------------------------------------- */

export interface ChildColumn {
  fieldname: string;
  label: string;
  fieldtype: string;
  options: string | null;
  /** Declared scale for a `Currency`/`Percent` cell. */
  precision: number | null;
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
        precision:
          typeof field["precision"] === "number" ? field["precision"] : null,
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
      column.precision === other.precision &&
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
        precision: null,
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

/* -------------------------------------------------------------------------- */
/* Layout operations                                                          */
/* -------------------------------------------------------------------------- */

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

/* -------------------------------------------------------------------------- */
/* Value helpers, re-exported from `form-values` and `decimal`                */
/* -------------------------------------------------------------------------- */

export { isRecord, stringOf };

export {
  NUMERIC_TYPES,
  VALUELESS_TYPES,
  childCellBool,
  childCellText,
  encodeJsonNameList,
  encodeNameList,
  exportPayload,
  formatDuration,
  formatLatLon,
  fromDatetimeLocal,
  isNumericType,
  joinTags,
  numberStep,
  numberText,
  parseChildRows,
  parseDuration,
  parseJsonDocument,
  parseJsonNameList,
  parseLatLon,
  parseNameList,
  relativeAge,
  rowValue,
  sanitizeNumber,
  splitTags,
  toChildCell,
  toDatetimeLocal,
} from "./form-values";

export type { LatLon, ParsedRows } from "./form-values";

export { canonicalDecimal, formatDecimal, isDecimalType } from "./decimal";
