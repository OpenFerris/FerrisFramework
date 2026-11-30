/**
 * The List Report builder: create a new definition or edit a saved one.
 *
 * It builds the version-1 definition documented in `lib/report-builder.ts`.
 * Saving creates or updates one `Report` document with
 * `report_type = "List Report"`. The form never calls the list/aggregate
 * endpoints: saving stores the definition, and the Reports section runs it
 * through the same endpoint as any list.
 *
 * Columns are a multi-select over every value field the DocType metadata
 * declares (plus the engine-stamped fields); `name` is the default. Filters
 * reuse the list builder's field/operator controls and its "drop blank rows"
 * rule, so a half-typed filter never reaches a saved definition. Grouping and
 * the aggregate functions live in `ReportGroupingEditor`; the server validates
 * them again on every run.
 */

import { createEffect, createSignal, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Checkbox, Input } from "@/components/ui/input";
import { ListIcon } from "@/components/list/icons";
import {
  defaultOperator,
  toFilters,
  type FilterDraft,
} from "@/lib/list-filters";
import { labelOf, type ListMetaField } from "@/lib/list-meta";
import { definitionErrorText } from "@/components/collections/report/report-text";
import {
  ReportGroupingEditor,
  type AggregateDraft,
} from "@/components/collections/report/ReportGroupingEditor";
import {
  ReportFilterEditor,
  type FilterRow,
} from "@/components/collections/report/ReportFilterEditor";
import { ReportLayoutEditor } from "@/components/collections/report/ReportLayoutEditor";
import {
  createListReport,
  updateListReport,
  type CreateListReportInput,
} from "@/lib/report-builder-data";
import {
  defaultAggregateAlias,
  isNumericReportField,
  isReportAggregateFunc,
  MAX_REPORT_LIMIT,
  parseReportDefinition,
  REPORT_DEFINITION_VERSION,
  type ReportAggregate,
  type ReportAggregateFunc,
  type ReportDefinition,
  type ReportSortDirection,
  type SavedReport,
} from "@/lib/report-builder";

let nextRowId = 1;
let nextAggregateId = 1;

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

function countDraft(): AggregateDraft {
  const draft: AggregateDraft = {
    id: nextAggregateId,
    func: "count",
    field: "",
    alias: "count",
  };
  nextAggregateId += 1;
  return draft;
}

function draftFrom(
  aggregate: ReportAggregate,
): AggregateDraft {
  const draft: AggregateDraft = {
    id: nextAggregateId,
    func: aggregate.func,
    field: aggregate.field ?? "",
    alias: aggregate.alias,
  };
  nextAggregateId += 1;
  return draft;
}

export interface ReportBuilderDialogProps {
  open: boolean;
  doctype: string;
  /** `reportDefinitionFields(meta)`: every field a column/filter may use. */
  fields: readonly ListMetaField[];
  /** A saved List Report to edit, or `null` to create a new one. */
  editing: SavedReport | null;
  onClose: () => void;
  onSaved: (report: SavedReport) => void;
}

export function ReportBuilderDialog(props: ReportBuilderDialogProps) {
  const [name, setName] = createSignal("");
  const [columns, setColumns] = createSignal<string[]>([]);
  const [rows, setRows] = createSignal<FilterRow[]>([]);
  const [sortField, setSortField] = createSignal("");
  const [sortDirection, setSortDirection] = createSignal<ReportSortDirection>("asc");
  const [limitText, setLimitText] = createSignal("");
  const [groupBy, setGroupBy] = createSignal<string[]>([]);
  const [aggregates, setAggregates] = createSignal<AggregateDraft[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const fieldFor = (fieldname: string): ListMetaField | undefined =>
    props.fields.find((field) => field.fieldname === fieldname);

  const firstField = (): ListMetaField | undefined => props.fields[0];

  const reset = (): void => {
    setName("");
    setError(null);
    setBusy(false);
    setRows([]);
    setSortField("");
    setSortDirection("asc");
    setLimitText("");
    setGroupBy([]);
    setAggregates([]);
    const available = props.fields;
    const defaultColumns = available.some((field) => field.fieldname === "name")
      ? ["name"]
      : available[0] === undefined
        ? []
        : [available[0].fieldname];
    setColumns(defaultColumns);
  };

  const load = (editing: SavedReport): void => {
    reset();
    setName(editing.reportName);
    const parsed = parseReportDefinition(editing.query);
    if (!parsed.ok) {
      setError(definitionErrorText(parsed.error));
      return;
    }
    const definition = parsed.definition;
    setColumns([...definition.columns]);
    setRows(
      definition.filters.map((filter) => ({
        id: nextRowId++,
        field: filter.field,
        op: filter.op,
        value: filter.value,
        or: filter.or,
      })),
    );
    setSortField(definition.sort?.field ?? "");
    setSortDirection(definition.sort?.direction ?? "asc");
    setLimitText(definition.limit === null ? "" : String(definition.limit));
    setGroupBy([...definition.groupBy]);
    const drafts = definition.aggregates.map(draftFrom);
    setAggregates(
      definition.groupBy.length === 0
        ? []
        : drafts.length === 0
          ? [countDraft()]
          : drafts,
    );
  };

  createEffect(
    () => ({ open: props.open, editing: props.editing }),
    ({ open, editing }) => {
      if (!open) {
        return;
      }
      if (editing !== null) {
        load(editing);
        return;
      }
      reset();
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

  const aliasFor = (
    func: ReportAggregateFunc,
    field: string,
    current: readonly AggregateDraft[],
    ignoreId?: number,
  ): string => {
    const base = defaultAggregateAlias(func, field === "" ? null : field);
    let alias = base;
    let suffix = 2;
    while (
      current.some((row) => row.id !== ignoreId && row.alias === alias)
    ) {
      alias = `${base}_${suffix}`;
      suffix += 1;
    }
    return alias;
  };

  const toggleGroup = (fieldname: string, checked: boolean): void => {
    const next = checked
      ? groupBy().includes(fieldname)
        ? groupBy()
        : [...groupBy(), fieldname]
      : groupBy().filter((entry) => entry !== fieldname);
    setGroupBy(next);
    setAggregates((current) => {
      if (next.length === 0) {
        return [];
      }
      return current.length > 0 ? current : [countDraft()];
    });
  };

  const addAggregate = (): void => {
    if (!aggregates().some((row) => row.func === "count")) {
      setAggregates((current) => [...current, countDraft()]);
      return;
    }
    const numeric = props.fields.filter(isNumericReportField);
    if (numeric.length === 0) {
      return;
    }
    const used = new Set(
      aggregates()
        .filter((row) => row.func === "sum")
        .map((row) => row.field),
    );
    const field = numeric.find((entry) => !used.has(entry.fieldname)) ?? numeric[0];
    if (field === undefined) {
      return;
    }
    setAggregates((current) => [
      ...current,
      {
        id: nextAggregateId++,
        func: "sum",
        field: field.fieldname,
        alias: aliasFor("sum", field.fieldname, current),
      },
    ]);
  };

  const updateAggregate = (
    id: number,
    patch: { func?: ReportAggregateFunc; field?: string },
  ): void => {
    setAggregates((current) =>
      current.map((row) => {
        if (row.id !== id) {
          return row;
        }
        const func = patch.func ?? row.func;
        const field =
          func === "count"
            ? ""
            : (patch.field ?? row.field) ||
              props.fields.find(isNumericReportField)?.fieldname ||
              "";
        if (func !== "count" && field === "") {
          return row;
        }
        return {
          ...row,
          func,
          field,
          alias: aliasFor(func, field, current, id),
        };
      }),
    );
  };

  const removeAggregate = (id: number): void => {
    setAggregates((current) => current.filter((row) => row.id !== id));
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
    const grouping = groupBy();
    let chosen = columns();
    if (chosen.length === 0 && grouping.length > 0) {
      chosen = [...grouping];
    }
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
    const drafts =
      grouping.length === 0
        ? []
        : aggregates().length === 0
          ? [countDraft()]
          : aggregates();
    for (const draft of drafts) {
      if (!isReportAggregateFunc(draft.func)) {
        setError(
          tOr(
            "views.report.builder.error_aggregate_function",
            "Aggregate {index} uses an unknown function: {func}.",
            [
              ["index", String(drafts.indexOf(draft) + 1)],
              ["func", String(draft.func)],
            ],
          ),
        );
        return;
      }
      if (draft.func !== "count" && draft.field === "") {
        setError(
          tOr(
            "views.report.builder.error_aggregate_field",
            "Aggregate {index} needs a valid numeric field: {field}.",
            [
              ["index", String(drafts.indexOf(draft) + 1)],
              ["field", "—"],
            ],
          ),
        );
        return;
      }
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
      groupBy: grouping,
      aggregates: drafts.map((draft) => ({
        func: draft.func,
        field: draft.func === "count" && draft.field === "" ? null : draft.field,
        alias: draft.alias,
      })),
    };

    setBusy(true);
    const editing = props.editing;
    const result = editing === null
      ? await createListReport({
          name: reportName,
          doctype: props.doctype,
          definition,
        } satisfies CreateListReportInput)
      : await updateListReport({
          name: editing.name,
          reportName,
          doctype: props.doctype,
          definition,
        });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    props.onSaved(result.value);
  };

  const editing = () => props.editing !== null;

  return (
    <Dialog
      open={props.open}
      title={
        editing()
          ? tOr("views.report.builder.edit_title", "Edit List Report")
          : tOr("views.report.builder.create_title", "New List Report")
      }
      description={
        editing()
          ? tOr(
              "views.report.builder.edit_description",
              "Change the saved columns, filters, grouping and ordering for this DocType.",
            )
          : tOr(
              "views.report.builder.create_description",
              "Save columns, filters, grouping and ordering as a Report document for this DocType.",
            )
      }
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
              ? editing()
                ? tOr("views.report.builder.updating", "Updating…")
                : tOr("views.report.builder.saving", "Saving…")
              : editing()
                ? tOr("views.report.builder.update", "Update report")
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
                "The table shows these fields in the order you pick them; name is the default. A grouped report shows its group keys and aggregates instead.",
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

          <ReportGroupingEditor
            fields={props.fields}
            groupBy={groupBy()}
            aggregates={aggregates()}
            onToggleGroup={toggleGroup}
            onAddAggregate={addAggregate}
            onUpdateAggregate={updateAggregate}
            onRemoveAggregate={removeAggregate}
          />

          <ReportFilterEditor
            fields={props.fields}
            rows={rows()}
            onAdd={addRow}
            onRemove={removeRow}
            onPickField={pickField}
            onUpdate={updateRow}
          />

          <ReportLayoutEditor
            fields={props.fields}
            sortField={sortField()}
            sortDirection={sortDirection()}
            limitText={limitText()}
            onSortField={setSortField}
            onSortDirection={setSortDirection}
            onLimit={setLimitText}
          />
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
