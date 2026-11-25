/**
 * The list toolbar: quick filters, the advanced builder, ordering, columns,
 * the like filter, export and "save view".
 *
 * Everything here dispatches a command; nothing filters, sorts or exports in
 * the browser except the CSV itself, which is built from the rows the core
 * already loaded (the engine has no list export route).
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown";
import { ColumnPicker } from "@/components/list/ColumnPicker";
import { FilterBuilder } from "@/components/list/FilterBuilder";
import { ListIcon } from "@/components/list/icons";
import { OrderBy } from "@/components/list/OrderBy";
import { QuickFilters } from "@/components/list/QuickFilters";
import type { ListMetaField } from "@/lib/list-meta";
import type { ListColumn, ListFilter, ListView } from "@/types/bridge";

export interface ListToolbarProps {
  view: ListView;
  /** Every column the metadata declares (the picker's universe). */
  allColumns: readonly ListColumn[];
  /** Advanced filters as the page last applied them. */
  filters: readonly ListFilter[];
  /** Quick filters as the page last applied them. */
  quickFilters: readonly ListFilter[];
  /** Fields the quick rows seed from. */
  quickFields: readonly ListMetaField[];
  /** Fields the advanced builder may target. */
  filterFields: readonly ListMetaField[];
  /** Whether "only my favourites" is on (the core does not echo it). */
  onlyLiked: boolean;
  onApplyFilters: (filters: ListFilter[]) => void;
  onClearFilters: () => void;
  onQuickFilters: (filters: ListFilter[]) => void;
  onToggleOnlyLiked: () => void;
  onSort: (field: string, desc: boolean) => void;
  onToggleColumn: (fieldname: string, visible: boolean) => void;
  onResetColumns: () => void;
  onExportPage: () => void;
  onExportSelection: () => void;
  onReload: () => void;
  onSaveView: () => void;
}

export function ListToolbar(props: ListToolbarProps) {
  const sortable = () => props.allColumns.filter((column) => column.sortable);
  const shown = () => `${props.view.rows.length} of ${props.view.total}`;

  return (
    <div class="flex min-w-0 flex-col gap-2">
      <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <QuickFilters
          fields={props.quickFields}
          filters={props.quickFilters}
          onChange={props.onQuickFilters}
        />

        <div class="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:shrink-0 sm:justify-end">
          <FilterBuilder
            filters={props.filters}
            fields={props.filterFields}
            onApply={props.onApplyFilters}
            onClear={props.onClearFilters}
          />

          <OrderBy
            sort={props.view.sort}
            fields={sortable()}
            onSort={props.onSort}
          />

          <ColumnPicker
            all={props.allColumns}
            visible={props.view.columns}
            onToggle={props.onToggleColumn}
            onReset={props.onResetColumns}
          />

          <Button
            variant={props.onlyLiked ? "secondary" : "outline"}
            size="icon-sm"
            aria-pressed={props.onlyLiked}
            aria-label={tOr("components.list.table.only_liked", "Only my favourites")}
            title={tOr("components.list.table.only_liked", "Only my favourites")}
            onClick={props.onToggleOnlyLiked}
          >
            <ListIcon name="heart" class={props.onlyLiked ? "size-4 fill-current" : "size-4"} />
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger
              class="h-8! gap-1.5 px-2.5! text-sm max-md:h-10!"
              aria-label={tOr("views.list.export", "Export")}
              title={tOr("views.list.export", "Export")}
            >
              <ListIcon name="download" class="size-4" />
              <span class="hidden sm:inline">{tOr("views.list.export", "Export")}</span>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem disabled={props.view.rows.length === 0} onSelect={props.onExportPage}>
                <ListIcon name="download" class="size-4" />
                {tOr("views.list.export_page", "Export page")}
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={props.view.selection_count === 0}
                onSelect={props.onExportSelection}
              >
                <ListIcon name="download" class="size-4" />
                {tOr("views.list.export_selection", "Export selection")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            variant="outline"
            size="icon-sm"
            aria-label={tOr("components.list.view.save", "Save current view")}
            title={tOr("components.list.view.save", "Save current view")}
            onClick={props.onSaveView}
          >
            <ListIcon name="save" class="size-4" />
          </Button>

          <Button
            variant="outline"
            size="icon-sm"
            aria-label={tOr("views.common.reload", "Reload")}
            title={tOr("views.common.reload", "Reload")}
            onClick={props.onReload}
          >
            <ListIcon name="refresh" class="size-4" />
          </Button>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span role="status">
          {shown()} {tOr("components.list.table.loaded", "loaded")}
          <Show when={props.view.loading_more}> · {tOr("components.list.table.loading_more", "Loading more…")}</Show>
        </span>
        <Show when={props.view.loading}>
          <span>· {tOr("common.loading", "Loading…")}</span>
        </Show>
      </div>
    </div>
  );
}

export interface SelectionBarProps {
  count: number;
  running: boolean;
  onClear: () => void;
  onDelete: () => void;
}

/** The "N selected" bar; it disappears when the core's selection is empty. */
export function SelectionBar(props: SelectionBarProps) {
  return (
    <Show when={props.count > 0}>
      <div
        class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm"
        role="status"
      >
        <span>
          {tOr("components.list.selection.count", "{count} selected", [
            ["count", String(props.count)],
          ])}
          <Show when={props.running}> · {tOr("views.list.deleting", "deleting…")}</Show>
        </span>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="ghost" size="sm" onClick={props.onClear}>
            {tOr("components.list.selection.clear", "Clear selection")}
          </Button>
          <Button variant="destructive" size="sm" disabled={props.running} onClick={props.onDelete}>
            <ListIcon name="trash" class="size-4" />
            {tOr("views.list.delete_selection", "Delete selected")}
          </Button>
        </div>
      </div>
    </Show>
  );
}
