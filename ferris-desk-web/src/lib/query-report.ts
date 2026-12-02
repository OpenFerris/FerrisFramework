/**
 * **Query Report**: the server's own report runner, read from the Desk.
 *
 * `ferris-report` exposes three routes the Desk needs (and nothing else):
 *
 *   GET  /api/report/{name}        the definition, with its filter declaration
 *   POST /api/report/{name}/run    `{ filters }` → `{ columns, rows }`
 *   GET  /api/report/{name}/export `?format=csv&filters=<json>` → a CSV file
 *
 * The `Report` row keeps the SQL on the server: the read route publishes only
 * the report's name, source DocType, type and the `:placeholders` its SQL
 * declares. The Desk never sees, builds or interpolates SQL — it paints one
 * control per declared filter and posts the values.
 *
 * The server remains the only authority: it checks `Report`/read permissions,
 * proves the stored SQL is read-only, binds the filters and enforces the row
 * cap and deadline. This module only transports and coerces.
 *
 * Every request goes through `lib/effects.ts`; this module never calls `fetch`.
 */

import type { JsonValue } from "@bindings/serde_json/JsonValue";

import { tOr } from "@/app/text";
import {
  apiGet,
  apiRequest,
  errorText,
  rawRequest,
  type FetchOutcome,
  type FetchSuccess,
} from "@/lib/effects";
import { prettify } from "./collection-meta";
import { canonicalDecimal } from "./decimal";
import type { ListMetaField } from "./list-meta";
import type { ReportColumn } from "./report";
import type { ReportLoad } from "./report-builder-data";

/* -------------------------------------------------------------------------- */
/* Filter declaration                                                         */
/* -------------------------------------------------------------------------- */

/** One `:placeholder` the stored SQL declares, as the server publishes it. */
export interface QueryReportFilter {
  fieldname: string;
  label: string;
  /** `Data` for every declared placeholder; the DocType may refine it. */
  fieldtype: string;
  /** Raw newline-separated `Select` choices, when the server carries them. */
  options: string | null;
  /** The server refuses a run without a value (the SQL must bind one). */
  required: boolean;
  /** The filter's declared default, if any. */
  defaultValue: JsonValue;
}

/** A report definition without its SQL. */
export interface QueryReportDefinition {
  /** The document name, used by the run/export routes. */
  name: string;
  reportName: string;
  refDoctype: string;
  reportType: string;
  filters: QueryReportFilter[];
}

/** A filter ready to paint: the DocType's own type/options win. */
export interface QueryReportField extends ListMetaField {
  required: boolean;
  defaultValue: JsonValue;
}

/** A run result, already shaped for `ReportTable`. */
export interface QueryReportResult {
  columns: ReportColumn[];
  rows: Record<string, JsonValue>[];
}

/* -------------------------------------------------------------------------- */
/* Parsers                                                                    */
/* -------------------------------------------------------------------------- */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readFilter(value: unknown): QueryReportFilter | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const fieldname = asText(record.fieldname);
  if (fieldname === "") {
    return null;
  }
  const label = asText(record.label);
  const options = typeof record.options === "string" ? record.options : null;
  return {
    fieldname,
    label: label === "" ? fieldname : label,
    fieldtype: asText(record.fieldtype) || "Data",
    options,
    required: record.reqd === true || record.required === true,
    defaultValue: (record.default ?? null) as JsonValue,
  };
}

/**
 * Read `GET /api/report/{name}` defensively.
 *
 * A report whose name or definition is missing is `null`, never a guessed
 * report: the panel must say the definition could not be read instead of
 * running something else.
 */
export function parseQueryReportDefinition(value: unknown): QueryReportDefinition | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const name = asText(record.name);
  if (name === "") {
    return null;
  }
  const reportName = asText(record.report_name);
  const filters: QueryReportFilter[] = [];
  if (Array.isArray(record.filters)) {
    for (const entry of record.filters) {
      const filter = readFilter(entry);
      if (filter !== null) {
        filters.push(filter);
      }
    }
  }
  return {
    name,
    reportName: reportName === "" ? name : reportName,
    refDoctype: asText(record.ref_doctype),
    reportType: asText(record.report_type),
    filters,
  };
}

export function readColumn(value: unknown): ReportColumn | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const fieldname = asText(record.fieldname);
  if (fieldname === "") {
    return null;
  }
  const label = asText(record.label);
  return {
    fieldname,
    label: label === "" ? fieldname : label,
    fieldtype: asText(record.fieldtype) || "Data",
  };
}

/**
 * Read `POST /api/report/{name}/run`.
 *
 * The server answers columns plus positional row arrays; the table wants one
 * object per row, so the arrays are zipped with the columns. A short row reads
 * as `null` for the missing cells instead of shifting every later value.
 */
export function parseQueryReportResult(value: unknown): QueryReportResult | null {
  const record = asRecord(value);
  if (record === null || !Array.isArray(record.columns) || !Array.isArray(record.rows)) {
    return null;
  }
  const columns: ReportColumn[] = [];
  for (const entry of record.columns) {
    const column = readColumn(entry);
    if (column !== null) {
      columns.push(column);
    }
  }
  if (columns.length === 0) {
    return null;
  }
  const rows: Record<string, JsonValue>[] = [];
  for (const entry of record.rows) {
    if (!Array.isArray(entry)) {
      return null;
    }
    const row: Record<string, JsonValue> = {};
    columns.forEach((column, index) => {
      row[column.fieldname] = (entry[index] ?? null) as JsonValue;
    });
    rows.push(row);
  }
  return { columns, rows };
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Resolve the declared filters into the controls the Desk paints.
 *
 * A Query Report only names SQL placeholders, so the server's type is always
 * `Data`; when the source DocType declares a field with that name, its type and
 * `Select` options are the honest control (a status placeholder becomes a
 * select). A placeholder naming a joined/child column keeps the text input.
 *
 * A Script Report declares its own type and options, and the server validates
 * the run request against that declaration — not against the DocType. The
 * declaration therefore wins there (including its label), so the control can
 * never send a value the server would reject.
 */
export function queryReportFields(
  definition: QueryReportDefinition,
  metaFields: readonly ListMetaField[],
): QueryReportField[] {
  const declaredWins = definition.reportType.trim().toLowerCase() === "script report";
  const byName = new Map(metaFields.map((field) => [field.fieldname, field]));
  return definition.filters.map((filter) => {
    const known = declaredWins ? undefined : byName.get(filter.fieldname);
    const label =
      known?.label ??
      (filter.label !== filter.fieldname ? filter.label : prettify(filter.fieldname));
    return {
      fieldname: filter.fieldname,
      label,
      fieldtype: known?.fieldtype ?? filter.fieldtype,
      options: known?.options ?? filter.options,
      inListView: known?.inListView ?? false,
      inStandardFilter: known?.inStandardFilter ?? false,
      required: filter.required,
      defaultValue: filter.defaultValue,
    };
  });
}

/** The text a control shows for a declared default. */
export function defaultValueText(value: JsonValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  return JSON.stringify(value);
}

/** Initial control values: declared defaults, blank elsewhere. */
export function queryReportDefaults(
  fields: readonly QueryReportField[],
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.fieldname] = defaultValueText(field.defaultValue);
  }
  return values;
}

const NUMERIC_TYPES = new Set(["Int", "Float", "Currency", "Percent"]);

function coerce(fieldtype: string, raw: string): JsonValue {
  if (fieldtype === "Check") {
    return raw === "true";
  }
  // A currency/percent filter stays an exact decimal string; `Int`/`Float`
  // keep the JSON numbers the report runner has always bound.
  if (fieldtype === "Currency" || fieldtype === "Percent") {
    return canonicalDecimal(raw) ?? raw;
  }
  if (NUMERIC_TYPES.has(fieldtype)) {
    const numeric = Number(raw);
    return Number.isFinite(numeric) ? numeric : raw;
  }
  return raw;
}

/**
 * The `{ filters }` object the runner receives.
 *
 * A blank control is omitted, never sent as `""`: the server treats a missing
 * key as "not supplied" and `merge_filters`/`build_sql` decide whether that is
 * an error or the default. `Check` becomes a boolean and a numeric field a
 * number, so a `status`/`amount` placeholder binds in its own type.
 */
export function queryReportPayload(
  fields: readonly QueryReportField[],
  values: Readonly<Record<string, string>>,
): Record<string, JsonValue> {
  const payload: Record<string, JsonValue> = {};
  for (const field of fields) {
    const raw = (values[field.fieldname] ?? "").trim();
    if (raw === "") {
      continue;
    }
    payload[field.fieldname] = coerce(field.fieldtype, raw);
  }
  return payload;
}

/**
 * The filters still blank.
 *
 * Every declared placeholder must bind a value — the engine's binder has no
 * "optional" placeholder — so this is the list the Desk names before posting,
 * instead of turning a missing value into the server's generic 400.
 */
export function missingQueryFilters(
  fields: readonly QueryReportField[],
  values: Readonly<Record<string, string>>,
): QueryReportField[] {
  return fields.filter((field) => (values[field.fieldname] ?? "").trim() === "");
}

/**
 * The filters the runner will refuse: every Query Report placeholder (the SQL
 * binder has no optional placeholder), but only the `reqd` controls of a
 * Script Report, whose declaration is the contract.
 */
export function missingDeclaredFilters(
  reportType: string,
  fields: readonly QueryReportField[],
  values: Readonly<Record<string, string>>,
): QueryReportField[] {
  if (reportType.trim().toLowerCase() === "script report") {
    return fields.filter(
      (field) => field.required && (values[field.fieldname] ?? "").trim() === "",
    );
  }
  return missingQueryFilters(fields, values);
}

/* -------------------------------------------------------------------------- */
/* I/O                                                                        */
/* -------------------------------------------------------------------------- */

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function failure(outcome: FetchOutcome, fallback: string): ReportLoad<never> {
  return { ok: false, message: errorText(outcome, fallback) };
}

function invalidOutcome(status: number, body: string): FetchOutcome {
  let parsed: unknown = body;
  try {
    parsed = JSON.parse(body) as unknown;
  } catch {
    // A non-JSON error body is still the server's answer; `errorText` falls
    // back to the status when it carries no `message`.
  }
  return { ok: true, status, body: parsed };
}

/** One report definition (`GET /api/report/{name}`). */
export async function fetchQueryReport(
  name: string,
): Promise<ReportLoad<QueryReportDefinition>> {
  const outcome = await apiGet(`/api/report/${encodeURIComponent(name)}`);
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.query_load_failed", "Could not load the report definition."),
    );
  }
  const definition = parseQueryReportDefinition(outcome.body);
  if (definition === null) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.query_invalid",
        "The server returned an unexpected report definition.",
      ),
    };
  }
  return { ok: true, value: definition };
}

/** Run the saved query with its filter values. */
export async function runQueryReport(
  name: string,
  filters: Record<string, JsonValue>,
): Promise<ReportLoad<QueryReportResult>> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/report/${encodeURIComponent(name)}/run`,
    body: { filters } as unknown as JsonValue,
  });
  if (!succeeded(outcome)) {
    return failure(
      outcome,
      tOr("views.report.builder.query_run_failed", "Could not run the query report."),
    );
  }
  const result = parseQueryReportResult(outcome.body);
  if (result === null) {
    return {
      ok: false,
      message: tOr(
        "views.report.builder.query_result_invalid",
        "The server returned an unexpected query result.",
      ),
    };
  }
  return { ok: true, value: result };
}

/**
 * Download the report as CSV/JSON from the server's export route.
 *
 * The export re-runs the report through the same engine (read-only check, row
 * cap and deadline), so a large CSV cannot take a path the table does not.
 */
export async function exportQueryReport(
  name: string,
  filters: Record<string, JsonValue>,
  format: "csv" | "json" = "csv",
): Promise<ReportLoad<string>> {
  const query = new URLSearchParams({
    format,
    filters: JSON.stringify(filters),
  });
  try {
    const response = await rawRequest(
      `/api/report/${encodeURIComponent(name)}/export?${query.toString()}`,
      { accept: format === "json" ? "application/json" : "text/csv" },
    );
    const body = await response.text();
    if (response.status < 200 || response.status >= 300) {
      return {
        ok: false,
        message: errorText(
          invalidOutcome(response.status, body),
          tOr("views.report.builder.query_export_failed", "Could not export the query report."),
        ),
      };
    }
    return { ok: true, value: body };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}
