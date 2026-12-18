/**
 * The `DocType`-level properties the layout editor can write.
 *
 * Every key here is one `ferris-schema`'s `apply_doctype_property` actually
 * applies; a control for anything else would store a setter that changes
 * nothing. The values are kept as strings because one text/select control
 * renders them all, and an empty string means "remove the override" — the
 * declared metadata comes back instead of an empty override.
 *
 * The reader is deliberately defensive: `DynMeta` is raw JSON at this boundary
 * (it belongs to Core and has no generated TypeScript file), so a missing or
 * mistyped key seeds an empty input rather than throwing.
 */

const DOC_SETTING_KEYS = [
  "title_field",
  "naming_series",
  "description",
  "sort_field",
  "sort_order",
  "search_fields",
  "date_field",
  "default_view",
  "kanban_group_field",
  "kanban_card_fields",
  "calendar_end_field",
  "calendar_title_field",
  "tree_parent_field",
  "tree_label_field",
  "tree_expanded_levels",
  "gantt_start_field",
  "gantt_end_field",
  "gantt_dependency_field",
  "gantt_progress_field",
] as const;

export type DocSettingKey = (typeof DOC_SETTING_KEYS)[number];

export type DocSettings = Record<DocSettingKey, string>;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function textOf(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}

function listText(value: unknown): string {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string").join(", ")
    : "";
}

/** Seed every input from the effective metadata. */
export function readDocSettings(meta: unknown): DocSettings {
  const source = record(meta) ?? {};
  const read = (key: DocSettingKey): string => {
    if (key === "search_fields" || key === "kanban_card_fields") {
      return listText(source[key]);
    }
    if (key === "default_view") {
      const declared = textOf(source[key]).trim();
      return declared === "" ? "list" : declared;
    }
    return textOf(source[key]);
  };
  return Object.fromEntries(DOC_SETTING_KEYS.map((key) => [key, read(key)])) as DocSettings;
}

interface DocSettingChange {
  property: DocSettingKey;
  value: string;
  /** Empty means "delete the setter", not "write an empty value". */
  clear: boolean;
}

/** The writes a save performs: only the values the user changed. */
export function pendingDocSettings(
  before: DocSettings,
  after: DocSettings,
): DocSettingChange[] {
  return DOC_SETTING_KEYS.flatMap((property) => {
    const value = after[property];
    if (before[property] === value) {
      return [];
    }
    return [{ property, value, clear: value.trim() === "" }];
  });
}
