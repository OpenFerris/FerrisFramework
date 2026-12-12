
import { ariaBool } from "@/lib/aria";
/**
 * The advanced filter builder.
 *
 * A staged list of rows — field, one of the seven operators, value and an OR
 * group boundary — that replaces the advanced filters only when the user says
 * "Apply filters". Empty rows never leave the panel: a blank box must not
 * become `field equals ""`. "Clear" drops every restriction, quick rows and
 * the like toggle included, because that is what the hosted Desk's filter menu
 * does (`ListService::clear_filtering`).
 *
 * The rows are a UI draft, not state: the core owns `query.filters`, and
 * `SetFilters` is the only way they change.
 */

import { createTrackedEffect, createSignal, For, Show, createEffect } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { FilterValueInput } from "@/components/list/filter-controls";
import { ListIcon } from "@/components/list/icons";
import {
  defaultOperator,
  filterText,
  OPERATOR_LABELS,
  operatorsFor,
  toFilters,
  type FilterDraft,
} from "@/lib/list-filters";
import { labelOf, type ListMetaField } from "@/lib/list-meta";
import type { ListFilter, ListFilterOp } from "@/types/bridge";

interface StagedRow extends FilterDraft {
  id: number;
}

let nextRowId = 1;

function stagedRow(field: ListMetaField): StagedRow {
  const row: StagedRow = {
    id: nextRowId,
    field: field.fieldname,
    op: defaultOperator(field.fieldtype),
    value: "",
    or: false,
  };
  nextRowId += 1;
  return row;
}

export interface FilterBuilderProps {
  /** The applied advanced filters, as the page last sent them. */
  filters: readonly ListFilter[];
  /** Every field a filter may target (not only the visible columns). */
  fields: readonly ListMetaField[];
  onApply: (filters: ListFilter[]) => void;
  /** Drops the advanced filters, the quick rows, the search and the like toggle. */
  onClear: () => void;
}

export function FilterBuilder(props: FilterBuilderProps) {
  const [open, setOpen] = createSignal(false);
  const [rows, setRows] = createSignal<StagedRow[]>([]);
  /**
   * The applied value the drafts were last synced from. Applying runs
   * `onApply`, which comes back as a new `filters` prop; without this guard the
   * snapshot would overwrite the rows the user just submitted.
   */
  let synced = "";

  const fields = () => props.fields;
  const firstField = (): ListMetaField | undefined => fields()[0];
  const fieldFor = (fieldname: string): ListMetaField | undefined =>
    fields().find((field) => field.fieldname === fieldname);

  createEffect(
    () => props.filters,
    (filters) => {
      const key = JSON.stringify(filters);
      if (key === synced) {
        return;
      }
      synced = key;
      const seeded = filters.map((filter) => ({
      id: nextRowId++,
      field: filter.field,
      op: filter.op,
      // `in` stores the JSON array the engine parses; the box shows the list.
      value: filterText(filter.op, filter.value),
      or: filter.or,
    }));
    if (seeded.length > 0) {
      setRows(seeded);
      return;
    }
    const field = firstField();
    setRows(field === undefined ? [] : [stagedRow(field)]);
  });

  const update = (id: number, patch: Partial<FilterDraft>): void => {
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  };

  const addRow = (): void => {
    const used = new Set(rows().map((row) => row.field));
    const candidates = fields();
    const pick = candidates.find((field) => !used.has(field.fieldname)) ?? candidates[0];
    if (pick === undefined) {
      return;
    }
    setRows((current) => [...current, stagedRow(pick)]);
  };

  const removeRow = (id: number): void => {
    setRows((current) =>
      current.length <= 1 ? current : current.filter((row) => row.id !== id),
    );
  };

  const pickField = (id: number, fieldname: string): void => {
    const field = fieldFor(fieldname);
    if (field === undefined) {
      return;
    }
    update(id, { field: fieldname, op: defaultOperator(field.fieldtype), value: "" });
  };

  const apply = (): void => {
    const applied = toFilters(rows());
    synced = JSON.stringify(applied);
    props.onApply(applied);
    setOpen(false);
  };

  const clear = (): void => {
    synced = JSON.stringify([]);
    const field = firstField();
    setRows(field === undefined ? [] : [stagedRow(field)]);
    props.onClear();
    setOpen(false);
  };

  return (
    <div class="inline-flex items-stretch">
      <Popover open={open()} onOpenChange={setOpen}>
        <PopoverTrigger
          class="h-8! gap-1.5 rounded-r-none px-2.5! text-sm max-md:h-10!"
          aria-label={tOr("components.list.filter.title", "Filters")}
          title={
            fields().length === 0
              ? tOr(
                  "components.list.filter.no_fields",
                  "No field of this DocType can be filtered.",
                )
              : tOr("components.list.filter.title", "Filters")
          }
          disabled={fields().length === 0}
        >
          <ListIcon name="filter" class="size-4" />
          <span class="hidden sm:inline">{tOr("components.list.filter.title", "Filters")}</span>
        </PopoverTrigger>

      <PopoverContent
        side="bottom"
        align="start"
        class="w-[min(38rem,calc(100vw-1rem))]"
        aria-label={tOr("components.list.filter.title", "Filters")}
      >
        <div class="flex flex-col gap-3 p-3">
          <PopoverTitle class="mb-0 text-sm">
            {tOr("components.list.filter.title", "Filters")}
          </PopoverTitle>

          <Show
            when={fields().length > 0}
            fallback={
              <p class="text-sm text-muted-foreground">
                {tOr("common.loading", "Loading…")}
              </p>
            }
          >
            <div class="flex max-h-[55dvh] flex-col gap-2 overflow-y-auto sm:max-h-80">
              <For each={rows()} keyed={false}>
                {(row, index) => {
                  const selectedField = () => fieldFor(row().field) ?? firstField();
                  const label = () => {
                    const field = selectedField();
                    return field === undefined ? row().field : labelOf(field);
                  };
                  return (
                    <div class="flex flex-col gap-2 border-b border-border/60 pb-2 last:border-b-0 last:pb-0 sm:flex-row sm:flex-wrap sm:items-center">
                      <Show when={index > 0}>
                        <Button
                          variant={row().or ? "secondary" : "ghost"}
                          size="sm"
                          class="w-12 shrink-0 px-1 text-[10px] font-semibold tracking-wide"
                          aria-pressed={ariaBool(row().or)}
                          aria-label={tOr(
                            "components.list.filter.group",
                            "Starts a new OR group",
                          )}
                          title={tOr("components.list.filter.group", "Starts a new OR group")}
                          onClick={() => update(row().id, { or: !row().or })}
                        >
                          {row().or ? "OR" : "AND"}
                        </Button>
                      </Show>

                      <label class="sr-only" for={`filter-field-${row().id}`}>
                        {tOr("components.list.filter.field", "Field")}
                      </label>
                      <Select
                        id={`filter-field-${row().id}`}
                        class="h-8! min-w-0 flex-1 sm:max-w-44"
                        value={row().field}
                        onChange={(event) => pickField(row().id, event.currentTarget.value)}
                      >
                        <For each={fields()}>
                          {(field) => (
                            <option value={field.fieldname}>{labelOf(field)}</option>
                          )}
                        </For>
                      </Select>

                      <div class="min-w-0 sm:w-36">
                        <Select
                          aria-label={`${label()} — ${tOr("components.list.filter.operator", "Operator")}`}
                          class="h-8!"
                          value={row().op}
                          onChange={(event) =>
                            update(row().id, {
                              op: event.currentTarget.value as ListFilterOp,
                            })
                          }
                        >
                          <For each={operatorsFor(selectedField()?.fieldtype ?? "")}>
                            {(op) => (
                              <option value={op}>
                                {tOr(OPERATOR_LABELS[op].key, OPERATOR_LABELS[op].label)}
                              </option>
                            )}
                          </For>
                        </Select>
                      </div>

                      <div class="min-w-0 flex-1 sm:basis-48">
                        <Show when={selectedField()}>
                          {(field) => (
                            <FilterValueInput
                              field={field()}
                              value={row().value}
                              class="h-8! w-full"
                              label={tOr("components.list.filter.value_of", "Value of {field}", [
                                ["field", label()],
                              ])}
                              onInput={(value) => update(row().id, { value })}
                            />
                          )}
                        </Show>
                      </div>

                      <Button
                        variant="ghost"
                        size="icon-xs"
                        class="shrink-0"
                        aria-label={tOr("components.list.filter.remove", "Remove filter")}
                        disabled={rows().length <= 1}
                        onClick={() => removeRow(row().id)}
                      >
                        <ListIcon name="x" class="size-4" />
                      </Button>
                    </div>
                  );
                }}
              </For>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <Button variant="ghost" size="sm" onClick={addRow}>
                <ListIcon name="plus" class="size-4" />
                {tOr("components.list.filter.add", "Add filter")}
              </Button>
              <div class="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={clear}>
                  {tOr("components.list.filter.clear", "Clear")}
                </Button>
                <Button variant="accent" size="sm" onClick={apply}>
                  {tOr("components.list.filter.apply", "Apply filters")}
                </Button>
              </div>
            </div>
          </Show>
        </div>
        </PopoverContent>
      </Popover>

      {/* The second half of the Desk's filter group: drops every restriction
          without opening the panel (`components.list.filter.clear_all`). */}
      <Button
        variant="outline"
        size="icon-sm"
        class="rounded-l-none border-l-0 max-md:size-10!"
        aria-label={tOr("components.list.filter.clear_all", "Clear all filters")}
        title={tOr("components.list.filter.clear_all", "Clear all filters")}
        onClick={clear}
      >
        <ListIcon name="x" class="size-4" />
      </Button>
    </div>
  );
}
