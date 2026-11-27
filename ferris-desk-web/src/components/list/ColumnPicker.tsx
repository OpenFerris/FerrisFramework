
/**
 * Column chooser.
 *
 * The core persists the visible-column set (`ToggleColumn` / `ResetColumns`
 * return a `Persist` effect); this menu is only the caller. It lists every
 * column the metadata declares, not just the visible ones — otherwise a hidden
 * column could never come back. The checked state comes from `ListView.columns`
 * (the effective set), so it always matches what the table draws.
 *
 * The menu stays open while columns are toggled: choosing several is one visit,
 * not five.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ListIcon } from "@/components/list/icons";
import type { ListColumn } from "@/types/bridge";

export interface ColumnPickerProps {
  /** Every column the list could show, in metadata order. */
  all: readonly ListColumn[];
  /** The columns it draws now (never empty). */
  visible: readonly ListColumn[];
  onToggle: (fieldname: string, visible: boolean) => void;
  onReset: () => void;
}

export function ColumnPicker(props: ColumnPickerProps) {
  const isVisible = (fieldname: string): boolean =>
    props.visible.some((column) => column.fieldname === fieldname);

  return (
    <Popover>
      <PopoverTrigger
        class="h-8! w-8! justify-center p-0! max-md:h-10! max-md:w-10!"
        aria-label={tOr("components.list.column_picker.aria", "Columns")}
        title={tOr("components.list.column_picker.title", "Choose columns")}
      >
        <ListIcon name="columns" class="size-4" />
      </PopoverTrigger>

      <PopoverContent geometry="menu" class="max-h-[70dvh] w-64 overflow-y-auto">
        <PopoverTitle class="mb-2 px-1 text-xs font-medium text-muted-foreground">
          {tOr("components.list.column_picker.visible", "Visible columns")}
        </PopoverTitle>
        <Show
          when={props.all.length > 0}
          fallback={
            <p class="px-1 text-sm text-muted-foreground">
              {tOr("common.loading", "Loading…")}
            </p>
          }
        >
          <ul class="flex flex-col">
            <For each={props.all}>
              {(column) => (
                <li>
                  <label class="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent hover:text-accent-foreground">
                    <Checkbox
                      checked={isVisible(column.fieldname)}
                      onChange={(event) =>
                        props.onToggle(column.fieldname, event.currentTarget.checked)
                      }
                    />
                    <span class="min-w-0 flex-1 truncate">{column.label}</span>
                  </label>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <div class="mt-2 border-t border-border pt-2">
          <Button variant="ghost" size="sm" class="w-full justify-start" onClick={props.onReset}>
            <ListIcon name="refresh" class="size-4" />
            {tOr("components.list.column_picker.reset", "Reset columns")}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
