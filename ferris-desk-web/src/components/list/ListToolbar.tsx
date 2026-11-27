
/**
 * The list toolbar: quick filters, the advanced builder, ordering and columns.
 *
 * It is the body toolbar of `list_view.rs` and nothing else: reload, export and
 * the selection actions live in the shell's top bar (`pages/ListPage.tsx`
 * publishes them), and the "only my favourites" toggle lives in the table
 * header next to the row count. Keeping those out of here is what makes the
 * list route have one bar and one page surface instead of two toolbars.
 *
 * Everything here dispatches a command; nothing filters or sorts in the
 * browser.
 */

import { ColumnPicker } from "@/components/list/ColumnPicker";
import { FilterBuilder } from "@/components/list/FilterBuilder";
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
  onApplyFilters: (filters: ListFilter[]) => void;
  onClearFilters: () => void;
  onQuickFilters: (filters: ListFilter[]) => void;
  onSort: (field: string, desc: boolean) => void;
  onToggleColumn: (fieldname: string, visible: boolean) => void;
  onResetColumns: () => void;
}

export function ListToolbar(props: ListToolbarProps) {
  const sortable = () => props.allColumns.filter((column) => column.sortable);

  // One `flex-wrap` row, exactly `list_view.rs`: the quick-filter strip and
  // the actions share a line while they fit and wrap together when they do
  // not. The old `flex-col` wrapper forced two rows at every width and added a
  // gap the Desk does not draw.
  return (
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

        {/* `SLOT_LIST_TOOLBAR_BULK`'s anchor, as in `list_view.rs`. It is
            hidden until an app declares the slot (M7). */}
        <div class="hidden" data-slot="list.toolbar.bulk" aria-hidden="true" />
      </div>
    </div>
  );
}
