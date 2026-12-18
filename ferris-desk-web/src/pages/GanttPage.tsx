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
 *
 * Editing is a document write, not a Gantt endpoint: a drag or the date dialog
 * sends `PATCH /api/resource/{doctype}/{name}` with the two date fields and
 * nothing else. The bar moves immediately (optimistic) and the row the server
 * last answered with is restored when the write is refused. The affordance is
 * the metadata's `write`; the server authorizes every request.
 */

import { ariaBool } from "@/lib/aria";
import { on } from "@/lib/solid-compat";

import { useParams } from "@solidjs/router";
import { createTrackedEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { GanttBoard } from "@/components/collections/gantt/GanttBoard";
import { GanttDatesDialog } from "@/components/collections/gantt/GanttDialogs";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Notice, PageHeader, PageLoading } from "@/components/ui/page";
import { t, tOr } from "@/app/text";
import { Icon } from "@/app/icons";
import { useSession } from "@/app/session";
import { useDeskModule } from "@/app/workspace-route";
import { useRememberCollectionView } from "@/app/collection-view";
import { useCollectionActions } from "@/lib/collection-actions";
import { apiRequest, errorText, pushToast } from "@/lib/effects";
import { canWrite, readListMeta } from "@/lib/list-meta";
import { loadMeta } from "@/lib/meta-cache";
import { asRow, rowName } from "@/lib/rows";
import {
  GANTT_PAGE,
  GANTT_ZOOMS,
  barsAndTimeline,
  formatDay,
  ganttScale,
  rangeBody,
  readGanttConfig,
  sameRange,
  staleGanttFields,
  type GanttBar,
  type GanttConfig,
  type GanttRange,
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
  const body = await loadMeta(doctype);
  if (body === null) {
    throw new Error(t("views.common.metadata_failed", [["doctype", doctype]]));
  }
  return body;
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
  const session = useSession();

  const doctype = () => params.doctype ?? "";
  const routeModule = createMemo(() => useDeskModule());

  const [config, setConfig] = createSignal<GanttConfig | null>(null);
  /** The raw `DynMeta` payload: the collection bar reads it, see below. */
  const [metaRaw, setMetaRaw] = createSignal<unknown>(null);
  useRememberCollectionView(doctype, "gantt", () => metaRaw() !== null);
  const [rows, setRows] = createSignal<JsonValue[]>([]);
  const [total, setTotal] = createSignal(0);
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [zoom, setZoom] = createSignal<GanttZoom>("day");
  /** The document a date write is in flight for. */
  const [saving, setSaving] = createSignal<string | null>(null);
  /** The bar whose dates the dialog is editing. */
  const [editing, setEditing] = createSignal<GanttBar | null>(null);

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

  const mayWrite = () => canWrite(readListMeta(metaRaw()), session.user()?.roles ?? []);

  /** Replace both date fields of one row in the local copy. */
  const writeDates = (name: string, values: Record<string, string>) => {
    setRows((list) =>
      list.map((value) => {
        const row = asRow(value);
        return rowName(row) === name ? { ...row, ...values } : value;
      }),
    );
  };

  const restoreRow = (name: string, previous: JsonValue) => {
    setRows((list) =>
      list.map((value) => (rowName(asRow(value)) === name ? previous : value)),
    );
  };

  /**
   * Persist a range, optimistically and reversibly.
   *
   * The row changes first so the bar lands where the pointer left it; the
   * `PATCH` sends only the two date fields; a refusal restores the exact row
   * the server last answered with and says why. The server is the authority on
   * the write, the window and the zoom are untouched.
   */
  const saveDates = async (bar: GanttBar, range: GanttRange) => {
    const current = config();
    if (
      current === null ||
      current.startField === null ||
      current.endField === null ||
      saving() !== null ||
      sameRange(range, { start: bar.firstDay, end: bar.lastDay })
    ) {
      return;
    }
    const startField = current.startField;
    const endField = current.endField;
    const previous = rows().find((value) => rowName(asRow(value)) === bar.name);
    if (previous === undefined) {
      return;
    }
    const before = asRow(previous);
    const body = rangeBody(startField, endField, range, {
      start: before[startField],
      end: before[endField],
    });

    setFailure(null);
    writeDates(bar.name, body);
    setSaving(bar.name);
    const outcome = await apiRequest({
      method: "PATCH",
      path: `/api/resource/${encodeURIComponent(doctype())}/${encodeURIComponent(bar.name)}`,
      body,
    });
    if (disposed) {
      return;
    }
    setSaving(null);

    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      restoreRow(bar.name, previous);
      const message = tOr(
        "views.gantt.dates_failed",
        "Could not save the dates of “{name}”: {message}",
        [
          ["name", bar.name],
          ["message", errorText(outcome, tOr("views.common.write_refused", "the update was refused"))],
        ],
      );
      setFailure(message);
      pushToast("error", message);
      return;
    }

    pushToast(
      "success",
      tOr("views.gantt.dates_saved", "Dates of “{name}” saved: {range}", [
        ["name", bar.name],
        ["range", `${formatDay(range.start)} → ${formatDay(range.end)}`],
      ]),
    );
  };

  return (
    <section
      class="mx-auto flex h-full min-h-0 w-full min-w-0 flex-col gap-4 p-4"
      aria-labelledby="gantt-title"
    >
      <PageHeader
        id="gantt-title"
        title={title() !== "" ? title() : doctype()}
        description={tOr(
          "views.gantt.description",
          "Documents as bars between the start date and the end date.",
        )}
      >
        <div
          role="group"
          aria-label={tOr("views.gantt.zoom", "Zoom")}
          class="flex items-center gap-1 rounded-lg border border-border p-0.5"
        >
          <For each={GANTT_ZOOMS}>
            {(level) => (
              <Button
                size="sm"
                class="max-md:h-10"
                variant={zoom() === level ? "secondary" : "ghost"}
                aria-pressed={ariaBool(zoom() === level)}
                onClick={() => setZoom(level)}
              >
                {tOr(ZOOM_LABELS[level], ZOOM_FALLBACKS[level])}
              </Button>
            )}
          </For>
        </div>
      </PageHeader>

      <Show when={staleSettings()}>
        {(details) => (
          <Notice
            tone="warning"
            message={tOr(
              "views.common.stale_settings",
              "This view's configuration points at fields that no longer exist. {details}",
              [["details", details()]],
            )}
          />
        )}
      </Show>

      <Show when={failure()}>
        {(message) => (
          <Notice
            title={tOr("common.error", "Something went wrong")}
            message={message()}
            actionLabel={tOr("views.common.retry", "Retry")}
            onAction={() => void load()}
          />
        )}
      </Show>

      <Show when={loading()}>
        <PageLoading lines={3} />
      </Show>

      <Show when={!loading() && failure() === null && config() !== null && !configured()}>
        <Empty>
          <EmptyMedia variant="icon">
            <Icon name="gantt" class="size-5" />
          </EmptyMedia>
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
          <EmptyMedia variant="icon">
            <Icon name="gantt" class="size-5" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>
              {tOr("views.gantt.empty_title", "No documents yet")}
            </EmptyTitle>
            <EmptyDescription>
              {`${tOr(
                "views.gantt.empty_description",
                "This DocType has no documents to place on the timeline.",
              )} ${tOr(
                "views.common.empty_create_hint",
                "Use New to create the first document.",
              )}`}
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
          <EmptyMedia variant="icon">
            <Icon name="calendar" class="size-5" />
          </EmptyMedia>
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
            editable={mayWrite()}
            busy={saving()}
            onEdit={(bar) => setEditing(bar)}
            onChange={(bar, range) => void saveDates(bar, range)}
          />
        )}
      </Show>

      <GanttDatesDialog
        open={editing() !== null}
        label={editing()?.label ?? ""}
        start={editing()?.firstDay ?? null}
        end={editing()?.lastDay ?? null}
        busy={saving() !== null}
        onClose={() => setEditing(null)}
        onSave={(range) => {
          const bar = editing();
          setEditing(null);
          if (bar !== null) {
            void saveDates(bar, range);
          }
        }}
      />
    </section>
  );
}
