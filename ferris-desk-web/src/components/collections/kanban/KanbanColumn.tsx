/**
 * One kanban column: a drop target, its cards, its count and its "load more".
 *
 * The count is the number of **loaded** cards, not the server's total for that
 * value (the list endpoint answers per query, not per column). The subtitle on
 * the page shows the query's total, so the two numbers never pretend to be the
 * same thing.
 */

import { createUniqueId, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { columnLabel, type KanbanColumn as Column, type KanbanGroupSpec } from "@/lib/collection-kanban";
import { displayValue, fieldLabel, type MetaField } from "@/lib/collection-meta";
import { asRow, type Row } from "@/lib/rows";

import { KanbanCard, type KanbanCardDetail } from "./KanbanCard";

export interface KanbanColumnProps {
  module: string;
  doctype: string;
  titleField: string;
  spec: KanbanGroupSpec;
  column: Column;
  /** Every column key, for the keyboard move menu. */
  keys: string[];
  cardFields: MetaField[];
  moving: string | null;
  dragging: string | null;
  over: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onMove: (name: string, target: string) => void;
  onDragStart: (name: string) => void;
  onDragEnd: () => void;
  onDragOver: (key: string | null) => void;
  onDrop: (name: string, target: string) => void;
  onLoadMore: () => void;
}

export function KanbanColumn(props: KanbanColumnProps) {
  const headingId = createUniqueId();
  const targets = () => props.keys.filter((key) => key !== props.column.key);
  const cards = () => props.column.cards.map(asRow);

  const detailsOf = (row: Row): KanbanCardDetail[] => {
    const details: KanbanCardDetail[] = [];
    for (const field of props.cardFields) {
      if (
        field.fieldname === props.titleField ||
        field.fieldname === "name" ||
        field.fieldname === "creation"
      ) {
        continue;
      }
      const value = displayValue(row[field.fieldname]).trim();
      if (value !== "") {
        details.push({ label: fieldLabel(field), value });
      }
    }
    return details;
  };

  return (
    <section
      class="w-72 shrink-0 snap-start"
      aria-labelledby={headingId}
      aria-dropeffect={props.spec.movable ? "move" : "none"}
      data-column={props.column.key}
      onDragOver={(event) => {
        if (!props.spec.movable) {
          return;
        }
        // `preventDefault` is what makes the element a drop target at all.
        event.preventDefault();
        if (event.dataTransfer !== null) {
          event.dataTransfer.dropEffect = "move";
        }
        props.onDragOver(props.column.key);
      }}
      onDragLeave={(event) => {
        // Moving between the column's own children fires dragleave too; only a
        // pointer that actually left the section clears the drop highlight.
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) {
          return;
        }
        props.onDragOver(null);
      }}
      onDrop={(event) => {
        event.preventDefault();
        props.onDragOver(null);
        const name = event.dataTransfer?.getData("text/plain") ?? "";
        if (name !== "" && props.spec.movable) {
          props.onDrop(name, props.column.key);
        }
      }}
    >
      <div
        class="flex flex-col gap-2 rounded-lg border border-border bg-muted/40"
        classList={{ "ring-2 ring-ring/50 ring-inset": props.over }}
      >
        <div class="flex min-w-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <h2 class="truncate text-sm font-medium text-foreground" id={headingId}>
            {columnLabel(props.column.key)}
          </h2>
          <Badge
            variant="secondary"
            size="sm"
            aria-label={tOr("views.common.documents", "{count} documents", [
              ["count", String(props.column.cards.length)],
            ])}
          >
            {props.column.cards.length}
          </Badge>
        </div>

        <ul class="flex min-h-24 flex-col gap-2 p-2" role="list">
          <For each={cards()}>
            {(row) => {
              const name = () => (typeof row["name"] === "string" ? row["name"] : "");
              return (
                <Show when={name() !== ""}>
                  <KanbanCard
                    module={props.module}
                    doctype={props.doctype}
                    name={name()}
                    title={displayValue(row[props.titleField]).trim() || name()}
                    creation={displayValue(row["creation"]).slice(0, 10)}
                    details={detailsOf(row)}
                    targets={targets()}
                    movable={props.spec.movable}
                    moving={props.moving === name()}
                    grabbed={props.dragging === name()}
                    onDragStart={props.onDragStart}
                    onDragEnd={props.onDragEnd}
                    onMove={props.onMove}
                  />
                </Show>
              );
            }}
          </For>
          <Show when={props.column.cards.length === 0}>
            <li class="rounded-md border border-dashed border-border px-2 py-3 text-center text-xs text-muted-foreground">
              {tOr("views.common.no_documents", "No documents")}
            </li>
          </Show>
        </ul>

        <div class="flex flex-wrap items-center justify-end gap-2 border-t border-border px-3 py-2">
          <Show when={props.hasMore}>
            <Button
              variant="ghost"
              size="sm"
              disabled={props.loadingMore}
              onClick={() => props.onLoadMore()}
            >
              {props.loadingMore ? `${tOr("common.loading", "Loading…")}` : "Load more"}
            </Button>
          </Show>
          <Show when={!props.hasMore && props.column.cards.length > 0}>
            <span class="text-xs text-muted-foreground">
              {tOr("views.common.documents", "{count} documents", [
                ["count", String(props.column.cards.length)],
              ])}
            </span>
          </Show>
        </div>
      </div>
    </section>
  );
}
