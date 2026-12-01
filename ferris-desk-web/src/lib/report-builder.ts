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
 *   "limit": 200,
 *   "group_by": ["status"],
 *   "aggregates": [
 *     { "func": "count", "field": null, "alias": "count" },
 *     { "func": "sum", "field": "amount", "alias": "sum_amount" }
 *   ]
 * }
 * ```
 *
 * `columns` is never empty. `filters` reuses the list filter type and the
 * engine's seven operators. `sort` is `null` for the server default
 * (`creation desc`). `limit` is `null` for [`DEFAULT_REPORT_LIMIT`]; the server
 * clamps any page length to 1..1000, so the reader rejects anything outside
 * that range instead of silently changing the saved meaning. `group_by` and
 * `aggregates` are additive in version 1: a stored definition without them is
 * an ungrouped report. When `group_by` is non-empty the run goes through
 * `POST /api/resource/{doctype}/aggregate` and the server answers grouped
 * `columns`/`rows`/`totals`.
 *
 * The reader rejects a malformed definition with a typed error; it never
 * guesses a configuration and never turns broken JSON into "all rows".
 */

import type { ListFilter } from "@bindings/ListFilter";
import type { ListFilterOp } from "@bindings/ListFilterOp";

import { filtersJson } from "./report";
import type { ListMetaField } from "./list-meta";
import { MAX_REPORT_LIMIT, reportPageLength } from "./report-limits";
import { FILTER_OPERATORS } from "./list-filters";

export {
  parseReportAggregateResult,
  reportAggregateRequest,
  reportResultJson,
  type ReportAggregateRequest,
  type ReportAggregateResult,
} from "./report-aggregate";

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

export { DEFAULT_REPORT_LIMIT, MAX_REPORT_LIMIT, reportPageLength } from "./report-limits";

export type ReportSortDirection = "asc" | "desc";

/** The two export formats the saved-report view offers. */
export type ReportExportFormat = "csv" | "json";

export interface ReportSort {
  field: string;
  direction: ReportSortDirection;
}

/** The aggregate functions the server's `aggregate` endpoint accepts. */
export const REPORT_AGGREGATE_FUNCTIONS = [
  "count",
  "sum",
  "avg",
  "min",
  "max",
] as const;

export type ReportAggregateFunc = (typeof REPORT_AGGREGATE_FUNCTIONS)[number];

/** One aggregate computed per group. */
export interface ReportAggregate {
  func: ReportAggregateFunc;
  /** `null` for `count`. */
  field: string | null;
  /** The result column key; unique within a definition. */
  alias: string;
}

/** The definition stored as JSON in `Report.query`. */
export interface ReportDefinition {
  version: typeof REPORT_DEFINITION_VERSION;
  columns: string[];
  filters: ListFilter[];
  sort: ReportSort | null;
  limit: number | null;
  /** Grouping keys, in result order. Empty means an ungrouped list. */
  groupBy: string[];
  /** Aggregates computed per group. Empty means a single `count` server-side. */
  aggregates: ReportAggregate[];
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
  | { code: "unknown_columns"; fields: string[] }
  | { code: "group_by_invalid"; field: string }
  | { code: "aggregates_invalid" }
  | { code: "aggregate_invalid"; index: number }
  | { code: "aggregate_function"; index: number; func: string }
  | { code: "aggregate_field"; index: number; field: string }
  | { code: "aggregate_alias"; index: number; alias: string }
  | { code: "unknown_group_fields"; fields: string[] };

export type ReportDefinitionResult =
  | { ok: true; definition: ReportDefinition }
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

/** Field types `sum`/`avg`/`min`/`max` accept, matching the server. */
export const NUMERIC_REPORT_FIELDTYPES: readonly string[] = [
  "Int",
  "Float",
  "Currency",
  "Percent",
];

/** Whether a field may be the target of a numeric aggregate. */
export function isNumericReportField(field: ListMetaField): boolean {
  return NUMERIC_REPORT_FIELDTYPES.includes(field.fieldtype);
}

/** Whether a string is one of the aggregate functions the server accepts. */
export function isReportAggregateFunc(value: unknown): value is ReportAggregateFunc {
  return (
    typeof value === "string" &&
    (REPORT_AGGREGATE_FUNCTIONS as readonly string[]).includes(value)
  );
}

/** The result key an aggregate has when the user did not type one. */
export function defaultAggregateAlias(
  func: ReportAggregateFunc,
  field: string | null,
): string {
  if (func === "count") {
    return "count";
  }
  return field === null || field === "" ? func : `${func}_${field}`;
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

/** Read the grouping keys of a definition, or answer why they are not keys. */
function readGroupBy(value: unknown): string[] | ReportDefinitionError {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    return {
      code: "group_by_invalid",
      field: typeof value === "string" ? value : String(value),
    };
  }
  const fields: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !FIELD_NAME.test(entry)) {
      return {
        code: "group_by_invalid",
        field: typeof entry === "string" ? entry : String(entry),
      };
    }
    if (!fields.includes(entry)) {
      fields.push(entry);
    }
  }
  return fields;
}

/** Read the aggregate specs of a definition, or answer why they are invalid. */
function readAggregates(value: unknown): ReportAggregate[] | ReportDefinitionError {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    return { code: "aggregates_invalid" };
  }
  const aggregates: ReportAggregate[] = [];
  const aliases = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const record = asRecord(value[index]);
    if (record === null) {
      return { code: "aggregate_invalid", index };
    }
    if (!isReportAggregateFunc(record.func)) {
      return {
        code: "aggregate_function",
        index,
        func: typeof record.func === "string" ? record.func : String(record.func),
      };
    }
    const func = record.func;
    let field: string | null = null;
    if (record.field !== undefined && record.field !== null) {
      if (typeof record.field !== "string" || !FIELD_NAME.test(record.field)) {
        return {
          code: "aggregate_field",
          index,
          field:
            typeof record.field === "string" ? record.field : String(record.field),
        };
      }
      field = record.field;
    }
    if (func !== "count" && field === null) {
      return { code: "aggregate_field", index, field: "" };
    }
    const rawAlias = record.alias;
    if (
      rawAlias !== undefined &&
      rawAlias !== null &&
      (typeof rawAlias !== "string" || !FIELD_NAME.test(rawAlias))
    ) {
      return {
        code: "aggregate_alias",
        index,
        alias: typeof rawAlias === "string" ? rawAlias : String(rawAlias),
      };
    }
    const alias =
      typeof rawAlias === "string" ? rawAlias : defaultAggregateAlias(func, field);
    if (aliases.has(alias)) {
      return { code: "aggregate_alias", index, alias };
    }
    aliases.add(alias);
    aggregates.push({ func, field, alias });
  }
  return aggregates;
}

/**
 * Parse and validate the JSON stored in `Report.query`.
 *
 * Unknown keys are ignored (forward compatibility); a wrong version, an empty
 * column list, an invalid operator, a malformed sort or a limit the server
 * would clamp is an error, not a default.
 */
export function parseReportDefinition(text: string): ReportDefinitionResult {  if (text.trim() === "") {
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

  const groupBy = readGroupBy(record.group_by);
  if (!Array.isArray(groupBy)) {
    return { ok: false, error: groupBy };
  }
  const aggregates = readAggregates(record.aggregates);
  if (!Array.isArray(aggregates)) {
    return { ok: false, error: aggregates };
  }

  return {
    ok: true,
    definition: {
      version: REPORT_DEFINITION_VERSION,
      columns,
      filters,
      sort,
      limit,
      groupBy,
      aggregates,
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
    group_by: [...definition.groupBy],
    aggregates: definition.aggregates.map((aggregate) => ({
      func: aggregate.func,
      field: aggregate.field,
      alias: aggregate.alias,
    })),
  });
}

/** Whether the definition's run must go through the grouped endpoint. */
export function isGroupedReport(definition: ReportDefinition): boolean {
  return definition.groupBy.length > 0;
}

/** `order_by` for the list endpoint; the Desk's default is newest first. */
export function reportOrderBy(definition: ReportDefinition): string {
  if (definition.sort === null) {
    return "creation desc";
  }
  return `${definition.sort.field} ${definition.sort.direction}`;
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
