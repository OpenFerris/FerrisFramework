/**
 * Form controls.
 *
 * Native `<input>`, `<select>`, `<textarea>` and a real checkbox: no wrapper
 * that re-implements focus, selection or autofill. The styling is one class per
 * control, and `aria-invalid` is the only state the CSS reads — the error text
 * itself is the caller's job, next to the control it belongs to.
 */

import clsx from "clsx";
import { splitProps, type JSX } from "solid-js";

export interface InputProps extends JSX.InputHTMLAttributes<HTMLInputElement> {}

export function Input(props: InputProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return <input {...rest} class={clsx("fd-input", local.class)} />;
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
      class={clsx("fd-textarea", local.code && "fd-textarea--code", local.class)}
    />
  );
}

export interface SelectProps extends JSX.SelectHTMLAttributes<HTMLSelectElement> {}

export function Select(props: SelectProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return <select {...rest} class={clsx("fd-select", local.class)} />;
}

export interface CheckboxProps extends JSX.InputHTMLAttributes<HTMLInputElement> {}

export function Checkbox(props: CheckboxProps) {
  const [local, rest] = splitProps(props, ["class", "type"]);
  return <input {...rest} type="checkbox" class={clsx("fd-checkbox", local.class)} />;
}
