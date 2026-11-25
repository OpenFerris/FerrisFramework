/**
 * Non-interactive status pill. Colour is a token selected by `data-variant`,
 * never a palette utility.
 */

import clsx from "clsx";
import { splitProps, type JSX } from "solid-js";

export type BadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "success"
  | "warning"
  | "destructive";

export interface BadgeProps extends JSX.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

export function Badge(props: BadgeProps) {
  const [local, rest] = splitProps(props, ["variant", "class"]);
  return (
    <span
      {...rest}
      class={clsx("fd-badge", local.class)}
      data-variant={local.variant ?? "secondary"}
    />
  );
}
