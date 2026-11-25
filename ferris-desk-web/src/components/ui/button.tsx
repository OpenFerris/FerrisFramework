/**
 * Button primitive.
 *
 * Colour lives in `app.css` under `[data-variant]`, so a theme retargets every
 * button by repainting `:root`. `cva` is used only for the size class: folding
 * the variants into generated class names would hide the `data-variant` the CSS
 * and the tests read.
 */

import { cva } from "class-variance-authority";
import clsx from "clsx";
import { splitProps, type JSX } from "solid-js";

const buttonSize = cva("fd-button", {
  variants: {
    size: {
      sm: "fd-button--sm",
      md: "fd-button--md",
      icon: "fd-button--icon",
    },
  },
  defaultVariants: { size: "md" },
});

export type ButtonVariant =
  | "default"
  | "secondary"
  | "outline"
  | "ghost"
  | "destructive"
  | "link";

export type ButtonSize = "sm" | "md" | "icon";

export interface ButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export function Button(props: ButtonProps) {
  const [local, rest] = splitProps(props, ["variant", "size", "class", "type"]);
  return (
    <button
      {...rest}
      type={local.type ?? "button"}
      class={clsx(buttonSize({ size: local.size }), local.class)}
      data-variant={local.variant ?? "default"}
    />
  );
}
