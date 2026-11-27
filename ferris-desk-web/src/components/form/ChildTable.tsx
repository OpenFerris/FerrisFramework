/**
 * The editable grid of one `Table` field.
 *
 * The core owns every mutation: `AddChildRow`, `RemoveChildRow`,
 * `MoveChildRow` and `SetChildField` rewrite the field's JSON array and
 * renumber `idx`, and the next `FormView` is what this grid paints. There is no
 * second copy of the rows here.
 *
 * **Known gap.** `FormView` does not carry the child DocType's metadata yet, so
 * the page fetches `/api/doctype/meta/<field.options>` alongside the form. When
 * that answer has not landed (or the server predates it), the columns come from
 * the keys the stored rows actually have — the rows stay editable instead of
 * being hidden behind a "pending" notice. The proper fix is for the core to
 * project `child_meta` next to the table field; it is listed in the M3 report.
 */

import { ariaBool } from "@/lib/aria";
import { on } from "@/lib/solid-compat";

import { createTrackedEffect, createMemo, For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { t } from "@/app/text";
import { Checkbox, Input, Select } from "@/components/ui/input";
import {
  childCellBool,
  childCellText,
  childColumns,
  childColumnsEqual,
  fieldLabel,
  parseChildRows,
  rowValue,
  sanitizeNumber,
  toChildCell,
  toDatetimeLocal,
  fromDatetimeLocal,
  type ChildColumn,
} from "@/lib/form-layout";
import { translate } from "@/lib/translate";
import type { FormCommand, FieldState, JsonValue } from "@/types/bridge";

export interface ChildTableProps {
  field: FieldState;
  readOnly: boolean;
  required: boolean;
  /** The child DocType's `DynMeta`, once the page fetched it. */
  childMeta: unknown;
  /** Ask the page to load `/api/doctype/meta/<doctype>` (cached there). */
  onNeedMeta: (fieldname: string, doctype: string) => void;
  onCommand: (command: FormCommand) => void;
}

export function ChildTable(props: ChildTableProps) {
  const parsed = createMemo(() => parseChildRows(props.field.value.text));
  const rows = () => parsed().rows;
  const columns = createMemo<ChildColumn[]>(
    () => childColumns(props.childMeta, rows()),
    { equals: childColumnsEqual },
  );

  const childDoctype = () => (props.field.options ?? "").trim();

  // Only the target DocType matters; following the whole field would ask for
  // the metadata on every keystroke in an unrelated input.
  createTrackedEffect(
    on(childDoctype, (doctype) => {
      if (doctype !== "" && props.childMeta === null) {
        props.onNeedMeta(props.field.fieldname, doctype);
      }
    }),
  );

  const setCell = (row: number, fieldname: string, value: JsonValue) => {
    props.onCommand({
      SetChildField: { table: props.field.fieldname, row, field: fieldname, value },
    });
  };

  const addRow = () => {
    props.onCommand({
      AddChildRow: { table: props.field.fieldname, child_meta: props.childMeta ?? null },
    });
  };

  const removeRow = (row: number) => {
    props.onCommand({ RemoveChildRow: { table: props.field.fieldname, row } });
  };

  const moveRow = (from: number, to: number) => {
    if (to < 0 || to >= rows().length) {
      return;
    }
    props.onCommand({ MoveChildRow: { table: props.field.fieldname, from, to } });
  };

  const title = () => fieldLabel(props.field);
  const colSpan = () => columns().length + (props.readOnly ? 0 : 1);

  return (
    <div class="flex min-w-0 flex-col gap-2" data-name="ChildTable">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex min-w-0 items-baseline gap-2">
          <h4 class="text-sm font-semibold text-foreground">
            {title()}
            <Show when={props.required}>
              <span class="text-destructive" aria-hidden="true">
                {" *"}
              </span>
            </Show>
          </h4>
          <Show when={childDoctype() !== ""}>
            <span class="text-xs text-muted-foreground">{childDoctype()}</span>
          </Show>
        </div>
        <Show when={!props.readOnly}>
          <Button variant="outline" size="sm" onClick={addRow}>
            {t("components.form.child_table.add_row")}
          </Button>
        </Show>
      </div>

      <Show when={props.field.error}>
        {(error) => (
          <p class="text-xs font-medium text-destructive" role="alert">
            {translate(error())}
          </p>
        )}
      </Show>

      <Show when={parsed().error}>
        {(message) => (
          <p
            class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            {t(message())}
          </p>
        )}
      </Show>

      <Show when={parsed().error === null}>
        <div class="overflow-x-auto rounded-lg border border-border">
          <table class="w-full text-sm">
            <caption class="sr-only">
              {t("components.form.child_table.caption", [["label", title()]])}
            </caption>
            <thead class="bg-muted/40">
              <tr>
                <For each={columns()}>
                  {(column) => (
                    <th
                      scope="col"
                      class="px-3 py-2 text-left font-medium whitespace-nowrap"
                    >
                      <span>{column.label}</span>
                      <Show when={column.required}>
                        <span class="text-destructive" aria-hidden="true">
                          {" *"}
                        </span>
                      </Show>
                    </th>
                  )}
                </For>
                <Show when={!props.readOnly}>
                  <th scope="col" class="w-24 px-2 py-2">
                    <span class="sr-only">{t("components.form.child_table.actions")}</span>
                  </th>
                </Show>
              </tr>
            </thead>
            <tbody>
              <Show when={rows().length > 0} fallback={<EmptyRows colSpan={colSpan()} required={props.required} />}>
                <For each={rows()} keyed={false}>
                  {(row, index) => (
                    <tr class="border-t border-border">
                      <For each={columns()}>
                        {(column) => (
                          <Cell
                            row={row()}
                            index={index}
                            column={column}
                            table={props.field.fieldname}
                            readOnly={props.readOnly || column.readOnly}
                            required={column.required}
                            onSet={setCell}
                          />
                        )}
                      </For>
                      <Show when={!props.readOnly}>
                        <td class="px-2 py-1.5 text-right whitespace-nowrap">
                          <div class="inline-flex items-center gap-0.5">
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={t("components.form.child_table.move_row_up", [
                                ["row", String(index + 1)],
                              ])}
                              disabled={index === 0}
                              onClick={() => moveRow(index, index - 1)}
                            >
                              <span aria-hidden="true">↑</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={t("components.form.child_table.move_row_down", [
                                ["row", String(index + 1)],
                              ])}
                              disabled={index === rows().length - 1}
                              onClick={() => moveRow(index, index + 1)}
                            >
                              <span aria-hidden="true">↓</span>
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              aria-label={t("components.form.child_table.remove_row_at", [
                                ["row", String(index + 1)],
                              ])}
                              onClick={() => removeRow(index)}
                            >
                              <span aria-hidden="true">×</span>
                            </Button>
                          </div>
                        </td>
                      </Show>
                    </tr>
                  )}
                </For>
              </Show>
            </tbody>
          </table>
        </div>
        <Show when={props.childMeta === null && columns().length > 0}>
          <p class="text-xs text-muted-foreground">
            {t("components.form.child_table.columns_derived")}
          </p>
        </Show>
        <Show when={props.childMeta === null && columns().length === 0}>
          <p class="text-xs text-muted-foreground">
            {t("components.form.child_table.no_columns_yet")}
          </p>
        </Show>
      </Show>
    </div>
  );
}

function EmptyRows(props: { colSpan: number; required: boolean }) {
  return (
    <tr>
      <td
        class="px-3 py-6 text-center text-muted-foreground"
        colspan={String(Math.max(1, props.colSpan))}
      >
        {props.required ? (
          <span class="text-destructive">
            {t("components.form.validation.table_rows")}
          </span>
        ) : (
          <>
            {props.colSpan > 0
              ? t("components.form.child_table.empty_hint")
              : t("components.form.child_table.empty")}
          </>
        )}
      </td>
    </tr>
  );
}

interface CellProps {
  row: JsonValue;
  index: number;
  column: ChildColumn;
  table: string;
  readOnly: boolean;
  required: boolean;
  onSet: (row: number, fieldname: string, value: JsonValue) => void;
}

function Cell(props: CellProps) {
  const value = () => rowValue(props.row, props.column.fieldname);
  const id = () =>
    `child-${props.table}-${props.index}-${props.column.fieldname}`.replace(
      /[^a-zA-Z0-9_-]/g,
      "-",
    );
  const text = () => childCellText(value(), props.column.fieldtype);

  const onInput = (raw: string) => {
    const fieldtype = props.column.fieldtype;
    const cleaned =
      fieldtype === "Int" || fieldtype === "Float" || fieldtype === "Currency" || fieldtype === "Percent"
        ? sanitizeNumber(raw, fieldtype !== "Int")
        : raw;
    props.onSet(props.index, props.column.fieldname, toChildCell(cleaned, fieldtype));
  };

  return (
    <td class="px-2 py-1.5">
      <Show
        when={!props.readOnly}
        fallback={
          <span class="block px-1 text-muted-foreground">
            {props.column.fieldtype === "Check"
              ? childCellBool(value())
                ? "Yes"
                : "No"
              : text() || "—"}
          </span>
        }
      >
        <SwitchCell
          id={id()}
          label={props.column.label}
          column={props.column}
          value={text()}
          checked={childCellBool(value())}
          required={props.required}
          onText={onInput}
          onCheck={(checked) =>
            props.onSet(props.index, props.column.fieldname, checked)
          }
        />
      </Show>
    </td>
  );
}

interface SwitchCellProps {
  id: string;
  label: string;
  column: ChildColumn;
  value: string;
  checked: boolean;
  required: boolean;
  onText: (raw: string) => void;
  onCheck: (checked: boolean) => void;
}

function SwitchCell(props: SwitchCellProps) {
  if (props.column.fieldtype === "Check") {
    return (
      <Checkbox
        id={props.id}
        checked={props.checked}
        aria-label={props.label}
        aria-required={ariaBool(props.required)}
        onChange={(event) => props.onCheck(event.currentTarget.checked)}
      />
    );
  }
  if (props.column.fieldtype === "Select") {
    const options = (props.column.options ?? "")
      .split("\n")
      .map((option) => option.trim())
      .filter((option) => option !== "");
    return (
      <Select
        id={props.id}
        class="h-8 min-w-28 text-sm"
        value={props.value}
        aria-label={props.label}
        aria-required={ariaBool(props.required)}
        onChange={(event) => props.onText(event.currentTarget.value)}
      >
        <option value="">—</option>
        <For each={options}>{(option) => <option value={option}>{option}</option>}</For>
      </Select>
    );
  }
  if (props.column.fieldtype === "Date") {
    return (
      <Input
        id={props.id}
        type="date"
        class="h-8 min-w-32 text-sm"
        value={props.value}
        aria-label={props.label}
        aria-required={ariaBool(props.required)}
        // The cell writes on `change` (blur), not on every keystroke: the core
        // stores a typed JSON value, and rewriting it while the user types
        // would turn `2.` into `2` before the decimal digit arrives.
        onChange={(event) => props.onText(event.currentTarget.value)}
      />
    );
  }
  if (props.column.fieldtype === "Datetime") {
    return (
      <Input
        id={props.id}
        type="datetime-local"
        class="h-8 min-w-40 text-sm"
        value={toDatetimeLocal(props.value)}
        aria-label={props.label}
        aria-required={ariaBool(props.required)}
        onChange={(event) => props.onText(fromDatetimeLocal(event.currentTarget.value))}
      />
    );
  }
  const numeric =
    props.column.fieldtype === "Int" ||
    props.column.fieldtype === "Float" ||
    props.column.fieldtype === "Currency" ||
    props.column.fieldtype === "Percent";
  return (
    <Input
      id={props.id}
      type="text"
      inputmode={numeric ? (props.column.fieldtype === "Int" ? "numeric" : "decimal") : "text"}
      class="h-8 min-w-32 text-sm"
      value={props.value}
      aria-label={props.label}
      aria-required={ariaBool(props.required)}
      onChange={(event) => props.onText(event.currentTarget.value)}
    />
  );
}
