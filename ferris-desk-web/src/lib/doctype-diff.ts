/**
 * Settings: the saved-vs-draft comparison behind the builder's Save button.
 *
 * `draftDiff` answers "what would this save change?" by comparing the bodies a
 * save would send, not the control values. Pure: no Solid, no DOM, no network.
 * Extracted from `./doctype-draft` (which owns the draft model and the wire
 * projection) so every settings module stays under 600 lines; `./settings` is
 * the public facade that re-exports it.
 */

import type { JsonValue } from "@/types/bridge";

import { DOCTYPE_LAYOUT_FIELDS, DOCTYPE_LAYOUT_FLAGS } from "./field-types";
import { fieldToWire, type DoctypeDraft, type DoctypeFieldDraft } from "./doctype-draft";

export interface DoctypeDraftDiff {
  /** The Save button's state: at least one thing would change. */
  dirty: boolean;
  renamed: boolean;
  moduleChanged: boolean;
  childChanged: boolean;
  /** Searchability, field roles, placement flags or the workflow changed. */
  layoutChanged: boolean;
  /** Fieldnames present only in the draft, in draft order. */
  added: string[];
  /** Fieldnames present only in the saved draft, in saved order. */
  removed: string[];
  /** Fieldnames present in both whose wire body differs, in draft order. */
  changed: string[];
  /** The common fields moved, even if none of them changed. */
  reordered: boolean;
}

function fieldnameOf(field: DoctypeFieldDraft): string {
  return field.fieldname.trim();
}

/** Order-independent JSON (object keys sorted), for comparing `extra` maps. */
function canonical(value: JsonValue | undefined): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonical(item)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, JsonValue>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Compare the bodies a save would send, not the control values.
 *
 * Going through `fieldToWire` means every editable property is covered once,
 * blanks compare the same as absent, and `extra` is included automatically; a
 * field added to the model cannot be forgotten here.
 */
function sameField(left: DoctypeFieldDraft, right: DoctypeFieldDraft): boolean {
  return canonical(fieldToWire(left)) === canonical(fieldToWire(right));
}

/**
 * What the draft would change. `saved === null` means "a DocType that does not
 * exist yet": it is dirty as soon as it has a name or a field, so an empty new
 * form does not claim unsaved work.
 */
export function draftDiff(
  saved: DoctypeDraft | null,
  draft: DoctypeDraft,
): DoctypeDraftDiff {
  if (saved === null) {
    return {
      dirty: draft.name.trim() !== "" || draft.fields.length > 0,
      renamed: false,
      moduleChanged: draft.module.trim() !== "Custom",
      childChanged: draft.is_child_table,
      layoutChanged: false,
      added: draft.fields.map(fieldnameOf),
      removed: [],
      changed: [],
      reordered: false,
    };
  }

  const savedFields = new Map<string, DoctypeFieldDraft>();
  for (const field of saved.fields) {
    savedFields.set(fieldnameOf(field), field);
  }
  const draftFields = new Map<string, DoctypeFieldDraft>();
  for (const field of draft.fields) {
    draftFields.set(fieldnameOf(field), field);
  }

  const added: string[] = [];
  for (const name of draftFields.keys()) {
    if (!savedFields.has(name)) {
      added.push(name);
    }
  }
  const removed: string[] = [];
  for (const name of savedFields.keys()) {
    if (!draftFields.has(name)) {
      removed.push(name);
    }
  }
  const changed: string[] = [];
  for (const [name, field] of draftFields) {
    const previous = savedFields.get(name);
    if (previous !== undefined && !sameField(previous, field)) {
      changed.push(name);
    }
  }

  // Reordering only counts among fields that exist on both sides: an added or
  // removed row shifts the indexes but is already reported as such.
  const common = (fields: DoctypeFieldDraft[]): string[] =>
    fields
      .map(fieldnameOf)
      .filter((name) => savedFields.has(name) && draftFields.has(name));
  const reordered = common(saved.fields).join("\u0000") !== common(draft.fields).join("\u0000");

  const renamed = saved.name.trim() !== draft.name.trim();
  const moduleChanged = saved.module.trim() !== draft.module.trim();
  const childChanged = saved.is_child_table !== draft.is_child_table;
  const searchable = (value: DoctypeDraft): boolean =>
    !value.is_child_table && value.in_global_search;
  const layoutChanged =
    searchable(saved) !== searchable(draft) ||
    saved.workflow.trim() !== draft.workflow.trim() ||
    DOCTYPE_LAYOUT_FIELDS.some(([key]) => saved[key].trim() !== draft[key].trim()) ||
    DOCTYPE_LAYOUT_FLAGS.some(([key]) => saved[key] !== draft[key]);

  return {
    dirty:
      renamed ||
      moduleChanged ||
      childChanged ||
      layoutChanged ||
      added.length > 0 ||
      removed.length > 0 ||
      changed.length > 0 ||
      reordered,
    renamed,
    moduleChanged,
    childChanged,
    layoutChanged,
    added,
    removed,
    changed,
    reordered,
  };
}
