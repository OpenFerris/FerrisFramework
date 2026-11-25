/**
 * Settings: the pure half — tab resolution and the `DocType` builder draft.
 *
 * Both are free of Solid, the DOM and the network so they can be tested with
 * plain Node. Tab resolution mirrors `settings_view.rs` (including "unknown
 * section lands on General"); the draft mirrors
 * `settings_doctype_builder/draft.rs`, with a wider editable subset and an
 * `extra` map so a save never drops metadata the builder does not show.
 *
 * The endpoints live in `components/settings/api.ts`; this module never calls
 * `fetch`.
 */

import type { JsonValue } from "@/types/bridge";

/* -------------------------------------------------------------------------- */
/* Tabs                                                                        */
/* -------------------------------------------------------------------------- */

export type SettingsTabId = "general" | "permissions" | "doctypes" | "security" | "about";

export interface SettingsTabDefinition {
  id: SettingsTabId;
  /** The URL the tab links to, byte-for-byte the Leptos one. */
  path: string;
  /** Catalogue key; the Core catalogue may not carry it yet. */
  labelKey: string;
  labelFallback: string;
}

/**
 * The settings sections, in `settings_view.rs`'s order: General, Permissions,
 * DocTypes, Security, About. `/settings` *is* General (`general` has no path of
 * its own, exactly like the Leptos tab).
 */
export const SETTINGS_TABS: readonly SettingsTabDefinition[] = [
  {
    id: "general",
    path: "/settings",
    labelKey: "views.settings.tab_general",
    labelFallback: "General",
  },
  {
    id: "permissions",
    path: "/settings/permissions",
    labelKey: "views.settings.tab_permissions",
    labelFallback: "Permissions",
  },
  {
    id: "doctypes",
    path: "/settings/doctypes",
    // Not in the Core catalogue yet: the Leptos page uses `tr_or` for it.
    labelKey: "views.settings.tab_doctypes",
    labelFallback: "DocTypes",
  },
  {
    id: "security",
    path: "/settings/security",
    labelKey: "views.settings.tab_security",
    labelFallback: "Security",
  },
  {
    id: "about",
    path: "/settings/about",
    labelKey: "views.settings.tab_about",
    labelFallback: "About",
  },
];

const TAB_BY_SECTION: Record<string, SettingsTabId> = {
  general: "general",
  permissions: "permissions",
  doctypes: "doctypes",
  security: "security",
  about: "about",
};

/**
 * The `*rest` part of `/settings/*rest`, with the trailing slash dropped.
 *
 * `/settings` and `/settings/` are the empty section; anything outside
 * `/settings` is treated as empty rather than mistaken for a section.
 */
export function settingsSection(pathname: string): string {
  const clean = (pathname ?? "").replace(/\/+$/, "");
  if (clean === "" || clean === "/settings") {
    return "";
  }
  if (clean.startsWith("/settings/")) {
    return clean.slice("/settings/".length);
  }
  return "";
}

/**
 * Which tab the URL opens, mirroring `settings_view.rs::is`.
 *
 * `""`, `general` and every unrecognised section (an old bookmark such as
 * `/settings/profile`) land on General; the four real sections match only
 * exactly, so a typo never opens a half-empty permissions screen.
 */
export function resolveSettingsTab(section: string | null | undefined): SettingsTabId {
  const value = (section ?? "").replace(/\/+$/, "");
  return TAB_BY_SECTION[value] ?? "general";
}

/** The tab for a full pathname (`/settings/security/` -> `security`). */
export function settingsTabForPath(pathname: string): SettingsTabId {
  return resolveSettingsTab(settingsSection(pathname));
}

/* -------------------------------------------------------------------------- */
/* DocType builder: field vocabulary                                           */
/* -------------------------------------------------------------------------- */

/**
 * The canonical fieldtypes the builder offers: the Rust list verbatim. The
 * server's allowlist is case-sensitive, so a type outside it is a save error
 * and is rejected before the round trip.
 */
export const FIELD_TYPES = [
  "Data",
  "Text",
  "Int",
  "Float",
  "Currency",
  "Percent",
  "Check",
  "Date",
  "Datetime",
  "Select",
  "Link",
  "Table",
  "JSON",
  "Password",
  "Secret",
] as const;

const FIELD_TYPE_SET: ReadonlySet<string> = new Set(FIELD_TYPES);

/** The field kinds that cannot be saved without an `options` value. */
export function needsOptions(fieldtype: string): boolean {
  return fieldtype === "Select" || fieldtype === "Link" || fieldtype === "Table";
}

/* -------------------------------------------------------------------------- */
/* DocType builder: draft model                                                */
/* -------------------------------------------------------------------------- */

/**
 * One editable field. `id` is a session-local row key (never serialized) so
 * reordering moves the row and its inputs instead of rebuilding them; all the
 * other keys are the server's `FieldMeta` names.
 */
export interface DoctypeFieldDraft {
  id: number;
  fieldname: string;
  fieldtype: string;
  label: string;
  options: string;
  default: string;
  reqd: boolean;
  unique: boolean;
  read_only: boolean;
  depends_on: string;
  mandatory_depends_on: string;
  read_only_depends_on: string;
  in_list_view: boolean;
  in_standard_filter: boolean;
  /** Every other `FieldMeta` property, preserved verbatim across an edit. */
  extra: Record<string, JsonValue>;
}

/** The form: identity, fields and the values an edit must not lose. */
export interface DoctypeDraft {
  name: string;
  module: string;
  is_child_table: boolean;
  fields: DoctypeFieldDraft[];
  /** Opaque `PermissionRule[]`: edited on the Permissions tab, not here. */
  permissions: JsonValue[];
  /** Doctype-level flags the builder does not expose (`is_submittable`, …). */
  extra: Record<string, JsonValue>;
}

/** The field keys this builder owns; everything else is `extra`. */
const FIELD_KEYS: ReadonlySet<string> = new Set([
  "fieldname",
  "fieldtype",
  "label",
  "options",
  "default",
  "reqd",
  "unique",
  "read_only",
  "depends_on",
  "mandatory_depends_on",
  "read_only_depends_on",
  "in_list_view",
  "in_standard_filter",
]);

/** The doctype keys this builder owns; everything else is `extra`. */
const DOCTYPE_KEYS: ReadonlySet<string> = new Set([
  "name",
  "module",
  "is_child_table",
  "fields",
  "permissions",
]);

let nextFieldId = 1;

/** A blank `Data` field with a fresh row id. */
export function newFieldDraft(): DoctypeFieldDraft {
  const id = nextFieldId;
  nextFieldId += 1;
  return {
    id,
    fieldname: "",
    fieldtype: "Data",
    label: "",
    options: "",
    default: "",
    reqd: false,
    unique: false,
    read_only: false,
    depends_on: "",
    mandatory_depends_on: "",
    read_only_depends_on: "",
    in_list_view: false,
    in_standard_filter: false,
    extra: {},
  };
}

/** A new `DocType`, with the same `Custom` module default as the Rust draft. */
export function blankDoctypeDraft(): DoctypeDraft {
  return {
    name: "",
    module: "Custom",
    is_child_table: false,
    fields: [],
    permissions: [],
    extra: {},
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function flag(value: unknown): boolean {
  return value === true;
}

function extrasOf(source: Record<string, unknown>, known: ReadonlySet<string>): Record<string, JsonValue> {
  const extra: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!known.has(key)) {
      extra[key] = value as JsonValue;
    }
  }
  return extra;
}

/** Project one loaded `FieldMeta` into an editable row with a fresh id. */
export function fieldFromWire(id: number, value: unknown): DoctypeFieldDraft {
  const source = isRecord(value) ? value : {};
  return {
    id,
    fieldname: text(source.fieldname),
    fieldtype: text(source.fieldtype),
    label: text(source.label),
    options: text(source.options),
    default: text(source.default),
    reqd: flag(source.reqd),
    unique: flag(source.unique),
    read_only: flag(source.read_only),
    depends_on: text(source.depends_on),
    mandatory_depends_on: text(source.mandatory_depends_on),
    read_only_depends_on: text(source.read_only_depends_on),
    in_list_view: flag(source.in_list_view),
    in_standard_filter: flag(source.in_standard_filter),
    extra: extrasOf(source, FIELD_KEYS),
  };
}

/** Project a loaded `DoctypeMeta` body into the form. Defensive by contract. */
export function parseDoctypeDraft(value: unknown): DoctypeDraft {
  const source = isRecord(value) ? value : {};
  const fields = Array.isArray(source.fields)
    ? source.fields.map((field) => {
        const draft = newFieldDraft();
        return fieldFromWire(draft.id, field);
      })
    : [];
  return {
    name: text(source.name),
    module: text(source.module),
    is_child_table: flag(source.is_child_table),
    fields,
    permissions: Array.isArray(source.permissions)
      ? (source.permissions as JsonValue[])
      : [],
    extra: extrasOf(source, DOCTYPE_KEYS),
  };
}

function putText(wire: Record<string, JsonValue>, key: string, value: string): void {
  const trimmed = value.trim();
  if (trimmed !== "") {
    wire[key] = trimmed;
  }
}

/** Project one row back to the wire, dropping blank optional values. */
export function fieldToWire(field: DoctypeFieldDraft): Record<string, JsonValue> {
  const wire: Record<string, JsonValue> = { ...field.extra };
  wire.fieldname = field.fieldname.trim();
  wire.fieldtype = field.fieldtype;
  wire.reqd = field.reqd;
  wire.unique = field.unique;
  wire.read_only = field.read_only;
  wire.in_list_view = field.in_list_view;
  wire.in_standard_filter = field.in_standard_filter;
  putText(wire, "label", field.label);
  putText(wire, "options", field.options);
  putText(wire, "default", field.default);
  putText(wire, "depends_on", field.depends_on);
  putText(wire, "mandatory_depends_on", field.mandatory_depends_on);
  putText(wire, "read_only_depends_on", field.read_only_depends_on);
  return wire;
}

/** The exact body `POST /api/doctype` and `PUT /api/doctype/{name}` accept. */
export function doctypePayload(draft: DoctypeDraft): Record<string, JsonValue> {
  return {
    ...draft.extra,
    name: draft.name.trim(),
    module: draft.module.trim(),
    is_child_table: draft.is_child_table,
    fields: draft.fields.map(fieldToWire),
    permissions: draft.permissions,
  };
}

/* -------------------------------------------------------------------------- */
/* DocType builder: immutable row operations                                   */
/* -------------------------------------------------------------------------- */

/** Append a blank field and return the new draft plus its row id. */
export function appendField(draft: DoctypeDraft): { draft: DoctypeDraft; id: number } {
  const field = newFieldDraft();
  return { draft: { ...draft, fields: [...draft.fields, field] }, id: field.id };
}

/** Replace the row with the same id, keeping its position. */
export function replaceField(draft: DoctypeDraft, field: DoctypeFieldDraft): DoctypeDraft {
  return {
    ...draft,
    fields: draft.fields.map((row) => (row.id === field.id ? field : row)),
  };
}

/** Remove the row with `id`; an unknown id is a no-op. */
export function removeField(draft: DoctypeDraft, id: number): DoctypeDraft {
  const fields = draft.fields.filter((row) => row.id !== id);
  return fields.length === draft.fields.length ? draft : { ...draft, fields };
}

/** Move one row up (`-1`) or down (`+1`); returns the same draft at an edge. */
export function moveField(draft: DoctypeDraft, id: number, delta: number): DoctypeDraft {
  const index = draft.fields.findIndex((row) => row.id === id);
  if (index < 0) {
    return draft;
  }
  const target = index + delta;
  if (target < 0 || target >= draft.fields.length) {
    return draft;
  }
  const fields = [...draft.fields];
  const current = fields[index];
  const other = fields[target];
  if (current === undefined || other === undefined) {
    return draft;
  }
  fields[index] = other;
  fields[target] = current;
  return { ...draft, fields };
}

/* -------------------------------------------------------------------------- */
/* DocType builder: validation                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The rules the server also enforces, checked before a round trip. The
 * messages are `draft.rs::validate`'s, so the two apps explain a rejection the
 * same way.
 */
export function validateDoctypeDraft(draft: DoctypeDraft): string | null {
  const name = draft.name.trim();
  if (name === "") {
    return "Give the DocType a name.";
  }
  const table = name.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9_]*$/.test(table)) {
    return "A DocType name may contain letters, digits, spaces and underscores only.";
  }
  if (draft.module.trim() === "") {
    return "Give the DocType a module.";
  }
  if (draft.fields.length === 0) {
    return "A DocType needs at least one field.";
  }

  const seen = new Set<string>();
  for (const field of draft.fields) {
    const fieldname = field.fieldname.trim();
    if (fieldname === "") {
      return "Every field needs a fieldname.";
    }
    if (!/^[A-Za-z0-9_]+$/.test(fieldname)) {
      return `Field \`${fieldname}\` may contain letters, digits and underscores only.`;
    }
    if (fieldname === "data") {
      return "`data` is the document blob and cannot be a field name.";
    }
    if (
      draft.is_child_table &&
      (fieldname === "parent" ||
        fieldname === "parenttype" ||
        fieldname === "parentfield" ||
        fieldname === "idx")
    ) {
      return `A child DocType cannot declare the link column \`${fieldname}\`.`;
    }
    if (seen.has(fieldname)) {
      return `Field \`${fieldname}\` is declared twice.`;
    }
    seen.add(fieldname);
    if (!FIELD_TYPE_SET.has(field.fieldtype)) {
      return `Field \`${fieldname}\` has an unsupported type \`${field.fieldtype}\`.`;
    }
    if (needsOptions(field.fieldtype) && field.options.trim() === "") {
      return `Field \`${fieldname}\` is a ${field.fieldtype} and needs options.`;
    }
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* DocType builder: diff                                                       */
/* -------------------------------------------------------------------------- */

export interface DoctypeDraftDiff {
  /** The Save button's state: at least one thing would change. */
  dirty: boolean;
  renamed: boolean;
  moduleChanged: boolean;
  childChanged: boolean;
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

function sameField(left: DoctypeFieldDraft, right: DoctypeFieldDraft): boolean {
  return (
    left.fieldname.trim() === right.fieldname.trim() &&
    left.fieldtype === right.fieldtype &&
    left.label.trim() === right.label.trim() &&
    left.options.trim() === right.options.trim() &&
    left.default.trim() === right.default.trim() &&
    left.reqd === right.reqd &&
    left.unique === right.unique &&
    left.read_only === right.read_only &&
    left.in_list_view === right.in_list_view &&
    left.in_standard_filter === right.in_standard_filter &&
    left.depends_on.trim() === right.depends_on.trim() &&
    left.mandatory_depends_on.trim() === right.mandatory_depends_on.trim() &&
    left.read_only_depends_on.trim() === right.read_only_depends_on.trim() &&
    canonical(left.extra) === canonical(right.extra)
  );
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

  return {
    dirty:
      renamed ||
      moduleChanged ||
      childChanged ||
      added.length > 0 ||
      removed.length > 0 ||
      changed.length > 0 ||
      reordered,
    renamed,
    moduleChanged,
    childChanged,
    added,
    removed,
    changed,
    reordered,
  };
}
