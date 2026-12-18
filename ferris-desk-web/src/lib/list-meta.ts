/**
 * The parts of `DynMeta` the list view needs, as pure and defensive readers.
 *
 * `DynMeta` lives in Core and has no `ts-rs` export, so the shell keeps the
 * server's object unmodified and reads only the flags it needs (the documented
 * exception in ADR 0003 §4). Nothing here decides permissions or validation:
 * each flag is a declaration the engine already enforces.
 *
 * These are **mirrors** of `FerrisCore/ferris-web-shared/src/meta/columns.rs`
 * and `DynMeta::offers_create`, and they exist because the core's `ListView`
 * only exposes the *visible* columns and the rows: the column picker needs the
 * full declared set to offer a hidden column back, the advanced filter builder
 * needs every field, the quick rows need the standard-filter seed, and "save
 * current view" needs to know whether the visible set is "all". Keep them in
 * step with Core; the labels are the server's, not a second catalogue.
 */

import type { JsonValue } from "@/types/bridge";
import type { ListColumn } from "@/types/bridge";
import type { WorkflowSpec } from "@/types/workflow";
import type { CollectionView } from "./list-views";
export type { WorkflowSpec, WorkflowStateSpec, WorkflowTransitionSpec } from "@/types/workflow";

/** Mirrors `CollectionView` wire names without importing the route module. */
const COLLECTION_VIEW_NAMES: ReadonlySet<string> = new Set([
  "list",
  "kanban",
  "calendar",
  "tree",
  "gantt",
  "report",
]);

/** One field of `DynMeta.fields`, limited to what a list paints or filters. */
export interface ListMetaField {
  fieldname: string;
  /** The doctype's label, or `null` to prettify the fieldname. */
  label: string | null;
  fieldtype: string;
  /** Declared display scale for decimals (`null` when the field has none). */
  precision?: number | null;
  /** Raw, newline-separated `Select` options. */
  options: string | null;
  inListView: boolean;
  inStandardFilter: boolean;
}

interface ListMetaPermission {
  role: string;
  create: boolean;
  delete: boolean;
  /** The role may update documents (`write`). */
  write: boolean;
}

/** The metadata a list reads, already flattened. */
export interface ListMeta {
  /** `DynMeta.name`, empty when the payload was not an object. */
  name: string;
  /** `DynMeta.module`, empty when the payload carries none. */
  module: string;
  /** `title_field`, else the first search field, else `name`. */
  titleField: string;
  /**
   * The field a `Link` to this `DocType` displays. Mirrors
   * `DoctypeMeta::link_label_field`: `title_field` when
   * `show_title_field_in_link` allows it, otherwise `name`.
   */
  linkLabelField: string;
  /** The declared naming type, or the implicit resolution (`series`/`uuid`). */
  namingType: string;
  /** The field the name is read from when `namingType === "field"`. */
  namingField: string | null;
  fields: ListMetaField[];
  /** Fieldnames covered by a declared index, in declaration order. */
  indexedFields: string[];
  isSingle: boolean;
  /** `is_submittable`: the DocType has a document lifecycle (draft/submitted). */
  isSubmittable: boolean;
  readOnly: boolean;
  virtualDoc: boolean;
  /** `allow_print`, the form's print affordance mirrors it too. */
  allowPrint: boolean;
  /** `allow_export`, the server's own export affordance. */
  allowExport: boolean;
  /** `allow_import`, the server's bulk-entry affordance. */
  allowImport: boolean;
  permissions: ListMetaPermission[];
  /** `hidden`: the doctype is addressed by URL but not offered in navigation. */
  hidden: boolean;
  /** `in_list_view`: the doctype declares the list among its collection views. */
  inListView: boolean;
  /** Declared `default_view`, or `null` when unset (the list is the default). */
  defaultView: CollectionView | null;
  /** The collection-view capabilities the view switcher reads. */
  inKanban: boolean;
  inCalendar: boolean;
  inTreeView: boolean;
  isTree: boolean;
  inGantt: boolean;
  inReportView: boolean;
  /** The doctype's effective workflow definition, when it declares one. */
  workflowSpec: WorkflowSpec | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

function readField(value: unknown): ListMetaField | null {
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
    label: label === "" ? null : label,
    fieldtype: asString(record.fieldtype),
    precision:
      typeof record.precision === "number" && Number.isFinite(record.precision)
        ? Math.trunc(record.precision)
        : null,
    options: typeof record.options === "string" ? record.options : null,
    inListView: record.in_list_view === true,
    inStandardFilter: record.in_standard_filter === true,
  };
}

function readWorkflowState(value: unknown): WorkflowSpec["states"][number] | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const state = asString(record.state);
  if (state === "") {
    return null;
  }
  const color = record.color;
  return {
    state,
    label: asString(record.label),
    doc_status: asString(record.doc_status),
    style: asString(record.style),
    color: typeof color === "string" ? color : null,
    allow_edit: asStringArray(record.allow_edit),
    capabilities: asStringArray(record.capabilities),
  };
}

function readWorkflowTransition(value: unknown): WorkflowSpec["transitions"][number] | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const action = asString(record.action);
  if (action === "") {
    return null;
  }
  const label = record.label;
  const capability = record.capability;
  const condition = record.condition;
  return {
    action,
    label: typeof label === "string" ? label : null,
    from_state: asString(record.from_state),
    to_state: asString(record.to_state),
    allowed_roles: asStringArray(record.allowed_roles),
    capability: typeof capability === "string" ? capability : null,
    condition: typeof condition === "string" ? condition : null,
    required_fields: asStringArray(record.required_fields),
    notify: record.notify === true,
  };
}

function readWorkflowSpec(value: unknown): WorkflowSpec | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const states: WorkflowSpec["states"] = [];
  if (Array.isArray(record.states)) {
    for (const raw of record.states) {
      const state = readWorkflowState(raw);
      if (state !== null) {
        states.push(state);
      }
    }
  }
  const transitions: WorkflowSpec["transitions"] = [];
  if (Array.isArray(record.transitions)) {
    for (const raw of record.transitions) {
      const transition = readWorkflowTransition(raw);
      if (transition !== null) {
        transitions.push(transition);
      }
    }
  }
  return {
    name: asString(record.name),
    doctype: asString(record.doctype),
    initial_state: asString(record.initial_state),
    states,
    transitions,
  };
}

function readPermission(value: unknown): ListMetaPermission | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const role = asString(record.role);
  if (role === "") {
    return null;
  }
  return {
    role,
    create: record.create === true,
    delete: record.delete === true,
    write: record.write === true,
  };
}

/**
 * Read the list slice of a metadata payload.
 *
 * A missing or malformed object yields empty values instead of throwing: the
 * metadata endpoint failing is reported by the caller, and a half-built object
 * must not crash the page that is about to say so.
 */
export function readListMeta(value: unknown): ListMeta {
  const record = asRecord(value);
  if (record === null) {
    return {
      name: "",
      module: "",
      titleField: "name",
      linkLabelField: "name",
      namingType: "uuid",
      namingField: null,
      fields: [],
      indexedFields: [],
      isSingle: false,
      isSubmittable: false,
      readOnly: false,
      virtualDoc: false,
      allowPrint: false,
      allowExport: false,
      allowImport: false,
      permissions: [],
      hidden: false,
      inListView: false,
      defaultView: null,
      inKanban: false,
      inCalendar: false,
      inTreeView: false,
      isTree: false,
      inGantt: false,
      inReportView: false,
      workflowSpec: null,
    };
  }

  const fields: ListMetaField[] = [];
  if (Array.isArray(record.fields)) {
    for (const raw of record.fields) {
      const field = readField(raw);
      if (field !== null) {
        fields.push(field);
      }
    }
  }

  const indexes: string[] = [];
  if (Array.isArray(record.indexes)) {
    for (const raw of record.indexes) {
      const index = asRecord(raw);
      if (index === null) {
        continue;
      }
      for (const fieldname of asStringArray(index.fields)) {
        indexes.push(fieldname);
      }
    }
  }

  const permissions: ListMetaPermission[] = [];
  if (Array.isArray(record.permissions)) {
    for (const raw of record.permissions) {
      const permission = readPermission(raw);
      if (permission !== null) {
        permissions.push(permission);
      }
    }
  }

  const searchFields = asStringArray(record.search_fields);
  const titleField = asString(record.title_field);
  // Frappe's toggle is on by default (Core's serde default is `true`), so an
  // older payload without the key keeps using `title_field`.
  const showTitleInLink = record.show_title_field_in_link !== false;
  // Mirror `NamingType::resolve`: an explicit type always wins; otherwise a
  // non-empty series means `series`, and no series means `uuid`.
  const declaredNaming = asString(record.naming_type);
  const namingType =
    declaredNaming !== ""
      ? declaredNaming
      : asString(record.naming_series) !== ""
        ? "series"
        : "uuid";
  const namingField = asString(record.naming_field);
  const rawDefaultView = asString(record.default_view);
  const defaultView = COLLECTION_VIEW_NAMES.has(rawDefaultView)
    ? (rawDefaultView as CollectionView)
    : null;
  return {
    name: asString(record.name),
    module: asString(record.module),
    titleField:
      titleField !== "" ? titleField : (searchFields[0] ?? "name"),
    linkLabelField:
      showTitleInLink && titleField !== "" ? titleField : "name",
    namingType,
    namingField: namingField !== "" ? namingField : null,
    fields,
    indexedFields: indexes,
    isSingle: record.is_single === true,
    isSubmittable: record.is_submittable === true,
    readOnly: record.read_only === true,
    virtualDoc: record.virtual === true || record.is_virtual === true,
    allowPrint: record.allow_print === true,
    allowExport: record.allow_export === true,
    allowImport: record.allow_import === true,
    permissions,
    hidden: record.hidden === true,
    inListView: record.in_list_view === true,
    defaultView,
    inKanban: record.in_kanban === true,
    inCalendar: record.in_calendar === true,
    inTreeView: record.in_tree_view === true,
    isTree: record.is_tree === true,
    inGantt: record.in_gantt === true,
    inReportView: record.in_report_view === true,
    workflowSpec: readWorkflowSpec(record.workflow_spec),
  };
}

/** Fieldtypes that carry no value (the columns a form uses as breaks). */
function isLayoutFieldtype(fieldtype: string): boolean {
  return (
    fieldtype === "Tab Break" ||
    fieldtype === "Section Break" ||
    fieldtype === "Column Break"
  );
}

/**
 * Turn a fieldname into a human label when the doctype declares none.
 *
 * Verbatim port of `prettify` in `columns.rs`: a word boundary is an
 * underscore or a lower→upper transition, so a run of capitals stays one word
 * (`URL`, not `U R L`).
 */
export function prettify(name: string): string {
  const isLower = (char: string): boolean =>
    char !== char.toUpperCase() && char === char.toLowerCase();
  const isUpper = (char: string): boolean =>
    char !== char.toLowerCase() && char === char.toUpperCase();
  const isDigit = (char: string): boolean => char >= "0" && char <= "9";

  const words: string[] = [];
  let current = "";
  const chars = Array.from(name);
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
      const next = chars[index + 1] ?? "";
      const boundary = isLower(previous) || isDigit(previous) || (isUpper(previous) && isLower(next));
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
  return words
    .map((word) => {
      const [first, ...rest] = Array.from(word);
      return `${(first ?? "").toUpperCase()}${rest.join("")}`;
    })
    .join(" ");
}

/**
 * Fields the engine stores as a user id.
 *
 * Mirror of `ferris_web::api::users::USER_FIELDS`: a cell for one of these is
 * drawn with `UserName`, never as the raw UUID.
 */
const USER_FIELDS: ReadonlySet<string> = new Set([
  "owner",
  "modified_by",
  "created_by",
  "updated_by",
  "assigned_to",
  "commented_by",
  "comment_by",
  "raised_by",
  "reporter",
  "assignee",
  "user",
]);

export function isUserField(fieldname: string): boolean {
  return USER_FIELDS.has(fieldname);
}

/** The label a field renders with: the declared one, or the prettified name. */
export function labelOf(field: ListMetaField): string {
  return field.label !== null && field.label !== "" ? field.label : prettify(field.fieldname);
}

/** The engine stamps `creation` on every document, so it is always a column. */
const TIMESTAMP_COLUMNS: ReadonlyArray<readonly [string, string]> = [["creation", "Created"]];

/**
 * Every column the list could draw, in metadata order.
 *
 * Mirror of `list_columns`: a field qualifies when it is `in_list_view`, when
 * it is the stamped `creation`, or when a declared index covers it. `modified`
 * is deliberately absent (the table renders it as a fixed age column).
 */
export function listColumns(meta: ListMeta | null): ListColumn[] {
  if (meta === null) {
    return [];
  }
  const indexed = new Set(meta.indexedFields);
  const declared = new Set(meta.fields.map((field) => field.fieldname));
  const columns: ListColumn[] = [];

  for (const field of meta.fields) {
    const qualifies =
      field.inListView ||
      TIMESTAMP_COLUMNS.some(([fieldname]) => fieldname === field.fieldname) ||
      indexed.has(field.fieldname);
    if (!qualifies) {
      continue;
    }
    columns.push({
      fieldname: field.fieldname,
      label: labelOf(field),
      width: null,
      sortable: true,
      fieldtype: field.fieldtype,
      options: field.options,
    });
  }

  const seen = new Set(columns.map((column) => column.fieldname));
  const pushExtra = (fieldname: string, label: string, fieldtype: string): void => {
    if (seen.has(fieldname)) {
      return;
    }
    seen.add(fieldname);
    columns.push({ fieldname, label, width: null, sortable: true, fieldtype, options: null });
  };

  for (const [fieldname, label] of TIMESTAMP_COLUMNS) {
    pushExtra(fieldname, label, "Datetime");
  }
  for (const fieldname of meta.indexedFields) {
    if (declared.has(fieldname)) {
      continue;
    }
    pushExtra(fieldname, fieldname, "Data");
  }

  // A `Field`-named doctype shows its identifier through the field that mints
  // it. When that field is visible, the implicit `name` column would paint the
  // same value twice; only fall back to `name` when it is not.
  const namingFieldIsTheId =
    meta.namingType === "field" &&
    meta.namingField !== null &&
    seen.has(meta.namingField);
  if (!seen.has("name") && !namingFieldIsTheId) {
    columns.unshift({
      fieldname: "name",
      label: meta.name,
      width: null,
      sortable: true,
      fieldtype: "Data",
      options: null,
    });
  }
  return columns;
}

/** Fields the quick-filter rows seed from: standard filters plus Select/Check. */
export function standardFilterFields(meta: ListMeta | null): ListMetaField[] {
  if (meta === null) {
    return [];
  }
  return meta.fields.filter(
    (field) =>
      field.inStandardFilter ||
      field.fieldtype === "Select" ||
      field.fieldtype === "Check",
  );
}

/**
 * Fields the advanced filter builder may target.
 *
 * Not scoped to `in_list_view`: a filter has to reach any stored value. Layout
 * breaks carry none, so they are the only declared fields left out. The
 * engine-stamped fields are appended when absent, `name` first.
 */
export function filterFields(meta: ListMeta | null): ListMetaField[] {
  if (meta === null) {
    return [];
  }
  const fields = meta.fields
    .filter((field) => !isLayoutFieldtype(field.fieldtype))
    .map((field) => ({ ...field }));
  const seen = new Set(fields.map((field) => field.fieldname));

  if (!seen.has("name")) {
    fields.unshift({
      fieldname: "name",
      label: meta.name === "" ? "Name" : meta.name,
      fieldtype: "Data",
      options: null,
      inListView: false,
      inStandardFilter: false,
    });
  }
  const system: ReadonlyArray<readonly [string, string, string, string | null]> = [
    ["owner", "Owner", "Data", null],
    ["docstatus", "Status", "Select", "draft\nsubmitted\ncancelled"],
    ["creation", "Created", "Datetime", null],
    ["modified", "Modified", "Datetime", null],
  ];
  for (const [fieldname, label, fieldtype, options] of system) {
    // The status filter only makes sense for a DocType with a lifecycle; a
    // non-submittable document has no draft/submitted/cancelled to filter on.
    if (fieldname === "docstatus" && !meta.isSubmittable) {
      continue;
    }
    if (seen.has(fieldname)) {
      continue;
    }
    seen.add(fieldname);
    fields.push({
      fieldname,
      label,
      fieldtype,
      options,
      inListView: false,
      inStandardFilter: false,
    });
  }
  return fields;
}

/**
 * Whether the Desk may offer "create".
 *
 * Mirror of `DynMeta::offers_create`: an affordance rule, not authorization.
 * A Single is excluded because its document is materialised by the framework.
 */
export function canCreate(meta: ListMeta | null, roles: readonly string[]): boolean {
  if (meta === null || meta.readOnly || meta.virtualDoc || meta.isSingle) {
    return false;
  }
  if (roles.includes("System Manager") || roles.includes("Administrator")) {
    return true;
  }
  return meta.permissions.some(
    (permission) => permission.create && roles.includes(permission.role),
  );
}

/**
 * Whether the Desk may offer "delete" for this DocType.
 *
 * The twin of [`canCreate`]: an affordance rule, not authorization. The server
 * still authorizes each document. A Single has no document lifecycle to
 * delete. `if_owner` is left to the server because the caller would need the
 * document owner here; showing the action and letting the server refuse would
 * be worse than a conservative role check.
 */
export function canDelete(meta: ListMeta | null, roles: readonly string[]): boolean {
  if (meta === null || meta.readOnly || meta.virtualDoc || meta.isSingle) {
    return false;
  }
  if (roles.includes("System Manager") || roles.includes("Administrator")) {
    return true;
  }
  return meta.permissions.some(
    (permission) => permission.delete && roles.includes(permission.role),
  );
}

/**
 * Whether the Desk may offer a write on this DocType's documents.
 *
 * The third affordance of the same family: a tree move and a Gantt date drag
 * are document updates, so they are offered under the same `write` rule. The
 * server still authorizes the document on every request; `if_owner` stays its
 * business, exactly as in [`canDelete`].
 */
export function canWrite(meta: ListMeta | null, roles: readonly string[]): boolean {
  if (meta === null || meta.readOnly || meta.virtualDoc || meta.isSingle) {
    return false;
  }
  if (roles.includes("System Manager") || roles.includes("Administrator")) {
    return true;
  }
  return meta.permissions.some(
    (permission) => permission.write && roles.includes(permission.role),
  );
}

/**
 * Best-effort display string for a cell, mirroring `display_value`.
 *
 * A boolean keeps the JSON literal here: this reader is pure and has no
 * catalogue handle, so the surface translates it with
 * `components.list.filter.yes`/`no` (the list, the kanban card and the CSV
 * export all do). Returning a hardcoded `Sí`/`No` ignored the locale.
 */
export function displayValue(_fieldtype: string, value: JsonValue | undefined): string {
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
