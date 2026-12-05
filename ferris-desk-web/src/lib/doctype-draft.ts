/**
 * Settings: the pure `DocType` builder draft.
 *
 * Free of Solid, the DOM and the network so it can be tested with plain Node.
 * Tab resolution lives in `components/settings/tabs.ts`. The draft mirrors
 * `settings_doctype_builder/draft.rs`, with a wider editable subset and an
 * `extra` map so a save never drops metadata the builder does not show.
 *
 * The wider subset is the one the reference exposes across its builder and its
 * field inspector (`settings_doctype_builder/field_editor.rs` +
 * `components/views/form/edit_mode/schema.rs`): every property here is applied
 * by the engine (`apply_field_property`), so a control never edits a flag the
 * server would ignore. Anything outside the subset still round-trips through
 * `extra`.
 *
 * The endpoints live in `components/settings/api.ts`; this module never calls
 * `fetch`. The field vocabulary lives in `./field-types` and the saved/draft
 * comparison in `./doctype-diff`; `./settings` is the public facade that
 * re-exports all three.
 */

import { tOr } from "@/app/text";
import type { JsonValue } from "@/types/bridge";

import { DOCTYPE_LAYOUT_FIELDS, needsOptions } from "./field-types";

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
  hidden: boolean;
  depends_on: string;
  mandatory_depends_on: string;
  read_only_depends_on: string;
  in_list_view: boolean;
  in_standard_filter: boolean;
  fetch_from: string;
  /** Numeric `FieldMeta` properties, kept as text so "unset" stays distinct. */
  precision: string;
  max_length: string;
  min_value: string;
  max_value: string;
  columns: string;
  permlevel: string;
  /** Every other `FieldMeta` property, preserved verbatim across an edit. */
  extra: Record<string, JsonValue>;
}

/** The form: identity, fields and the values an edit must not lose. */
export interface DoctypeDraft {
  name: string;
  module: string;
  is_child_table: boolean;
  /** Included in the global `/api/search` scan (ignored for child tables). */
  in_global_search: boolean;
  /** The field that gives a document its display title. */
  title_field: string;
  /** Field-role metadata: which field supplies each standard view. */
  image_field: string;
  icon_field: string;
  color_field: string;
  subject_field: string;
  content_field: string;
  sender_field: string;
  recipient_field: string;
  /** The workflow that governs this DocType, when it has one. */
  workflow: string;
  /** Placement flags the Desk reads from `DoctypeMeta`. */
  quick_entry: boolean;
  in_sidebar: boolean;
  in_create: boolean;
  in_dialog: boolean;
  in_preview: boolean;
  in_dashboard: boolean;
  fields: DoctypeFieldDraft[];
  /** Opaque `PermissionRule[]`: edited on the Permissions tab, not here. */
  permissions: JsonValue[];
  /**
   * Doctype-level values the builder edits through `extra` (`is_submittable`)
   * or preserves without exposing (…), so a save never drops them.
   */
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
  "hidden",
  "depends_on",
  "mandatory_depends_on",
  "read_only_depends_on",
  "in_list_view",
  "in_standard_filter",
  "fetch_from",
  "precision",
  "max_length",
  "min_value",
  "max_value",
  "columns",
  "permlevel",
]);

/** The doctype keys this builder owns; everything else is `extra`. */
const DOCTYPE_KEYS: ReadonlySet<string> = new Set([
  "name",
  "module",
  "is_child_table",
  "in_global_search",
  "title_field",
  "image_field",
  "icon_field",
  "color_field",
  "subject_field",
  "content_field",
  "sender_field",
  "recipient_field",
  "workflow",
  "quick_entry",
  "in_sidebar",
  "in_create",
  "in_dialog",
  "in_preview",
  "in_dashboard",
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
    hidden: false,
    depends_on: "",
    mandatory_depends_on: "",
    read_only_depends_on: "",
    in_list_view: false,
    in_standard_filter: false,
    fetch_from: "",
    precision: "",
    max_length: "",
    min_value: "",
    max_value: "",
    columns: "",
    permlevel: "",
    extra: {},
  };
}

/** A new `DocType`, with the same `Custom` module default as the Rust draft. */
export function blankDoctypeDraft(): DoctypeDraft {
  return {
    name: "",
    module: "Custom",
    is_child_table: false,
    // A new non-child DocType is searchable unless the operator unchecks it;
    // a child table is never independently searchable.
    in_global_search: true,
    title_field: "",
    image_field: "",
    icon_field: "",
    color_field: "",
    subject_field: "",
    content_field: "",
    sender_field: "",
    recipient_field: "",
    workflow: "",
    quick_entry: false,
    in_sidebar: false,
    in_create: false,
    in_dialog: false,
    in_preview: false,
    in_dashboard: false,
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

/** A numeric property as the text its control shows; unset is the empty string. */
function numberText(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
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
    hidden: flag(source.hidden),
    depends_on: text(source.depends_on),
    mandatory_depends_on: text(source.mandatory_depends_on),
    read_only_depends_on: text(source.read_only_depends_on),
    in_list_view: flag(source.in_list_view),
    in_standard_filter: flag(source.in_standard_filter),
    fetch_from: text(source.fetch_from),
    precision: numberText(source.precision),
    max_length: numberText(source.max_length),
    min_value: text(source.min_value),
    max_value: text(source.max_value),
    columns: numberText(source.columns),
    permlevel: numberText(source.permlevel),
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
    in_global_search:
      source.in_global_search === undefined
        ? !flag(source.is_child_table)
        : flag(source.in_global_search),
    title_field: text(source.title_field),
    image_field: text(source.image_field),
    icon_field: text(source.icon_field),
    color_field: text(source.color_field),
    subject_field: text(source.subject_field),
    content_field: text(source.content_field),
    sender_field: text(source.sender_field),
    recipient_field: text(source.recipient_field),
    workflow: text(source.workflow),
    quick_entry: flag(source.quick_entry),
    in_sidebar: flag(source.in_sidebar),
    in_create: flag(source.in_create),
    in_dialog: flag(source.in_dialog),
    in_preview: flag(source.in_preview),
    in_dashboard: flag(source.in_dashboard),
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

/**
 * Write a numeric property when the control holds a finite number.
 *
 * The wire types are `u8`/`u32`; the server owns the range and integer checks,
 * so a value it should reject (a negative, a fraction, an out-of-range one) is
 * sent instead of silently clamped or dropped. An empty field means "leave the
 * default".
 */
function putNumber(wire: Record<string, JsonValue>, key: string, value: string): void {
  const trimmed = value.trim();
  if (trimmed === "") {
    return;
  }
  const parsed = Number(trimmed);
  if (Number.isFinite(parsed)) {
    wire[key] = parsed;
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
  wire.hidden = field.hidden;
  wire.in_list_view = field.in_list_view;
  wire.in_standard_filter = field.in_standard_filter;
  putText(wire, "label", field.label);
  putText(wire, "options", field.options);
  putText(wire, "default", field.default);
  putText(wire, "depends_on", field.depends_on);
  putText(wire, "mandatory_depends_on", field.mandatory_depends_on);
  putText(wire, "read_only_depends_on", field.read_only_depends_on);
  putText(wire, "fetch_from", field.fetch_from);
  putText(wire, "min_value", field.min_value);
  putText(wire, "max_value", field.max_value);
  putNumber(wire, "precision", field.precision);
  putNumber(wire, "max_length", field.max_length);
  putNumber(wire, "columns", field.columns);
  putNumber(wire, "permlevel", field.permlevel);
  return wire;
}

/** The exact body `POST /api/doctype` and `PUT /api/doctype/{name}` accept. */
export function doctypePayload(draft: DoctypeDraft): Record<string, JsonValue> {
  const wire: Record<string, JsonValue> = {
    ...draft.extra,
    name: draft.name.trim(),
    module: draft.module.trim(),
    is_child_table: draft.is_child_table,
    // A child table has no standalone list/search entry of its own.
    in_global_search: !draft.is_child_table && draft.in_global_search,
    quick_entry: draft.quick_entry,
    in_sidebar: draft.in_sidebar,
    in_create: draft.in_create,
    in_dialog: draft.in_dialog,
    in_preview: draft.in_preview,
    in_dashboard: draft.in_dashboard,
    fields: draft.fields.map(fieldToWire),
    permissions: draft.permissions,
  };
  for (const [key] of DOCTYPE_LAYOUT_FIELDS) {
    putText(wire, key, draft[key]);
  }
  putText(wire, "workflow", draft.workflow);
  return wire;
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
export function validateDoctypeDraft(
  draft: DoctypeDraft,
  knownTypes?: ReadonlySet<string>,
): string | null {
  const name = draft.name.trim();
  if (name === "") {
    return tOr("views.doctype_builder.validation.name_required", "Give the DocType a name.");
  }
  const table = name.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9_]*$/.test(table)) {
    return tOr("views.doctype_builder.validation.name_charset", "A DocType name may contain letters, digits, spaces and underscores only.");
  }
  if (draft.module.trim() === "") {
    return tOr("views.doctype_builder.validation.module_required", "Give the DocType a module.");
  }
  if (draft.fields.length === 0) {
    return tOr("views.doctype_builder.validation.field_required", "A DocType needs at least one field.");
  }

  const seen = new Set<string>();
  for (const field of draft.fields) {
    const fieldname = field.fieldname.trim();
    if (fieldname === "") {
      return tOr("views.doctype_builder.validation.fieldname_required", "Every field needs a fieldname.");
    }
    if (!/^[A-Za-z0-9_]+$/.test(fieldname)) {
      return tOr("views.doctype_builder.validation.fieldname_charset", "Field `{field}` may contain letters, digits and underscores only.", [["field", fieldname]]);
    }
    if (fieldname === "data") {
      return tOr("views.doctype_builder.validation.reserved_data", "`data` is the document blob and cannot be a field name.");
    }
    if (
      draft.is_child_table &&
      (fieldname === "parent" ||
        fieldname === "parenttype" ||
        fieldname === "parentfield" ||
        fieldname === "idx")
    ) {
      return tOr("views.doctype_builder.validation.child_link", "A child DocType cannot declare the link column `{field}`.", [["field", fieldname]]);
    }
    if (seen.has(fieldname)) {
      return tOr("views.doctype_builder.validation.duplicate", "Field `{field}` is declared twice.", [["field", fieldname]]);
    }
    seen.add(fieldname);
    if (knownTypes !== undefined && !knownTypes.has(field.fieldtype)) {
      return tOr("views.doctype_builder.validation.unsupported_type", "Field `{field}` has an unsupported type `{type}`.", [["field", fieldname], ["type", field.fieldtype]]);
    }
    if (needsOptions(field.fieldtype) && field.options.trim() === "") {
      return tOr("views.doctype_builder.validation.options_required", "Field `{field}` is a {type} and needs options.", [["field", fieldname], ["type", field.fieldtype]]);
    }
  }
  return null;
}
