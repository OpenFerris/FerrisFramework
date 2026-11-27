
import { ariaBool } from "@/lib/aria";
/**
 * Numeric controls: `Int`, `Float`, `Duration`, `Currency` and `Percent`.
 *
 * They are text inputs with `inputmode`, not `<input type="number">`, because a
 * number input reports an empty value while the text is a valid prefix (`12.`
 * or `12,`) and resets the field on the first decimal keystroke. The sanitizer
 * lives in `lib/form-layout.ts` and is the same rule the core's payload uses;
 * `Currency` and `Percent` add their unit as a token-coloured addon.
 */

import { Input } from "@/components/ui/input";
import { sanitizeNumber } from "@/lib/form-layout";

import type { ControlProps } from "./types";

function NumberInput(props: ControlProps) {
  const allowDecimal = () => props.field.fieldtype !== "Int";
  const onInput = (raw: string) => props.onText(sanitizeNumber(raw, allowDecimal()));
  return (
    <Input
      id={props.id}
      name={props.field.fieldname}
      type="text"
      inputmode={allowDecimal() ? "decimal" : "numeric"}
      autocomplete="off"
      class="tabular-nums"
      readonly={props.readOnly}
      placeholder={props.field.placeholder ?? ""}
      value={props.field.value.text}
      aria-invalid={ariaBool(props.field.error !== null)}
      aria-required={ariaBool(props.required)}
      aria-describedby={props.describedBy}
      onBlur={() => props.onBlur()}
      onInput={(event) => onInput(event.currentTarget.value)}
    />
  );
}

export function NumberControl(props: ControlProps) {
  return <NumberInput {...props} />;
}

export function CurrencyControl(props: ControlProps) {
  return (
    <div class="flex min-w-0 items-stretch">
      <span
        aria-hidden="true"
        class="inline-flex items-center rounded-s-md border border-e-0 bg-muted px-2.5 text-sm text-muted-foreground"
      >
        {props.field.options?.trim() !== "" && props.field.options !== null ? props.field.options : "$"}
      </span>
      <div class="min-w-0 flex-1">
        <NumberInput {...props} />
      </div>
    </div>
  );
}

export function PercentControl(props: ControlProps) {
  return (
    <div class="flex min-w-0 items-stretch">
      <div class="min-w-0 flex-1">
        <NumberInput {...props} />
      </div>
      <span
        aria-hidden="true"
        class="inline-flex items-center rounded-e-md border border-s-0 bg-muted px-2.5 text-sm text-muted-foreground"
      >
        %
      </span>
    </div>
  );
}
