
import { ariaBool } from "@/lib/aria";
/**
 * Text-family controls.
 *
 * `Data` is the single-line input; `Text`/`Small Text`/`Long Text` share the
 * multiline control (3/3/4 rows, as `field_types/text.rs`); `Code` and
 * `HTML Editor` reuse it with a monospace face. The editors that need their own
 * behaviour are in `rich.tsx`, and `Phone` is a plain `tel` input here (the
 * country picker of the Leptos build is a follow-up; see the M3 report).
 */

import { Show } from "solid-js";

import { Input, Textarea } from "@/components/ui/input";

import type { ControlProps } from "./types";

function common(props: ControlProps) {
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

export function DataControl(props: ControlProps) {
  return (
    <Input
      {...common(props)}
      type="text"
      autocomplete="off"
      value={props.field.value.text}
      maxlength={props.field.max_length ?? undefined}
      placeholder={props.field.placeholder ?? ""}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function TextAreaControl(props: ControlProps) {
  const rows = () => (props.field.fieldtype === "Long Text" ? 4 : 3);
  return (
    <Textarea
      {...common(props)}
      rows={rows()}
      value={props.field.value.text}
      maxlength={props.field.max_length ?? undefined}
      placeholder={props.field.placeholder ?? ""}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function CodeControl(props: ControlProps) {
  return (
    <Textarea
      {...common(props)}
      code
      rows={6}
      spellcheck={false}
      value={props.field.value.text}
      maxlength={props.field.max_length ?? undefined}
      placeholder={props.field.placeholder ?? ""}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function JsonControl(props: ControlProps) {
  const invalid = () => {
    const text = props.field.value.text.trim();
    if (text === "") {
      return false;
    }
    try {
      const value: unknown = JSON.parse(text);
      return !(Array.isArray(value) || (value !== null && typeof value === "object"));
    } catch {
      return true;
    }
  };
  return (
    <Textarea
      {...common(props)}
      code
      rows={8}
      spellcheck={false}
      value={props.field.value.text}
      placeholder={props.field.placeholder ?? '{"key": "value"}'}
      aria-invalid={ariaBool(props.field.error !== null || invalid())}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function PasswordControl(props: ControlProps) {
  return (
    <Input
      {...common(props)}
      type="password"
      autocomplete="new-password"
      value={props.field.value.text}
      maxlength={props.field.max_length ?? undefined}
      placeholder={props.field.placeholder ?? ""}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function EmailControl(props: ControlProps) {
  return (
    <Input
      {...common(props)}
      type="email"
      autocomplete="email"
      value={props.field.value.text}
      placeholder={props.field.placeholder ?? ""}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function PhoneControl(props: ControlProps) {
  return (
    <Input
      {...common(props)}
      type="tel"
      autocomplete="tel"
      value={props.field.value.text}
      placeholder={props.field.placeholder ?? ""}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

export function UrlControl(props: ControlProps) {
  return (
    <Input
      {...common(props)}
      type="url"
      autocomplete="url"
      value={props.field.value.text}
      placeholder={props.field.placeholder ?? ""}
      onInput={(event) => props.onText(event.currentTarget.value)}
    />
  );
}

/**
 * Introspection field (`Read Only`): a value with no widget. An empty value is
 * an em dash, not a blank bordered box (which reads as a broken control).
 */
export function ReadOnlyControl(props: ControlProps) {
  return (
    <p
      id={props.id}
      class="rounded-md border bg-muted/40 px-3 py-2 text-sm text-foreground"
      aria-label={props.field.label}
    >
      <Show
        when={props.field.value.text.trim() !== ""}
        fallback={<span class="text-muted-foreground">—</span>}
      >
        {props.field.value.text}
      </Show>
    </p>
  );
}
