
import { ariaBool } from "@/lib/aria";
/**
 * The report table: a real `<table>` with a caption, column headers and a
 * scroll container.
 *
 * The cells are metadata-driven: `@/lib/report::reportColumns` decides the
 * columns and their labels, and `displayValue` formats each cell. Booleans are
 * translated here because the formatter is pure and has no catalogue.
 *
 * A real table (instead of the list's ARIA `<div>` grid) is deliberate: report
 * rows are static and giving them native header association, `caption` and
 * responsive scrolling costs nothing.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { stampAge } from "@/lib/list-format";
import { displayValue, type ReportColumn } from "@/lib/report";
import type { JsonValue } from "@/types/bridge";

export interface ReportTableProps {
  doctype: string;
  title: string;
  columns: readonly ReportColumn[];
  rows: readonly JsonValue[];
  loading: boolean;
  /** Aggregates over the whole grouped scan; renders a totals footer. */
  totals?: Record<string, JsonValue> | null;
}

function cellValue(row: JsonValue, fieldname: string): JsonValue {
  if (row === null || typeof row !== "object" || Array.isArray(row)) {
    return null;
  }
  return (row as Record<string, JsonValue>)[fieldname] ?? null;
}

function cellText(column: ReportColumn, value: JsonValue): string {
  // `displayValue` is the Desk's single rule for a cell; a boolean is the one
  // case it leaves as data (`true`/`false`) so the catalogue can translate it.
  if (typeof value === "boolean") {
    return value
      ? tOr("components.list.filter.yes", "Yes")
      : tOr("components.list.filter.no", "No");
  }
  if (column.fieldtype === "Datetime") {
    // The list already renders a compact local stamp; the report must not show
    // a raw RFC 3339 value beside it. Keep the exact minute and drop seconds.
    return stampAge(value).exact || displayValue(column.fieldtype, value);
  }
  return displayValue(column.fieldtype, value);
}

export function ReportTable(props: ReportTableProps) {
  return (
    <div
      class="overflow-x-auto rounded-xl border bg-card text-card-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      tabindex={0}
      role="region"
      aria-label={tOr("views.report.table_region", "{doctype}: scrollable table", [
        ["doctype", props.title],
      ])}
    >
      <table class="ferris-table w-full min-w-[560px] border-collapse text-sm">
        <caption class="sr-only">
          {tOr("views.report.table_caption", "{doctype}: filtered documents and their values", [
            ["doctype", props.title],
          ])}
        </caption>
        <thead class="ferris-table__head">
          <tr>
            <For each={props.columns}>
              {(column) => (
                <th
                  scope="col"
                  class="border-b border-border px-3 py-2 text-start text-xs font-semibold"
                >
                  {column.label}
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody aria-busy={ariaBool(props.loading)}>
          <Show
            when={props.rows.length > 0}
            fallback={
              <tr>
                <td
                  colspan={Math.max(1, props.columns.length)}
                  class="px-3 py-8 text-center text-muted-foreground"
                >
                  {props.loading
                    ? tOr("common.loading", "Loading…")
                    : tOr("views.report.empty", "No results")}
                </td>
              </tr>
            }
          >
            <For each={props.rows}>
              {(row) => (
                <tr class="border-b border-border/60 transition-colors last:border-b-0 hover:bg-muted/50">
                  <For each={props.columns}>
                    {(column) => (
                      <td class="max-w-sm truncate px-3 py-2 align-top text-foreground">
                        {cellText(column, cellValue(row, column.fieldname))}
                      </td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </Show>
        </tbody>
        <Show when={props.totals}>
          {(totals) => (
            <tfoot>
              <tr class="border-t border-border bg-muted/40 font-medium">
                <For each={props.columns}>
                  {(column, index) => (
                    <td class="max-w-sm truncate px-3 py-2 align-top text-foreground">
                      {index() === 0 && column.kind === "group"
                        ? tOr("views.report.builder.totals", "Total")
                        : totals()[column.fieldname] === undefined
                          ? ""
                          : cellText(column, totals()[column.fieldname] ?? null)}
                    </td>
                  )}
                </For>
              </tr>
            </tfoot>
          )}
        </Show>
      </table>
    </div>
  );
}
