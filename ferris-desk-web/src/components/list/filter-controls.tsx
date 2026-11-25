/**
 * The two controls the advanced builder and the quick rows share: the operator
 * menu and the value editor.
 *
 * They live together on purpose — `filter_ops.rs` in the hosted Desk makes the
 * same point: if the dropdown and the quick row offered different choices, the
 * same view would express different filters depending on where the user typed
 * it. The operator list comes from `operatorsFor`; the value control switches
 * on the fieldtype, and a `Link` field stays a text input because its `options`
 * is the target doctype, not a list of choices.
 */

import { For, Show } from "solid-js";

import { Input, Select } from "@/components/ui/input";
import { tOr } from "@/app/text";
import type { ListMetaField } from "@/lib/list-meta";
import { OPERATOR_LABELS, operatorsFor } from "@/lib/list-filters";
import type { ListFilterOp } from "@/types/bridge";

export interface OperatorSelectProps {
  fieldtype: string;
  value: ListFilterOp;
  /** Visible label or `aria-label`; the row's field label belongs here. */
  label: string;
  onChange: (op: ListFilterOp) => void;
}

export function OperatorSelect(props: OperatorSelectProps) {
  const options = () => operatorsFor(props.fieldtype);
  return (
    <Select
      aria-label={props.label}
      value={props.value}
      onChange={(event) => props.onChange(event.currentTarget.value as ListFilterOp)}
    >
      <For each={options()}>
        {(op) => <option value={op}>{tOr(OPERATOR_LABELS[op].key, OPERATOR_LABELS[op].label)}</option>}
      </For>
    </Select>
  );
}

export interface FilterValueInputProps {
  field: ListMetaField;
  value: string;
  /** Visible label; also the control's accessible name. */
  label: string;
  onInput: (value: string) => void;
  /** Fires once the value is complete (a `change`, not a keystroke). */
  onCommit?: () => void;
}

/** Newline-separated `Select` choices, trimmed and without blanks. */
export function selectOptions(options: string | null): string[] {
  if (options === null) {
    return [];
  }
  return options
    .split("\n")
    .map((option) => option.trim())
    .filter((option) => option !== "");
}

/**
 * The value half of a filter row, switched on the field's type.
 *
 * A blank option is always present for `Select`/`Check`: an empty value means
 * "this row is off", and the user needs a way back to it.
 */
export function FilterValueInput(props: FilterValueInputProps) {
  return (
    <Show
      when={props.field.fieldtype === "Select" || props.field.fieldtype === "Check"}
      fallback={
        <Input
          type={
            props.field.fieldtype === "Date"
              ? "date"
              : props.field.fieldtype === "Datetime"
                ? "datetime-local"
                : "text"
          }
          aria-label={props.label}
          placeholder={props.label}
          value={props.value}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onChange={() => props.onCommit?.()}
        />
      }
    >
      <Select
        aria-label={props.label}
        value={props.value}
        onChange={(event) => {
          props.onInput(event.currentTarget.value);
          props.onCommit?.();
        }}
      >
        <option value="">{tOr("components.list.filter.select", "Select…")}</option>
        <Show
          when={props.field.fieldtype === "Check"}
          fallback={
            <For each={selectOptions(props.field.options)}>
              {(option) => <option value={option}>{option}</option>}
            </For>
          }
        >
          <option value="true">{tOr("components.list.filter.yes", "Yes")}</option>
          <option value="false">{tOr("components.list.filter.no", "No")}</option>
        </Show>
      </Select>
    </Show>
  );
}
