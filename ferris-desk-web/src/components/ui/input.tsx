/**
 * Form controls — native `<input>`, `<select>`, `<textarea>`, `<label>` and a
 * real `<input type="checkbox">`; no wrapper re-implements focus, selection or
 * autofill. Classes and sizing utilities are the ones the Leptos
 * `Input`/`Textarea`/`Label` emit, so the same catalog rules (`.ferris-input`,
 * `.ferris-textarea`, `.ferris-label`, `.ferris-checkbox`) apply.
 *
 * `aria-invalid` is the only error state the CSS reads; the error text itself
 * is the caller's job, next to the control it belongs to. The native checkbox
 * is deliberate: the Rust checkbox is a `role="checkbox"` button only because
 * it paints its own check glyph, while a DOM `<input>` already owns the
 * keyboard model, the label association and the form semantics.
 */

import { splitProps } from "@/lib/solid-compat";

import { cva } from "class-variance-authority";
import clsx from "clsx";

import type { JSX } from "@solidjs/web";

const control = cva(
  [
    "flex w-full min-w-0 rounded-md border px-3 py-1 text-base shadow-xs",
    "transition-[color,box-shadow] outline-none",
    "disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
    "file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium",
  ],
  {
    variants: {
      control: {
        input: "ferris-input h-9 max-md:h-10 py-1",
        textarea: "ferris-textarea field-sizing-content min-h-16 py-2",
        select:
          "ferris-input h-9 max-md:h-10 cursor-pointer appearance-none pe-8 has-[option[disabled]:checked]:text-muted-foreground",
      },
    },
    defaultVariants: { control: "input" },
  },
);

export interface InputProps extends JSX.InputHTMLAttributes<HTMLInputElement> {}

export function Input(props: InputProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return <input {...rest} class={clsx(control({ control: "input" }), local.class)} />;
}

export interface TextareaProps extends JSX.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Monospace and tab-sized, for a `JSON`/`Table` field. */
  code?: boolean;
}

export function Textarea(props: TextareaProps) {
  const [local, rest] = splitProps(props, ["class", "code"]);
  return (
    <textarea
      {...rest}
      class={clsx(
        control({ control: "textarea" }),
        local.code && "font-mono text-[0.8125rem] [tab-size:2]",
        local.class,
      )}
    />
  );
}

export interface SelectProps extends JSX.SelectHTMLAttributes<HTMLSelectElement> {}

export function Select(props: SelectProps) {
  const [local, rest] = splitProps(props, ["class", "children"]);
  return (
    // The wrapper hosts the Desk's `ChevronDown` affordance: the select keeps
    // `appearance-none` and the arrow is decorative, so the native popup and
    // keyboard model survive while the control matches the Leptos `SelectNative`.
    <div class="relative w-full">
      <select {...rest} class={clsx(control({ control: "select" }), local.class)}>
        {local.children}
      </select>
      <span
        aria-hidden="true"
        class="pointer-events-none absolute inset-y-0 end-0 flex h-full w-9 items-center justify-center text-muted-foreground/80"
      >
        <svg
          viewBox="0 0 24 24"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </span>
    </div>
  );
}

export interface LabelProps extends JSX.LabelHTMLAttributes<HTMLLabelElement> {}

export function Label(props: LabelProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <label
      {...rest}
      class={clsx(
        "ferris-label flex items-center gap-2 text-sm leading-none font-medium select-none",
        local.class,
      )}
    />
  );
}

export interface CheckboxProps extends JSX.InputHTMLAttributes<HTMLInputElement> {}

export function Checkbox(props: CheckboxProps) {
  const [local, rest] = splitProps(props, ["class", "type"]);
  return (
    <input
      {...rest}
      type="checkbox"
      class={clsx(
        "ferris-checkbox size-4 max-md:size-5 accent-primary outline-none",
        local.class,
      )}
    />
  );
}
