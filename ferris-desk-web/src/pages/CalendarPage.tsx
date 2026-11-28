/**
 * The calendar page: a month or week of documents placed by their date field.
 *
 * The dates are metadata (`date_field`, `calendar_end_field`,
 * `calendar_title_field`), read by `lib/collection-calendar.ts`; the rows are a
 * list query filtered to the visible window on the server — the same
 * disjunctive range filter `range_filters` sends in the Leptos view — so a
 * period of 500 rows is a period, not "the first 500 documents, most of them
 * off screen".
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
import { on } from "@/lib/solid-compat";

import { useLocation, useNavigate, useParams } from "@solidjs/router";
import { createTrackedEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";

import { t, tOr } from "@/app/text";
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
  EmptyTitle,
} from "@/components/ui/empty";
import { Select } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  calendarEntries,
  dayParts,
  MONTH_ABBR,
  MONTH_NAMES,
  monthKey,
  monthShortKey,
  periodCells,
  periodWindow,
  rangeFilters,
  readCalendarMeta,
  shiftPeriod,
  shortDay,
  staleCalendarFields,
  todayDay,
  WEEKDAY_NAMES,
  weekdayKey,
  windowKey,
  type CalendarEntry,
  type CalendarMeta,
  type CalendarScale,
} from "@/lib/collection-calendar";
import { closeCollection, CALENDAR_PAGE, CALENDAR_VIEW, openCollection } from "@/lib/collection-list";
import { useCollectionActions } from "@/lib/collection-actions";
import {
  apiGet,
  errorText,
  listCommand,
  pushToast,
  type FetchOutcome,
  type FetchSuccess,
  type ListHooks,
} from "@/lib/effects";
import { doctypeRoute, fetchNavigation, type Workspace } from "@/lib/modules";
import { asRow, documentPath } from "@/lib/rows";
import { translate } from "@/lib/translate";
import { loadDesk, type ListArtifact, type WasmFailure } from "@/lib/wasm";
import type { ListView } from "@/types/bridge";

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function queryValue(search: string, key: string): string {
  return new URLSearchParams(search).get(key) ?? "";
}

export default function CalendarPage() {
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  const routeModule = () => params.module ?? "";
  const doctype = () => params.doctype ?? queryValue(location.search, "doctype");
  const dateFieldOverride = createMemo(() => queryValue(location.search, "date_field"));

  // The browser's day is resolved once, on mount: a CSR page never paints a
  // date the server would disagree with, and "today" does not drift mid-visit.
  const [today] = createSignal(todayDay());
  const [anchor, setAnchor] = createSignal(todayDay());
  const [scale, setScale] = createSignal<CalendarScale>("month");

  const cells = createMemo(() => periodCells(anchor(), scale()));
  const gridWindow = createMemo(() => periodWindow(cells()));

  const [view, setView] = createSignal<ListView | null>(null);
  /** The raw `DynMeta` payload: the collection bar reads it, see below. */
  const [metaRaw, setMetaRaw] = createSignal<unknown>(null);
  const [meta, setMeta] = createSignal<CalendarMeta | null>(null);
  const [missing, setMissing] = createSignal<WasmFailure | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  /** The window key the open list is filtered by; "" before any load. */
  const [applied, setApplied] = createSignal("");
  const [doctypes, setDoctypes] = createSignal<Array<{ value: string; label: string }>>([]);
  const [doctypesError, setDoctypesError] = createSignal<string | null>(null);
  const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);

  let artifact: ListArtifact | null = null;
  let handle: number | null = null;
  let disposed = false;
  let loadToken = 0;

  const module = () => {
    const declared = meta()?.module ?? "";
    return declared !== "" ? declared : routeModule() !== "" ? routeModule() : doctype();
  };
  const newHref = () =>
    `/desk/${encodeURIComponent(module())}/${encodeURIComponent(doctype())}/new`;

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

  const byDay = createMemo(() => {
    const current = meta();
    const loaded = view();
    const range = gridWindow();
    if (current === null || loaded === null || range === null) {
      return new Map<string, CalendarEntry[]>();
    }
    return calendarEntries(
      loaded.rows.map(asRow),
      {
        startField: current.dateField,
        endField: current.endField,
        titleField: current.titleField,
      },
      range.from,
      range.to,
    );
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
  const initialLoading = () => {
    const current = view();
    return current !== null && current.loading && current.rows.length === 0;
  };

  const close = () => {
    closeCollection(artifact, handle);
    handle = null;
  };

  const makeHooks = (stale: () => boolean): ListHooks => ({
    translate,
    navigate: (to, replace) => {
      void navigate(to, { replace });
    },
    notify: pushToast,
    reload: () => {
      if (artifact !== null && handle !== null) {
        void listCommand(artifact, handle, "Reload", hooks);
      }
    },
    onEnvelope: (envelope) => {
      if (!stale()) {
        setView(envelope.view);
      }
    },
  });
  let hooks: ListHooks = makeHooks(() => disposed);

  const load = async () => {
    const token = ++loadToken;
    const stale = () => disposed || token !== loadToken;
    const type = doctype();

    close();
    setView(null);
    setMetaRaw(null);
    setMeta(null);
    setFailure(null);
    setMissing(null);
    setApplied("");

    if (type === "") {
      return;
    }

    const loaded = await loadDesk("list");
    if (stale()) {
      return;
    }
    if (!loaded.ok) {
      setMissing(loaded);
      return;
    }
    artifact = loaded.module;

    const metaOutcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(type)}`);
    if (stale()) {
      return;
    }
    if (!succeeded(metaOutcome)) {
      setFailure(errorText(metaOutcome, t("views.common.metadata_failed", [["doctype", type]])));
      return;
    }
    const read = readCalendarMeta(metaOutcome.body, dateFieldOverride());
    setMetaRaw(metaOutcome.body);
    setMeta(read);

    const range = untrack(gridWindow);
    if (range === null) {
      return;
    }
    const deskModule = read.module !== "" ? read.module : routeModule() !== "" ? routeModule() : type;
    hooks = makeHooks(stale);
    const opened = await openCollection({
      artifact: loaded.module,
      doctype: type,
      module: deskModule,
      viewId: CALENDAR_VIEW,
      metaJson: JSON.stringify(metaOutcome.body),
      filters: rangeFilters(read.dateField, read.endField, range.from, range.to),
      pageSize: CALENDAR_PAGE,
      hooks,
    });
    if (stale()) {
      if (opened.ok) {
        loaded.module.list_close(opened.handle);
      }
      return;
    }
    if (!opened.ok) {
      setFailure(opened.message);
      return;
    }
    handle = opened.handle;
    setApplied(windowKey(range.from, range.to, read.dateField, read.endField));
  };

  createTrackedEffect(
    on(
      () => [routeModule(), doctype(), dateFieldOverride()] as const,
      () => {
        void load();
      },
    ),
  );

  /**
   * A different window is a different server query, not a client-side trim of
   * the previous page. The list reducer keeps the loaded rows on screen until
   * the answer lands, which is what keeps paging from flashing an empty grid.
   */
  createTrackedEffect(() => {
    const range = gridWindow();
    const current = meta();
    if (range === null || current === null) {
      return;
    }
    const key = windowKey(range.from, range.to, current.dateField, current.endField);
    if (key === applied()) {
      return;
    }
    if (artifact === null || handle === null) {
      return;
    }
    setApplied(key);
    void listCommand(
      artifact,
      handle,
      { SetFilters: rangeFilters(current.dateField, current.endField, range.from, range.to) },
      hooks,
    );
  });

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
    close();
  });

  // The shared collection bar: switcher, reload and "New". The period, scale
  // and DocType picker stay in the body, where the calendar owns them.
  useCollectionActions(metaRaw, "calendar", () => {
    void load();
  });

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
      <header class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div class="flex min-w-0 flex-col gap-1">
          <h1
            class="break-words text-2xl font-semibold tracking-tight text-foreground"
            id="calendar-title"
          >
            {tOr("views.calendar.title", "Calendar")}
          </h1>
          <p class="max-w-2xl break-words text-sm text-muted-foreground">
            {scale() === "month"
              ? tOr("views.calendar.description_month", "Documents per day in a monthly grid.")
              : tOr("views.calendar.description_week", "Documents per day in one week.")}
          </p>
        </div>
      </header>

      <Show when={missing()}>{(wasm) => <MissingArtifact failure={wasm()} />}</Show>

      <Show when={failure()}>
        {(message) => (
          <div
            class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <span class="min-w-0 break-words">{message()}</span>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              {tOr("views.common.retry", "Retry")}
            </Button>
          </div>
        )}
      </Show>

      <Show when={view()?.error}>
        {(message) => (
          <div
            class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <span class="min-w-0 break-words">{message()}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                if (artifact !== null && handle !== null) {
                  void listCommand(artifact, handle, "Reload", hooks);
                }
              }}
            >
              {tOr("views.common.retry", "Retry")}
            </Button>
          </div>
        )}
      </Show>

      <Show when={staleSettings()}>
        {(details) => (
          <div
            class="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-foreground"
            role="status"
          >
            <span class="min-w-0 break-words">{details()}</span>
          </div>
        )}
      </Show>

      <Show when={doctype() === "" && !missing()}>
        <Empty>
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
                  affordance, which an empty state would remove. */}
              <Show when={(view()?.rows.length ?? 0) === 0}>
                <p class="text-sm text-muted-foreground" role="status">
                  {tOr("views.calendar.empty_description", "This DocType has no documents yet.")}
                </p>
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

/** A skeleton that keeps the grid's shape while the first window loads. */
function CalendarSkeleton() {
  return (
    <div
      class="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-7"
      aria-hidden="true"
    >
      <For each={WEEKDAY_NAMES}>
        {(name, index) => (
          <div class="bg-muted px-2 py-1.5 text-xs font-medium text-muted-foreground">
            {tOr(weekdayKey(index()), name.slice(0, 1))}
          </div>
        )}
      </For>
      <For each={Array.from({ length: 42 }, (_, index) => index)}>
        {(index) => (
          <div class="min-h-16 bg-card p-2 sm:min-h-20">
            <Skeleton class="mb-2 h-3 w-6" />
            <Show when={index % 4 === 1}>
              <Skeleton class="h-4 w-full" />
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
