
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

import { createTrackedEffect, createSignal, For, Show, untrack, createEffect } from "solid-js";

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
        class="flex w-max min-w-0 items-center gap-2 overflow-x-auto"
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
  // remove a filter on the same field; mirror both. Only the applied filters and
  // the field identity are tracked: tracking the local operator/value made the
  // effect revert the user's own choice (it compared the new local value with
  // the still-old prop) before `commit` reached the core. The local state is
  // read untracked, and a focused input keeps the user's edit until it commits.
  createEffect(
    () => [props.filters, props.field.fieldname] as const,
    () => {
      const current = props.filters.find((filter) => filter.field === props.field.fieldname);
      const nextOp = current?.op ?? defaultOp();
      const nextValue = current === undefined ? "" : filterText(current.op, current.value);
      const [currentOp, currentValue, isFocused] = untrack(
        () => [operator(), value(), focused()] as const,
      );
      // Only an applied filter can correct the operator: with an empty value
      // there is nothing to apply yet (`toFilter` drops blank rows), so
      // resetting on the missing filter would undo the operator the user just
      // picked before typing a value.
      if (current !== undefined && currentOp !== nextOp) {
        setOperator(nextOp);
      }
      if (!isFocused && currentValue !== nextValue) {
        setValue(nextValue);
      }
    },
  );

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

  // One connected outline control: label, operator and value share a border
  // (`button-group` in the Desk). The label keeps the left edge, the value the
  // right one, and the operator drops its side borders to avoid a double line.
  const placeholder = () =>
    tOr("components.list.filter.value_of", "Value of {field}", [["field", label()]]);

  return (
    <div
      class="inline-flex min-w-0 shrink-0 items-stretch"
      role="group"
      aria-label={label()}
      onFocusIn={() => setFocused(true)}
      onFocusOut={() => setFocused(false)}
    >
      <span class="flex h-8 max-w-[140px] shrink-0 items-center truncate rounded-l-md border border-r-0 border-input bg-transparent px-2.5 text-xs max-md:h-10">
        {label()}
      </span>
      <span aria-hidden="true" class="w-px shrink-0 self-stretch bg-input" />
      <OperatorSelect
        fieldtype={props.field.fieldtype}
        value={operator()}
        label={`${label()} — ${tOr("components.list.filter.operator", "Operator")}`}
        triggerClass="h-8 rounded-none border-x-0 bg-transparent! px-2 max-md:h-10"
        onChange={(op) => {
          setOperator(op);
          commit(op, value());
        }}
      />
      <span aria-hidden="true" class="w-px shrink-0 self-stretch bg-input" />
      <FilterValueInput
        field={props.field}
        value={value()}
        label={placeholder()}
        placeholder={placeholder()}
        class="h-8! w-40 rounded-l-none rounded-r-md border-l-0 bg-transparent! text-sm max-md:h-10! max-md:text-base"
        onInput={setValue}
        onCommit={() => commit(operator(), value())}
      />
    </div>
  );
}
