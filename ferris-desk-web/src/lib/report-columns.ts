/**
 * Saved-report columns and grouping resolved against DocType metadata.
 *
 * A saved definition stores field names; these readers turn them into the
 * table's columns and report a field the DocType no longer declares instead of
 * inventing a type or silently dropping it.
 */

import { filterFields, labelOf, readListMeta, type ListMetaField } from "./list-meta";
import type { ReportColumn } from "./report";
import {
  isGroupedReport,
  type ReportDefinition,
  type ReportDefinitionError,
} from "./report-builder";

export type ReportColumnResult =
  | { ok: true; columns: ReportColumn[] }
  | { ok: false; error: ReportDefinitionError };

export type ReportGroupFieldsResult =
  | { ok: true }
  | { ok: false; error: ReportDefinitionError };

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

/**
 * Check that every grouping key and aggregate field still exists.
 *
 * A grouped report asks the server to group by names the definition stores; a
 * field removed from the DocType is a stale definition, reported before the
 * run instead of as the server's generic 400.
 */
export function reportDefinitionGroupFields(
  meta: unknown,
  definition: ReportDefinition,
): ReportGroupFieldsResult {
  if (!isGroupedReport(definition)) {
    return { ok: true };
  }
  const available = new Set(
    reportDefinitionFields(meta).map((field) => field.fieldname),
  );
  const wanted = [
    ...definition.groupBy,
    ...definition.aggregates.flatMap((aggregate) =>
      aggregate.field === null ? [] : [aggregate.field],
    ),
  ];
  const missing = [...new Set(wanted.filter((field) => !available.has(field)))];
  if (missing.length > 0) {
    return { ok: false, error: { code: "unknown_group_fields", fields: missing } };
  }
  return { ok: true };
}
