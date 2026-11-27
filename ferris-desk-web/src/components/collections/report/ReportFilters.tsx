
/**
 * The report's filter card: period, status, name and the three actions.
 *
 * The labels are real `<label for>` associations and the whole card is a
 * `<form>`: Enter runs the report, which is what a keyboard user expects from
 * a filter bar. The controls are never the source of truth for the table — the
 * page copies them into filters when "Run" is pressed.
 *
 * "Run" applies every filter; the status split below the table ignores only the
 * status one (see `@/lib/report`). The note says so, so the numbers are not
 * mistaken for a contradiction.
 */

import { Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { tOr } from "@/app/text";

export interface ReportFiltersProps {
  period: string;
  status: string;
  keyword: string;
  busy: boolean;
  submittable: boolean;
  onPeriod: (value: string) => void;
  onStatus: (value: string) => void;
  onKeyword: (value: string) => void;
  onRun: () => void;
  onExport: () => void;
  onPrint: () => void;
}

export function ReportFilters(props: ReportFiltersProps) {
  const splitNote = () =>
    tOr(
      "views.report.split_note",
      "The status split counts the filtered set without applying the table's status filter.",
    );

  return (
    <form
      class="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground"
      onSubmit={(event) => {
        event.preventDefault();
        props.onRun();
      }}
      aria-labelledby="report-filters-title"
    >
      <div>
        <h2 id="report-filters-title" class="text-sm font-semibold text-foreground">
          {tOr("views.report.filters_title", "Range and status")}
        </h2>
        <p class="text-xs text-muted-foreground">
          {tOr("views.report.filters_description", "Common filters applied together with the form's.")}
        </p>
      </div>

      <div class="flex flex-wrap items-start gap-2">
        <div class="flex w-full min-w-0 flex-col gap-1 sm:w-auto">
          <label for="report_period" class="text-xs font-medium text-muted-foreground">
            {tOr("views.report.period", "Period")}
          </label>
          <Select
            id="report_period"
            class="h-8 sm:w-40"
            value={props.period}
            onChange={(event) => props.onPeriod(event.currentTarget.value)}
          >
            <option value="">{tOr("views.report.period_all", "All")}</option>
            <option value="today">{tOr("views.report.period_today", "Today")}</option>
            <option value="7d">{tOr("views.report.period_7d", "Last 7 days")}</option>
            <option value="30d">{tOr("views.report.period_30d", "Last 30 days")}</option>
            <option value="90d">{tOr("views.report.period_90d", "Last 90 days")}</option>
          </Select>
        </div>

        <div class="flex w-full min-w-0 flex-col gap-1 sm:w-auto">
          <label for="report_status" class="text-xs font-medium text-muted-foreground">
            {tOr("views.report.status", "Status")}
          </label>
          <Select
            id="report_status"
            class="h-8 sm:w-40"
            value={props.status}
            disabled={!props.submittable}
            aria-describedby={props.submittable ? undefined : "report-status-hint"}
            onChange={(event) => props.onStatus(event.currentTarget.value)}
          >
            <option value="">{tOr("views.report.any", "Any")}</option>
            <option value="draft">{tOr("views.report.draft", "Draft")}</option>
            <option value="submitted">{tOr("views.report.submitted_one", "Submitted")}</option>
            <option value="cancelled">{tOr("views.report.cancelled_one", "Cancelled")}</option>
          </Select>
          <Show when={!props.submittable}>
            <span id="report-status-hint" class="text-[11px] text-muted-foreground">
              {tOr(
                "views.report.no_status_flow",
                "This DocType has no submit/cancel flow; the status filter does not apply.",
              )}
            </span>
          </Show>
        </div>

        <div class="flex w-full min-w-0 flex-col gap-1 sm:w-auto sm:min-w-40">
          <label for="report_search" class="text-xs font-medium text-muted-foreground">
            {tOr("views.report.name", "Name")}
          </label>
          <Input
            id="report_search"
            type="search"
            class="h-8"
            value={props.keyword}
            placeholder={tOr("views.report.name_placeholder", "Document name…")}
            onInput={(event) => props.onKeyword(event.currentTarget.value)}
          />
        </div>

        <Button type="submit" size="sm" class="sm:mt-5" disabled={props.busy}>
          {props.busy ? tOr("views.common.loading", "Loading…") : tOr("views.report.run", "Run")}
        </Button>
        <Button type="button" size="sm" variant="outline" class="sm:mt-5" onClick={() => props.onExport()}>
          {tOr("views.report.export", "Export")}
        </Button>
        <Button type="button" size="sm" variant="outline" class="sm:mt-5" onClick={() => props.onPrint()}>
          {tOr("views.report.print", "Print")}
        </Button>
      </div>

      <p class="text-xs text-muted-foreground">{splitNote()}</p>
    </form>
  );
}
