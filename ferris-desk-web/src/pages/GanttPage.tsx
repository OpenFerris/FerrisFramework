/**
 * `/gantt/:doctype`: documents as bars between the doctype's start and end
 * date fields.
 *
 * Ported from `ferris-web/src/views/gantt_view.rs`. The view is metadata-driven
 * end to end: which fields date a row, label it, carry its progress and name its
 * dependency all come from the doctype. A doctype with no start/end configured
 * gets an explanation and a link to its settings, never a guessed timeline.
 *
 * The model lives in `@/lib/gantt`; this page only fetches, configures and
 * chooses the state (loading / error / empty / board). Rows are read once with
 * the same page size and order as the Rust view (`creation asc`), so the bars
 * are drawn in a stable order rather than in an order the client invented.
 */

import { ariaBool } from "@/lib/aria";
import { on } from "@/lib/solid-compat";

import { useParams } from "@solidjs/router";
import { createTrackedEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { GanttBoard } from "@/components/collections/gantt/GanttBoard";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { t, tOr } from "@/app/text";
import { useCollectionActions } from "@/lib/collection-actions";
import { apiGet, apiRequest, errorText } from "@/lib/effects";
import {
  GANTT_PAGE,
  GANTT_ZOOMS,
  barsAndTimeline,
  ganttScale,
  readGanttConfig,
  staleGanttFields,
  type GanttConfig,
  type GanttZoom,
} from "@/lib/gantt";
import type { JsonValue } from "@/types/bridge";

/** The zoom control's labels, exactly the reference `GanttToolbar`'s. */
const ZOOM_LABELS: Record<GanttZoom, string> = {
  day: "views.gantt.zoom_day",
  week: "views.gantt.zoom_week",
  month: "views.gantt.zoom_month",
};

const ZOOM_FALLBACKS: Record<GanttZoom, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
};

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

async function fetchRows(doctype: string): Promise<ListBody> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${encodeURIComponent(doctype)}/list`,
    body: {
      limit_start: 0,
      limit_page_length: GANTT_PAGE,
      // Same order as `gantt_view.rs`: the board is stable between loads.
      order_by: "creation asc",
      filters: null,
      fields: null,
      search: null,
    },
  });
  if (!outcome.ok) {
    throw new Error(outcome.message);
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    throw new Error(errorText(outcome, t("views.gantt.load_failed")));
  }
  if (!isListBody(outcome.body)) {
    throw new Error(t("views.common.invalid_list_body"));
  }
  return outcome.body;
}

export default function GanttPage() {
  const params = useParams();

  const doctype = () => params.doctype ?? "";
  const routeModule = () => params.module ?? "";

  const [config, setConfig] = createSignal<GanttConfig | null>(null);
  /** The raw `DynMeta` payload: the collection bar reads it, see below. */
  const [metaRaw, setMetaRaw] = createSignal<unknown>(null);
  const [rows, setRows] = createSignal<JsonValue[]>([]);
  const [total, setTotal] = createSignal(0);
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [zoom, setZoom] = createSignal<GanttZoom>("day");

  let disposed = false;
  let loadToken = 0;

  const load = async () => {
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
    setConfig(null);
    setMetaRaw(null);
    setRows([]);
    setTotal(0);

    try {
      const meta = await fetchMeta(type);
      if (stale()) {
        return;
      }
      const read = readGanttConfig(meta);
      setMetaRaw(meta);
      setConfig(read);
      const configured = read.startField !== null && read.endField !== null;
      // Without a start and an end there is nothing to place. Reading rows
      // anyway would be a request nobody can draw.
      if (configured) {
        const page = await fetchRows(type);
        if (stale()) {
          return;
        }
        setRows(page.data);
        setTotal(page.total);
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
      () => [routeModule(), doctype()] as const,
      () => {
        void load();
      },
    ),
  );

  onCleanup(() => {
    disposed = true;
  });

  // The shared collection bar: switcher, reload and "New". The zoom is a body
  // control (the timeline's own density), so it stays in the page.
  useCollectionActions(metaRaw, "gantt", () => {
    void load();
  });

  const title = () => config()?.title ?? "";
  const moduleName = () => {
    const configured = config()?.module ?? "";
    if (configured !== "") {
      return configured;
    }
    return routeModule() !== "" ? routeModule() : doctype();
  };
  const settingsHref = () =>
    `/desk/${encodeURIComponent(moduleName())}/${encodeURIComponent(doctype())}/layout`;

  const model = createMemo(() => {
    const current = config();
    if (current === null || current.startField === null || current.endField === null) {
      return { bars: [], timeline: null };
    }
    return barsAndTimeline(
      rows(),
      current.startField,
      current.endField,
      current.titleField,
      current.progressField,
      current.dependencyField,
    );
  });

  const board = createMemo(() => {
    const timeline = model().timeline;
    return timeline === null ? null : { timeline, scale: ganttScale(timeline, zoom()) };
  });

  const staleSettings = createMemo(() => {
    const current = config();
    if (current === null) {
      return "";
    }
    return staleGanttFields(current)
      .map((entry) =>
        tOr("views.common.unresolved_field", "{label}: the field “{field}” no longer exists.", [
          ["label", t(entry.labelKey)],
          ["field", entry.field],
        ]),
      )
      .join(" ");
  });

  const configured = () => {
    const current = config();
    return current !== null && current.startField !== null && current.endField !== null;
  };

  return (
    <section
      class="mx-auto flex h-full min-h-0 w-full min-w-0 flex-col gap-4 p-4"
      aria-labelledby="gantt-title"
    >
      <header class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div class="flex min-w-0 flex-col gap-1">
          <h1
            id="gantt-title"
            class="break-words text-2xl font-semibold tracking-tight text-foreground"
          >
            {title() !== "" ? title() : doctype()}
          </h1>
          <p class="max-w-2xl break-words text-sm text-muted-foreground">
            {tOr("views.gantt.description", "Documents as bars between the start date and the end date.")}
          </p>
        </div>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={tOr("views.gantt.zoom", "Zoom")}
            class="flex items-center gap-1 rounded-lg border border-border p-0.5"
          >
            <For each={GANTT_ZOOMS}>
              {(level) => (
                <Button
                  size="sm"
                  variant={zoom() === level ? "secondary" : "ghost"}
                  aria-pressed={ariaBool(zoom() === level)}
                  onClick={() => setZoom(level)}
                >
                  {tOr(ZOOM_LABELS[level], ZOOM_FALLBACKS[level])}
                </Button>
              )}
            </For>
          </div>
        </div>
      </header>

      <Show when={staleSettings()}>
        {(details) => (
          <div
            class="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"
            role="status"
          >
            <span class="min-w-0 break-words">
              {tOr(
                "views.common.stale_settings",
                "This view's configuration points at fields that no longer exist. {details}",
                [["details", details()]],
              )}
            </span>
          </div>
        )}
      </Show>

      <Show when={failure()}>
        {(message) => (
          <div
            class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <div class="min-w-0">
              <p class="font-medium">{tOr("common.error", "Something went wrong")}</p>
              <p class="break-words">{message()}</p>
              <Button size="sm" variant="outline" class="mt-2" onClick={() => void load()}>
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

      <Show when={!loading() && failure() === null && config() !== null && !configured()}>
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              {tOr("views.gantt.missing_dates_title", "The Gantt dates are missing")}
            </EmptyTitle>
            <EmptyDescription>
              {tOr(
                "views.gantt.missing_dates_description",
                "The Gantt view needs a start field and an end field. Configure them in the DocType's Gantt view.",
              )}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button as="a" href={settingsHref()}>
              {tOr("views.common.open_doctype_settings", "Open DocType settings")}
            </Button>
          </EmptyContent>
        </Empty>
      </Show>

      <Show
        when={
          !loading() &&
          failure() === null &&
          configured() &&
          rows().length === 0
        }
      >
        <Empty>
          <EmptyHeader>
            <EmptyTitle>
              {tOr("views.gantt.empty_title", "No documents yet")}
            </EmptyTitle>
            <EmptyDescription>
              {tOr(
                "views.gantt.empty_description",
                "This DocType has no documents to place on the timeline.",
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Show>

      <Show
        when={
          !loading() &&
          failure() === null &&
          configured() &&
          rows().length > 0 &&
          model().timeline === null
        }
      >
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{tOr("views.gantt.no_dates_title", "No dates")}</EmptyTitle>
            <EmptyDescription>
              {tOr(
                "views.gantt.no_dates_description",
                "No document has usable values in the start and end fields.",
              )}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Show>

      <Show when={!loading() && failure() === null ? board() : null}>
        {(current) => (
          <GanttBoard
            doctype={doctype()}
            module={moduleName()}
            title={title()}
            bars={model().bars}
            timeline={current().timeline}
            scale={current().scale}
            zoom={zoom()}
            loaded={rows().length}
            total={total()}
          />
        )}
      </Show>
    </section>
  );
}
