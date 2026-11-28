/**
 * The "New List Report" dialog.
 *
 * It builds the version-1 definition documented in `lib/report-builder.ts`
 * and creates one `Report` document with `report_type = "List Report"`. The
 * form never calls the list endpoint: saving stores the definition, and the
 * Reports section runs it through the same endpoint as any list.
 *
 * Columns are a multi-select over every value field the DocType metadata
 * declares (plus the engine-stamped fields); `name` is the default. Filters
 * reuse the list builder's field/operator controls and its "drop blank rows"
 * rule, so a half-typed filter never reaches a saved definition.
 */

import { createEffect, createSignal, For, Show } from "solid-js";

import type { ListFilterOp } from "@bindings/ListFilterOp";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { FilterValueInput } from "@/components/list/filter-controls";
import { ListIcon } from "@/components/list/icons";
import {
  defaultOperator,
  OPERATOR_LABELS,
  operatorsFor,
  toFilters,
  type FilterDraft,
} from "@/lib/list-filters";
import { labelOf, type ListMetaField } from "@/lib/list-meta";
import {
  createListReport,
  type CreateListReportInput,
} from "@/lib/report-builder-data";
import {
  DEFAULT_REPORT_LIMIT,
  MAX_REPORT_LIMIT,
  REPORT_DEFINITION_VERSION,
  type ReportDefinition,
  type ReportSortDirection,
  type SavedReport,
} from "@/lib/report-builder";

interface FilterRow extends FilterDraft {
  id: number;
}

let nextRowId = 1;

function stagedRow(field: ListMetaField): FilterRow {
  const row: FilterRow = {
    id: nextRowId,
    field: field.fieldname,
    op: defaultOperator(field.fieldtype),
    value: "",
    or: false,
  };
  nextRowId += 1;
  return row;
}

export interface ReportBuilderDialogProps {
  open: boolean;
  doctype: string;
  /** `reportDefinitionFields(meta)`: every field a column/filter may use. */
  fields: readonly ListMetaField[];
  onClose: () => void;
  onCreated: (report: SavedReport) => void;
}

export function ReportBuilderDialog(props: ReportBuilderDialogProps) {
  const [name, setName] = createSignal("");
  const [columns, setColumns] = createSignal<string[]>([]);
  const [rows, setRows] = createSignal<FilterRow[]>([]);
  const [sortField, setSortField] = createSignal("");
  const [sortDirection, setSortDirection] = createSignal<ReportSortDirection>("asc");
  const [limitText, setLimitText] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const fieldFor = (fieldname: string): ListMetaField | undefined =>
    props.fields.find((field) => field.fieldname === fieldname);

  const firstField = (): ListMetaField | undefined => props.fields[0];

  createEffect(
    () => props.open,
    (open) => {
      if (!open) {
        return;
      }
      setName("");
      setError(null);
      setBusy(false);
      setRows([]);
      setSortField("");
      setSortDirection("asc");
      setLimitText("");
      const available = props.fields;
      const defaultColumns = available.some((field) => field.fieldname === "name")
        ? ["name"]
        : available[0] === undefined
          ? []
          : [available[0].fieldname];
      setColumns(defaultColumns);
    },
  );

  const toggleColumn = (fieldname: string, checked: boolean): void => {
    setColumns((current) =>
      checked
        ? current.includes(fieldname)
          ? current
          : [...current, fieldname]
        : current.filter((entry) => entry !== fieldname),
    );
  };

  const updateRow = (id: number, patch: Partial<FilterDraft>): void => {
    setRows((current) =>
      current.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  };

  const pickField = (id: number, fieldname: string): void => {
    const field = fieldFor(fieldname);
    if (field === undefined) {
      return;
    }
    updateRow(id, { field: fieldname, op: defaultOperator(field.fieldtype), value: "" });
  };

  const addRow = (): void => {
    const used = new Set(rows().map((row) => row.field));
    const pick = props.fields.find((field) => !used.has(field.fieldname)) ?? firstField();
    if (pick === undefined) {
      return;
    }
    setRows((current) => [...current, stagedRow(pick)]);
  };

  const removeRow = (id: number): void => {
    setRows((current) => current.filter((row) => row.id !== id));
  };

  const readLimit = (): number | null | "invalid" => {
    const text = limitText().trim();
    if (text === "") {
      return null;
    }
    if (!/^\d+$/.test(text)) {
      return "invalid";
    }
    const value = Number.parseInt(text, 10);
    if (!Number.isInteger(value) || value < 1 || value > MAX_REPORT_LIMIT) {
      return "invalid";
    }
    return value;
  };

  const save = async (): Promise<void> => {
    if (busy()) {
      return;
    }
    setError(null);
    const reportName = name().trim();
    if (reportName === "") {
      setError(tOr("views.report.builder.name_required", "Give the report a name."));
      return;
    }
    const chosen = columns();
    if (chosen.length === 0) {
      setError(
        tOr("views.report.builder.columns_required", "Choose at least one column."),
      );
      return;
    }
    const limit = readLimit();
    if (limit === "invalid") {
      setError(
        tOr(
          "views.report.builder.limit_invalid",
          "The page limit must be a whole number between 1 and 1000.",
        ),
      );
      return;
    }

    const definition: ReportDefinition = {
      version: REPORT_DEFINITION_VERSION,
      columns: chosen,
      filters: toFilters(rows()),
      sort:
        sortField() === ""
          ? null
          : { field: sortField(), direction: sortDirection() },
      limit,
    };
    const input: CreateListReportInput = {
      name: reportName,
      doctype: props.doctype,
      definition,
    };

    setBusy(true);
    const result = await createListReport(input);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    props.onCreated(result.value);
  };

  return (
    <Dialog
      open={props.open}
      title={tOr("views.report.builder.create_title", "New List Report")}
      description={tOr(
        "views.report.builder.create_description",
        "Save columns, filters and ordering as a Report document for this DocType.",
      )}
      onClose={() => {
        if (!busy()) {
          props.onClose();
        }
      }}
      class="sm:max-w-2xl"
      footer={
        <>
          <Button variant="outline" disabled={busy()} onClick={props.onClose}>
            {tOr("common.cancel", "Cancel")}
          </Button>
          <Button disabled={busy() || props.fields.length === 0} onClick={() => void save()}>
            {busy()
              ? tOr("views.report.builder.saving", "Saving…")
              : tOr("views.report.builder.save", "Save report")}
          </Button>
        </>
      }
    >
      <div class="flex max-h-[65dvh] flex-col gap-5 overflow-y-auto pr-1">
        <Show
          when={props.fields.length > 0}
          fallback={
            <p class="rounded-lg border border-dashed px-3 py-5 text-center text-sm text-muted-foreground">
              {tOr(
                "views.report.builder.fields_loading",
                "The DocType fields are still loading; try again in a moment.",
              )}
            </p>
          }
        >
          <label class="flex flex-col gap-1.5 text-sm">
            <span class="font-medium">
              {tOr("views.report.builder.name", "Report name")}
            </span>
            <Input
              value={name()}
              maxlength={140}
              placeholder={tOr(
                "views.report.builder.name_placeholder",
                "Monthly open invoices",
              )}
              onInput={(event) => setName(event.currentTarget.value)}
            />
          </label>

          <fieldset class="flex flex-col gap-2">
            <legend class="text-sm font-medium">
              {tOr("views.report.builder.columns", "Columns")}
            </legend>
            <p class="text-xs text-muted-foreground">
              {tOr(
                "views.report.builder.columns_help",
                "The table shows these fields in the order you pick them; name is the default.",
              )}
            </p>
            <div class="max-h-40 overflow-y-auto rounded-lg border border-border p-2">
              <ul class="flex flex-col">
                <For each={props.fields}>
                  {(field) => (
                    <li>
                      <label class="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-accent hover:text-accent-foreground">
                        <Checkbox
                          checked={columns().includes(field.fieldname)}
                          onCheckedChange={(checked) =>
                            toggleColumn(field.fieldname, checked)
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
          </fieldset>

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
              when={rows().length > 0}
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
                <For each={rows()} keyed={false}>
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
                            pickField(row().id, event.currentTarget.value)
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
                            updateRow(row().id, {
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
                                onInput={(value) => updateRow(row().id, { value })}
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
                          onClick={() => removeRow(row().id)}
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
              onClick={addRow}
              disabled={props.fields.length === 0}
            >
              <ListIcon name="plus" class="size-4" />
              {tOr("views.report.builder.add_filter", "Add filter")}
            </Button>
          </fieldset>

          <div class="flex flex-col gap-3 sm:flex-row">
            <label class="flex flex-1 flex-col gap-1.5 text-sm">
              <span class="font-medium">
                {tOr("views.report.builder.sort", "Sort")}
              </span>
              <Select
                class="h-8!"
                value={sortField()}
                onChange={(event) => setSortField(event.currentTarget.value)}
              >
                <option value="">
                  {tOr(
                    "views.report.builder.sort_default",
                    "Default (newest first)",
                  )}
                </option>
                <For each={props.fields}>
                  {(field) => (
                    <option value={field.fieldname}>{labelOf(field)}</option>
                  )}
                </For>
              </Select>
            </label>

            <label class="flex flex-col gap-1.5 text-sm sm:w-40">
              <span class="font-medium">
                {tOr("views.report.builder.direction", "Direction")}
              </span>
              <Select
                class="h-8!"
                value={sortDirection()}
                disabled={sortField() === ""}
                onChange={(event) =>
                  setSortDirection(
                    event.currentTarget.value === "desc" ? "desc" : "asc",
                  )
                }
              >
                <option value="asc">
                  {tOr("views.report.builder.asc", "Ascending")}
                </option>
                <option value="desc">
                  {tOr("views.report.builder.desc", "Descending")}
                </option>
              </Select>
            </label>

            <label class="flex flex-col gap-1.5 text-sm sm:w-40">
              <span class="font-medium">
                {tOr("views.report.builder.limit", "Page limit")}
              </span>
              <Input
                type="number"
                min="1"
                max={String(MAX_REPORT_LIMIT)}
                step="1"
                value={limitText()}
                placeholder={String(DEFAULT_REPORT_LIMIT)}
                onInput={(event) => setLimitText(event.currentTarget.value)}
              />
              <span class="text-[11px] text-muted-foreground">
                {tOr(
                  "views.report.builder.limit_help",
                  "Leave blank for {count} rows.",
                  [["count", String(DEFAULT_REPORT_LIMIT)]],
                )}
              </span>
            </label>
          </div>
        </Show>

        <Show when={error()}>
          {(message) => (
            <p
              class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              {message()}
            </p>
          )}
        </Show>
      </div>
    </Dialog>
  );
}
