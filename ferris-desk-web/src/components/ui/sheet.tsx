/**
 * Sheet — a modal panel that slides in from an edge, the Solid twin of
 * `ferris_web_ui::components::ui::sheet`.
 *
 * Built on the same native `<dialog>` + `showModal()` path as `Dialog`, so the
 * focus trap, the inert background, Escape and focus restore are the browser's
 * and not a re-implementation. The panel is `.ferris-sheet__content` (the
 * catalog's card surface) plus the Rust block's edge/direction utilities.
 *
 * The Leptos sheet runs a small inline script to animate `data-state`; a closed
 * `<dialog>` is `display: none`, so here the open/close transition is the
 * browser's and the slide only applies while the panel is painted. That is the
 * one deliberate divergence, noted in the M1 report.
 */

import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";
import { createEffect, createUniqueId, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Button } from "./button";

export type SheetSide = "right" | "left" | "bottom";

export interface SheetProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children?: JSX.Element;
  footer?: JSX.Element;
  description?: string;
  side?: SheetSide;
  class?: string;
  showCloseButton?: boolean;
  closeLabel?: string;
}

const SIDE_CLASSES: Record<SheetSide, string> = {
  right: "inset-y-0 end-0 h-dvh w-[min(26rem,100vw)] max-h-none",
  left: "inset-y-0 start-0 h-dvh w-[min(26rem,100vw)] max-h-none",
  bottom: "inset-x-0 bottom-0 h-auto max-h-[90dvh] w-full max-w-none rounded-t-xl",
};

export function Sheet(props: SheetProps) {
  const [local, rest] = splitProps(props, [
    "open",
    "title",
    "onClose",
    "children",
    "footer",
    "description",
    "side",
    "class",
    "showCloseButton",
    "closeLabel",
  ]);
  const titleId = createUniqueId();
  const descriptionId = createUniqueId();
  const side = () => local.side ?? "right";
  let element: HTMLDialogElement | undefined;
  let restoreFocus: HTMLElement | null = null;

  createEffect(
    () => local.open,
    (open) => {
      const dialog = element;
      if (dialog === undefined) {
        return;
      }
      if (open && !dialog.open) {
        restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialog.showModal();
      } else if (!open && dialog.open) {
        dialog.close();
        restoreFocus?.focus();
        restoreFocus = null;
      }
    },
  );

  return (
    <dialog
      {...rest}
      ref={(node) => (element = node)}
      class={clsx(
        "ferris-sheet__content m-0 max-w-[calc(100vw-1rem)]",
        "overflow-y-auto overscroll-y-contain p-6 shadow-lg",
        SIDE_CLASSES[side()],
        local.class,
      )}
      aria-labelledby={titleId}
      aria-describedby={local.description === undefined ? undefined : descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        local.onClose();
      }}
      onClick={(event) => {
        if (event.target === element) {
          local.onClose();
        }
      }}
    >
      <header class="flex flex-col gap-0.5 p-4">
        <h2 class="text-2xl font-bold" id={titleId}>
          {local.title}
        </h2>
        <Show when={local.description !== undefined}>
          <p class="ferris-sheet__description" id={descriptionId}>
            {local.description}
          </p>
        </Show>
      </header>

      <Show when={local.showCloseButton ?? true}>
        <Button
          variant="ghost"
          size="icon-sm"
          class="ferris-sheet__close absolute end-4 top-4 rounded-sm"
          aria-label={local.closeLabel ?? "Close"}
          onClick={() => local.onClose()}
        >
          <span aria-hidden="true">×</span>
        </Button>
      </Show>

      <div class="flex flex-col gap-4">{local.children}</div>

      <Show when={local.footer !== undefined}>
        <footer class="mt-auto flex flex-col gap-2 p-4">{local.footer}</footer>
      </Show>
    </dialog>
  );
}
