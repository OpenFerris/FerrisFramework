/**
 * The calendar page: a month or week of documents placed by their date field.
 *
 * The dates are metadata (`date_field`, `calendar_end_field`,
 * `calendar_title_field`), read by `lib/collection-calendar.ts`; the rows are a
 * list query filtered to the visible window on the server — the same
 * disjunctive range filter `range_filters` sends in the Leptos view — so a
 * period of 500 rows is a period, not "the first 500 documents, most of them
 * off screen". The loading controller (lease, metadata, window query and the
 * `byDay` map) lives in `calendar/use-calendar.ts`.
 *
 * Navigation is real paging (prev, next, today) plus the two scales the Desk
 * offers: month and week. On phones the grid collapses to an agenda built from
 * the same map.
 *
 * Routes served: `/desk/:module/:doctype/calendar` (canonical), and the legacy
 * `/calendar/:doctype` and `/calendar` (which offers a DocType picker, as the
 * Desk does). Clicking a day opens the new-document form carrying the date as a
 * query parameter (`?<date_field>=YYYY-MM-DD`); seeding the field is
 * `FormPage`'s contract, which today only reads `?restore`.
 */

import { ariaBool } from "@/lib/aria";
import { useDeskModule, useWorkspaceRoute } from "@/app/workspace-route";
import { useRememberCollectionView } from "@/app/collection-view";
import { workspaceDocumentRoute } from "@/lib/modules";

import { useLocation, useParams } from "@solidjs/router";
import { useViewTransitionNavigate } from "@/app/view-transition";
import { createMinimumLoading } from "@/lib/loading";
import { createMemo, createSignal, createTrackedEffect, For, onCleanup, Show } from "solid-js";

import { t, tOr } from "@/app/text";
import { Icon } from "@/app/icons";
import { CalendarAgenda } from "@/components/collections/calendar/CalendarAgenda";
import { CalendarGrid } from "@/components/collections/calendar/CalendarGrid";
import { CalendarToolbar } from "@/components/collections/calendar/CalendarToolbar";
import { MissingArtifact } from "@/components/MissingArtifact";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Notice, PageHeader } from "@/components/ui/page";
import { Select } from "@/components/ui/input";
import {
  dayParts,
  MONTH_ABBR,
  MONTH_NAMES,
  monthKey,
  monthShortKey,
  shiftPeriod,
  shortDay,
  staleCalendarFields,
  todayDay,
  type CalendarScale,
  rangeFilters,
} from "@/lib/collection-calendar";
import { CALENDAR_PAGE } from "@/lib/collection-list";
import { useCollectionActions } from "@/lib/collection-actions";
import { doctypeRoute, fetchNavigation, type Workspace } from "@/lib/modules";
import { documentPath } from "@/lib/rows";
import { CalendarSkeleton } from "./calendar/CalendarSkeleton";
import { useCalendar } from "./calendar/use-calendar";

function queryValue(search: string, key: string): string {
  return new URLSearchParams(search).get(key) ?? "";
}

export default function CalendarPage() {
  const params = useParams();
  const navigate = useViewTransitionNavigate();
  const location = useLocation();

  const routeModule = createMemo(() => useDeskModule());
  const doctype = () => params.doctype ?? queryValue(location.search, "doctype");
  const dateFieldOverride = createMemo(() => queryValue(location.search, "date_field"));

  // The browser's day is resolved once, on mount: a CSR page never paints a
  // date the server would disagree with, and "today" does not drift mid-visit.
  const [today] = createSignal(todayDay());
  const [anchor, setAnchor] = createSignal(todayDay());
  const [scale, setScale] = createSignal<CalendarScale>("month");

  const { view, meta, metaRaw, missing, failure, cells, gridWindow, byDay, load, reload } =
    useCalendar({ routeModule, doctype, dateFieldOverride, anchor, scale });
  useRememberCollectionView(doctype, "calendar", () => metaRaw() !== null);

  const [doctypes, setDoctypes] = createSignal<Array<{ value: string; label: string }>>([]);
  const [doctypesError, setDoctypesError] = createSignal<string | null>(null);
  const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);

  let disposed = false;

  const module = () => {
    const declared = meta()?.module ?? "";
    return declared !== "" ? declared : routeModule() !== "" ? routeModule() : doctype();
  };
  const workspace = useWorkspaceRoute();
  const newHref = () =>
    workspace === null
      ? `/desk/${encodeURIComponent(module())}/${encodeURIComponent(doctype())}/new`
      : workspaceDocumentRoute(workspace.name, doctype(), "new");

  const monthLong = (month: number): string => tOr(monthKey(month), MONTH_NAMES[month - 1] ?? "");
  const monthShort = (month: number): string =>
    tOr(monthShortKey(month), MONTH_ABBR[month - 1] ?? "");

  const heading = createMemo(() => {
    const range = gridWindow();
    if (range === null) {
      return "";
    }
    if (scale() === "month") {
      const parts = dayParts(anchor());
      const month = parts?.month ?? 1;
      return tOr("views.calendar.month_label", "{month} {year}", [
        ["month", monthLong(month)],
        ["year", String(parts?.year ?? "")],
      ]);
    }
    return `${shortDay(range.from, monthShort)} – ${shortDay(range.to, monthShort)}`;
  });

  /** The declared `date_field`/`end`/`title` settings when they no longer resolve. */
  const staleSettings = createMemo(() => {
    const current = meta();
    if (current === null) {
      return "";
    }
    const labels: Record<string, string> = {
      "views.calendar.date_field": t("views.calendar.date_field"),
      "views.calendar.end_field": t("views.calendar.end_field"),
      "views.calendar.title_field": t("views.calendar.title_field"),
    };
    const details = staleCalendarFields(current)
      .map((entry) =>
        tOr("views.common.unresolved_field", "{label}: the field “{field}” does not exist in this DocType.", [
          ["label", tOr(entry.labelKey, labels[entry.labelKey] ?? entry.field)],
          ["field", entry.field],
        ]),
      )
      .join(" ");
    return details === ""
      ? ""
      : tOr(
          "views.common.stale_settings",
          "This view's configuration points at fields that no longer exist. {details}",
          [["details", details]],
        );
  });

  const eventHref = (name: string) => documentPath(module(), doctype(), name);

  const createHref = (day: string): string => {
    const current = meta();
    if (current === null || current.fallbackDate) {
      return newHref();
    }
    return `${newHref()}?${encodeURIComponent(current.dateField)}=${day}`;
  };

  /** The first window has not arrived yet: no rows to paint, a request in flight. */
  const firstLoadPending = () => {
    const current = view();
    return current !== null && current.loading && current.rows.length === 0;
  };
  // A cold open holds the skeleton for the minimum, so it reads as a load.
  const initialLoading = createMinimumLoading(firstLoadPending);

  createTrackedEffect(() => {
    if (doctype() !== "" || doctypes().length > 0) {
      return;
    }
    void loadDoctypes();
  });

  async function loadDoctypes(): Promise<void> {
    setDoctypesError(null);
    const navigation = await fetchNavigation();
    if (disposed) {
      return;
    }
    if (navigation === null) {
      setDoctypesError(
        tOr("views.common.load_failed", "Could not load {name}.", [
          ["name", "DocTypes"],
        ]),
      );
      return;
    }
    setWorkspaces(navigation.workspaces);
    const seen = new Set<string>();
    const list: Array<{ value: string; label: string }> = [];
    const walk = (items: Workspace["items"]): void => {
      for (const item of items) {
        if (item.kind === "doctype" && item.doctype !== null && !seen.has(item.doctype)) {
          seen.add(item.doctype);
          list.push({
            value: item.doctype,
            label: item.label.trim() !== "" ? item.label : item.doctype,
          });
        }
        walk(item.children);
      }
    };
    for (const workspace of navigation.workspaces) {
      walk(workspace.items);
    }
    setDoctypes(list);
  }

  onCleanup(() => {
    disposed = true;
  });

  // The shared collection bar: switcher, reload and "New". The period, scale
  // and DocType picker stay in the body, where the calendar owns them.
  useCollectionActions(
    metaRaw,
    "calendar",
    () => {
      void load();
    },
    {
      // The visible month/week is the calendar's own filter set.
      filters: () => {
        const current = meta();
        const range = gridWindow();
        return current === null || range === null
          ? []
          : rangeFilters(current.dateField, current.endField, range.from, range.to);
      },
    },
  );

  const pickDoctype = (value: string) => {
    if (value === "") {
      void navigate("/calendar", { replace: true });
      return;
    }
    const base =
      doctypeRoute(workspaces(), value) ?? `/desk/${encodeURIComponent(value)}/${encodeURIComponent(value)}`;
    void navigate(`${base}/calendar`);
  };

  const step = (forward: boolean) => {
    setAnchor((current) => shiftPeriod(current, scale(), forward));
  };

  return (
    <section
      aria-labelledby="calendar-title"
      class="mx-auto flex h-full min-h-0 w-full min-w-0 flex-col gap-4 p-4"
    >
      <PageHeader
        id="calendar-title"
        title={tOr("views.calendar.title", "Calendar")}
        description={
          scale() === "month"
            ? tOr("views.calendar.description_month", "Documents per day in a monthly grid.")
            : tOr("views.calendar.description_week", "Documents per day in one week.")
        }
      />

      <Show when={missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={failure()}>
        {(message) => (
          <Notice
            message={message()}
            actionLabel={tOr("views.common.retry", "Retry")}
            onAction={() => void load()}
          />
        )}
      </Show>

      <Show when={view()?.error}>
        {(message) => (
          <Notice
            message={message()}
            actionLabel={tOr("views.common.retry", "Retry")}
            onAction={reload}
          />
        )}
      </Show>

      <Show when={staleSettings()}>
        {(details) => <Notice tone="warning" message={details()} />}
      </Show>

      <Show when={doctype() === "" && !missing()}>
        <Empty>
          <EmptyMedia variant="icon">
            <Icon name="calendar" class="size-5" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{tOr("views.calendar.choose_title", "Choose a DocType")}</EmptyTitle>
            <EmptyDescription>
              {tOr(
                "views.calendar.choose_description",
                "The calendar shows the documents of a DocType with a date field.",
              )}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent class="flex w-full max-w-sm flex-col items-stretch gap-2">
            <Select
              aria-label={tOr("views.calendar.doctype_aria", "Calendar DocType")}
              value=""
              onChange={(event) => pickDoctype(event.currentTarget.value)}
            >
              <option value="">{tOr("views.common.choose_doctype", "Choose a DocType…")}</option>
              <For each={doctypes()}>
                {(entry) => <option value={entry.value}>{entry.label}</option>}
              </For>
            </Select>
            <Show when={doctypesError()}>
              {(message) => (
                <div class="flex items-center justify-between gap-2 text-sm text-destructive" role="alert">
                  <span class="min-w-0 break-words">{message()}</span>
                  <Button variant="outline" size="sm" onClick={() => void loadDoctypes()}>
                    {tOr("views.common.retry", "Retry")}
                  </Button>
                </div>
              )}
            </Show>
          </EmptyContent>
        </Empty>
      </Show>

      <Show
        when={meta()}
        fallback={
          <Show when={doctype() !== "" && !failure() && !missing()}>
            <CalendarSkeleton />
          </Show>
        }
      >
        {(current) => (
          <Show when={view()} fallback={<Show when={!failure() && !missing()}><CalendarSkeleton /></Show>}>
            <Show when={!initialLoading()} fallback={<CalendarSkeleton />}>
              <CalendarToolbar
                heading={heading()}
                scale={scale()}
                onPrev={() => step(false)}
                onNext={() => step(true)}
                onToday={() => setAnchor(today())}
                onScale={setScale}
              />

              <Show when={(view()?.rows.length ?? 0) > 0}>
                <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant="secondary" size="sm">
                    {tOr("views.calendar.showing", "{shown} of {total} documents", [
                      ["shown", String(view()?.rows.length ?? 0)],
                      ["total", String(view()?.total ?? 0)],
                    ])}
                  </Badge>
                  <Show when={current().fallbackDate}>
                    <span>
                      {tOr(
                        "views.calendar.fallback_date",
                        "The DocType declares no date field: “creation” is used.",
                      )}
                    </span>
                  </Show>
                  <Show when={(view()?.total ?? 0) > (view()?.rows.length ?? 0)}>
                    <Badge variant="warning" size="sm">
                      {tOr("views.common.showing_first", "Showing the first {count}", [
                        ["count", String(CALENDAR_PAGE)],
                      ])}
                    </Badge>
                  </Show>
                </div>
              </Show>

              {/* The grid stays on an empty month: every day is the create
                  affordance, which an empty state would remove. The strip
                  explains that affordance instead of stating a dead end. */}
              <Show when={(view()?.rows.length ?? 0) === 0}>
                <Notice
                  tone="muted"
                  message={`${tOr(
                    "views.calendar.empty_description",
                    "This DocType has no documents yet.",
                  )} ${tOr(
                    "views.calendar.empty_hint",
                    "Use New or pick a day to create the first document.",
                  )}`}
                />
              </Show>

              <div
                aria-busy={ariaBool(view()?.loading) ?? "false"}
                data-view="calendar"
                data-doctype={doctype()}
                data-scale={scale()}
                data-date-field={current().dateField}
              >
                <CalendarGrid
                  heading={heading()}
                  days={cells()}
                  anchor={anchor()}
                  today={today()}
                  scale={scale()}
                  byDay={byDay()}
                  eventHref={eventHref}
                  createHref={createHref}
                />
                <CalendarAgenda
                  byDay={byDay()}
                  anchor={anchor()}
                  today={today()}
                  eventHref={eventHref}
                  createHref={createHref}
                />
              </div>
            </Show>
          </Show>
        )}
      </Show>
    </section>
  );
}
