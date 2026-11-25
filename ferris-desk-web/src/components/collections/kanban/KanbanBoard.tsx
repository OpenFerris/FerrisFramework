/**
 * The board: columns in a single horizontally scrollable, snapping row.
 *
 * On a phone the row is a swipeable carousel (`snap-x snap-mandatory`, one
 * column per snap point); from `md` up the same columns simply overflow the
 * container, which is still the honest layout for a board with many values.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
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
    <div
      class="flex snap-x snap-mandatory items-start gap-3 overflow-x-auto pb-2"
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
            dragging={props.dragging}
            over={props.over === column.key}
            hasMore={props.hasMore}
            loadingMore={props.loadingMore}
            onMove={props.onMove}
            onDragStart={props.onDragStart}
            onDragEnd={props.onDragEnd}
            onDragOver={props.onDragOver}
            onDrop={props.onDrop}
            onLoadMore={props.onLoadMore}
          />
        )}
      </For>
    </div>
  );
}

/** The first paint of a board: four column shells, no invented cards. */
export function KanbanSkeleton() {
  return (
    <div class="flex items-start gap-3 overflow-hidden pb-2" aria-hidden="true">
      <For each={[0, 1, 2, 3]}>
        {() => (
          <div class="flex w-72 shrink-0 flex-col gap-2 rounded-lg border border-border bg-muted/40 p-2">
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
