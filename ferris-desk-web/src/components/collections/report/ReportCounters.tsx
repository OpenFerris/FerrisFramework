
import { ariaBool } from "@/lib/aria";
/**
 * The report's counters, drawn from the server's own `total`s.
 *
 * The three status numbers come from three `list` calls with
 * `limit_page_length=1` (see `@/lib/report`), not from the rows on screen: with
 * more documents than one page, counting the loaded rows described the first
 * page and not the report. A doctype with no submit/cancel flow gets no split
 * at all — three zeroes would invent a workflow.
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import type { StatusCounts } from "@/lib/report";

export interface ReportCountersProps {
  total: number;
  counts: StatusCounts | null;
  submittable: boolean;
  loading: boolean;
}

function Stat(props: { label: string; value: string; busy: boolean }) {
  return (
    <div class="flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4 text-card-foreground">
      <dt class="text-xs font-medium text-muted-foreground">{props.label}</dt>
      <dd
        class="text-2xl font-semibold tabular-nums text-foreground"
        aria-busy={ariaBool(props.busy)}
      >
        {props.busy ? "…" : props.value}
      </dd>
    </div>
  );
}

export function ReportCounters(props: ReportCountersProps) {
  const counts = () => props.counts ?? [0, 0, 0];
  return (
    <dl class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-live="polite">
      <Stat label={tOr("views.report.total", "Total")} value={String(props.total)} busy={props.loading} />
      <Show when={props.submittable}>
        <Stat
          label={tOr("views.report.drafts", "Drafts")}
          value={String(counts()[0])}
          busy={props.loading || props.counts === null}
        />
        <Stat
          label={tOr("views.report.submitted", "Submitted")}
          value={String(counts()[1])}
          busy={props.loading || props.counts === null}
        />
        <Stat
          label={tOr("views.report.cancelled", "Cancelled")}
          value={String(counts()[2])}
          busy={props.loading || props.counts === null}
        />
      </Show>
    </dl>
  );
}
