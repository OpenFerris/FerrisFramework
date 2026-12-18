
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { Icon } from "@/app/icons";
import { ListIcon, type ListIconName } from "@/components/list/icons";
import { tOr } from "@/app/text";
import type { ListMetaField } from "@/lib/list-meta";
import { OPERATOR_LABELS, operatorsFor } from "@/lib/list-filters";
import type { ListFilterOp } from "@/types/bridge";

/** The glyph each operator carries, the same set `filter_ops.rs` uses. */
const OPERATOR_ICONS: Record<ListFilterOp, ListIconName> = {
  like: "case-sensitive",
  equals: "equal",
  in: "list",
  gt: "chevron-up",
  gte: "chevrons-up",
  lt: "chevron-down",
  lte: "chevrons-down",
};

/** The short token on the trigger; `equals` reads as `eq`, like the Desk. */
function operatorToken(op: ListFilterOp): string {
  return op === "equals" ? "eq" : op;
}

export interface OperatorSelectProps {
  fieldtype: string;
  value: ListFilterOp;
  /** Visible label or `aria-label`; the row's field label belongs here. */
  label: string;
  /** Extra classes on the trigger (a quick row joins it into a group). */
  triggerClass?: string;
  onChange: (op: ListFilterOp) => void;
}

/**
 * The operator selector: a bordered trigger with the operator's glyph and
 * token (`= eq`, `Aa like`) plus the menu of every operator the field allows.
 *
 * The long label ("Equals") is the menu row; the trigger carries the token so
 * the row stays narrow, exactly like the Desk's `OperatorPicker`.
 */
export function OperatorSelect(props: OperatorSelectProps) {
  const options = () => operatorsFor(props.fieldtype);
  const selected = () => OPERATOR_LABELS[props.value];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        class={`inline-flex h-8! w-24 shrink-0 items-center justify-between gap-1 rounded-md border border-input bg-background px-2 text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:h-10! ${props.triggerClass ?? ""}`}
        aria-label={tOr("components.list.filter.operator_aria", "Filter type: {operator}", [
          ["operator", tOr(selected().key, selected().label)],
        ])}
        title={tOr(selected().key, selected().label)}
      >
        <ListIcon name={OPERATOR_ICONS[props.value]} class="size-4" />
        <span class="text-xs font-medium text-muted-foreground">
          {operatorToken(props.value)}
        </span>
        <Icon name="chevron-down" class="size-3.5 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" class="w-52">
        <For each={options()}>
          {(op) => (
            <DropdownMenuItem onSelect={() => props.onChange(op)}>
              <span class="inline-flex min-w-0 flex-1 items-center gap-2">
                <ListIcon name={OPERATOR_ICONS[op]} class="size-4" />
                <span class="truncate">
                  {tOr(OPERATOR_LABELS[op].key, OPERATOR_LABELS[op].label)}
                </span>
              </span>
              <Show when={op === props.value}>
                <ListIcon name="check" class="size-4 shrink-0 text-primary" />
              </Show>
            </DropdownMenuItem>
          )}
        </For>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface FilterValueInputProps {
  field: ListMetaField;
  value: string;
  /** Visible label; also the control's accessible name. */
  label: string;
  /** Control id, so a `<label for>` can point at it. */
  id?: string;
  /** Placeholder; the Desk shows "Value of <field>". */
  placeholder?: string;
  /** Extra classes (a quick row joins the control into its group). */
  class?: string;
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
          id={props.id}
          type={
            props.field.fieldtype === "Date"
              ? "date"
              : props.field.fieldtype === "Datetime"
                ? "datetime-local"
                : "text"
          }
          aria-label={props.label}
          placeholder={props.placeholder ?? props.label}
          class={props.class}
          value={props.value}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onChange={() => props.onCommit?.()}
        />
      }
    >
      <Select
        id={props.id}
        aria-label={props.label}
        class={props.class}
        selectClass={props.class}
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
