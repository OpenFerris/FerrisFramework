/**
 * Button primitive — the Solid twin of `ferris_web_ui::components::ui::button`.
 *
 * The class contract is the catalog's: `.ferris-button` plus exactly one
 * `.ferris-button--<variant>` modifier, so a rule copied from a Leptos view
 * (or a plugin stylesheet that targets `.ferris-button--primary`) keeps
 * working. `data-variant`/`data-size` mirror the same decision for CSS hooks
 * and tests without making the colour a generated class name.
 *
 * Structure, size and interaction utilities are identical to the Rust
 * `variants!` block; only the colour lives in `components.css`.
 */

import { splitProps } from "@/lib/solid-compat";

import { cva, type VariantProps } from "class-variance-authority";
import clsx from "clsx";

import type { JSX } from "@solidjs/web";

const button = cva(
  [
    "ferris-button",
    "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium",
    "disabled:pointer-events-none disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0",
    "outline-none w-fit cursor-pointer active:scale-[0.98] active:opacity-100 touch-manipulation select-none",
    "[-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]",
  ],
  {
    variants: {
      variant: {
        default: "ferris-button--default shadow-xs",
        destructive: "ferris-button--destructive shadow-xs",
        outline: "ferris-button--outline border shadow-xs",
        secondary: "ferris-button--secondary shadow-xs",
        ghost: "ferris-button--ghost",
        accent: "ferris-button--accent",
        link: "ferris-button--link underline-offset-4 hover:underline",
        warning: "ferris-button--warning",
        success: "ferris-button--success",
        bordered: "ferris-button--bordered border",
      },
      // Desktop metrics are the Desk's. `max-md:` gives a finger a ~40px
      // target on phones without moving the desktop layout.
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3 max-md:h-10 max-md:px-4",
        sm: "h-8 rounded-md gap-1.5 px-3 has-[>svg]:px-2.5 max-md:h-10 max-md:px-4",
        lg: "h-10 rounded-md px-6 has-[>svg]:px-4",
        icon: "size-9 max-md:size-10",
        "icon-sm": "size-8 rounded-md max-md:size-10",
        "icon-xs": "size-6 rounded-md max-md:size-10",
        mobile: "px-6 py-3 rounded-[24px]",
        badge: "px-2.5 py-0.5 text-xs",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export type ButtonVariant = NonNullable<VariantProps<typeof button>["variant"]>;
export type ButtonSize = NonNullable<VariantProps<typeof button>["size"]> | "md";

export interface ButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  /** `md` is the pre-port alias of `default`; both emit the same class. */
  size?: ButtonSize;
}

export function Button(props: ButtonProps) {
  const [local, rest] = splitProps(props, ["variant", "size", "class", "type"]);
  const variant = () => local.variant ?? "default";
  const size = () => (local.size === "md" ? "default" : (local.size ?? "default"));

  return (
    <button
      {...rest}
      type={local.type ?? "button"}
      class={clsx(button({ variant: variant(), size: size() }), local.class)}
      data-variant={variant()}
      data-size={size()}
    />
  );
}
