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

import { A, useParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";

import { GanttBoard } from "@/components/collections/gantt/GanttBoard";
import { GanttToolbar } from "@/components/collections/gantt/GanttToolbar";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { tOr } from "@/app/text";
import { apiGet, apiRequest, errorText } from "@/lib/effects";
import {
  GANTT_PAGE,
  barsAndTimeline,
  ganttScale,
  readGanttConfig,
  staleGanttFields,
  type GanttConfig,
  type GanttZoom,
} from "@/lib/gantt";
import type { JsonValue } from "@/types/bridge";

/** Offline labels for the settings a stale configuration can name. */
const FIELD_LABELS: Record<string, string> = {
  "views.gantt.start_field": "Start",
  "views.gantt.end_field": "End",
  "views.gantt.dependency_field": "Dependency",
  "views.gantt.progress_field": "Progress",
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
    throw new Error(errorText(outcome, `Could not load the metadata of ${doctype}`));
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
    throw new Error(errorText(outcome, "Could not load the Gantt rows"));
  }
  if (!isListBody(outcome.body)) {
    throw new Error("The list response is not a list envelope.");
  }
  return outcome.body;
}

export default function GanttPage() {
  const params = useParams();

  const doctype = () => params.doctype ?? "";
  const routeModule = () => params.module ?? "";

  const [config, setConfig] = createSignal<GanttConfig | null>(null);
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
      setFailure("The route does not name a DocType.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setFailure(null);
    setConfig(null);
    setRows([]);
    setTotal(0);

    try {
      const meta = await fetchMeta(type);
      if (stale()) {
        return;
      }
      const read = readGanttConfig(meta);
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

  createEffect(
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

  const title = () => config()?.title ?? "";
  const moduleName = () => {
    const configured = config()?.module ?? "";
    if (configured !== "") {
      return configured;
    }
    return routeModule() !== "" ? routeModule() : doctype();
  };
  const newHref = () =>
    `/desk/${encodeURIComponent(moduleName())}/${encodeURIComponent(doctype())}/new`;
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
          ["label", tOr(entry.labelKey, FIELD_LABELS[entry.labelKey] ?? entry.field)],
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
          <GanttToolbar
            zoom={zoom()}
            newHref={newHref()}
            busy={loading()}
            onZoom={setZoom}
            onReload={() => void load()}
          />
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
            <A
              href={settingsHref()}
              class="ferris-button ferris-button--default inline-flex h-9 items-center justify-center gap-2 rounded-md px-4 text-sm font-medium"
            >
              {tOr("views.common.open_doctype_settings", "Open DocType settings")}
            </A>
          </EmptyContent>
        </Empty>
      </Show>

      <Show
        when={
          !loading() &&
          failure() === null &&
          configured() &&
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
