
import { ariaBool } from "@/lib/aria";
/**
 * Date and time controls (`Date`, `Datetime`, `Time`, `Week`).
 *
 * The native inputs carry the locale-aware picker, keyboard entry and the
 * on-screen format. `Datetime` is the one that needs a translation: the native
 * control speaks `YYYY-MM-DDTHH:MM[:SS]`, while the engine stores
 * `YYYY-MM-DD HH:MM:SS` (or RFC 3339 with an offset), so the value is converted
 * in both directions and the offset is dropped — the Desk edits the wall clock,
 * never a time-zone-shifted one.
 */

import { createTrackedEffect, createSignal, createEffect } from "solid-js";

import { Input } from "@/components/ui/input";
import { fromDatetimeLocal, toDatetimeLocal } from "@/lib/form-layout";

import type { ControlProps } from "./types";

function attrs(props: ControlProps) {
  return {
    id: props.id,
    name: props.field.fieldname,
    readonly: props.readOnly,
    "aria-invalid": ariaBool(props.field.error !== null),
    "aria-required": ariaBool(props.required),
    "aria-describedby": props.describedBy,
    onBlur: () => props.onBlur(),
  };
}

export function DateControl(props: ControlProps) {
  return (
    <Input
      {...attrs(props)}
      type="date"
      value={props.field.value.text}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function DatetimeControl(props: ControlProps) {
  // The native control speaks `YYYY-MM-DDTHH:MM[:SS]`; the field stores the
  // wire's naive form. A local mirror keeps the browser's own segment editing
  // intact while every committed keystroke reaches the field.
  const [local, setLocal] = createSignal(toDatetimeLocal(props.field.value.text));
  createEffect(
    () => props.field.value.text,
    (text) => {
      const shown = toDatetimeLocal(text);
      if (local() !== shown) {
        setLocal(shown);
      }
    },
  );
  return (
    <Input
      {...attrs(props)}
      type="datetime-local"
      step={1}
      value={local()}
      onInput={(event) => {
        const value = event.currentTarget.value;
        setLocal(value);
        props.onText(fromDatetimeLocal(value));
      }}
    />
  );
}

export function TimeControl(props: ControlProps) {
  return (
    <Input
      {...attrs(props)}
      type="time"
      step={1}
      value={props.field.value.text}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function WeekControl(props: ControlProps) {
  return (
    <Input
      {...attrs(props)}
      type="week"
      value={props.field.value.text}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}
