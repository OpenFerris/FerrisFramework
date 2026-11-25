/**
 * Quick filters: one compact row per standard-filter field.
 *
 * The seed is the doctype's standard-filter set plus every `Select`/`Check`
 * field (`standard_filter_fields`), never `in_list_view`: the columns decide
 * what the table opens with, the quick rows decide what is cheap to narrow by.
 * The advanced dropdown is the path to every other field.
 *
 * These rows write `query.quick_filters`, the dropdown writes `query.filters`;
 * the core merges both when it builds the request, so applying the dropdown
 * never replaces a quick row and vice versa.
 */

import { createEffect, createSignal, For, Show, untrack } from "solid-js";

import { tOr } from "@/app/text";
import { OperatorSelect, FilterValueInput } from "@/components/list/filter-controls";
import {
  defaultOperator,
  filterText,
  toFilter,
  withQuickFilter,
  type FilterDraft,
} from "@/lib/list-filters";
import { labelOf, type ListMetaField } from "@/lib/list-meta";
import type { ListFilter, ListFilterOp } from "@/types/bridge";

export interface QuickFiltersProps {
  fields: readonly ListMetaField[];
  /** The applied quick filters, exactly as the core has them. */
  filters: readonly ListFilter[];
  onChange: (filters: ListFilter[]) => void;
}

export function QuickFilters(props: QuickFiltersProps) {
  return (
    <Show when={props.fields.length > 0}>
      <div
        class="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
        role="group"
        aria-label={tOr("components.list.quick_filters", "Quick filters")}
      >
        <For each={props.fields}>
          {(field) => (
            <QuickFilterRow field={field} filters={props.filters} onChange={props.onChange} />
          )}
        </For>
      </div>
    </Show>
  );
}

interface QuickFilterRowProps {
  field: ListMetaField;
  filters: readonly ListFilter[];
  onChange: (filters: ListFilter[]) => void;
}

function QuickFilterRow(props: QuickFilterRowProps) {
  const label = () => labelOf(props.field);
  const defaultOp = (): ListFilterOp => defaultOperator(props.field.fieldtype);

  const [operator, setOperator] = createSignal<ListFilterOp>(defaultOp());
  const [value, setValue] = createSignal("");
  const [focused, setFocused] = createSignal(false);

  // Restored rows seed this before it mounts, and the advanced panel can add or
  // remove a filter on the same field; mirror both. A focused input is left
  // alone: the local text is the user's edit until `change` commits it.
  createEffect(() => {
    const current = props.filters.find((filter) => filter.field === props.field.fieldname);
    const nextOp = current?.op ?? defaultOp();
    const nextValue = current === undefined ? "" : filterText(current.op, current.value);
    const [currentOp, currentValue, isFocused] = untrack(() => [
      operator(),
      value(),
      focused(),
    ] as const);
    if (currentOp !== nextOp) {
      setOperator(nextOp);
    }
    if (!isFocused && currentValue !== nextValue) {
      setValue(nextValue);
    }
  });

  /**
   * Commit this row and only this row: a quick row is one filter per field, so
   * it is replaced in place and the other rows are untouched.
   */
  const commit = (op: ListFilterOp, raw: string): void => {
    const draft: FilterDraft = {
      field: props.field.fieldname,
      op,
      value: raw,
      or: false,
    };
    props.onChange(withQuickFilter(props.filters, props.field.fieldname, toFilter(draft)));
  };

  return (
    <div
      class="flex min-w-0 items-center gap-1.5"
      role="group"
      aria-label={label()}
      onFocusIn={() => setFocused(true)}
      onFocusOut={() => setFocused(false)}
    >
      <span class="max-w-32 truncate text-xs font-medium text-muted-foreground">
        {label()}
      </span>
      <div class="w-28 shrink-0">
        <OperatorSelect
          fieldtype={props.field.fieldtype}
          value={operator()}
          label={`${label()} — ${tOr("components.list.filter.operator", "Operator")}`}
          onChange={(op) => {
            setOperator(op);
            commit(op, value());
          }}
        />
      </div>
      <div class="w-36 shrink-0 sm:w-40">
        <FilterValueInput
          field={props.field}
          value={value()}
          label={`${label()} — ${tOr("components.list.filter.value", "Value")}`}
          onInput={setValue}
          onCommit={() => commit(operator(), value())}
        />
      </div>
    </div>
  );
}
