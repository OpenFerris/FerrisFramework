/**
 * Order-by control: the field the list is sorted by plus a direction toggle.
 *
 * Header clicks (`ToggleSort`) and this pair (`SortBy`) write the same core
 * order; the control exists because a column can be off screen once columns are
 * hidden, and sorting must not depend on the visible set.
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { ListIcon } from "@/components/list/icons";
import type { ListColumn } from "@/types/bridge";

export interface OrderByProps {
  /** `ListView.sort`: `[fieldname, is_desc]`. */
  sort: readonly [string, boolean];
  /** Every column that can be sorted (the declared list columns). */
  fields: readonly ListColumn[];
  onSort: (field: string, desc: boolean) => void;
}

export function OrderBy(props: OrderByProps) {
  const current = () => props.sort[0];
  const desc = () => props.sort[1];
  const label = () =>
    props.fields.find((field) => field.fieldname === current())?.label ?? current();

  return (
    <div class="flex min-w-0 items-center gap-1">
      <Button
        variant="outline"
        size="icon-sm"
        aria-label={tOr("components.list.order_by.toggle_direction", "Change sort direction")}
        title={tOr("components.list.order_by.toggle_direction", "Change sort direction")}
        onClick={() => props.onSort(current(), !desc())}
      >
        <ListIcon name={desc() ? "arrow-down" : "arrow-up"} class="size-4" />
      </Button>
      <div class="w-40 min-w-0">
        <Show when={props.fields.length > 0}>
          <Select
            aria-label={tOr("components.list.order_by.field", "Order by")}
            value={current()}
            onChange={(event) => props.onSort(event.currentTarget.value, desc())}
            class="h-8 max-md:h-10"
            title={label()}
          >
            <Show when={!props.fields.some((field) => field.fieldname === current())}>
              <option value={current()}>{current()}</option>
            </Show>
            {props.fields.map((field) => (
              <option value={field.fieldname}>{field.label}</option>
            ))}
          </Select>
        </Show>
      </div>
    </div>
  );
}
