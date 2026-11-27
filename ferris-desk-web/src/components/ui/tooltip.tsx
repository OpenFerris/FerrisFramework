/**
 * Tooltip — the Solid twin of `ferris_web_ui::components::ui::tooltip`.
 *
 * CSS-only, like the Desk: visibility follows `:hover` (and `:focus-within`,
 * which the Rust widget lacks) via `app.css`, so there is no portal, no
 * positioning library and no JS state. `role="tooltip"` plus
 * `aria-describedby` on the trigger carries the hint to assistive technology;
 * the Desk's `TooltipContent` positions top by default with the same four
 * `data-position` values.
 *
 * Pass the trigger as a child, or as a function receiving the id to put on its
 * own `aria-describedby` when the trigger is not a single wrapper element.
 */

import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";
import { createUniqueId } from "solid-js";
import type { JSX } from "@solidjs/web";

export type TooltipPosition = "top" | "right" | "bottom" | "left";

export interface TooltipProps {
  /** The hint itself; a plain string or rich inline markup. */
  label: JSX.Element;
  position?: TooltipPosition;
  children: JSX.Element | ((describedBy: string) => JSX.Element);
  class?: string;
}

export function Tooltip(props: TooltipProps) {
  const [local, rest] = splitProps(props, ["label", "position", "children", "class"]);
  const id = `tooltip-${createUniqueId()}`;
  const position = () => local.position ?? "top";

  return (
    <span {...rest} class={clsx("ferris-tooltip", local.class)}>
      {typeof local.children === "function" ? (
        local.children(id)
      ) : (
        <span aria-describedby={id}>{local.children}</span>
      )}
      <span
        role="tooltip"
        id={id}
        data-position={position()}
        class="ferris-tooltip__content"
      >
        {local.label}
      </span>
    </span>
  );
}
