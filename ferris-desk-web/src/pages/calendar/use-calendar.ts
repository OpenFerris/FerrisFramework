/**
 * The calendar's loading controller: the wasm list lease, the DocType
 * metadata, the visible window, and the `byDay` map the grid and the agenda
 * paint.
 *
 * A period is a server query, not a client-side trim of the previous page: the
 * rows come from a list filtered to `[from, to]` with the same disjunctive
 * range filter `range_filters` sends elsewhere, so "a month" is a month and not
 * "the first page, most of it off screen".
 *
 * `load()` is generation-guarded through `loadToken`: a slower earlier read
 * must never paint over a newer route, and a handle opened for a lost
 * generation is closed instead of adopted.
 */

import { useNavigate } from "@solidjs/router";
import {
  createMemo,
  createSignal,
  createTrackedEffect,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

import { t } from "@/app/text";
import {
  calendarEntries,
  periodCells,
  periodWindow,
  rangeFilters,
  readCalendarMeta,
  windowKey,
  type CalendarEntry,
  type CalendarMeta,
  type CalendarScale,
} from "@/lib/collection-calendar";
import {
  CALENDAR_PAGE,
  CALENDAR_VIEW,
  closeCollection,
  openCollection,
} from "@/lib/collection-list";
import {
  apiGet,
  errorText,
  listCommand,
  pushToast,
  type FetchOutcome,
  type FetchSuccess,
  type ListHooks,
} from "@/lib/effects";
import { asRow } from "@/lib/rows";
import { on } from "@/lib/solid-compat";
import { translate } from "@/lib/translate";
import { loadDesk, type ListArtifact, type WasmFailure } from "@/lib/wasm";
import type { ListView } from "@/types/bridge";

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

export interface CalendarDeps {
  /** The module segment of the route, "" when absent. */
  routeModule: Accessor<string>;
  /** `:doctype` or the `?doctype=` fallback, "" when neither is set. */
  doctype: Accessor<string>;
  /** The `?date_field=` override read from the route's query. */
  dateFieldOverride: Accessor<string>;
  anchor: Accessor<string>;
  scale: Accessor<CalendarScale>;
}

export interface CalendarController {
  view: Accessor<ListView | null>;
  meta: Accessor<CalendarMeta | null>;
  /** The raw `DynMeta` payload: the collection bar reads it. */
  metaRaw: Accessor<unknown>;
  missing: Accessor<WasmFailure | null>;
  failure: Accessor<string | null>;
  /** The days the grid paints, and the `[from, to]` they cover. */
  cells: Accessor<string[]>;
  gridWindow: Accessor<{ from: string; to: string } | null>;
  byDay: Accessor<Map<string, CalendarEntry[]>>;
  /** Open (or reopen) the collection for the current route generation. */
  load: () => Promise<void>;
  /** Ask the open list for its page again; a no-op before the first load. */
  reload: () => void;
}

export function useCalendar(deps: CalendarDeps): CalendarController {
  const navigate = useNavigate();

  const cells = createMemo(() => periodCells(deps.anchor(), deps.scale()));
  const gridWindow = createMemo(() => periodWindow(cells()));

  const [view, setView] = createSignal<ListView | null>(null);
  const [metaRaw, setMetaRaw] = createSignal<unknown>(null);
  const [meta, setMeta] = createSignal<CalendarMeta | null>(null);
  const [missing, setMissing] = createSignal<WasmFailure | null>(null);
  const [failure, setFailure] = createSignal<string | null>(null);
  /** The window key the open list is filtered by; "" before any load. */
  const [applied, setApplied] = createSignal("");

  let artifact: ListArtifact | null = null;
  let handle: number | null = null;
  let disposed = false;
  let loadToken = 0;

  const close = () => {
    closeCollection(artifact, handle);
    handle = null;
  };

  /** Ask the open list for its page again; a no-op before the first load. */
  function reload(): void {
    if (artifact !== null && handle !== null) {
      void listCommand(artifact, handle, "Reload", hooks);
    }
  }

  const makeHooks = (stale: () => boolean): ListHooks => ({
    translate,
    navigate: (to, replace) => {
      void navigate(to, { replace });
    },
    notify: pushToast,
    reload: () => reload(),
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
    const type = deps.doctype();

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
    const read = readCalendarMeta(metaOutcome.body, deps.dateFieldOverride());
    setMetaRaw(metaOutcome.body);
    setMeta(read);

    const range = untrack(gridWindow);
    if (range === null) {
      return;
    }
    const deskModule =
      read.module !== "" ? read.module : deps.routeModule() !== "" ? deps.routeModule() : type;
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

  createTrackedEffect(
    on(
      () => [deps.routeModule(), deps.doctype(), deps.dateFieldOverride()] as const,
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

  onCleanup(() => {
    disposed = true;
    close();
  });

  return {
    view,
    meta,
    metaRaw,
    missing,
    failure,
    cells,
    gridWindow,
    byDay,
    load,
    reload,
  };
}
