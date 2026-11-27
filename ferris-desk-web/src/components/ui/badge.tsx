/**
 * Non-interactive status pill — the Solid twin of
 * `ferris_web_ui::components::ui::badge`.
 *
 * Colour is a catalog token selected by `ferris-badge--<variant>` (and the
 * matching `data-variant`), never a palette utility. Sizes are the Rust
 * `variants!` block verbatim.
 */

import { splitProps } from "@/lib/solid-compat";

import { cva, type VariantProps } from "class-variance-authority";
import clsx from "clsx";

import type { JSX } from "@solidjs/web";

const badge = cva("ferris-badge inline-flex items-center font-semibold rounded-md border w-fit", {
  variants: {
    variant: {
      default: "ferris-badge--default shadow",
      secondary: "ferris-badge--secondary",
      accent: "ferris-badge--accent",
      muted: "ferris-badge--muted",
      destructive: "ferris-badge--destructive shadow",
      outline: "ferris-badge--outline",
      success: "ferris-badge--success",
      warning: "ferris-badge--warning",
      info: "ferris-badge--info",
    },
    size: {
      default: "px-2.5 py-0.5 text-xs",
      sm: "px-1.5 py-0.5 text-[10px]",
      lg: "px-3 py-1 text-sm",
    },
  },
  defaultVariants: { variant: "default", size: "default" },
});

export type BadgeVariant = NonNullable<VariantProps<typeof badge>["variant"]>;
export type BadgeSize = NonNullable<VariantProps<typeof badge>["size"]>;

export interface BadgeProps extends JSX.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  size?: BadgeSize;
}

export function Badge(props: BadgeProps) {
  const [local, rest] = splitProps(props, ["variant", "size", "class"]);
  const variant = () => local.variant ?? "default";

  return (
    <span
      {...rest}
      class={clsx(badge({ variant: variant(), size: local.size }), local.class)}
      data-variant={variant()}
      data-size={local.size ?? "default"}
    />
  );
}
