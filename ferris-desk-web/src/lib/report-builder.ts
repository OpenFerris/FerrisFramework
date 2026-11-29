/**
 * Saved **List Report** definitions: the JSON stored in `Report.query`, the
 * defensive reader, and the request the existing list endpoint receives.
 *
 * ## Why `query`
 *
 * The `Report` DocType (`FerrisCore/ferris-schema/src/doctypes/views.rs`) has
 * `report_name`, `ref_doctype`, `report_type`, `query` and `script`; it has no
 * `config` column and Core owns that schema. `query` is the only free text
 * column a List Report may use (`script` belongs to executable report types),
 * so the definition is a documented JSON object stored there. Core migrations
 * are untouched.
 *
 * ## Stored schema (version 1)
 *
 * ```json
 * {
 *   "version": 1,
 *   "columns": ["name", "status"],
 *   "filters": [{ "field": "status", "op": "equals", "value": "Open", "or": false }],
 *   "sort": { "field": "modified", "direction": "desc" },
 *   "limit": 200
 * }
 * ```
 *
 * `columns` is never empty. `filters` reuses the list filter type and the
 * engine's seven operators. `sort` is `null` for the server default
 * (`creation desc`). `limit` is `null` for [`DEFAULT_REPORT_LIMIT`]; the server
 * clamps any page length to 1..1000, so the reader rejects anything outside
 * that range instead of silently changing the saved meaning.
 *
 * The reader rejects a malformed definition with a typed error; it never
 * guesses a configuration and never turns broken JSON into "all rows".
 */

import type { ListFilter } from "@bindings/ListFilter";
import type { ListFilterOp } from "@bindings/ListFilterOp";

import { filtersJson, type ReportColumn } from "./report";
import { FILTER_OPERATORS } from "./list-filters";
import {
  filterFields,
  labelOf,
  readListMeta,
  type ListMetaField,
} from "./list-meta";

/** The `Report.report_type` whose definition is stored in `Report.query`. */
export const LIST_REPORT_TYPE = "List Report";

/**
 * The `Report.report_type` the server's SQL runner executes.
 *
 * Its SQL lives in `Report.query` too, but the Desk never parses it: the
 * definition and the declared filters come from `GET /api/report/{name}`
 * (`lib/query-report.ts`).
 */
export const QUERY_REPORT_TYPE = "Query Report";

/**
 * The `Report.report_type` whose Rhai `script` runs on the server.
 *
 * The Desk never sees the script or builds its result: it posts `{ filters: {} }`
 * to `POST /api/report/{name}/run` and paints the columns and rows the engine
 * answers, exactly like a Query Report without declared filters.
 */
export const SCRIPT_REPORT_TYPE = "Script Report";

export const REPORT_DEFINITION_VERSION = 1;

/** Rows read when the definition leaves the page limit blank. */
export const DEFAULT_REPORT_LIMIT = 500;

/** The server clamps `limit_page_length` to this range (see `DocStore::list`). */
export const MAX_REPORT_LIMIT = 1000;

export type ReportSortDirection = "asc" | "desc";

export interface ReportSort {
  field: string;
  direction: ReportSortDirection;
}

/** The definition stored as JSON in `Report.query`. */
export interface ReportDefinition {
  version: typeof REPORT_DEFINITION_VERSION;
  columns: string[];
  filters: ListFilter[];
  sort: ReportSort | null;
  limit: number | null;
}

/** A `Report` document as the Reports panel reads it. */
export interface SavedReport {
  /** The document name (a UUID with the framework's default naming). */
  name: string;
  reportName: string;
  reportType: string;
  refDoctype: string;
  /** Raw `query`; parsed only when the report is selected. */
  query: string;
  modified: string;
  owner: string | null;
}

/**
 * Why a stored definition was rejected.
 *
 * Codes, not prose: this module is pure and has no catalogue. The page maps
 * each code to a translated sentence with the arguments carried here.
 */
export type ReportDefinitionError =
  | { code: "empty" }
  | { code: "invalid_json" }
  | { code: "not_object" }
  | { code: "unsupported_version"; version: string }
  | { code: "columns_missing" }
  | { code: "column_invalid"; field: string }
  | { code: "filters_invalid" }
  | { code: "filter_invalid"; index: number }
  | { code: "filter_operator"; index: number; op: string }
  | { code: "sort_invalid"; field: string }
  | { code: "limit_invalid"; value: string }
  | { code: "unknown_columns"; fields: string[] };

export type ReportDefinitionResult =
  | { ok: true; definition: ReportDefinition }
  | { ok: false; error: ReportDefinitionError };

export type ReportColumnResult =
  | { ok: true; columns: ReportColumn[] }
  | { ok: false; error: ReportDefinitionError };

/**
 * Field names are interpolated into a projection and `order_by`, so the
 * definition accepts only the identifier shape a DocType field can have.
 */
const FIELD_NAME = /^[A-Za-z0-9_]+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isDirection(value: unknown): value is ReportSortDirection {
  return value === "asc" || value === "desc";
}

/** Whether the report type is the one whose definition this module parses. */
export function isListReport(reportType: string): boolean {
  return reportType.trim() === LIST_REPORT_TYPE;
}

/** Whether the report type runs through `ferris-report`'s SQL runner. */
export function isQueryReport(reportType: string): boolean {
  return reportType.trim() === QUERY_REPORT_TYPE;
}

/** Whether the report type runs a Rhai script on the server. */
export function isScriptReport(reportType: string): boolean {
  return reportType.trim() === SCRIPT_REPORT_TYPE;
}

/**
 * Whether this Desk can run the report at all.
 *
 * `Query Report` and `Script Report` need no stored definition of ours — the
 * server owns the SQL/script and the filters — so they are executable even
 * though `parseReportDefinition` refuses their text. `Custom Report` stays out.
 */
export function isExecutableReport(reportType: string): boolean {
  return isListReport(reportType) || isQueryReport(reportType) || isScriptReport(reportType);
}

/** Read one row of `POST /api/resource/Report/list` defensively. */
export function parseSavedReport(value: unknown): SavedReport | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const name = typeof record.name === "string" ? record.name.trim() : "";
  if (name === "") {
    return null;
  }
  const reportName = typeof record.report_name === "string" ? record.report_name.trim() : "";
  return {
    name,
    reportName: reportName === "" ? name : reportName,
    reportType:
      typeof record.report_type === "string" && record.report_type.trim() !== ""
        ? record.report_type
        : "",
    refDoctype: typeof record.ref_doctype === "string" ? record.ref_doctype : "",
    query: typeof record.query === "string" ? record.query : "",
    modified: typeof record.modified === "string" ? record.modified : "",
    owner: typeof record.owner === "string" && record.owner !== "" ? record.owner : null,
  };
}

/** Read the filters array of a definition, or answer why it is not one. */
function readFilters(value: unknown): ListFilter[] | ReportDefinitionError {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    return { code: "filters_invalid" };
  }
  const filters: ListFilter[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const record = asRecord(value[index]);
    if (record === null) {
      return { code: "filter_invalid", index };
    }
    const field = record.field;
    const op = record.op;
    const raw = record.value;
    if (
      typeof field !== "string" ||
      !FIELD_NAME.test(field) ||
      typeof raw !== "string" ||
      raw.trim() === ""
    ) {
      return { code: "filter_invalid", index };
    }
    if (!FILTER_OPERATORS.includes(op as ListFilterOp)) {
      return {
        code: "filter_operator",
        index,
        op: typeof op === "string" ? op : String(op),
      };
    }
    filters.push({
      field,
      op: op as ListFilterOp,
      value: raw,
      or: record.or === true,
    });
  }
  return filters;
}

/**
 * Parse and validate the JSON stored in `Report.query`.
 *
 * Unknown keys are ignored (forward compatibility); a wrong version, an empty
 * column list, an invalid operator, a malformed sort or a limit the server
 * would clamp is an error, not a default.
 */
export function parseReportDefinition(text: string): ReportDefinitionResult {
  if (text.trim() === "") {
    return { ok: false, error: { code: "empty" } };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: { code: "invalid_json" } };
  }
  const record = asRecord(raw);
  if (record === null) {
    return { ok: false, error: { code: "not_object" } };
  }

  const version = record.version;
  if (version !== REPORT_DEFINITION_VERSION) {
    return {
      ok: false,
      error: {
        code: "unsupported_version",
        version: typeof version === "string" ? version : String(version),
      },
    };
  }

  if (!Array.isArray(record.columns)) {
    return { ok: false, error: { code: "columns_missing" } };
  }
  const columns: string[] = [];
  for (const entry of record.columns) {
    if (typeof entry !== "string" || !FIELD_NAME.test(entry)) {
      return {
        ok: false,
        error: {
          code: "column_invalid",
          field: typeof entry === "string" ? entry : String(entry),
        },
      };
    }
    // A duplicated column paints twice and exports twice; keeping the first
    // occurrence is the only reading that preserves the user's intent.
    if (!columns.includes(entry)) {
      columns.push(entry);
    }
  }
  if (columns.length === 0) {
    return { ok: false, error: { code: "columns_missing" } };
  }

  const filters = readFilters(record.filters);
  if (!Array.isArray(filters)) {
    return { ok: false, error: filters };
  }

  let sort: ReportSort | null = null;
  if (record.sort !== undefined && record.sort !== null) {
    const value = asRecord(record.sort);
    if (
      value === null ||
      typeof value.field !== "string" ||
      !FIELD_NAME.test(value.field) ||
      !isDirection(value.direction)
    ) {
      return {
        ok: false,
        error: {
          code: "sort_invalid",
          field:
            value !== null && typeof value.field === "string"
              ? value.field
              : String(value?.field ?? ""),
        },
      };
    }
    sort = { field: value.field, direction: value.direction };
  }

  let limit: number | null = null;
  if (record.limit !== undefined && record.limit !== null) {
    const value = record.limit;
    if (
      typeof value !== "number" ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > MAX_REPORT_LIMIT
    ) {
      return {
        ok: false,
        error: {
          code: "limit_invalid",
          value: typeof value === "number" ? String(value) : String(value),
        },
      };
    }
    limit = value;
  }

  return {
    ok: true,
    definition: {
      version: REPORT_DEFINITION_VERSION,
      columns,
      filters,
      sort,
      limit,
    },
  };
}

/** Canonical JSON for `Report.query`: stable key order, no extra fields. */
export function serializeReportDefinition(definition: ReportDefinition): string {
  return JSON.stringify({
    version: REPORT_DEFINITION_VERSION,
    columns: [...definition.columns],
    filters: definition.filters.map((filter) => ({
      field: filter.field,
      op: filter.op,
      value: filter.value,
      or: filter.or,
    })),
    sort:
      definition.sort === null
        ? null
        : { field: definition.sort.field, direction: definition.sort.direction },
    limit: definition.limit,
  });
}

/** `order_by` for the list endpoint; the Desk's default is newest first. */
export function reportOrderBy(definition: ReportDefinition): string {
  if (definition.sort === null) {
    return "creation desc";
  }
  return `${definition.sort.field} ${definition.sort.direction}`;
}

/** Rows one run reads; an absent definition limit keeps the Desk's 500 cap. */
export function reportPageLength(definition: ReportDefinition): number {
  return definition.limit ?? DEFAULT_REPORT_LIMIT;
}

/** The three arguments the existing list endpoint consumes. */
export interface ReportListRequest {
  fields: string[];
  filters: string;
  orderBy: string;
  limit: number;
}

/**
 * Translate a saved definition into one `POST /api/resource/{doctype}/list`.
 *
 * The filters use the same `[[field, op, value, or?], …]` grammar as the
 * generic report, so the engine parses both identically.
 */
export function reportListRequest(definition: ReportDefinition): ReportListRequest {
  return {
    fields: [...definition.columns],
    filters: filtersJson(definition.filters),
    orderBy: reportOrderBy(definition),
    limit: reportPageLength(definition),
  };
}

/**
 * Fields the builder may offer as columns.
 *
 * `filterFields` already drops layout breaks and adds the engine-stamped
 * `name`/`owner`/`docstatus`/`creation`/`modified`; a List Report can project
 * any value field, not only the list's visible columns.
 */
export function reportDefinitionFields(meta: unknown): ListMetaField[] {
  return filterFields(readListMeta(meta));
}

/**
 * Resolve saved column names into the table's columns.
 *
 * A column the DocType no longer declares is a stale definition: it is
 * reported instead of silently rendered with an invented type or dropped.
 */
export function reportDefinitionColumns(
  meta: unknown,
  definition: ReportDefinition,
): ReportColumnResult {
  const available = reportDefinitionFields(meta);
  const byName = new Map(available.map((field) => [field.fieldname, field]));
  const missing = definition.columns.filter((fieldname) => !byName.has(fieldname));
  if (missing.length > 0) {
    return { ok: false, error: { code: "unknown_columns", fields: missing } };
  }
  return {
    ok: true,
    columns: definition.columns.map((fieldname) => {
      // `missing` is empty, so the lookup cannot be absent.
      const field = byName.get(fieldname) as ListMetaField;
      return {
        fieldname,
        label: labelOf(field),
        fieldtype: field.fieldtype,
      };
    }),
  };
}
