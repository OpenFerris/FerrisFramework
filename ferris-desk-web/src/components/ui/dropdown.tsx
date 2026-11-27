/**
 * Dropdown menu — the menu flavour of `Popover`, matching
 * `ferris_web_ui::components::ui::dropdown_menu`.
 *
 * The trigger, light-dismiss, Escape and top-layer behaviour are the Popover
 * API's; this file only adds the menu roles and the row surface. Rows are real
 * `<button>`/`<a>` elements, and choosing one closes the menu (`data-dropdown-close`
 * in the Rust build). The content keeps the Desk's `bg-card` + `rounded-xl`
 * panel rather than the generic popover's `--popover` surface, exactly as the
 * Rust `DropdownMenuContent` does.
 */

import { ariaBool } from "@/lib/aria";
import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";
import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { callHandler } from "./handler";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
  usePopover,
  type PopoverAlign,
  type PopoverProps,
} from "./popover";

export function DropdownMenu(props: PopoverProps) {
  return <Popover {...props} />;
}

export interface DropdownMenuTriggerProps
  extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {}

export function DropdownMenuTrigger(props: DropdownMenuTriggerProps) {
  return <PopoverTrigger {...props} haspopup="menu" />;
}

export interface DropdownMenuContentProps extends JSX.HTMLAttributes<HTMLDivElement> {
  align?: PopoverAlign;
}

export function DropdownMenuContent(props: DropdownMenuContentProps) {
  const [local, rest] = splitProps(props, ["class", "align", "onKeyDown"]);

  // WAI-ARIA menu keyboard model: arrow keys move between rows, Home/End jump
  // to the edges. Escape and outside clicks are the Popover API's business.
  const onKeyDown = (
    event: KeyboardEvent & { currentTarget: HTMLDivElement; target: Element },
  ) => {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([aria-disabled="true"]):not(:disabled)',
      ),
    );
    if (items.length === 0) {
      return;
    }
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "ArrowDown"
        ? index < 0
          ? 0
          : (index + 1) % items.length
        : event.key === "ArrowUp"
          ? index <= 0
            ? items.length - 1
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : -1;
    if (next < 0) {
      callHandler(local.onKeyDown, event);
      return;
    }
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <PopoverContent
      {...rest}
      role="menu"
      align={local.align}
      geometry="menu"
      class={clsx(
        "ferris-dropdown__content h-fit w-auto min-w-56 max-w-[calc(100vw-1rem)]",
        "max-md:max-h-[calc(100dvh-1rem)] max-md:overflow-y-auto max-md:overscroll-contain",
        local.class,
      )}
      onKeyDown={onKeyDown}
    />
  );
}

const ITEM_CLASSES = [
  "ferris-dropdown__item",
  "inline-flex items-center gap-2 w-full rounded-sm px-2 py-1.5 text-sm no-underline text-left",
  "text-popover-foreground transition-colors duration-200 hover:bg-accent hover:text-accent-foreground",
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
  "disabled:pointer-events-none disabled:opacity-50 max-md:min-h-10",
  "[&_svg:not([class*='size-'])]:size-4",
];

export interface DropdownMenuItemProps {
  children?: JSX.Element;
  class?: string;
  href?: string;
  disabled?: boolean;
  /** Called after the menu closes. */
  onSelect?: () => void;
}

export function DropdownMenuItem(props: DropdownMenuItemProps) {
  const [local, rest] = splitProps(props, [
    "children",
    "class",
    "href",
    "disabled",
    "onSelect",
  ]);
  const popover = usePopover("DropdownMenuItem");
  const classes = () => clsx(ITEM_CLASSES, local.class);
  const select = () => {
    if (local.disabled) {
      return;
    }
    local.onSelect?.();
    popover.setOpen(false);
  };

  return (
    <Show
      when={local.href !== undefined}
      fallback={
        <button
          {...rest}
          type="button"
          role="menuitem"
          data-dropdown-close="true"
          disabled={local.disabled}
          class={classes()}
          onClick={select}
        >
          {local.children}
        </button>
      }
    >
      <a
        href={local.href}
        role="menuitem"
        data-dropdown-close="true"
        aria-disabled={ariaBool(local.disabled)}
        class={classes()}
        onClick={(event) => {
          if (local.disabled) {
            event.preventDefault();
            return;
          }
          local.onSelect?.();
          popover.setOpen(false);
        }}
      >
        {local.children}
      </a>
    </Show>
  );
}

export interface DropdownMenuLabelProps extends JSX.HTMLAttributes<HTMLSpanElement> {}

export function DropdownMenuLabel(props: DropdownMenuLabelProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <span
      {...rest}
      class={clsx(
        "ferris-dropdown__label mb-1 block px-2 py-1.5 text-sm font-medium",
        local.class,
      )}
    />
  );
}

export interface DropdownMenuSeparatorProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function DropdownMenuSeparator(props: DropdownMenuSeparatorProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <div
      {...rest}
      role="separator"
      aria-orientation="horizontal"
      class={clsx("ferris-dropdown__separator my-1 h-px bg-border", local.class)}
    />
  );
}

export interface DropdownMenuGroupProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function DropdownMenuGroup(props: DropdownMenuGroupProps) {
  const [local, rest] = splitProps(props, ["class"]);
  return <div {...rest} role="group" class={clsx("flex flex-col", local.class)} />;
}
