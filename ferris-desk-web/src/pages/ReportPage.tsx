/**
 * `/report/:name` (and the DocRoute's `report` segment): a doctype rendered as
 * a table with filters, totals, the server's status split, CSV export and print.
 *
 * Ported from `ferris-web/src/views/report_view.rs`. The contract that matters:
 *
 *   * The three status counters are **three list calls** with
 *     `limit_page_length=1`, read from the response's `total` — never a count of
 *     the rows on screen.
 *   * The split describes the filtered set *without* the operator's status
 *     filter; the table honours every filter.
 *   * `docstatus` filters use the document's word (`draft`/`submitted`/
 *     `cancelled`), not the table's smallint.
 *   * Export builds the filtered page as CSV in the browser with the shared
 *     quoting/formula guard, exactly like the reference; it does not re-query
 *     the server. Both actions are gated by `DynMeta.allow_export` /
 *     `allow_print`: a disabled action says why.
 *   * Print is the browser dialog over a scoped stylesheet that removes the
 *     rail, the top bar and the filter card, so the sheet is the report.
 *
 * The report name *is* the doctype on the legacy route; the page reads
 * `params.doctype` first so the canonical `/desk/:module/:doctype/report` URL
 * works when it is mounted there.
 *
 * Above the generic body this route hosts the Reports panel
 * (`SavedReportsSection`): saved `Report` documents for the same DocType. Only
 * `List Report` definitions run, through this page's list endpoint and
 * `ReportTable`; Query/Script/Custom reports are listed with an explicit
 * "not executable" state. When no saved report is selected, the generic report
 * below is exactly the one this page always rendered.
 */

import { on } from "@/lib/solid-compat";

import { useParams } from "@solidjs/router";
import { createTrackedEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";

import { ReportCounters } from "@/components/collections/report/ReportCounters";
import { ReportFilters } from "@/components/collections/report/ReportFilters";
import { ReportTable } from "@/components/collections/report/ReportTable";
import { SavedReportsSection } from "@/components/collections/report/SavedReportsSection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { t, tOr } from "@/app/text";
import { useCollectionActions } from "@/lib/collection-actions";
import { apiGet, apiRequest, errorText, pushToast } from "@/lib/effects";
import { buildCsv, csvFilename } from "@/lib/list-export";
import { readListMeta } from "@/lib/list-meta";
import {
  STATUS_RANKS,
  filtersJson,
  isSubmittable,
  mergeStatusCounts,
  reportColumns,
  reportFilters,
  reportTitle,
  withStatus,
  type ReportColumn,
  type StatusCounts,
} from "@/lib/report";
import type { JsonValue } from "@/types/bridge";

/** Rows read for the table. The counters come from the server, so this is
 * only the visible page. */
const PAGE = 500;

/**
 * Print rules scoped to the report route.
 *
 * The browser's print dialog still prints the document, but the Desk chrome
 * (rail, top bar, mobile bar) and this page's filter card are removed, so the
 * sheet is the report itself rather than a screenshot of the app. The style
 * element exists only while this route is mounted. `Canvas`/`CanvasText` keep
 * the sheet legible in a dark theme without inventing literal colours.
 */
const PRINT_STYLES = `
@media print {
  [data-slot="sidebar"],
  [data-slot="sidebar-gap"],
  [data-slot="sidebar-rail"],
  #desk-main > header,
  nav.fixed.inset-x-0.bottom-0,
  [data-print-hide] {
    display: none !important;
  }
  /* The shell sizes itself to the viewport; print needs the document's height
     so the table is not clipped to the first screen. */
  [data-slot="sidebar-wrapper"],
  [data-slot="sidebar-wrapper"] > div,
  #desk-main {
    height: auto !important;
    min-height: 0 !important;
    overflow: visible !important;
  }
  #desk-main {
    padding: 0 !important;
  }
  #desk-main > div {
    overflow: visible !important;
  }
  .ferris-route-page {
    height: auto !important;
    min-height: 0 !important;
  }
  .report-print-root {
    height: auto !important;
    overflow: visible !important;
    background: Canvas !important;
    color: CanvasText !important;
  }
  .report-print-root * {
    box-shadow: none !important;
  }
  @page {
    margin: 12mm;
  }
}
`;

interface ListBody {
  data: JsonValue[];
  total: number;
}

function isListBody(body: unknown): body is ListBody {
  if (body === null || typeof body !== "object") {
    return false;
  }
  const candidate = body as { data?: unknown; total?: unknown };
  return Array.isArray(candidate.data) && typeof candidate.total === "number";
}

async function fetchMeta(doctype: string): Promise<unknown> {
  const outcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(doctype)}`);
  if (!outcome.ok) {
    throw new Error(outcome.message);
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    throw new Error(errorText(outcome, t("views.common.metadata_failed", [["doctype", doctype]])));
  }
  return outcome.body;
}

async function fetchList(
  doctype: string,
  filters: string,
  pageLength: number,
  fields: string[] | null,
): Promise<ListBody> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${encodeURIComponent(doctype)}/list`,
    body: {
      limit_start: 0,
      limit_page_length: pageLength,
      filters,
      order_by: "creation desc",
      fields,
      search: null,
    },
  });
  if (!outcome.ok) {
    throw new Error(outcome.message);
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    throw new Error(errorText(outcome, t("views.report.load_failed")));
  }
  if (!isListBody(outcome.body)) {
    throw new Error(t("views.common.invalid_list_body"));
  }
  return outcome.body;
}

/** Save a text body the browser just fetched as a file. */
function saveText(filename: string, mime: string, text: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Let the click start before dropping the object URL.
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function ReportPage() {
  const params = useParams();

  const doctype = () => {
    const canonical = params.doctype ?? "";
    if (canonical !== "") {
      return canonical;
    }
    return params.name ?? "";
  };
  const routeModule = () => params.module ?? "";

  const [meta, setMeta] = createSignal<unknown>(null);
  const [rows, setRows] = createSignal<JsonValue[]>([]);
  const [total, setTotal] = createSignal(0);
  const [counts, setCounts] = createSignal<StatusCounts | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createSignal<string | null>(null);

  const [period, setPeriod] = createSignal("");
  const [status, setStatus] = createSignal("");
  const [keyword, setKeyword] = createSignal("");

  /** A saved report owns the body; the generic report returns when it clears. */
  const [savedReportActive, setSavedReportActive] = createSignal(false);
  /** The shell's Reload action refreshes the saved section when it is active. */
  const [savedRefresh, setSavedRefresh] = createSignal(0);

  let disposed = false;
  let loadToken = 0;
  let exporting = false;

  const submittable = () => isSubmittable(meta());
  const title = () => reportTitle(meta(), doctype());
  const moduleName = () => {
    const source = meta();
    if (source !== null && typeof source === "object" && !Array.isArray(source)) {
      const module = (source as { module?: unknown }).module;
      if (typeof module === "string" && module !== "") {
        return module;
      }
    }
    return routeModule() !== "" ? routeModule() : doctype();
  };

  const run = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const type = doctype();
    if (type === "") {
      setFailure(t("views.common.route_no_doctype"));
      setLoading(false);
      return;
    }

    setLoading(true);
    setFailure(null);
    setCounts(null);

    // Read the controls once, at "Run" time: typing in a box must not fire a
    // request, and two writes then one fetch is what the Rust view does too.
    const filters = reportFilters({
      period: period(),
      status: status(),
      keyword: keyword(),
    });
    const encoded = filtersJson(filters);

    try {
      const loaded = await fetchMeta(type);
      if (stale()) {
        return;
      }
      setMeta(loaded);

      const page = await fetchList(type, encoded, PAGE, null);
      if (stale()) {
        return;
      }
      setRows(page.data);
      setTotal(page.total);

      if (isSubmittable(loaded)) {
        const results = await Promise.all(
          STATUS_RANKS.map(async (rank) => {
            // One row per counter: the number is the server's `total`.
            const counted = await fetchList(
              type,
              filtersJson(withStatus(filters, rank)),
              1,
              ["name"],
            );
            return { rank, total: counted.total };
          }),
        );
        if (stale()) {
          return;
        }
        setCounts(mergeStatusCounts(results));
      } else {
        // `docstatus` is a lifecycle column: a doctype without a submit/cancel
        // flow has nothing to count, and three zeroes would invent a workflow.
        setCounts([0, 0, 0]);
      }
    } catch (error) {
      if (!stale()) {
        setFailure(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (!stale()) {
        setLoading(false);
      }
    }
  };

  createTrackedEffect(
    on(
      () => doctype(),
      () => {
        // A new report starts from its own neutral filters, not from the
        // previous doctype's boxes.
        setPeriod("");
        setStatus("");
        setKeyword("");
        void run();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
  });

  // The shared collection bar. "Run", "Export" and "Print" stay in the report
  // body: they operate on the report's filters, not on the collection. Reload
  // follows whatever body is active, so a selected saved report is not left
  // stale behind a generic re-run.
  useCollectionActions(meta, "report", () => {
    if (savedReportActive()) {
      setSavedRefresh((current) => current + 1);
      return;
    }
    void run();
  });

  const columns = createMemo<ReportColumn[]>(() => reportColumns(meta()));
  const listMeta = createMemo(() => readListMeta(meta()));

  const exportCsv = () => {
    if (exporting || !listMeta().allowExport) {
      return;
    }
    const type = doctype();
    if (type === "") {
      return;
    }
    exporting = true;
    try {
      // The reference exports the loaded page (`report_view.rs:212`), not the
      // whole DocType: the columns and the rows on screen are the CSV.
      const cols = columns().map((column) => ({
        ...column,
        width: null,
        sortable: false,
        options: null,
      }));
      const records = rows().filter(
        (row): row is Record<string, JsonValue> =>
          row !== null && typeof row === "object" && !Array.isArray(row),
      );
      const csv = buildCsv(cols, records);
      if (csv === "") {
        pushToast("error", tOr("views.report.export_empty", "There is nothing to export."));
        return;
      }
      saveText(csvFilename(type), "text/csv;charset=utf-8", csv);
    } finally {
      exporting = false;
    }
  };

  const printReport = () => {
    if (!listMeta().allowPrint) {
      return;
    }
    // The scoped print stylesheet above removes the chrome and the filters;
    // the visible sheet is the title, the counters and the table.
    window.print();
  };

  return (
    <section
      class="report-print-root mx-auto flex h-full min-h-0 w-full min-w-0 flex-col gap-4 overflow-y-auto p-4"
      aria-labelledby="report-title"
    >
      <style>{PRINT_STYLES}</style>
      <header class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div class="flex min-w-0 flex-col gap-1">
          <h1
            id="report-title"
            class="break-words text-2xl font-semibold tracking-tight text-foreground"
          >
            {title()}
          </h1>
          <p class="max-w-2xl break-words text-sm text-muted-foreground">
            {tOr("views.report.description", "Document type report with filters, totals and export.")}
          </p>
        </div>
      </header>

      <SavedReportsSection
        doctype={doctype()}
        meta={meta()}
        refreshToken={savedRefresh()}
        onActiveChange={setSavedReportActive}
      />

      <Show when={!savedReportActive()}>
        <ReportCounters
          total={total()}
          counts={counts()}
          submittable={submittable()}
          loading={loading()}
        />

        <div class="flex flex-col gap-1 rounded-xl border bg-card p-4 text-card-foreground">
          <h2 class="text-base font-semibold tracking-tight text-foreground">
            {tOr("views.report.summary_title", "Summary")}
          </h2>
          <p class="text-sm text-muted-foreground">
            {tOr("views.report.summary_description", "Rows of the filtered set and their status flow.")}
          </p>
          <div class="mt-1 flex flex-wrap items-center gap-2">
            <Badge variant="secondary">
              {tOr("views.report.rows", "{count} rows", [["count", String(total())]])}
            </Badge>
            <Show when={total() > PAGE}>
              <Badge variant="warning">{tOr("views.common.showing_first_500", "Showing the first 500")}</Badge>
            </Show>
            <Show when={submittable()}>
              <Badge variant="info">{tOr("views.report.with_status_flow", "With status flow")}</Badge>
            </Show>
          </div>
        </div>

        <ReportFilters
          period={period()}
          status={status()}
          keyword={keyword()}
          busy={loading()}
          submittable={submittable()}
          allowExport={listMeta().allowExport}
          allowPrint={listMeta().allowPrint}
          onPeriod={setPeriod}
          onStatus={setStatus}
          onKeyword={setKeyword}
          onRun={() => void run()}
          onExport={() => void exportCsv()}
          onPrint={printReport}
        />

        <Show when={failure()}>
          {(message) => (
            <div
              class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              <div class="min-w-0">
                <p class="font-medium">{tOr("common.error", "Something went wrong")}</p>
                <p class="break-words">{message()}</p>
                <Button size="sm" variant="outline" class="mt-2" onClick={() => void run()}>
                  {tOr("views.common.retry", "Retry")}
                </Button>
              </div>
            </div>
          )}
        </Show>

        <Show when={loading()}>
          <div class="flex flex-col gap-2 rounded-xl border border-border p-4" role="status" aria-live="polite">
            <span class="text-sm text-muted-foreground">{tOr("common.loading", "Loading…")}</span>
            <Skeleton class="h-6 w-full" />
            <Skeleton class="h-6 w-11/12" />
            <Skeleton class="h-6 w-10/12" />
          </div>
        </Show>

        <Show when={!loading() && failure() === null}>
          <ReportTable
            doctype={doctype()}
            title={title()}
            columns={columns()}
            rows={rows()}
            loading={loading()}
          />
          <p class="text-xs text-muted-foreground">
            {tOr("views.report.loaded_note", "{loaded} of {total} rows on this page; totals come from the server.", [
              ["loaded", String(rows().length)],
              ["total", String(total())],
            ])}
          </p>
        </Show>
      </Show>
    </section>
  );
}
