/**
 * One field of a `FormView`.
 *
 * The core decides the type, the label, the flags and the error; this component
 * maps `fieldtype` to a native control and reports text/checked changes upward.
 * It never validates: validation is a `FieldError` the view already carries, and
 * the `Blur` command is what asks the core for it.
 *
 * `Table` and `JSON` fields edit their JSON source. A child table needs the
 * child DocType's metadata (column definitions), which `FormView` does not carry
 * yet, so rendering rows as a grid would mean inventing that metadata in
 * TypeScript. The payload builder in the core accepts the JSON array, so the
 * source is editable and valid today.
 */

import { For, Match, Show, Switch } from "solid-js";

import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { translate } from "@/lib/translate";
import type { FieldState, FieldValue } from "@/types/bridge";

export interface FormFieldProps {
  field: FieldState;
  /** A text area/table gets the full grid row. */
  wide: boolean;
  readOnly: boolean;
  required: boolean;
  onValue: (value: FieldValue) => void;
  onCheck: (checked: boolean) => void;
  onBlur: () => void;
}

export function FormField(props: FormFieldProps) {
  const id = () => `field-${props.field.fieldname.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const errorId = () => `${id()}-error`;
  const hintId = () => `${id()}-hint`;

  const label = () => props.field.label || props.field.fieldname;
  const placeholder = () =>
    props.field.placeholder ??
    (props.field.placeholder_key === null ? "" : translate(props.field.placeholder_key));
  const description = () =>
    props.field.description ??
    (props.field.description_key === null ? "" : translate(props.field.description_key));

  const describedBy = () => {
    const ids: string[] = [];
    if (description() !== "") {
      ids.push(hintId());
    }
    if (props.field.error !== null) {
      ids.push(errorId());
    }
    return ids.length === 0 ? undefined : ids.join(" ");
  };

  const emitText = (value: string) =>
    props.onValue({ text: value, checked: props.field.value.checked });

  const requiredMark = () => (
    <Show when={props.required}>
      <span class="fd-field__required" aria-hidden="true">
        *
      </span>
    </Show>
  );

  return (
    <div
      class={`fd-field${props.wide ? " fd-field--wide" : ""}${props.field.bold ? " fd-field--bold" : ""}`}
    >
      <Show
        when={props.field.fieldtype === "Check"}
        fallback={
          <>
            <label class="fd-field__label" for={id()}>
              {label()}
              {requiredMark()}
            </label>
            <FieldInput
              field={props.field}
              id={id()}
              name={props.field.fieldname}
              placeholder={placeholder()}
              readOnly={props.readOnly}
              required={props.required}
              describedBy={describedBy()}
              onValue={emitText}
              onBlur={() => props.onBlur()}
            />
            <Show when={description() !== ""}>
              <p class="fd-field__hint" id={hintId()}>
                {description()}
              </p>
            </Show>
          </>
        }
      >
        <div class="fd-field__control-row">
          <Checkbox
            id={id()}
            name={props.field.fieldname}
            checked={props.field.value.checked}
            disabled={props.readOnly}
            aria-invalid={props.field.error !== null}
            aria-required={props.required}
            aria-describedby={describedBy()}
            onBlur={() => props.onBlur()}
            onChange={(event) => props.onCheck(event.currentTarget.checked)}
          />
          <label class="fd-field__label" for={id()}>
            {label()}
            {requiredMark()}
          </label>
        </div>
        <Show when={description() !== ""}>
          <p class="fd-field__hint" id={hintId()}>
            {description()}
          </p>
        </Show>
      </Show>

      <Show when={props.field.error}>
        {(error) => (
          <p class="fd-field__error" id={errorId()} role="alert">
            {translate(error())}
          </p>
        )}
      </Show>
    </div>
  );
}

interface FieldInputProps {
  field: FieldState;
  id: string;
  name: string;
  placeholder: string;
  readOnly: boolean;
  required: boolean;
  describedBy: string | undefined;
  onValue: (value: string) => void;
  onBlur: () => void;
}

function FieldInput(props: FieldInputProps) {
  const common = () => ({
    id: props.id,
    name: props.name,
    placeholder: props.placeholder,
    readonly: props.readOnly,
    "aria-invalid": props.field.error !== null,
    "aria-required": props.required,
    "aria-describedby": props.describedBy,
    onBlur: () => props.onBlur(),
  });

  const value = () => props.field.value.text;

  return (
    <Switch>
      <Match when={props.field.fieldtype === "Select"}>
        <Select
          {...common()}
          disabled={props.readOnly}
          onChange={(event) => props.onValue(event.currentTarget.value)}
        >
          <option value="">—</option>
          <For each={options(props.field.options)}>
            {(option) => <option value={option}>{option}</option>}
          </For>
        </Select>
      </Match>
      <Match when={props.field.fieldtype === "Text" || props.field.fieldtype === "Long Text"}>
        <Textarea
          {...common()}
          rows={5}
          value={value()}
          onInput={(event) => props.onValue(event.currentTarget.value)}
        />
      </Match>
      <Match when={props.field.fieldtype === "Table" || props.field.fieldtype === "JSON"}>
        <Textarea
          {...common()}
          code
          rows={8}
          spellcheck={false}
          value={value()}
          onInput={(event) => props.onValue(event.currentTarget.value)}
        />
      </Match>
      <Match when={props.field.fieldtype === "Date"}>
        <Input
          {...common()}
          type="date"
          value={value()}
          onInput={(event) => props.onValue(event.currentTarget.value)}
        />
      </Match>
      <Match when={props.field.fieldtype === "Datetime"}>
        <Input
          {...common()}
          type="datetime-local"
          value={toLocalDatetime(value())}
          onInput={(event) => props.onValue(fromLocalDatetime(event.currentTarget.value))}
        />
      </Match>
      <Match when={props.field.fieldtype === "Time"}>
        <Input
          {...common()}
          type="time"
          value={value()}
          onInput={(event) => props.onValue(event.currentTarget.value)}
        />
      </Match>
      <Match when={isNumeric(props.field.fieldtype)}>
        <Input
          {...common()}
          type="number"
          value={value()}
          min={props.field.min_value ?? undefined}
          max={props.field.max_value ?? undefined}
          step={numberStep(props.field)}
          onInput={(event) => props.onValue(event.currentTarget.value)}
        />
      </Match>
      <Match when={props.field.fieldtype === "Password"}>
        <Input
          {...common()}
          type="password"
          value={value()}
          onInput={(event) => props.onValue(event.currentTarget.value)}
        />
      </Match>
      <Match when={true}>
        <Input
          {...common()}
          type="text"
          value={value()}
          onInput={(event) => props.onValue(event.currentTarget.value)}
        />
      </Match>
    </Switch>
  );
}

function options(raw: string | null): string[] {
  if (raw === null) {
    return [];
  }
  return raw
    .split("\n")
    .map((option) => option.trim())
    .filter((option) => option !== "");
}

function isNumeric(fieldtype: string): boolean {
  return (
    fieldtype === "Int" ||
    fieldtype === "Float" ||
    fieldtype === "Currency" ||
    fieldtype === "Percent"
  );
}

function numberStep(field: FieldState): string {
  if (field.fieldtype === "Int") {
    return "1";
  }
  if (field.precision !== null && field.precision > 0) {
    return `0.${"0".repeat(Math.max(0, field.precision - 1))}1`;
  }
  return "any";
}

/** `2026-11-25 09:30:00` -> `2026-11-25T09:30:00` for `datetime-local`. */
function toLocalDatetime(value: string): string {
  if (value === "") {
    return "";
  }
  return value.includes("T") ? value : value.replace(" ", "T");
}

/** The inverse, keeping the wire's space-separated format. */
function fromLocalDatetime(value: string): string {
  return value.replace("T", " ");
}
