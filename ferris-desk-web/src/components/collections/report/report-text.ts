/**
 * Text and shapes the saved-report views share.
 *
 * The definition reader answers **codes** (`ReportDefinitionError`), not prose,
 * because it is pure and has no catalogue. These helpers turn those codes into
 * the sentences the panel shows and keep the CSV/row conversions in one place
 * so the list and query paths cannot drift apart.
 */

import { tOr } from "@/app/text";
import type { JsonValue, ListColumn } from "@/types/bridge";
import type { QueryReportField } from "@/lib/query-report";
import type { ReportDefinitionError } from "@/lib/report-builder";
import type { ReportColumn } from "@/lib/report";

/** The sentence for one stored-definition failure. */
export function definitionErrorText(error: ReportDefinitionError): string {
  switch (error.code) {
    case "empty":
      return tOr(
        "views.report.builder.error_empty",
        "The saved report has no definition.",
      );
    case "invalid_json":
      return tOr(
        "views.report.builder.error_invalid_json",
        "The saved definition is not valid JSON.",
      );
    case "not_object":
      return tOr(
        "views.report.builder.error_not_object",
        "The saved definition must be a JSON object.",
      );
    case "unsupported_version":
      return tOr(
        "views.report.builder.error_version",
        "Unsupported report definition version: {version}.",
        [["version", error.version]],
      );
    case "columns_missing":
      return tOr(
        "views.report.builder.error_columns",
        "The saved report has no valid column list.",
      );
    case "column_invalid":
      return tOr(
        "views.report.builder.error_column",
        "The saved report names an invalid column: {field}.",
        [["field", error.field]],
      );
    case "filters_invalid":
      return tOr(
        "views.report.builder.error_filters",
        "The saved report's filters are not a list.",
      );
    case "filter_invalid":
      return tOr(
        "views.report.builder.error_filter",
        "Filter {index} is incomplete or malformed.",
        [["index", String(error.index + 1)]],
      );
    case "filter_operator":
      return tOr(
        "views.report.builder.error_filter_operator",
        "Filter {index} uses an unknown operator: {op}.",
        [
          ["index", String(error.index + 1)],
          ["op", error.op],
        ],
      );
    case "sort_invalid":
      return tOr(
        "views.report.builder.error_sort",
        "The saved sort is invalid: {field}.",
        [["field", error.field === "" ? "—" : error.field]],
      );
    case "limit_invalid":
      return tOr(
        "views.report.builder.error_limit",
        "The saved page limit is invalid: {value}.",
        [["value", error.value]],
      );
    case "unknown_columns":
      return tOr(
        "views.report.builder.error_unknown_columns",
        "The saved report uses fields this DocType no longer has: {fields}.",
        [["fields", error.fields.join(", ")]],
      );
    case "group_by_invalid":
      return tOr(
        "views.report.builder.error_group_by",
        "The saved grouping is invalid: {field}.",
        [["field", error.field]],
      );
    case "aggregates_invalid":
      return tOr(
        "views.report.builder.error_aggregates",
        "The saved report's aggregates are not a list.",
      );
    case "aggregate_invalid":
      return tOr(
        "views.report.builder.error_aggregate",
        "Aggregate {index} is incomplete or malformed.",
        [["index", String(error.index + 1)]],
      );
    case "aggregate_function":
      return tOr(
        "views.report.builder.error_aggregate_function",
        "Aggregate {index} uses an unknown function: {func}.",
        [
          ["index", String(error.index + 1)],
          ["func", error.func],
        ],
      );
    case "aggregate_field":
      return tOr(
        "views.report.builder.error_aggregate_field",
        "Aggregate {index} needs a valid numeric field: {field}.",
        [
          ["index", String(error.index + 1)],
          ["field", error.field === "" ? "—" : error.field],
        ],
      );
    case "aggregate_alias":
      return tOr(
        "views.report.builder.error_aggregate_alias",
        "Aggregate {index} has an invalid or duplicate alias: {alias}.",
        [
          ["index", String(error.index + 1)],
          ["alias", error.alias],
        ],
      );
    case "unknown_group_fields":
      return tOr(
        "views.report.builder.error_unknown_group_fields",
        "The saved grouping uses fields this DocType no longer has: {fields}.",
        [["fields", error.fields.join(", ")]],
      );
  }
}

/**
 * The sentence that names the query filters still blank.
 *
 * Every `:placeholder` binds a value, so this is the same rule the engine's
 * binder applies — said before the request instead of as a generic 400.
 */
export function requiredFilterText(missing: readonly QueryReportField[]): string {
  return tOr(
    "views.report.builder.query_filter_required",
    "A value is required for: {fields}.",
    [["fields", missing.map((field) => field.label ?? field.fieldname).join(", ")]],
  );
}

/** The table's columns as the CSV writer's columns. */
export function csvColumns(columns: readonly ReportColumn[]): ListColumn[] {
  return columns.map((column) => ({
    ...column,
    width: null,
    sortable: false,
    options: null,
  }));
}

/** Rows that are objects, which are the ones a report table/CSV can read. */
export function recordsOf(rows: readonly JsonValue[]): Record<string, JsonValue>[] {
  return rows.filter(
    (row): row is Record<string, JsonValue> =>
      row !== null && typeof row === "object" && !Array.isArray(row),
  );
}
