/**
 * The selected saved report: blocked state, run state, table and export.
 *
 * `Query Report`, `Script Report` and `Custom Report` are listed by the panel
 * but never executed here — there is no server runner for them in this Desk —
 * so this view says so instead of posting a fake request.
 *
 * A `List Report` renders through the same `ReportTable` and `buildCsv` helper
 * as the DocType report; the only difference is the columns, filters, order
 * and limit, which come from the stored definition.
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ReportTable } from "@/components/collections/report/ReportTable";
import { isListReport, type SavedReport } from "@/lib/report-builder";
import type { ReportColumn } from "@/lib/report";
import type { JsonValue } from "@/types/bridge";

export interface SavedReportResultProps {
  report: SavedReport;
  doctype: string;
  columns: readonly ReportColumn[];
  rows: readonly JsonValue[];
  total: number;
  loading: boolean;
  failure: string | null;
  /** The stored definition could not be read. */
  definitionError: string | null;
  allowExport: boolean;
  onRun: () => void;
  onExport: () => void;
  onBack: () => void;
}

export function SavedReportResult(props: SavedReportResultProps) {
  const executable = () => isListReport(props.report.reportType);
  const retryable = () => props.failure !== null || props.definitionError !== null;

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
            {tOr(
              "views.report.builder.result_description",
              "Saved report over {doctype}, run through the DocType list endpoint.",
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
            <Button
              variant="outline"
              size="sm"
              disabled={props.loading || !props.allowExport}
              title={
                props.allowExport
                  ? undefined
                  : tOr("views.report.export_forbidden", "Exporting is disabled for this DocType.")
              }
              onClick={props.onExport}
            >
              {tOr("views.report.export", "Export")}
            </Button>
          </Show>
        </div>
      </header>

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
              "Only List Reports run here. Query, Script and Custom reports need a server runner, so this Desk will not pretend to execute them.",
            )}
          </p>
        </div>
      </Show>

      <Show when={executable()}>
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

        <Show when={!props.loading && !retryable()}>
          <ReportTable
            doctype={props.doctype}
            title={props.report.reportName}
            columns={props.columns}
            rows={props.rows}
            loading={props.loading}
          />
          <div class="flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              {tOr("views.report.builder.saved_rows", "{count} rows", [
                ["count", String(props.total)],
              ])}
            </Badge>
            <Show when={props.rows.length < props.total}>
              <Badge variant="warning">
                {tOr("views.report.builder.showing_first", "Showing the first {count}", [
                  ["count", String(props.rows.length)],
                ])}
              </Badge>
            </Show>
          </div>
          <p class="text-xs text-muted-foreground">
            {tOr(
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
