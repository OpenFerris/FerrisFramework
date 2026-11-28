
import { ariaBool } from "@/lib/aria";
/**
 * One row of the list.
 *
 * The row is the largest click target, but every control inside it keeps its
 * own behaviour: the checkbox and the like button are real elements, and a
 * click landing on either does not open the document. The title link and
 * Enter on a focused row are the keyboard paths the hosted Desk provides too.
 * The row carries no extra "⋯" menu: the reference row has none.
 */


import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/input";
import { TableCell, TableRow } from "@/components/ui/table";
import { ListIcon } from "@/components/list/icons";
import { UserName } from "@/components/form/UserName";
import type { RowEngagement } from "@/components/list/use-engagement";
import { docStatus, stampAge } from "@/lib/list-format";
import { displayValue, isUserField } from "@/lib/list-meta";
import { documentPath, rowName, type Row } from "@/lib/rows";
import type { ListColumn } from "@/types/bridge";

export interface ListRowProps {
  row: Row;
  columns: readonly ListColumn[];
  module: string;
  doctype: string;
  /** The field that titles the document (`title_field`, search field, `name`). */
  titleField: string;
  selected: boolean;
  engagement: RowEngagement;
  likePending: boolean;
  gridTemplate: string;
  /** The grid's floor width; below it the viewport scrolls horizontally. */
  minWidth: string;
  /** 1-based row index including the header, so `aria-rowindex` is honest. */
  rowIndex: number;
  /** Virtualizer placement. */
  start: number;
  size: number;
  onSelect: (name: string, selected: boolean) => void;
  onToggleLike: (name: string) => void;
  onOpen: (name: string) => void;
}

/**
 * The text one metadata cell draws, shared with the table header so both can
 * compute the same column floor. A virtualized row is its own grid: without a
 * shared, content-derived width the header and every row would size
 * `max-content` independently and their columns would drift apart on a phone.
 */
export function listCellText(column: ListColumn, row: Row): string {
  if (column.fieldtype === "Check") {
    const value = row[column.fieldname];
    // The reference hardcodes `Sí`/`No` in `display_value`; the catalogue is
    // the locale-aware rule, so English shows Yes/No and Spanish Sí/No.
    if (value === true) {
      return tOr("components.list.filter.yes", "Yes");
    }
    if (value === false) {
      return tOr("components.list.filter.no", "No");
    }
    return "";
  }
  if (column.fieldtype === "Datetime") {
    // The stored RFC 3339 stamp is unreadable in a dense list; the hosted Desk
    // shows the age and keeps the exact date in the tooltip.
    return stampAge(row[column.fieldname]).age;
  }
  return displayValue(column.fieldtype, row[column.fieldname]);
}

/** Whether a click landed on a control rather than on the row surface. */
function interactiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return true;
  }
  return target.closest("a, button, input, select, textarea, label, [data-row-action]") !== null;
}

export function ListRow(props: ListRowProps) {
  const name = () => rowName(props.row);
  const href = () => documentPath(props.module, props.doctype, name());
  const age = () => stampAge(props.row["modified"]);
  const status = () => docStatus(props.row["docstatus"]);
  const rowLabel = () =>
    tOr("components.list.row.open", "Open {name}", [["name", name()]]);

  const open = (): void => {
    if (name() !== "") {
      props.onOpen(name());
    }
  };

  const cellTextFor = (column: ListColumn): string =>
    listCellText(column, props.row);

  const cellTitle = (column: ListColumn): string | undefined =>
    column.fieldtype === "Datetime"
      ? stampAge(props.row[column.fieldname]).exact || undefined
      : cellTextFor(column) || undefined;

  return (
    <TableRow
      virtual
      columns={props.gridTemplate}
      selected={props.selected}
      aria-rowindex={props.rowIndex}
      role="row"
      tabindex={0}
      aria-label={rowLabel()}
      data-row-url={href()}
      data-state={props.selected ? "selected" : "unselected"}
      class="cursor-pointer outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      style={{
        transform: `translateY(${props.start}px)`,
        height: `${props.size}px`,
        "min-width": props.minWidth,
      }}
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
          return;
        }
        if (interactiveTarget(event.target)) {
          return;
        }
        open();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || interactiveTarget(event.target)) {
          return;
        }
        event.preventDefault();
        open();
      }}
    >
      <div role="cell" class="ferris-table__cell ferris-table__cell--select">
        <Checkbox
          class="max-md:size-5"
          aria-label={tOr("components.list.row.select", "Select {name}", [["name", name()]])}
          checked={props.selected}
          disabled={name() === ""}
          onCheckedChange={(checked) => props.onSelect(name(), checked)}
        />
      </div>

      {/* `For` with `keyed={false}` (the old `Index`): hiding a column dispatches `ToggleColumn` without
          reloading, so the cells must follow `props.columns` — but the column
          objects are rebuilt on every envelope, and a keyed `For` would throw
          the cells (and any focus inside them) away each time. */}
      <For each={props.columns} keyed={false}>
        {(column) => {
          return (
            <TableCell>
              <Show
                when={column().fieldtype === "Datetime"}
                fallback={
                  <Show
                    when={isUserField(column().fieldname) && cellTextFor(column()) !== ""}
                    fallback={
                      <Show
                        when={
                          column().fieldname === props.titleField &&
                          column().fieldname !== "name"
                        }
                        fallback={
                          <span title={cellTitle(column())}>{cellTextFor(column())}</span>
                        }
                      >
                        <Show when={name() !== ""} fallback={<span>—</span>}>
                          <a
                            class="ferris-table__link"
                            href={href()}
                            title={cellTitle(column())}
                          >
                            {cellTextFor(column())}
                          </a>
                        </Show>
                      </Show>
                    }
                  >
                    <UserName id={cellTextFor(column())} />
                  </Show>
                }
              >
                <span title={cellTitle(column())}>{cellTextFor(column())}</span>
              </Show>
            </TableCell>
          );
        }}
      </For>

      <TableCell>
        <Badge
          variant={
            status() === "submitted" ? "success" : status() === "cancelled" ? "destructive" : "secondary"
          }
        >
          {status() === "submitted"
            ? tOr("components.list.status.submitted", "Submitted")
            : status() === "cancelled"
              ? tOr("components.list.status.cancelled", "Cancelled")
              : tOr("components.list.status.draft", "Draft")}
        </Badge>
      </TableCell>

      <TableCell class="whitespace-nowrap">
        <div class="flex items-center justify-end gap-2 sm:gap-3">
          <span class="text-xs tabular-nums text-muted-foreground" title={age().exact}>
            {age().age}
          </span>

          <span
            class={
              props.engagement.commentCount > 0
                ? "inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground"
                : "inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground/50"
            }
            title={tOr("components.list.row.comments", "{count} comments", [
              ["count", String(props.engagement.commentCount)],
            ])}
          >
            <ListIcon name="message" class="size-3.5" />
            <span>{props.engagement.commentCount}</span>
            <span class="sr-only">
              {tOr("components.list.row.comments", "{count} comments", [
                ["count", String(props.engagement.commentCount)],
              ])}
            </span>
          </span>

          <button
            type="button"
            class={`inline-flex items-center gap-1 rounded-md text-xs tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:size-10 max-md:justify-center ${
              props.engagement.liked
                ? "text-destructive"
                : "text-muted-foreground hover:text-destructive"
            }`}
            aria-pressed={ariaBool(props.engagement.liked)}
            aria-label={
              props.engagement.liked
                ? tOr("components.list.row.unfavorite", "Remove {name} from favourites", [
                    ["name", name()],
                  ])
                : tOr("components.list.row.favorite", "Add {name} to favourites", [
                    ["name", name()],
                  ])
            }
            disabled={props.likePending}
            onClick={() => props.onToggleLike(name())}
          >
            {/* The Desk's row heart carries the state, not the aggregate
                count: the number is a column of its own in engagement views,
                and repeating it here made the meta cell wider than the
                reference. */}
            <ListIcon
              name="heart"
              class={props.engagement.liked ? "size-3.5 fill-current" : "size-3.5"}
            />
          </button>
        </div>
      </TableCell>
    </TableRow>
  );
}
