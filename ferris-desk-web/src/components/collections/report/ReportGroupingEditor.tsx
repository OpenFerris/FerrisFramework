/**
 * Grouping and aggregate controls of the List Report builder.
 *
 * The rows are pure draft state: the dialog owns them, serializes the final
 * definition and lets the server validate the grouping on the run. This
 * component only paints the two selectors and keeps every control labelled.
 */

import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox, Select } from "@/components/ui/input";
import { ListIcon } from "@/components/list/icons";
import {
  isNumericReportField,
  REPORT_AGGREGATE_FUNCTIONS,
  type ReportAggregateFunc,
} from "@/lib/report-builder";
import { labelOf, type ListMetaField } from "@/lib/list-meta";

export interface AggregateDraft {
  id: number;
  func: ReportAggregateFunc;
  /** Empty for `count`. */
  field: string;
  alias: string;
}

export interface ReportGroupingEditorProps {
  fields: readonly ListMetaField[];
  groupBy: readonly string[];
  aggregates: readonly AggregateDraft[];
  onToggleGroup: (fieldname: string, checked: boolean) => void;
  onAddAggregate: () => void;
  onUpdateAggregate: (id: number, patch: { func?: ReportAggregateFunc; field?: string }) => void;
  onRemoveAggregate: (id: number) => void;
}

function functionLabel(func: ReportAggregateFunc): string {
  return tOr(`views.report.builder.func_${func}`, func);
}

export function ReportGroupingEditor(props: ReportGroupingEditorProps) {
  const numericFields = () => props.fields.filter(isNumericReportField);
  const fieldFor = (fieldname: string): ListMetaField | undefined =>
    props.fields.find((field) => field.fieldname === fieldname);

  return (
    <fieldset class="flex flex-col gap-2">
      <legend class="text-sm font-medium">
        {tOr("views.report.builder.group_by", "Group by")}
      </legend>
      <p class="text-xs text-muted-foreground">
        {tOr(
          "views.report.builder.group_by_help",
          "Rows sharing these values are combined; the result shows one row per group with the totals below.",
        )}
      </p>
      <div class="max-h-40 overflow-y-auto rounded-lg border border-border p-2">
        <ul class="flex flex-col">
          <For each={props.fields}>
            {(field) => (
              <li>
                <label class="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent hover:text-accent-foreground">
                  <Checkbox
                    checked={props.groupBy.includes(field.fieldname)}
                    onCheckedChange={(checked) =>
                      props.onToggleGroup(field.fieldname, checked)
                    }
                  />
                  <span class="min-w-0 flex-1 truncate">{labelOf(field)}</span>
                  <span class="shrink-0 text-xs text-muted-foreground">
                    {field.fieldname}
                  </span>
                </label>
              </li>
            )}
          </For>
        </ul>
      </div>
      <Show
        when={props.groupBy.length > 0}
        fallback={
          <p class="rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
            {tOr(
              "views.report.builder.no_grouping",
              "No grouping: the report lists individual documents.",
            )}
          </p>
        }
      >
        <div class="mt-1 flex flex-col gap-2">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0">
              <h3 class="text-sm font-medium">
                {tOr("views.report.builder.aggregates", "Aggregate functions")}
              </h3>
              <p class="text-xs text-muted-foreground">
                {tOr(
                  "views.report.builder.aggregates_help",
                  "Count counts rows; sum, avg, min and max use a numeric field.",
                )}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={props.onAddAggregate}
              disabled={props.aggregates.some((row) => row.func === "count") && numericFields().length === 0}
            >
              <ListIcon name="plus" class="size-4" />
              {tOr("views.report.builder.add_aggregate", "Add aggregate")}
            </Button>
          </div>

          <Show when={numericFields().length === 0}>
            <p class="rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
              {tOr(
                "views.report.builder.no_numeric_fields",
                "This DocType has no numeric field for sum, avg, min or max.",
              )}
            </p>
          </Show>

          <For each={props.aggregates} keyed={false}>
            {(row) => (
              <div class="flex flex-col gap-2 rounded-lg border border-border/60 p-2 sm:flex-row sm:flex-wrap sm:items-center">
                <label class="sr-only" for={`aggregate-function-${row().id}`}>
                  {tOr("views.report.builder.aggregate_function", "Aggregate function")}
                </label>
                <Select
                  id={`aggregate-function-${row().id}`}
                  class="h-8! sm:w-36"
                  value={row().func}
                  onChange={(event) => {
                    const func = event.currentTarget.value;
                    if (
                      REPORT_AGGREGATE_FUNCTIONS.includes(func as ReportAggregateFunc)
                    ) {
                      props.onUpdateAggregate(row().id, {
                        func: func as ReportAggregateFunc,
                      });
                    }
                  }}
                >
                  <For each={REPORT_AGGREGATE_FUNCTIONS}>
                    {(func) => <option value={func}>{functionLabel(func)}</option>}
                  </For>
                </Select>

                <Show
                  when={row().func !== "count"}
                  fallback={
                    <span class="min-w-0 flex-1 text-xs text-muted-foreground">
                      {tOr("views.report.builder.aggregate_no_field", "All rows")}
                    </span>
                  }
                >
                  <label class="sr-only" for={`aggregate-field-${row().id}`}>
                    {tOr("views.report.builder.aggregate_field", "Aggregate field")}
                  </label>
                  <Select
                    id={`aggregate-field-${row().id}`}
                    class="h-8! min-w-0 flex-1 sm:max-w-56"
                    value={row().field}
                    onChange={(event) =>
                      props.onUpdateAggregate(row().id, {
                        field: event.currentTarget.value,
                      })
                    }
                  >
                    <For each={numericFields()}>
                      {(field) => (
                        <option value={field.fieldname}>{labelOf(field)}</option>
                      )}
                    </For>
                  </Select>
                </Show>

                <span class="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {row().alias}
                </span>

                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="shrink-0"
                  aria-label={tOr(
                    "views.report.builder.remove_aggregate",
                    "Remove aggregate",
                  )}
                  onClick={() => props.onRemoveAggregate(row().id)}
                >
                  <ListIcon name="x" class="size-4" />
                </Button>
              </div>
            )}
          </For>

          <Show when={props.aggregates.length === 0}>
            <p class="text-xs text-muted-foreground">
              {tOr(
                "views.report.builder.aggregate_default",
                "A count is added automatically when grouping is enabled.",
              )}
            </p>
          </Show>
        </div>
      </Show>

      <Show when={props.groupBy.some((fieldname) => fieldFor(fieldname) === undefined)}>
        <p class="text-xs text-destructive" role="alert">
          {tOr(
            "views.report.builder.error_unknown_group_fields",
            "The saved grouping uses fields this DocType no longer has: {fields}.",
            [
              [
                "fields",
                props.groupBy
                  .filter((fieldname) => fieldFor(fieldname) === undefined)
                  .join(", "),
              ],
            ],
          )}
        </p>
      </Show>
    </fieldset>
  );
}
