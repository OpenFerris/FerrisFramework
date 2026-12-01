
/**
 * One kanban column: a drop target, its cards and its count.
 *
 * The count is the number of **loaded** cards, not the server's total for that
 * value (the list endpoint answers per query, not per column). The board shows
 * the query's total and its single "load more" control below the columns, so
 * the two numbers never pretend to be the same thing.
 *
 * The column is a region named by its heading (`aria-labelledby`), which is
 * what gives each card's "current column" an announcement. The deprecated
 * `aria-dropeffect` is gone: every move is also a button on the card, so drag
 * is an enhancement, never the only path.
 */

import { createUniqueId, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Badge } from "@/components/ui/badge";
import {
  columnLabel,
  EMPTY_COLUMN,
  neighbour,
  type KanbanColumn as Column,
  type KanbanGroupSpec,
} from "@/lib/collection-kanban";
import { displayValue, fieldLabel, type MetaField } from "@/lib/collection-meta";
import { asRow, type Row } from "@/lib/rows";

import { KanbanCard, type KanbanCardDetail } from "./KanbanCard";

export interface KanbanColumnProps {
  module: string;
  doctype: string;
  titleField: string;
  spec: KanbanGroupSpec;
  column: Column;
  /** Every column key, in board order, for the card's neighbouring arrows. */
  keys: string[];
  cardFields: MetaField[];
  /** The card whose move is in flight, and whether any move is in flight. */
  moving: string | null;
  busy: boolean;
  /**
   * The card being dragged. Drag is pointer-only chrome; the deprecated ARIA
   * drag attributes are not published from it (the move buttons are the
   * accessible path), so the column keeps the prop for the board without
   * reading it.
   */
  dragging: string | null;
  over: boolean;
  onMove: (name: string, target: string) => void;
  onDragStart: (name: string) => void;
  onDragEnd: () => void;
  onDragOver: (key: string | null) => void;
  onDrop: (name: string, target: string) => void;
}

export function KanbanColumn(props: KanbanColumnProps) {
  const headingId = createUniqueId();
  const cards = () => props.column.cards.map(asRow);
  // The arrows walk the declared columns only: the empty column is a drop
  // target, but the Desk's `neighbour` never makes it the next declared value.
  // A card already in the empty column keeps an arrow back into the board.
  const moveKeys = () =>
    props.column.key === EMPTY_COLUMN
      ? props.keys
      : props.keys.filter((key) => key !== EMPTY_COLUMN);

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
      const raw = row[field.fieldname];
      // A boolean is the one value the pure reader leaves to the caller; the
      // catalogue decides the word, so English says Yes/No and Spanish Sí/No.
      const value =
        field.fieldtype === "Check" && typeof raw === "boolean"
          ? raw
            ? tOr("components.list.filter.yes", "Yes")
            : tOr("components.list.filter.no", "No")
          : displayValue(raw).trim();
      if (value !== "") {
        details.push({ label: fieldLabel(field), value });
      }
    }
    return details;
  };

  return (
    <section
      class="w-72 min-w-0 shrink-0 snap-start sm:w-full"
      aria-labelledby={headingId}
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
        class={["flex flex-col gap-2 rounded-lg border border-border bg-muted/40", { "ring-2 ring-ring/50 ring-inset": props.over }]}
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
                    column={columnLabel(props.column.key)}
                    creation={displayValue(row["creation"]).slice(0, 10)}
                    details={detailsOf(row)}
                    prev={neighbour(props.column.key, moveKeys(), false)}
                    next={neighbour(props.column.key, moveKeys(), true)}
                    movable={props.spec.movable}
                    moving={props.moving === name()}
                    busy={props.busy}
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
      </div>
    </section>
  );
}
