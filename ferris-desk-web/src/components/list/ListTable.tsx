/**
 * The virtualized result table.
 *
 * The header stays outside the virtual window; only the rows around the
 * viewport exist in the DOM. The infinite scroll trigger is the virtual window
 * itself: when its end gets within four rows of the loaded prefix, the page is
 * asked for the next one. The explicit "Load more" button in the footer is the
 * keyboard path to the same command.
 *
 * Loading, empty and error are three different states and are drawn as three
 * different things: a skeleton keeps the table's shape, the empty state says
 * whether the doctype has no documents or the filters matched none, and the
 * error banner belongs to the page (it also covers metadata failures).
 */

import { createEffect, createMemo, For, Index, Show } from "solid-js";
import { createVirtualizer } from "@tanstack/solid-virtual";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHeaderCell,
  TableRow,
  TableViewport,
  type AriaSort,
} from "@/components/ui/table";
import { ListIcon } from "@/components/list/icons";
import { ListRow } from "@/components/list/ListRow";
import type { RowEngagement } from "@/components/list/use-engagement";
import { safeWidth, rowName, type Row } from "@/lib/rows";
import type { ListView } from "@/types/bridge";

const ROW_HEIGHT = 44;
const SELECT_COLUMN = "2.5rem";
const STATUS_COLUMN = "7rem";
const META_COLUMN = "12rem";
const LOAD_MORE_THRESHOLD = 4;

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
  canCreate: boolean;
  canPrint: boolean;
  /** Called when the viewport gets close to the end of the loaded prefix. */
  onNearEnd: () => void;
  onScrollElement?: (element: HTMLDivElement) => void;
  onSort: (field: string) => void;
  onSelectAll: (selected: boolean) => void;
  onSelectRow: (name: string, selected: boolean) => void;
  onToggleLike: (name: string) => void;
  onPrint: (name: string) => void;
  onCopyLink: (name: string) => void;
  onOpen: (name: string) => void;
  onCreate: () => void;
  onClearFilters: () => void;
  onLoadMore: () => void;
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

  const gridTemplate = createMemo(() => {
    const widths: string[] = [SELECT_COLUMN];
    for (const column of columns()) {
      widths.push(safeWidth(column.width));
    }
    widths.push(STATUS_COLUMN, META_COLUMN);
    return widths.join(" ");
  });

  /**
   * The narrowest the grid may become before the viewport scrolls instead.
   * Virtual rows are absolutely positioned, so their width has to be set
   * explicitly or a phone would squeeze every column to a few pixels.
   */
  const minWidth = createMemo(
    () => `${(1 + columns().length) * 8 + 2.5 + 7 + 12}rem`,
  );

  const virtualizer = createVirtualizer({
    get count() {
      return props.view.rows.length;
    },
    getScrollElement: () => scrollElement ?? null,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });

  // One trigger for the next page: the window's end, not a scroll listener.
  createEffect(() => {
    const items = virtualizer.getVirtualItems();
    const last = items[items.length - 1];
    if (last === undefined) {
      return;
    }
    const loaded = props.view.rows.length;
    if (
      !props.view.loading &&
      !props.view.loading_more &&
      props.view.has_more &&
      last.index + LOAD_MORE_THRESHOLD >= loaded
    ) {
      props.onNearEnd();
    }
  });

  const likeFor = (name: string): RowEngagement =>
    props.engagement[name] ?? { liked: false, likeCount: 0, commentCount: 0 };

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
          <div role="cell" class="ferris-table__cell">
            <Skeleton class="h-5 w-16" />
          </div>
          <div role="cell" class="ferris-table__cell">
            <Skeleton class="ms-auto h-3 w-24" />
          </div>
        </TableRow>
      )}
    </For>
  );

  return (
    <div class="flex min-w-0 flex-col gap-2">
      <Table
        aria-label={tOr("components.list.table.label", "{doctype} documents", [
          ["doctype", props.doctype],
        ])}
        aria-busy={props.view.loading}
        aria-rowcount={props.view.total + 1}
        aria-colcount={columns().length + 3}
      >
        <TableViewport
          elementRef={(element) => {
            scrollElement = element;
            props.onScrollElement?.(element);
          }}
        >
          <div class="ferris-table__head" role="rowgroup">
            <TableRow head columns={gridTemplate()} style={{ "min-width": minWidth() }}>
              <div role="columnheader" class="ferris-table__cell ferris-table__cell--select">
                <Checkbox
                  aria-label={
                    props.view.all_page_checked
                      ? tOr("components.list.table.deselect_all", "Deselect every loaded document")
                      : tOr("components.list.table.select_all", "Select every loaded document")
                  }
                  checked={props.view.all_page_checked}
                  disabled={props.view.rows.length === 0}
                  onChange={(event) => props.onSelectAll(event.currentTarget.checked)}
                />
              </div>

              {/* `Index`, not `For`: column objects are rebuilt on every
                  envelope, and a keyed list would replace the sort button under
                  the keyboard focus of the user who just pressed it. */}
              <Index each={columns()}>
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
              </Index>

              <TableHeaderCell>
                {tOr("components.list.table.status", "Status")}
              </TableHeaderCell>

              <TableHeaderCell class="text-right">
                <span class="font-normal text-muted-foreground">
                  {tOr("components.list.table.shown_of", "{shown} of {total}", [
                    ["shown", String(props.view.rows.length)],
                    ["total", String(props.view.total)],
                  ])}
                </span>
              </TableHeaderCell>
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
              <For each={virtualizer.getVirtualItems()}>
                {(item) => {
                  const row = () => rows()[item.index];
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
                            gridTemplate={gridTemplate()}
                            minWidth={minWidth()}
                            rowIndex={item.index + 2}
                            start={item.start}
                            size={item.size}
                            canPrint={props.canPrint}
                            onSelect={props.onSelectRow}
                            onToggleLike={props.onToggleLike}
                            onPrint={props.onPrint}
                            onCopyLink={props.onCopyLink}
                            onOpen={props.onOpen}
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

        <TableFooter>
          <span>
            {tOr("components.list.table.shown_of", "{shown} of {total}", [
              ["shown", String(props.view.rows.length)],
              ["total", String(props.view.total)],
            ])}{" "}
            {tOr("components.list.table.loaded", "loaded")}
          </span>
          <Show when={props.view.has_more}>
            <Button
              variant="outline"
              size="sm"
              disabled={props.view.loading_more}
              onClick={props.onLoadMore}
            >
              {props.view.loading_more
                ? tOr("components.list.table.loading_more", "Loading more…")
                : tOr("components.list.table.load_more", "Load more")}
            </Button>
          </Show>
        </TableFooter>
      </Table>

      <Show when={props.view.rows.length === 0 && !props.view.loading && props.view.error === null}>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ListIcon name={props.filtered ? "filter" : "file"} class="size-5" />
            </EmptyMedia>
            <EmptyTitle>
              {props.filtered
                ? tOr("components.list.empty.filtered", "No results match the applied filters.")
                : tOr("components.list.empty.none", "No documents yet.")}
            </EmptyTitle>
            <EmptyDescription>
              {props.filtered
                ? tOr(
                    "components.list.empty.filtered_hint",
                    "Clear the filters to see the whole list.",
                  )
                : tOr(
                    "components.list.empty.none_hint",
                    "Create the first document to get started.",
                  )}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Show when={props.filtered}>
              <Button variant="outline" onClick={props.onClearFilters}>
                {tOr("components.list.empty.clear_filters", "Clear filters")}
              </Button>
            </Show>
            <Show when={!props.filtered && props.canCreate}>
              <Button onClick={props.onCreate}>
                <ListIcon name="plus" class="size-4" />
                {tOr("components.list.empty.create", "Create")}
              </Button>
            </Show>
          </EmptyContent>
        </Empty>
      </Show>
    </div>
  );
}
