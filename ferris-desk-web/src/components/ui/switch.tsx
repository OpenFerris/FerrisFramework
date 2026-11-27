/**
 * Switch — the Solid twin of `ferris_web_ui::components::ui::switch`.
 *
 * A `<button role="switch" aria-checked>` with the catalog's
 * `.ferris-switch` / `.ferris-switch__thumb`; the track keeps its 44×24 shape
 * and the thumb travels through `data-state`, exactly like the Rust widget.
 * Works controlled (`checked` + `onCheckedChange`) or uncontrolled
 * (`defaultChecked`), so a form and a local toggle share one component.
 */

import { ariaBool } from "@/lib/aria";
import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";
import { createSignal } from "solid-js";
import type { JSX } from "@solidjs/web";

import { callHandler } from "./handler";

export interface SwitchProps
  extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
}

export function Switch(props: SwitchProps) {
  const [local, rest] = splitProps(props, [
    "class",
    "checked",
    "defaultChecked",
    "onCheckedChange",
    "onClick",
    "disabled",
    "type",
  ]);
  const [internal, setInternal] = createSignal(local.defaultChecked ?? false);
  const isChecked = () => local.checked ?? internal();
  const state = () => (isChecked() ? "checked" : "unchecked");

  const toggle = () => {
    const next = !isChecked();
    if (local.checked === undefined) {
      setInternal(next);
    }
    local.onCheckedChange?.(next);
  };

  return (
    <button
      {...rest}
      type={local.type ?? "button"}
      role="switch"
      aria-checked={ariaBool(isChecked())}
      disabled={local.disabled}
      data-state={state()}
      class={clsx(
        "ferris-switch relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent outline-none transition-colors",
        "disabled:cursor-not-allowed disabled:opacity-50",
        "max-md:after:absolute max-md:after:-inset-y-2.5 max-md:after:inset-x-0 max-md:after:content-['']",
        local.class,
      )}
      onClick={(event) => {
        toggle();
        callHandler(local.onClick, event);
      }}
    >
      <span
        data-state={state()}
        class="ferris-switch__thumb block size-5 rounded-full ring-0 shadow-lg transition-transform pointer-events-none data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0"
      />
    </button>
  );
}
