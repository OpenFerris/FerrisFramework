/**
 * The filter rows of the List Report builder.
 *
 * It is deliberately the same control set as the list's filter builder: a
 * field select, the operators that fieldtype supports, a typed value input and
 * the blank-row rule the caller applies before saving.
 */

import { For, Show } from "solid-js";

import type { ListFilterOp } from "@bindings/ListFilterOp";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { FilterValueInput } from "@/components/list/filter-controls";
import { ListIcon } from "@/components/list/icons";
import {
  OPERATOR_LABELS,
  operatorsFor,
  type FilterDraft,
} from "@/lib/list-filters";
import { labelOf, type ListMetaField } from "@/lib/list-meta";

export interface FilterRow extends FilterDraft {
  id: number;
}

export interface ReportFilterEditorProps {
  fields: readonly ListMetaField[];
  rows: readonly FilterRow[];
  onAdd: () => void;
  onRemove: (id: number) => void;
  onPickField: (id: number, fieldname: string) => void;
  onUpdate: (id: number, patch: Partial<FilterDraft>) => void;
}

export function ReportFilterEditor(props: ReportFilterEditorProps) {
  const firstField = (): ListMetaField | undefined => props.fields[0];
  const fieldFor = (fieldname: string): ListMetaField | undefined =>
    props.fields.find((field) => field.fieldname === fieldname);

  return (
    <fieldset class="flex flex-col gap-2">
      <legend class="text-sm font-medium">
        {tOr("views.report.builder.filters", "Filters")}
      </legend>
      <p class="text-xs text-muted-foreground">
        {tOr(
          "views.report.builder.filters_help",
          "Every row must match. Blank value rows are ignored.",
        )}
      </p>
      <Show
        when={props.rows.length > 0}
        fallback={
          <p class="rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
            {tOr(
              "views.report.builder.no_filters",
              "No filters: the report covers the whole DocType.",
            )}
          </p>
        }
      >
        <div class="flex flex-col gap-2">
          <For each={props.rows} keyed={false}>
            {(row) => {
              const selectedField = () => fieldFor(row().field) ?? firstField();
              const label = () =>
                selectedField() === undefined
                  ? row().field
                  : labelOf(selectedField() as ListMetaField);
              return (
                <div class="flex flex-col gap-2 rounded-lg border border-border/60 p-2 sm:flex-row sm:flex-wrap sm:items-center">
                  <label class="sr-only" for={`saved-report-field-${row().id}`}>
                    {tOr("views.report.builder.filter_field", "Filter field")}
                  </label>
                  <Select
                    id={`saved-report-field-${row().id}`}
                    class="h-8! min-w-0 flex-1 sm:max-w-48"
                    value={row().field}
                    onChange={(event) =>
                      props.onPickField(row().id, event.currentTarget.value)
                    }
                  >
                    <For each={props.fields}>
                      {(field) => (
                        <option value={field.fieldname}>{labelOf(field)}</option>
                      )}
                    </For>
                  </Select>

                  <Select
                    aria-label={`${label()} — ${tOr(
                      "views.report.builder.filter_operator",
                      "Filter operator",
                    )}`}
                    class="h-8! sm:w-40"
                    value={row().op}
                    onChange={(event) =>
                      props.onUpdate(row().id, {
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

                  <div class="min-w-0 flex-1 sm:basis-52">
                    <Show when={selectedField()}>
                      {(field) => (
                        <FilterValueInput
                          field={field()}
                          value={row().value}
                          class="h-8! w-full"
                          label={tOr(
                            "views.report.builder.filter_value",
                            "Value of {field}",
                            [["field", label()]],
                          )}
                          onInput={(value) => props.onUpdate(row().id, { value })}
                        />
                      )}
                    </Show>
                  </div>

                  <Button
                    variant="ghost"
                    size="icon-xs"
                    class="shrink-0"
                    aria-label={tOr(
                      "views.report.builder.remove_filter",
                      "Remove filter",
                    )}
                    onClick={() => props.onRemove(row().id)}
                  >
                    <ListIcon name="x" class="size-4" />
                  </Button>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
      <Button
        variant="ghost"
        size="sm"
        class="self-start"
        onClick={props.onAdd}
        disabled={props.fields.length === 0}
      >
        <ListIcon name="plus" class="size-4" />
        {tOr("views.report.builder.add_filter", "Add filter")}
      </Button>
    </fieldset>
  );
}
