
/**
 * The board: columns in a single row.
 *
 * On a phone the row is a swipeable carousel (`snap-x snap-mandatory`, one
 * column per snap point); from `sm` up it is the grid the Desk draws (two,
 * three and four columns), so a board with a handful of values reads as a
 * board instead of a strip that scrolls out of view.
 *
 * Paging is one control for the whole board: the list endpoint pages the
 * query, not a column, so a "load more" per column would fire the same request
 * as many times as there are columns. The per-column badge is the column's
 * loaded count; the page size and total are reported once, under the grid.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { KanbanColumn as Column, KanbanGroupSpec } from "@/lib/collection-kanban";
import type { MetaField } from "@/lib/collection-meta";

import { KanbanColumn } from "./KanbanColumn";

export interface KanbanBoardProps {
  module: string;
  doctype: string;
  titleField: string;
  spec: KanbanGroupSpec;
  columns: Column[];
  cardFields: MetaField[];
  moving: string | null;
  busy: boolean;
  dragging: string | null;
  over: string | null;
  hasMore: boolean;
  loadingMore: boolean;
  onMove: (name: string, target: string) => void;
  onDragStart: (name: string) => void;
  onDragEnd: () => void;
  onDragOver: (key: string | null) => void;
  onDrop: (name: string, target: string) => void;
  onLoadMore: () => void;
}

export function KanbanBoard(props: KanbanBoardProps) {
  const keys = () => props.columns.map((column) => column.key);

  return (
    <div class="flex flex-col gap-2">
      <div
        class="flex snap-x snap-mandatory items-start gap-3 overflow-x-auto pb-2 sm:grid sm:grid-cols-2 sm:overflow-visible sm:pb-0 lg:grid-cols-3 xl:grid-cols-4"
        role="group"
        aria-label={tOr("views.kanban.board", "{doctype} board", [["doctype", props.doctype]])}
        tabindex="0"
      >
        <For each={props.columns}>
          {(column) => (
            <KanbanColumn
              module={props.module}
              doctype={props.doctype}
              titleField={props.titleField}
              spec={props.spec}
              column={column}
              keys={keys()}
              cardFields={props.cardFields}
              moving={props.moving}
              busy={props.busy}
              dragging={props.dragging}
              over={props.over === column.key}
              onMove={props.onMove}
              onDragStart={props.onDragStart}
              onDragEnd={props.onDragEnd}
              onDragOver={props.onDragOver}
              onDrop={props.onDrop}
            />
          )}
        </For>
      </div>

      <Show when={props.hasMore}>
        <div class="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            disabled={props.loadingMore}
            onClick={() => props.onLoadMore()}
          >
            {props.loadingMore
              ? tOr("common.loading", "Loading…")
              : tOr("views.kanban.load_more", "Load more")}
          </Button>
        </div>
      </Show>
    </div>
  );
}

/** The first paint of a board: four column shells, no invented cards. */
export function KanbanSkeleton() {
  return (
    <div
      class="grid grid-cols-1 items-start gap-3 pb-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      aria-hidden="true"
    >
      <For each={[0, 1, 2, 3]}>
        {() => (
          <div class="flex w-full min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2">
            <Skeleton class="h-4 w-24" />
            <Skeleton class="h-16 w-full" />
            <Skeleton class="h-16 w-full" />
          </div>
        )}
      </For>
    </div>
  );
}

export interface KanbanMessagesProps {
  /** Shown under the title while the first page is on its way. */
  loading: boolean;
}

/** The page's `aria-busy` status line, so a slow board is never silent. */
export function KanbanStatus(props: KanbanMessagesProps) {
  return (
    <Show when={props.loading}>
      <p class="text-xs text-muted-foreground" role="status">
        {tOr("common.loading", "Loading…")}
      </p>
    </Show>
  );
}
