/**
 * Popover — lightweight flyout on the native Popover API, the Solid twin of
 * `ferris_web_ui::components::ui::popover`.
 *
 * `popover="auto"` gives light-dismiss (outside click and Escape) and the top
 * layer from the browser; CSS anchor positioning ties the panel to its trigger
 * exactly as the Leptos `Popover` does (`position-anchor` / `anchor()` in an
 * inline style, because the geometry is data-dependent). The state stays with
 * the caller: `open`/`onOpenChange` makes it controlled, `defaultOpen` makes it
 * local, and the native `toggle` event keeps both in sync.
 *
 * The surface is `.ferris-popover__content` on top of the Rust block's metrics
 * (`p-4 rounded-xl border bg-card shadow-lg`). See `dropdown.tsx` for the menu
 * flavour, which reuses the same state and only swaps the content classes.
 */

import { ariaBool } from "@/lib/aria";
import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";
import { createContext, createTrackedEffect, createSignal, createUniqueId, useContext, type Accessor } from "solid-js";
import type { JSX } from "@solidjs/web";

import { callHandler } from "./handler";

interface PopoverContextValue {
  id: string;
  open: Accessor<boolean>;
  setOpen: (open: boolean) => void;
  content: { current?: HTMLElement };
}

const PopoverContext = createContext<PopoverContextValue>();

/** The popover state and id, for a component that renders inside one. */
export function usePopover(component: string): PopoverContextValue {
  const context = useContext(PopoverContext);
  if (context === undefined) {
    throw new Error(`${component} must be rendered inside <Popover>`);
  }
  return context;
}

export type PopoverAlign = "start" | "end" | "center";

function placement(align: PopoverAlign): string {
  switch (align) {
    case "end":
      return "top: anchor(bottom); right: anchor(right);";
    case "center":
    case "start":
    default:
      return "top: anchor(bottom); left: anchor(left);";
  }
}

export interface PopoverProps {
  children?: JSX.Element;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function Popover(props: PopoverProps) {
  const id = `popover-${createUniqueId()}`;
  const [internal, setInternal] = createSignal(props.defaultOpen ?? false);
  const open = () => props.open ?? internal();
  const content: { current?: HTMLElement } = {};

  const setOpen = (next: boolean) => {
    if (props.open === undefined) {
      setInternal(next);
    }
    props.onOpenChange?.(next);
  };

  createTrackedEffect(() => {
    const element = content.current;
    if (element === undefined || typeof element.showPopover !== "function") {
      return;
    }
    const shown = isPopoverOpen(element);
    if (open() && !shown) {
      element.showPopover();
    } else if (!open() && shown) {
      element.hidePopover();
    }
  });

  return (
    <PopoverContext value={{ id, open, setOpen, content }}>
      {props.children}
    </PopoverContext>
  );
}

function isPopoverOpen(element: HTMLElement): boolean {
  try {
    return element.matches(":popover-open");
  } catch {
    return false;
  }
}

export interface PopoverTriggerProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  /** `menu` for a dropdown, `true` for a generic flyout. */
  haspopup?: "menu" | "dialog" | "true";
}

export function PopoverTrigger(props: PopoverTriggerProps) {
  const [local, rest] = splitProps(props, [
    "class",
    "children",
    "style",
    "onClick",
    "haspopup",
  ]);
  const popover = usePopover("PopoverTrigger");

  return (
    <button
      {...rest}
      type="button"
      aria-haspopup={local.haspopup ?? "true"}
      aria-expanded={ariaBool(popover.open())}
      aria-controls={popover.id}
      popovertarget={popover.id}
      style={
        typeof local.style === "string"
          ? `anchor-name: --${popover.id};${local.style}`
          : (local.style ?? `anchor-name: --${popover.id};`)
      }
      class={clsx(
        "h-9 w-fit inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md border border-input bg-background px-4 py-2",
        "text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        "hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50",
        "[&_svg:not([class*='size-'])]:size-4",
        local.class,
      )}
      onClick={(event) => {
        // `popovertarget` makes the native toggle the single owner of the
        // press: it cannot race the light-dismiss of an outside click the way
        // a manual `setOpen(!open())` would.
        callHandler(local.onClick, event);
      }}
    >
      {local.children}
    </button>
  );
}

export interface PopoverContentProps extends JSX.HTMLAttributes<HTMLDivElement> {
  align?: PopoverAlign;
  /**
   * `popover` keeps the Rust `PopoverContent` metrics (`w-[250px] min-h-[150px]`);
   * `menu` drops them so the caller's own sizing applies (see `dropdown.tsx`).
   */
  geometry?: "popover" | "menu";
}

export function PopoverContent(props: PopoverContentProps) {
  const [local, rest] = splitProps(props, [
    "class",
    "children",
    "align",
    "style",
    "role",
    "onToggle",
    "geometry",
  ]);
  const popover = usePopover("PopoverContent");

  return (
    <div
      {...rest}
      ref={(element) => {
        popover.content.current = element;
        // A reconnect (route change) must respect the current state.
        if (!popover.open() && isPopoverOpen(element)) {
          element.hidePopover();
        }
      }}
      id={popover.id}
      popover="auto"
      role={local.role ?? "dialog"}
      data-state={popover.open() ? "open" : "closed"}
      style={
        typeof local.style === "string"
          ? `position-anchor: --${popover.id}; inset: auto; margin: 0.25rem 0 0 0; ${placement(local.align ?? "start")}${local.style}`
          : (local.style ??
            `position-anchor: --${popover.id}; inset: auto; margin: 0.25rem 0 0 0; ${placement(local.align ?? "start")}`)
      }
      class={clsx(
        "ferris-popover__content relative overflow-visible rounded-xl border bg-card text-card-foreground shadow-lg",
        (local.geometry ?? "popover") === "popover" && "z-50 w-[250px] min-h-[150px] p-4",
        local.geometry === "menu" && "z-[70] p-1",
        local.class,
      )}
      onToggle={(event) => {
        popover.setOpen(event.newState === "open");
        callHandler(local.onToggle, event);
      }}
    >
      {local.children}
    </div>
  );
}

export function PopoverTitle(props: JSX.HTMLAttributes<HTMLHeadingElement>) {
  const [local, rest] = splitProps(props, ["class"]);
  return <h3 {...rest} class={clsx("mb-3 leading-none font-medium", local.class)} />;
}

export function PopoverDescription(props: JSX.HTMLAttributes<HTMLParagraphElement>) {
  const [local, rest] = splitProps(props, ["class"]);
  return <p {...rest} class={clsx("text-sm text-muted-foreground", local.class)} />;
}
