/**
 * The selected saved report: filters, run state, table and export.
 *
 * Three report types are executable, each through the route that owns its
 * definition:
 *
 * * `List Report` stores a versioned JSON definition in `Report.query`; this
 *   view renders it through the generic DocType list endpoint.
 * * `Query Report` stores SQL that only the server executes. The definition
 *   route publishes the `:placeholders` that SQL declares, so this view paints
 *   one control per filter and posts the values to `/api/report/{name}/run`.
 *   The SQL never leaves the server and the Desk never sees it.
 * * `Script Report` stores a Rhai script the server runs on the same route.
 *   Its filters are declared in `Report.filters`, so the definition route
 *   publishes them the same way it publishes a Query Report's placeholders:
 *   the Desk paints one control per filter, posts the values and paints the
 *   columns and rows the engine answers; the script stays server-side.
 *
 * `Custom Report` is listed but never executed, so this view says so instead of
 * posting a fake request.
 *
 * All executable types render through the same `ReportTable`; only the source
 * of the columns, filters and rows differs.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { FilterValueInput } from "@/components/list/filter-controls";
import { ReportTable } from "@/components/collections/report/ReportTable";
import {
  isExecutableReport,
  isQueryReport,
  isScriptReport,
  type ReportExportFormat,
  type SavedReport,
} from "@/lib/report-builder";
import {
  preparedExportUrl,
  type PreparedReport,
  type PreparedReportStatus,
} from "@/lib/prepared-report";
import type { QueryReportField } from "@/lib/query-report";
import type { ReportColumn } from "@/lib/report";
import type { JsonValue } from "@/types/bridge";

export interface SavedReportResultProps {
  report: SavedReport;
  doctype: string;
  columns: readonly ReportColumn[];
  rows: readonly JsonValue[];
  /** Groups returned for a grouped report; rows otherwise. */
  total: number;
  /** Aggregates over the whole grouped scan, keyed by alias. */
  totals: Record<string, JsonValue> | null;
  /** The selected List Report ran through the grouped endpoint. */
  grouped: boolean;
  /** Source rows the grouped scan covered. */
  scanned: number;
  /** The grouped answer hit the scan/group bound. */
  truncated: boolean;
  loading: boolean;
  failure: string | null;
  /** The stored definition could not be read. */
  definitionError: string | null;
  allowExport: boolean;
  /** The query's declared filters, resolved against the DocType metadata. */
  queryFields: readonly QueryReportField[];
  /** One control value per declared filter. */
  queryValues: Readonly<Record<string, string>>;
  /** The current filter values have been sent to the runner at least once. */
  queryHasRun: boolean;
  /** The prepared run the view is following, if any. */
  prepared: PreparedReport | null;
  /** A queue request or its status poll is in flight. */
  preparing: boolean;
  preparedPage: number;
  preparedPages: number;
  onQueryFilter: (fieldname: string, value: string) => void;
  onQueryClear: () => void;
  onRun: () => void;
  onPrepare: () => void;
  onCancelPrepared: () => void;
  onPreparedPage: (page: number) => void;
  onExport: (format: ReportExportFormat) => void;
  onBack: () => void;
}

function filterLabel(field: QueryReportField): string {
  return field.label ?? field.fieldname;
}

function preparedStatusText(status: PreparedReportStatus): string {
  switch (status) {
    case "queued":
      return tOr("views.report.builder.prepare_queued", "Queued");
    case "running":
      return tOr("views.report.builder.prepare_running", "Preparing…");
    case "completed":
      return tOr("views.report.builder.prepare_completed", "Prepared");
    case "failed":
      return tOr("views.report.builder.prepare_failed_status", "Preparation failed");
  }
}

function preparedBadgeVariant(
  status: PreparedReportStatus,
): "secondary" | "success" | "destructive" | "outline" {
  switch (status) {
    case "completed":
      return "success";
    case "failed":
      return "destructive";
    case "running":
      return "secondary";
    case "queued":
      return "outline";
  }
}

export function SavedReportResult(props: SavedReportResultProps) {
  const executable = () => isExecutableReport(props.report.reportType);
  const query = () => isQueryReport(props.report.reportType);
  const script = () => isScriptReport(props.report.reportType);
  const retryable = () => props.failure !== null || props.definitionError !== null;
  const clearable = () =>
    props.queryFields.some((field) => (props.queryValues[field.fieldname] ?? "") !== "");
  /** The selected report declares filters the Desk paints before running it. */
  const filtered = () => props.queryFields.length > 0;
  const showTable = () => props.queryFields.length > 0 || props.columns.length > 0;
  /** List Reports have no server-side async runner; only SQL/Rhai reports do. */
  const canPrepare = () => query() || script();

  return (
    <section class="flex flex-col gap-4" aria-labelledby="saved-report-title">
      <header class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div class="flex min-w-0 flex-col gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <h2
              id="saved-report-title"
              class="break-words text-xl font-semibold tracking-tight text-foreground"
            >
              {props.report.reportName}
            </h2>
            <Badge variant={executable() ? "secondary" : "warning"}>
              {props.report.reportType === ""
                ? tOr("views.report.builder.unknown_type", "Unknown type")
                : props.report.reportType}
            </Badge>
          </div>
          <p class="max-w-2xl break-words text-sm text-muted-foreground">
            {query()
              ? tOr(
                  "views.report.builder.query_result_description",
                  "Saved query report over {doctype}; the server validates and runs its SQL.",
                  [["doctype", props.doctype]],
                )
              : script()
                ? tOr(
                    "views.report.builder.result_description",
                    "Saved Rhai report over {doctype}; the server runs its script.",
                    [["doctype", props.doctype]],
                  )
                : tOr(
                    "views.report.builder.result_description",
                    "Saved report over {doctype}.",
                    [["doctype", props.doctype]],
                  )}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2" data-print-hide>
          <Button variant="outline" size="sm" onClick={props.onBack}>
            {tOr("views.report.builder.back", "Back to the DocType report")}
          </Button>
          <Show when={executable()}>
            <Button size="sm" disabled={props.loading} onClick={props.onRun}>
              {props.loading
                ? tOr("views.report.builder.running", "Running…")
                : tOr("views.report.builder.run", "Run report")}
            </Button>
            <Show when={canPrepare()}>
              <Button
                variant="secondary"
                size="sm"
                disabled={props.loading || props.preparing}
                title={tOr(
                  "views.report.builder.prepare_help",
                  "Queue the report in the background and page its stored result.",
                )}
                onClick={props.onPrepare}
              >
                {props.preparing
                  ? tOr("views.report.builder.preparing", "Preparing…")
                  : tOr("views.report.builder.prepare", "Prepare")}
              </Button>
            </Show>
            <Button
              variant="outline"
              size="sm"
              disabled={props.loading || !props.allowExport}
              title={
                props.allowExport
                  ? undefined
                  : tOr("views.report.export_forbidden", "Exporting is disabled for this DocType.")
              }
              onClick={() => props.onExport("csv")}
            >
              {tOr("views.report.builder.export_csv", "Export CSV")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={props.loading || !props.allowExport}
              title={
                props.allowExport
                  ? undefined
                  : tOr("views.report.export_forbidden", "Exporting is disabled for this DocType.")
              }
              onClick={() => props.onExport("json")}
            >
              {tOr("views.report.builder.export_json", "Export JSON")}
            </Button>
          </Show>
        </div>
      </header>

      <Show when={props.prepared}>
        {(run) => (
          <div
            class="flex flex-col gap-2 rounded-xl border bg-card p-4 text-card-foreground"
            role="status"
            aria-live="polite"
            data-print-hide
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <Badge variant={preparedBadgeVariant(run().status)}>
                  {preparedStatusText(run().status)}
                </Badge>
                <Show when={run().status === "completed"}>
                  <span class="text-sm text-muted-foreground">
                    {tOr("views.report.builder.prepare_rows", "{count} rows stored.", [
                      ["count", String(run().rowCount)],
                    ])}
                  </span>
                </Show>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <Show when={run().status === "queued" || run().status === "running"}>
                  <Button variant="outline" size="sm" onClick={props.onCancelPrepared}>
                    {tOr("views.report.builder.prepare_cancel", "Cancel")}
                  </Button>
                </Show>
                <Show when={run().status === "completed"}>
                  <a
                    class="inline-flex h-8 items-center rounded-md border border-border px-3 text-sm font-medium hover:bg-muted"
                    href={preparedExportUrl(run().id, "csv")}
                  >
                    {tOr("views.report.builder.prepare_download", "Download CSV")}
                  </a>
                </Show>
              </div>
            </div>
            <Progress
              value={run().progress}
              aria-label={tOr(
                "views.report.builder.prepare_progress",
                "Preparing the report: {percent}%",
                [["percent", String(run().progress)]],
              )}
            />
            <Show when={run().status === "failed" && run().error}>
              {(message) => (
                <p class="break-words text-sm text-destructive">{message()}</p>
              )}
            </Show>
          </div>
        )}
      </Show>

      <Show when={!executable()}>
        <div
          class="flex flex-col gap-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-3 text-sm text-warning-foreground"
          role="status"
        >
          <p class="font-medium">
            {tOr(
              "views.report.builder.not_executable",
              "This report type is not executable in this Desk.",
            )}
          </p>
          <p class="text-muted-foreground">
            {tOr(
              "views.report.builder.not_executable_body",
              "Only List, Query and Script reports run here. Custom reports are declared, not executed.",
            )}
          </p>
        </div>
      </Show>

      <Show when={executable()}>
        <Show when={filtered()}>
          <div
            class="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground"
            data-print-hide
          >
            <div class="flex flex-wrap items-start justify-between gap-2">
              <div class="min-w-0">
                <h3 class="text-sm font-semibold text-foreground">
                  {tOr("views.report.builder.query_filters", "Report filters")}
                </h3>
                <p class="text-xs text-muted-foreground">
                  {query()
                    ? tOr(
                        "views.report.builder.query_filters_help",
                        "Values for the filters the report's SQL declares, then run the report.",
                      )
                    : tOr(
                        "views.report.builder.script_filters_help",
                        "Values for the filters the script declares, then run the report.",
                      )}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={props.loading || !clearable()}
                onClick={props.onQueryClear}
              >
                {tOr("views.report.builder.query_clear", "Clear filters")}
              </Button>
            </div>
            <div class="flex flex-wrap items-start gap-2">
              <For each={props.queryFields}>
                {(field) => (
                  <div class="flex w-full min-w-0 flex-col gap-1 sm:w-auto sm:min-w-40">
                    <label
                      for={`query_filter_${field.fieldname}`}
                      class="text-xs font-medium text-muted-foreground"
                    >
                      {filterLabel(field)}
                      <Show when={field.required}>
                        <span aria-hidden="true"> *</span>
                      </Show>
                    </label>
                    <FilterValueInput
                      id={`query_filter_${field.fieldname}`}
                      field={field}
                      value={props.queryValues[field.fieldname] ?? ""}
                      label={filterLabel(field)}
                      class="h-8 max-md:h-10"
                      onInput={(value) => props.onQueryFilter(field.fieldname, value)}
                    />
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>

        <Show when={props.definitionError}>
          {(message) => (
            <div
              class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              <div class="min-w-0">
                <p class="font-medium">
                  {tOr(
                    "views.report.builder.definition_error",
                    "The saved definition cannot be used.",
                  )}
                </p>
                <p class="break-words">{message()}</p>
              </div>
              <Button variant="outline" size="sm" onClick={props.onRun}>
                {tOr("views.common.retry", "Retry")}
              </Button>
            </div>
          )}
        </Show>

        <Show when={props.failure}>
          {(message) => (
            <div
              class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              <div class="min-w-0">
                <p class="font-medium">{tOr("common.error", "Something went wrong")}</p>
                <p class="break-words">{message()}</p>
              </div>
              <Button variant="outline" size="sm" onClick={props.onRun}>
                {tOr("views.common.retry", "Retry")}
              </Button>
            </div>
          )}
        </Show>

        <Show when={props.loading}>
          <div
            class="flex flex-col gap-2 rounded-xl border border-border p-4"
            role="status"
            aria-live="polite"
          >
            <span class="text-sm text-muted-foreground">
              {tOr("common.loading", "Loading…")}
            </span>
            <Skeleton class="h-6 w-full" />
            <Skeleton class="h-6 w-11/12" />
            <Skeleton class="h-6 w-10/12" />
          </div>
        </Show>

        <Show
          when={
            !props.loading &&
            !retryable() &&
            (query() || filtered()) &&
            !props.queryHasRun
          }
        >
          <p class="rounded-lg border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">
            {tOr(
              "views.report.builder.query_run_hint",
              "Set the report filters and run it to see rows.",
            )}
          </p>
        </Show>

        <Show
          when={
            !props.loading &&
            !retryable() &&
            ((!query() && !filtered()) || props.queryHasRun)
          }
        >
          <Show when={showTable()}>
            <ReportTable
              doctype={props.doctype}
              title={props.report.reportName}
              columns={props.columns}
              rows={props.rows}
              loading={props.loading}
              totals={props.totals}
            />
          </Show>
          <div class="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              {props.grouped
                ? tOr("views.report.builder.saved_groups", "{count} groups", [
                    ["count", String(props.total)],
                  ])
                : tOr("views.report.builder.saved_rows", "{count} rows", [
                    ["count", String(props.total)],
                  ])}
            </Badge>
            <Show when={props.grouped}>
              <Badge variant="outline">
                {tOr("views.report.builder.grouped", "Grouped")}
              </Badge>
            </Show>
            <Show when={props.truncated}>
              <Badge variant="warning">
                {tOr("views.report.builder.truncated", "Truncated")}
              </Badge>
            </Show>
            <Show when={props.rows.length < props.total}>
              <Badge variant="warning">
                {tOr("views.report.builder.showing_first", "Showing the first {count}", [
                  ["count", String(props.rows.length)],
                ])}
              </Badge>
            </Show>
          </div>
          <Show when={props.prepared?.status === "completed" && props.preparedPages > 1}>
            <div class="flex flex-wrap items-center gap-2" data-print-hide>
              <Button
                variant="outline"
                size="sm"
                disabled={props.preparedPage <= 1}
                onClick={() => props.onPreparedPage(props.preparedPage - 1)}
              >
                {tOr("views.report.builder.prepare_previous", "Previous page")}
              </Button>
              <span class="text-sm text-muted-foreground" aria-live="polite">
                {tOr("views.report.builder.prepare_page", "Page {page} of {pages}", [
                  ["page", String(props.preparedPage)],
                  ["pages", String(props.preparedPages)],
                ])}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={props.preparedPage >= props.preparedPages}
                onClick={() => props.onPreparedPage(props.preparedPage + 1)}
              >
                {tOr("views.report.builder.prepare_next", "Next page")}
              </Button>
            </div>
          </Show>
          <p class="text-xs text-muted-foreground">
            {props.grouped
              ? tOr(
                  "views.report.builder.grouped_note",
                  "{groups} groups shown; totals cover {scanned} scanned rows.",
                  [
                    ["groups", String(props.rows.length)],
                    ["scanned", String(props.scanned)],
                  ],
                )
              : tOr(
                  "views.report.loaded_note",
                  "{loaded} of {total} rows on this page; totals come from the server.",
                  [
                    ["loaded", String(props.rows.length)],
                    ["total", String(props.total)],
                  ],
                )}
          </p>
        </Show>
      </Show>
    </section>
  );
}
