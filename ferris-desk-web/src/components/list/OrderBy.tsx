
/**
 * Order-by control: the direction toggle beside the dropdown that names the
 * field the list is sorted by.
 *
 * The markup is `order_by.rs`: a two-button group, so the current field is
 * always readable and the direction is one click. Header clicks
 * (`ToggleSort`) and this pair (`SortBy`) write the same core order; the
 * control exists because a column can be off screen once columns are hidden,
 * and sorting must not depend on the visible set.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { Icon } from "@/app/icons";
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
    <div class="flex min-w-0 items-center">
      <Button
        variant="outline"
        size="icon-sm"
        class="rounded-r-none border-r-0 max-md:size-10!"
        aria-label={tOr("components.list.order_by.toggle_direction", "Change sort direction")}
        title={tOr("components.list.order_by.toggle_direction", "Change sort direction")}
        onClick={() => props.onSort(current(), !desc())}
      >
        <ListIcon name={desc() ? "arrow-down" : "arrow-up"} class="size-4" />
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger class="inline-flex h-8! min-w-0 items-center gap-1 rounded-md rounded-l-none border border-input bg-background px-3 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-10!">
          <span class="min-w-0 max-w-[8rem] truncate sm:max-w-none">{label()}</span>
          <Icon name="chevron-down" class="size-4 shrink-0 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="w-56 max-w-[calc(100vw-1rem)]">
          <Show when={props.fields.length > 0} fallback={<span />}>
            <For each={props.fields}>
              {(field) => (
                <DropdownMenuItem onSelect={() => props.onSort(field.fieldname, desc())}>
                  <span class="flex flex-1 items-center justify-between gap-2">
                    <span class="truncate">{field.label}</span>
                    <Show when={field.fieldname === current()}>
                      <ListIcon name="check" class="size-4 text-primary" />
                    </Show>
                  </span>
                </DropdownMenuItem>
              )}
            </For>
          </Show>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
