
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

import { createEffect, createSignal, onCleanup } from "solid-js";

import { ColumnPicker } from "@/components/list/ColumnPicker";
import { FilterBuilder } from "@/components/list/FilterBuilder";
import { OrderBy } from "@/components/list/OrderBy";
import { QuickFilters } from "@/components/list/QuickFilters";
import { tOr } from "@/app/text";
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
  /** The applied server-side search term. */
  search: string;
  /** Fields the quick rows seed from. */
  quickFields: readonly ListMetaField[];
  /** Fields the advanced builder may target. */
  filterFields: readonly ListMetaField[];
  onApplyFilters: (filters: ListFilter[]) => void;
  onClearFilters: () => void;
  onQuickFilters: (filters: ListFilter[]) => void;
  onSearch: (term: string) => void;
  onSort: (field: string, desc: boolean) => void;
  onToggleColumn: (fieldname: string, visible: boolean) => void;
  onResetColumns: () => void;
}

/**
 * The list's server-side search box.
 *
 * The applied term belongs to the core (`SetSearch`); this component only
 * keeps the draft while the user types and debounces the dispatch, so a fast
 * typist sends one request rather than one per keystroke.
 */
function SearchBox(props: { value: string; onSearch: (term: string) => void }) {
  const [text, setText] = createSignal(props.value);
  let timer: number | undefined;
  createEffect(
    () => props.value,
    (value) => {
      setText(value);
    },
  );
  onCleanup(() => window.clearTimeout(timer));

  const schedule = (value: string): void => {
    setText(value);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => props.onSearch(value), 250);
  };

  return (
    <label class="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-input bg-background px-2 focus-within:ring-[3px] focus-within:ring-ring/50 md:max-w-xs">
      <span class="sr-only">{tOr("views.list.search_label", "Search this list")}</span>
      <input
        type="search"
        class="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground max-md:h-10"
        placeholder={tOr("views.list.search_placeholder", "Search this list…")}
        value={text()}
        onInput={(event) => schedule(event.currentTarget.value)}
      />
    </label>
  );
}

export function ListToolbar(props: ListToolbarProps) {
  const sortable = () => props.allColumns.filter((column) => column.sortable);

  // One `flex-wrap` row, exactly `list_view.rs`: the quick-filter strip and
  // the actions share a line while they fit and wrap together when they do
  // not. The old `flex-col` wrapper forced two rows at every width and added a
  // gap the Desk does not draw.
  return (
    <div class="flex min-w-0 items-center gap-2 overflow-x-auto">
      <SearchBox value={props.search} onSearch={props.onSearch} />

      <div class="hidden min-w-0 flex-1 overflow-x-auto md:block">
        <QuickFilters
          fields={props.quickFields}
          filters={props.quickFilters}
          onChange={props.onQuickFilters}
        />
      </div>

      <div class="flex shrink-0 items-center gap-2 md:ms-auto">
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
      </div>
    </div>
  );
}
