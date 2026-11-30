/**
 * Grouped results of a saved List Report.
 *
 * The request mirrors `POST /api/resource/{doctype}/aggregate`; the parser
 * reads its `columns` + `rows` + `totals` answer defensively. Keeping this in
 * its own module lets the definition reader stay about definitions and keeps
 * both halves independently testable.
 */

import type { JsonValue } from "@/types/bridge";

import { filtersJson, type ReportColumn } from "./report";
import type {
  ReportAggregate,
  ReportDefinition,
} from "./report-builder";
import { reportPageLength } from "./report-limits";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * JSON export of a report result: the columns, the rows and (for a grouped
 * answer) the totals. Keeping the same keys the table paints means a grouped
 * export cannot silently drop the grouping or its totals.
 */
export function reportResultJson(
  columns: readonly ReportColumn[],
  rows: readonly Record<string, JsonValue>[],
  totals: Record<string, JsonValue> | null,
): string {
  return JSON.stringify(
    {
      columns: columns.map((column) => ({
        fieldname: column.fieldname,
        label: column.label,
        fieldtype: column.fieldtype,
        kind: column.kind ?? "value",
      })),
      rows,
      totals,
    },
    null,
    2,
  );
}

/** The grouped request the server's `aggregate` route consumes. */
export interface ReportAggregateRequest {
  groupBy: string[];
  aggregates: ReportAggregate[];
  filters: string;
  /** The group cap; the server clamps it like a list page. */
  limit: number;
}

/**
 * Translate a grouped definition into `POST /api/resource/{doctype}/aggregate`.
 *
 * `columns` is not sent: the server derives the result columns from `group_by`
 * and the aggregate aliases, so the Desk cannot disagree with the engine about
 * the shape of a grouped row.
 */
export function reportAggregateRequest(
  definition: ReportDefinition,
): ReportAggregateRequest {
  return {
    groupBy: [...definition.groupBy],
    aggregates: definition.aggregates.map((aggregate) => ({ ...aggregate })),
    filters: filtersJson(definition.filters),
    limit: reportPageLength(definition),
  };
}

/** A grouped result already shaped for `ReportTable`. */
export interface ReportAggregateResult {
  columns: ReportColumn[];
  rows: Record<string, JsonValue>[];
  totals: Record<string, JsonValue> | null;
  groups: number;
  scanned: number;
  total: number;
  truncated: boolean;
}

function readAggregateColumn(value: unknown): ReportColumn | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const fieldname = typeof record.fieldname === "string" ? record.fieldname.trim() : "";
  if (fieldname === "") {
    return null;
  }
  const label = typeof record.label === "string" && record.label.trim() !== ""
    ? record.label
    : fieldname;
  const fieldtype =
    typeof record.fieldtype === "string" && record.fieldtype.trim() !== ""
      ? record.fieldtype
      : "Data";
  const kind =
    record.kind === "group" || record.kind === "aggregate" ? record.kind : undefined;
  return { fieldname, label, fieldtype, kind };
}

function readJsonObject(value: unknown): Record<string, JsonValue> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, JsonValue>;
}

/**
 * Read `POST /api/resource/{doctype}/aggregate` defensively.
 *
 * A grouped answer must carry at least one column and one object per row; a
 * malformed answer is `null` so the view says so instead of painting an empty
 * table as a successful run.
 */
export function parseReportAggregateResult(
  value: unknown,
): ReportAggregateResult | null {
  const record = asRecord(value);
  if (record === null || !Array.isArray(record.columns) || !Array.isArray(record.rows)) {
    return null;
  }
  const columns: ReportColumn[] = [];
  for (const entry of record.columns) {
    const column = readAggregateColumn(entry);
    if (column !== null) {
      columns.push(column);
    }
  }
  if (columns.length === 0) {
    return null;
  }
  const rows: Record<string, JsonValue>[] = [];
  for (const entry of record.rows) {
    const row = readJsonObject(entry);
    if (row === null) {
      return null;
    }
    rows.push(row);
  }
  const totals = record.totals === undefined || record.totals === null
    ? null
    : readJsonObject(record.totals);
  if (record.totals !== undefined && record.totals !== null && totals === null) {
    return null;
  }
  const groups = typeof record.groups === "number" ? record.groups : rows.length;
  const scanned = typeof record.scanned === "number" ? record.scanned : groups;
  const total = typeof record.total === "number" ? record.total : scanned;
  return {
    columns,
    rows,
    totals,
    groups,
    scanned,
    total,
    truncated: record.truncated === true,
  };
}

