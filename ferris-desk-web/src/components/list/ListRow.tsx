/**
 * One row of the list.
 *
 * The row is the largest click target, but every control inside it keeps its
 * own behaviour: the checkbox, the title link, the like button and the action
 * menu are all real elements, and a click landing on any of them does not open
 * the document. Enter on a focused row opens it, which is the keyboard path the
 * hosted Desk provides too.
 */

import { A } from "@solidjs/router";
import { Index, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { TableCell, TableRow } from "@/components/ui/table";
import { ListIcon } from "@/components/list/icons";
import type { RowEngagement } from "@/components/list/use-engagement";
import { docStatus, stampAge } from "@/lib/list-format";
import { displayValue } from "@/lib/list-meta";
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
  canPrint: boolean;
  onSelect: (name: string, selected: boolean) => void;
  onToggleLike: (name: string) => void;
  onPrint: (name: string) => void;
  onCopyLink: (name: string) => void;
  onOpen: (name: string) => void;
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

  const cellTextFor = (column: ListColumn): string => {
    if (column.fieldtype === "Check") {
      const value = props.row[column.fieldname];
      return value === true ? tOr("components.list.filter.yes", "Yes") : value === false ? tOr("components.list.filter.no", "No") : "";
    }
    if (column.fieldtype === "Datetime") {
      // The stored RFC 3339 stamp is unreadable in a dense list; the hosted Desk
      // shows the age and keeps the exact date in the tooltip.
      return stampAge(props.row[column.fieldname]).age;
    }
    return displayValue(column.fieldtype, props.row[column.fieldname]);
  };

  const cellTitle = (column: ListColumn): string | undefined =>
    column.fieldtype === "Datetime"
      ? stampAge(props.row[column.fieldname]).exact || undefined
      : undefined;

  return (
    <TableRow
      virtual
      columns={props.gridTemplate}
      selected={props.selected}
      aria-rowindex={props.rowIndex}
      role="row"
      tabindex={0}
      aria-label={rowLabel()}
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
          aria-label={tOr("components.list.row.select", "Select {name}", [["name", name()]])}
          checked={props.selected}
          disabled={name() === ""}
          onChange={(event) => props.onSelect(name(), event.currentTarget.checked)}
        />
      </div>

      {/* `Index`, not `For`: hiding a column dispatches `ToggleColumn` without
          reloading, so the cells must follow `props.columns` — but the column
          objects are rebuilt on every envelope, and a keyed `For` would throw
          the cells (and any focus inside them) away each time. */}
      <Index each={props.columns}>
        {(column) => (
          <TableCell>
            <Show
              when={column().fieldname === props.titleField || column().fieldname === "name"}
              fallback={<span title={cellTitle(column())}>{cellTextFor(column())}</span>}
            >
              <Show when={name() !== ""} fallback={<span>—</span>}>
                <A class="ferris-table__link" href={href()} title={cellTitle(column())}>
                  {cellTextFor(column())}
                </A>
              </Show>
            </Show>
          </TableCell>
        )}
      </Index>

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
          <span class="hidden text-xs tabular-nums text-muted-foreground sm:inline" title={age().exact}>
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
            aria-pressed={props.engagement.liked}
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
            <ListIcon
              name="heart"
              class={props.engagement.liked ? "size-3.5 fill-current" : "size-3.5"}
            />
            <span class="tabular-nums">{props.engagement.likeCount}</span>
          </button>

          <span data-row-action="true" onClick={(event) => event.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger
                class="h-7! w-7! justify-center border-0! bg-transparent! p-0! text-muted-foreground hover:bg-muted! max-md:h-10! max-md:w-10!"
                aria-label={tOr("components.list.row.actions", "Actions for {name}", [
                  ["name", name()],
                ])}
              >
                <ListIcon name="more" class="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem href={href()}>
                  <ListIcon name="external" class="size-4" />
                  {tOr("components.list.row.open", "Open {name}", [["name", name()]])}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => props.onCopyLink(name())}>
                  <ListIcon name="copy" class="size-4" />
                  {tOr("components.list.row.copy_link", "Copy link")}
                </DropdownMenuItem>
                <Show when={props.canPrint}>
                  <DropdownMenuItem onSelect={() => props.onPrint(name())}>
                    <ListIcon name="printer" class="size-4" />
                    {tOr("views.common.print", "Print")}
                  </DropdownMenuItem>
                </Show>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </div>
      </TableCell>
    </TableRow>
  );
}
