
import { ariaBool } from "@/lib/aria";
/**
 * The virtualized result table.
 *
 * The header stays outside the virtual window; only the rows around the
 * viewport exist in the DOM. Paging is a scroll: when the window approaches
 * the end of the loaded prefix the table asks for the next page and appends
 * it, so the list grows without a page control and without ever replacing the
 * rows the user is reading. A short first page is topped up until the viewport
 * scrolls, which is what makes the list feel like one continuous document.
 *
 * Loading, empty and error are three different states and are drawn as three
 * different things: a skeleton keeps the table's shape, the empty state says
 * whether the doctype has no documents or the filters matched none, and the
 * error banner belongs to the page (it also covers metadata failures).
 */

import { createTrackedEffect, createMemo, For, onSettled, Show, createSignal } from "solid-js";
import { createVirtualizer } from "@/lib/virtual";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableHeaderCell,
  TableRow,
  TableViewport,
  type AriaSort,
} from "@/components/ui/table";
import { ListIcon } from "@/components/list/icons";
import { ListRow, listCellText } from "@/components/list/ListRow";
import { createInfiniteScroll } from "@/components/list/use-infinite-scroll";
import type { RowEngagement } from "@/components/list/use-engagement";
import type { DeclaredAction } from "@/lib/form-doctype";
import { rowName, type Row } from "@/lib/rows";
import type { ListView } from "@/types/bridge";
import type { WorkflowSpec } from "@/types/workflow";

const ROW_HEIGHT = 39;
/** A phone row is the primary navigation target; 48px is the Desk's `max-md`. */
const MOBILE_ROW_HEIGHT = 48;
/**
 * The head row's height (`min-h-[39px]` on the header `TableRow`). The empty
 * state is positioned below it so the header (and its count) stays visible;
 * the overlay never sits inside `role="table"`.
 */
const HEADER_HEIGHT_PX = 39;
const SELECT_COLUMN = "2.5rem";
const STATUS_COLUMN = "6.25rem";
const META_COLUMN = "11.25rem";
/**
 * The trailing row-action track, present only when the DocType declares a
 * `row_action`. It is a real column so the header and every virtual row keep
 * one template; the "⋯" button is 32px (40px on a phone) plus its gap.
 */
const ROW_ACTIONS_COLUMN = "2.5rem";
/** The same four tracks in pixels, for the computed horizontal floor. */
const SELECT_COLUMN_PX = 40;
const STATUS_COLUMN_PX = 100;
const META_COLUMN_PX = 180;
const ROW_ACTIONS_COLUMN_PX = 40;
/** `.ferris-table__row` horizontal padding (`0 0.875rem`). */
const ROW_PADDING_PX = 28;
/** The Desk's table floor: below this the viewport scrolls sideways. */
const MIN_TABLE_WIDTH = 720;
/** Floor for a metadata column when the server declares no width. */
const MIN_COLUMN_WIDTH = 128;
/** A pathological value must not push the rest of the columns off screen. */
const MAX_COLUMN_WIDTH = 360;
/**
 * A phone shows one primary column at a time. Capping the measured floor keeps
 * the title (and the start of the next column) reachable without scrolling the
 * whole UUID into view first; the same cap is used by header and rows.
 */
const MOBILE_MAX_COLUMN_WIDTH = 150;
/** Horizontal breathing room around a measured value (the row owns its padding). */
const CELL_PADDING = 10;
/** Label plus the sort chevron; the arrow only appears on the active column. */
const SORT_AFFORDANCE = 20;

/**
 * Text width from a detached canvas, so measuring never forces a layout.
 * The fallback (jsdom, or a browser without 2D canvas) keeps the estimate
 * proportional to the font size; it only affects the initial column floor.
 */
let measureContext: CanvasRenderingContext2D | null | undefined;
function measureText(text: string, font: string, fontSize: number): number {
  if (measureContext === undefined) {
    measureContext =
      typeof document === "undefined"
        ? null
        : document.createElement("canvas").getContext("2d");
  }
  if (measureContext === null) {
    return text.length * fontSize * 0.58;
  }
  measureContext.font = font;
  return measureContext.measureText(text).width;
}

export interface ListTableProps {
  view: ListView;
  module: string;
  doctype: string;
  titleField: string;
  selected: ReadonlySet<string>;
  engagement: Record<string, RowEngagement>;
  likePending: boolean;
  /** Whether a filter, a quick row or the like toggle is active. */
  filtered: boolean;
  /** Whether "only my favourites" is the active filter (header heart). */
  onlyLiked: boolean;
  canCreate: boolean;
  /** `is_submittable`: paint the status track and badge only when true. */
  submittable: boolean;
  /** Effective workflow definition, when the DocType declares one. */
  workflow?: WorkflowSpec | null;
  /**
   * Called when the viewport nears the end of the loaded rows. The core guards
   * the request (nothing more, one in flight, an error on screen), so the table
   * only has to ask.
   */
  onLoadMore: () => void;
  /**
   * Incremented when the result set starts over (a filter, a search, a sort).
   * The viewport returns to the top: the old offset belonged to a prefix that
   * no longer exists.
   */
  scrollRevision: number;
  onScrollElement?: (element: HTMLDivElement) => void;
  onSort: (field: string) => void;
  onSelectAll: (selected: boolean) => void;
  onSelectRow: (name: string, selected: boolean) => void;
  onToggleLike: (name: string) => void;
  /** Toggle "only my favourites" from the header heart. */
  onToggleOnlyLiked: () => void;
  onOpen: (name: string) => void;
  onCreate: () => void;
  onClearFilters: () => void;
  /**
   * The document actions offered in every row's menu, already narrowed to
   * `row_action` + document context. An empty list paints no column at all.
   */
  rowActions?: readonly DeclaredAction[];
  /** Whether an action applies to this row (its rules); defaults to `true`. */
  rowActionEnabled?: (action: DeclaredAction, row: Row) => boolean;
  /** Run one row action; called from the row's "⋯" menu, never from a click. */
  onRowAction?: (action: DeclaredAction, row: Row) => void;
}

/** The first-load skeleton: the list surface, before `ListView` exists. */
export function ListSkeleton() {
  return (
    <div
      class="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-background"
      aria-busy="true"
    >
      <div class="flex flex-col gap-2 p-3">
        <Skeleton class="h-9 w-full" />
        <For each={Array.from({ length: 6 }, (_, index) => index)}>
          {(index) => (
            <Skeleton class={index % 3 === 0 ? "h-9 w-full" : "h-9 w-11/12"} />
          )}
        </For>
      </div>
    </div>
  );
}

/** `aria-sort` for one column, from the core's `(field, is_desc)` pair. */
export function sortDirection(view: ListView, fieldname: string): AriaSort {
  if (view.sort[0] !== fieldname) {
    return "none";
  }
  return view.sort[1] ? "descending" : "ascending";
}

export function ListTable(props: ListTableProps) {
  let scrollElement: HTMLDivElement | undefined;
  const rows = () => props.view.rows as Row[];
  const columns = () => props.view.columns;

  /**
   * One shared floor per metadata column.
   *
   * A virtual row is its own CSS grid, and so is the header. `max-content`
   * therefore resolves per grid: the header sized its tracks from the labels
   * while each row sized them from its own values, so on a phone the header
   * read `Status` above a title cell. The floor is measured once for the whole
   * table (header label and every loaded value, at their real fonts) and the
   * same `minmax(px, 1fr)` template is handed to the header and to every row.
   * The `1fr` ceiling still shares the remaining width, and because the floors
   * and the available width are identical, the tracks are identical too.
   */
  const [compactRows, setCompactRows] = createSignal(false);
  const columnWidths = createMemo(() => {
    const columnsList = columns();
    const cap = compactRows() ? MOBILE_MAX_COLUMN_WIDTH : MAX_COLUMN_WIDTH;
    if (typeof document === "undefined") {
      return columnsList.map(() => MIN_COLUMN_WIDTH);
    }
    const rootSize =
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const family = getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
    const headerSize = rootSize * 0.75;
    const cellSize = rootSize * 0.875;
    const headerFont = `500 ${headerSize}px ${family}`;
    const cellFont = `${cellSize}px ${family}`;
    return columnsList.map((column) => {
      let width =
        measureText(column.label ?? column.fieldname, headerFont, headerSize) +
        (column.sortable ? SORT_AFFORDANCE : CELL_PADDING / 2);
      for (const row of rows()) {
        const text = listCellText(column, row);
        if (text === "") {
          continue;
        }
        width = Math.max(width, measureText(text, cellFont, cellSize) + CELL_PADDING);
      }
      return Math.max(MIN_COLUMN_WIDTH, Math.min(cap, Math.ceil(width)));
    });
  });

  /** The DocType declares at least one per-row action: the "⋯" column exists. */
  const hasRowActions = (): boolean => (props.rowActions?.length ?? 0) > 0;
  /** Paint the status track when the DocType is submittable or workflow-bound. */
  const showStatus = (): boolean => props.submittable || props.workflow != null;

  const gridTemplate = createMemo(() => {
    const widths: string[] = [SELECT_COLUMN];
    for (const width of columnWidths()) {
      widths.push(`minmax(${width}px, 1fr)`);
    }
    if (showStatus()) {
      widths.push(STATUS_COLUMN);
    }
    widths.push(META_COLUMN);
    // The row-action track is appended to the same template, so the header and
    // every row keep matching tracks when the column is present.
    if (hasRowActions()) {
      widths.push(ROW_ACTIONS_COLUMN);
    }
    return widths.join(" ");
  });

  /**
   * The narrowest the grid may become before the viewport scrolls instead.
   * Virtual rows are absolutely positioned, so their width has to be set
   * explicitly or a phone would squeeze every column to a few pixels.
   *
   * The floor is computed from the same pieces the grid uses (the select and
   * meta tracks, the status track when the DocType is submittable, the measured
   * metadata floors, the row's padding and gaps) and then clamped to the Desk's
   * `min-w-[720px]`; it is not a single hardcoded number that stops matching
   * when a column is hidden.
   */
  const minWidth = createMemo(() => {
    const extra = (showStatus() ? 1 : 0) + (hasRowActions() ? 1 : 0);
    const gaps = (columns().length + 1 + extra) * 12;
    const tracks =
      SELECT_COLUMN_PX +
      (showStatus() ? STATUS_COLUMN_PX : 0) +
      META_COLUMN_PX +
      (hasRowActions() ? ROW_ACTIONS_COLUMN_PX : 0) +
      columnWidths().reduce((sum, width) => sum + width, 0);
    return `${Math.max(MIN_TABLE_WIDTH, tracks + gaps + ROW_PADDING_PX)}px`;
  });

  const virtualizer = createVirtualizer({
    get count() {
      return props.view.rows.length;
    },
    getScrollElement: () => scrollElement ?? null,
    estimateSize: () => (compactRows() ? MOBILE_ROW_HEIGHT : ROW_HEIGHT),
    overscan: 10,
  });

  // The Desk grows a row to 48px below `md` so a finger gets a real target.
  // The virtualizer positions absolutely, so the estimate has to move with the
  // viewport and the cached measurements have to be dropped.
  onSettled(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const sync = () => setCompactRows(query.matches);
    sync();
    query.addEventListener("change", sync);


    return () => query.removeEventListener("change", sync);
  });
  createTrackedEffect(() => {
    compactRows();
    virtualizer.measure();
  });

  const likeFor = (name: string): RowEngagement =>
    props.engagement[name] ?? { liked: false, likeCount: 0, commentCount: 0 };

  // Paging is a scroll: the hook owns the viewport listener, the end check and
  // the top-up of a page shorter than the box.
  createInfiniteScroll(
    () => scrollElement,
    {
      hasMore: () => props.view.has_more,
      loading: () => props.view.loading,
      loadingMore: () => props.view.loading_more,
      failed: () => props.view.error !== null,
      revision: () => props.scrollRevision,
    },
    () => props.onLoadMore(),
  );

  const skeleton = () => (
    <For each={Array.from({ length: 6 }, (_, index) => index)}>
      {(index) => (
        <TableRow columns={gridTemplate()} class="h-11" aria-hidden="true">
          <div role="cell" class="ferris-table__cell ferris-table__cell--select">
            <Skeleton class="size-4" />
          </div>
          <For each={columns()}>
            {() => (
              <div role="cell" class="ferris-table__cell">
                <Skeleton class={index % 3 === 0 ? "h-3 w-2/3" : "h-3 w-1/2"} />
              </div>
            )}
          </For>
          <Show when={showStatus()}>
            <div role="cell" class="ferris-table__cell">
              <Skeleton class="h-5 w-16" />
            </div>
          </Show>
          <div role="cell" class="ferris-table__cell">
            <Skeleton class="ms-auto h-3 w-24" />
          </div>
          <Show when={hasRowActions()}>
            <div role="cell" class="ferris-table__cell">
              <Skeleton class="ms-auto size-7" />
            </div>
          </Show>
        </TableRow>
      )}
    </For>
  );

  return (
    <div class="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-2">
      {/* The table and its empty state share one positioned box. The empty
          state is a sibling of `role="table"` (never a rowgroup), so ARIA
          keeps exactly the header and body it expects while the message is
          centred over the viewport instead of being pushed below a table that
          already fills the card. */}
      <div class="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <Table
          class="ferris-table--fill"
          aria-label={tOr("components.list.table.label", "{doctype} documents", [
            ["doctype", props.doctype],
          ])}
          aria-busy={ariaBool(props.view.loading || props.view.loading_more)}
          aria-rowcount={props.view.total + 1}
          aria-colcount={
            columns().length +
            2 +
            (showStatus() ? 1 : 0) +
            (hasRowActions() ? 1 : 0)
          }
        >
          <TableViewport
            elementRef={(element) => {
              scrollElement = element;
              props.onScrollElement?.(element);
            }}
          >
            <div
              class="ferris-table__head"
              role="rowgroup"
              style={{ "min-width": minWidth() }}
            >
              <TableRow head columns={gridTemplate()} style={{ "min-width": minWidth() }} class="min-h-[39px]!">
                <div role="columnheader" class="ferris-table__cell ferris-table__cell--select">
                  <Checkbox
                    class="max-md:size-5"
                    aria-label={
                      props.view.all_page_checked
                        ? tOr("components.list.table.deselect_all", "Deselect every loaded document")
                        : tOr("components.list.table.select_all", "Select every loaded document")
                    }
                    checked={props.view.all_page_checked}
                    disabled={props.view.rows.length === 0}
                    onCheckedChange={(checked) => props.onSelectAll(checked)}
                  />
                </div>

                {/* `For` with `keyed={false}` (the old `Index`): column objects are rebuilt on every
                    envelope, and a keyed list would replace the sort button under
                    the keyboard focus of the user who just pressed it. */}
                <For each={columns()} keyed={false}>
                  {(column) => (
                    <TableHeaderCell
                      sort={sortDirection(props.view, column().fieldname)}
                      onSort={
                        column().sortable
                          ? () => props.onSort(column().fieldname)
                          : undefined
                      }
                    >
                      {column().label}
                    </TableHeaderCell>
                  )}
                </For>

                <Show when={showStatus()}>
                  <TableHeaderCell>
                    {tOr("components.list.table.status", "Status")}
                  </TableHeaderCell>
                </Show>

                <TableHeaderCell class="text-right">
                  <span class="flex items-center justify-end gap-2">
                    {/* While the envelope is loading, the count would read
                        "0 of 0" (no rows and no total yet). A neutral label
                        keeps the header honest until the numbers exist. */}
                    <span class="font-normal tabular-nums text-muted-foreground">
                      <Show
                        when={props.view.loading}
                        fallback={tOr("components.list.table.shown_of", "{shown} of {total}", [
                          ["shown", String(props.view.rows.length)],
                          ["total", String(props.view.total)],
                        ])}
                      >
                        {tOr("common.loading", "Loading…")}
                      </Show>
                    </span>
                    {/* The "only my favourites" toggle sits where the Desk puts
                        it: in the results header, beside the row count. */}
                    <button
                      type="button"
                      class={
                        props.onlyLiked
                          ? "inline-flex size-8 items-center justify-center rounded-md text-destructive outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:size-10"
                          : "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-destructive focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:size-10"
                      }
                      aria-pressed={props.onlyLiked ? "true" : "false"}
                      aria-label={tOr("components.list.table.only_liked", "Only my favourites")}
                      title={tOr("components.list.table.only_liked", "Only my favourites")}
                      onClick={() => props.onToggleOnlyLiked()}
                    >
                      <ListIcon
                        name="heart"
                        class={props.onlyLiked ? "size-4 fill-current" : "size-4"}
                      />
                    </button>
                  </span>
                </TableHeaderCell>

                {/* The row-action column is a real header cell, so the table's
                    column count and the header/row template stay honest. It is
                    named for screen readers only: the glyph is self-describing
                    once a row exposes its own trigger. */}
                <Show when={hasRowActions()}>
                  <TableHeaderCell class="text-right">
                    <span class="sr-only">
                      {tOr("components.list.table.actions", "Actions")}
                    </span>
                  </TableHeaderCell>
                </Show>
              </TableRow>
            </div>

            <Show
              when={props.view.rows.length > 0}
              fallback={
                <Show when={props.view.loading}>
                  <div role="rowgroup">{skeleton()}</div>
                </Show>
              }
            >
              <TableBody height={virtualizer.getTotalSize()}>
                {/* `Index`, not `For`: the virtualizer returns a new item object
                    on every scroll tick, and reference keying would dispose every
                    row per frame. Indexed rows keep the DOM and update the row it
                    points at, so focus, hover and selection survive a scroll. */}
                <For each={virtualizer.getVirtualItems()} keyed={false}>
                  {(item) => {
                    const current = () => item();
                    const row = () => rows()[current().index];
                    return (
                      <Show when={row()}>
                        {(value) => {
                          const name = () => rowName(value());
                          return (
                            <ListRow
                              row={value()}
                              columns={columns()}
                              module={props.module}
                              doctype={props.doctype}
                              titleField={props.titleField}
                              selected={props.selected.has(name())}
                              engagement={likeFor(name())}
                              likePending={props.likePending}
                              submittable={props.submittable}
                              workflow={props.workflow}
                              gridTemplate={gridTemplate()}
                              minWidth={minWidth()}
                              rowIndex={current().index + 2}
                              start={current().start}
                              size={current().size}
                              onSelect={props.onSelectRow}
                              onToggleLike={props.onToggleLike}
                              onOpen={props.onOpen}
                              rowActions={props.rowActions}
                              rowActionEnabled={props.rowActionEnabled}
                              onRowAction={props.onRowAction}
                            />
                          );
                        }}
                      </Show>
                    );
                  }}
                </For>
              </TableBody>
            </Show>
          </TableViewport>
        </Table>

        {/* No rows, no request in flight and no error: the empty state takes
            the viewport's space. It is absolutely positioned below the sticky
            head so the columns and their zero count stay readable, and it
            lives outside `role="table"` so the accessibility tree keeps the
            ARIA the table declares. */}
        <Show
          when={
            props.view.rows.length === 0 &&
            !props.view.loading &&
            props.view.error === null
          }
        >
          <div
            data-slot="list-empty"
            class="pointer-events-none absolute inset-x-0 bottom-0 flex min-h-0"
            style={{ top: `${HEADER_HEIGHT_PX}px` }}
          >
            <Empty class="pointer-events-auto">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ListIcon name="inbox" class="size-5" />
                </EmptyMedia>
                <EmptyTitle>
                  {props.filtered
                    ? tOr("components.list.empty.filtered", "No results match the applied filters.")
                    : tOr("components.list.empty.none", "No documents yet.")}
                </EmptyTitle>
              </EmptyHeader>
              <EmptyContent>
                <Show when={props.canCreate}>
                  <Button onClick={props.onCreate}>
                    <ListIcon name="plus" class="size-4" />
                    {tOr("components.list.empty.create", "Create")}
                  </Button>
                </Show>
                <Show when={props.filtered}>
                  <Button variant="outline" onClick={props.onClearFilters}>
                    <ListIcon name="filter-x" class="size-4" />
                    {tOr("components.list.empty.clear_filters", "Clear filters")}
                  </Button>
                </Show>
              </EmptyContent>
            </Empty>
          </div>
        </Show>

        {/* The append is visible: the pill sits over the last rows while the
            next page is in flight, without changing the viewport's height (a
            footer that appeared and disappeared would make the rows jump). */}
        <Show when={props.view.loading_more}>
          <div
            class="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center"
            role="status"
            aria-live="polite"
          >
            <span class="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs text-muted-foreground shadow-sm">
              <span
                class="size-3 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-muted-foreground motion-reduce:animate-none"
                aria-hidden="true"
              />
              {tOr("components.list.table.loading_more", "Loading more…")}
            </span>
          </div>
        </Show>
      </div>
    </div>
  );
}
