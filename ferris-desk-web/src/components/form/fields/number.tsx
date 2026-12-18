
import { ariaBool } from "@/lib/aria";
/**
 * Numeric controls: `Int`, `Float`, `Duration`, `Currency` and `Percent`.
 *
 * They are text inputs with `inputmode`, not `<input type="number">`, because a
 * number input reports an empty value while the text is a valid prefix (`12.`
 * or `12,`) and resets the field on the first decimal keystroke. The sanitizer
 * lives in `lib/form-layout.ts` and is the same rule the core's payload uses;
 * `Currency` and `Percent` add their unit as a token-coloured addon.
 *
 * `Duration` is the exception: it is edited as `HH:MM:SS` (or `MM:SS`) but the
 * field keeps the canonical integer seconds. The conversion is committed on
 * blur/Enter so a half-typed clock (`1:`) never reaches the document as zero.
 */

import { createEffect, createSignal, Show } from "solid-js";

import { t } from "@/app/text";
import { Input } from "@/components/ui/input";
import {
  formatDecimal,
  formatDuration,
  isDecimalType,
  parseDuration,
  sanitizeNumber,
} from "@/lib/form-layout";

import type { ControlProps } from "./types";

function NumberInput(props: ControlProps) {
  const allowDecimal = () => props.field.fieldtype !== "Int";
  const onInput = (raw: string) => props.onText(sanitizeNumber(raw, allowDecimal()));
  // Money keeps the declared scale in the control (`100` becomes `100.00`),
  // but the state and the payload keep the exact decimal string: the format is
  // applied here, on blur, and never through `Number`.
  const commitScale = () => {
    if (!isDecimalType(props.field.fieldtype)) {
      return;
    }
    const formatted = formatDecimal(props.field.value.text, props.field.precision);
    if (formatted !== props.field.value.text) {
      props.onText(formatted);
    }
  };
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
      onBlur={() => {
        commitScale();
        props.onBlur();
      }}
      onInput={(event) => onInput(event.currentTarget.value)}
    />
  );
}

export function NumberControl(props: ControlProps) {
  return <NumberInput {...props} />;
}

/** Stored seconds as the clock text the control edits; invalid text is kept. */
function storedDuration(raw: string): string {
  const text = raw.trim();
  if (text === "") {
    return "";
  }
  const seconds = parseDuration(text);
  return seconds === null ? text : formatDuration(seconds);
}

export function DurationControl(props: ControlProps) {
  const [draft, setDraft] = createSignal(storedDuration(props.field.value.text));
  const [error, setError] = createSignal<string | null>(null);
  const [editing, setEditing] = createSignal(false);
  const errorId = () => `${props.id}-duration-error`;
  const describedBy = () =>
    [props.describedBy, error() === null ? "" : errorId()]
      .filter((id) => typeof id === "string" && id !== "")
      .join(" ") || undefined;

  createEffect(
    () => props.field.value.text,
    (text) => {
      if (editing()) {
        return;
      }
      const shown = storedDuration(text);
      if (draft() !== shown) {
        setDraft(shown);
      }
    },
  );

  const commit = () => {
    const raw = draft().trim();
    if (raw === "") {
      setError(null);
      props.onText("");
      return;
    }
    const seconds = parseDuration(raw);
    if (seconds === null) {
      setError(t("components.form.duration.invalid"));
      return;
    }
    setError(null);
    setDraft(formatDuration(seconds));
    props.onText(String(seconds));
  };

  return (
    <div class="flex min-w-0 flex-col gap-1">
      <Input
        id={props.id}
        name={props.field.fieldname}
        type="text"
        autocomplete="off"
        class="tabular-nums"
        readonly={props.readOnly}
        placeholder={
          props.field.placeholder ?? t("components.form.duration.placeholder")
        }
        value={draft()}
        aria-invalid={ariaBool(error() !== null || props.field.error !== null)}
        aria-required={ariaBool(props.required)}
        aria-describedby={describedBy()}
        onFocus={() => setEditing(true)}
        onInput={(event) => {
          setError(null);
          setDraft(event.currentTarget.value);
        }}
        onBlur={() => {
          setEditing(false);
          commit();
          props.onBlur();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
      <Show when={error()}>
        {(message) => (
          <p class="text-xs text-destructive" id={errorId()} role="alert">
            {message()}
          </p>
        )}
      </Show>
    </div>
  );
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
