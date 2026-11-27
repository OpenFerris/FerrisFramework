/**
 * Modal dialog on the native `<dialog>` element — the Solid twin of
 * `ferris_web_ui::components::ui::dialog`.
 *
 * `showModal()` gives us the focus trap, the inert background, Escape handling
 * and the top layer for free. The component only reflects an `open` prop into
 * `showModal()`/`close()` and routes `cancel`/backdrop clicks back to
 * `onClose`, so the page's state stays the single owner of "is it open"; the
 * element that had focus before opening is restored when the dialog closes.
 *
 * The title is a real `<h3>` referenced by `aria-labelledby`; the body is the
 * caller's markup. Destructive dialogs pass `variant="destructive"` on the
 * confirm button, not here.
 */

import { splitProps } from "@/lib/solid-compat";

import clsx from "clsx";
import { createEffect, createUniqueId, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Button } from "./button";

export interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children?: JSX.Element;
  footer?: JSX.Element;
  /** Extra description read after the title, if the caller has one. */
  description?: string;
  /** Extra classes for the panel; layout only. */
  class?: string;
  /** The × in the corner; the Desk shows it by default. */
  showCloseButton?: boolean;
  /** Accessible name of the close button. */
  closeLabel?: string;
}

export function Dialog(props: DialogProps) {
  const [local, rest] = splitProps(props, [
    "open",
    "title",
    "onClose",
    "children",
    "footer",
    "description",
    "class",
    "showCloseButton",
    "closeLabel",
  ]);
  const titleId = createUniqueId();
  const descriptionId = createUniqueId();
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
        "ferris-dialog__content relative m-auto border rounded-xl shadow-lg p-4 sm:p-6",
        "w-[calc(100vw-1rem)] max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain md:max-h-[85vh]",
        local.class,
      )}
      aria-labelledby={titleId}
      aria-describedby={local.description === undefined ? undefined : descriptionId}
      onCancel={(event) => {
        // Escape closes the dialog in the DOM; the page still owns the state.
        event.preventDefault();
        local.onClose();
      }}
      onClick={(event) => {
        // A click whose target is the dialog itself is a backdrop click.
        if (event.target === element) {
          local.onClose();
        }
      }}
    >
      <header class="flex flex-col gap-2 pe-12 text-center sm:text-left">
        <h3 class="text-lg leading-none font-semibold" id={titleId}>
          {local.title}
        </h3>
        <Show when={local.description !== undefined}>
          <p class="ferris-dialog__description text-sm" id={descriptionId}>
            {local.description}
          </p>
        </Show>
      </header>

      <Show when={local.showCloseButton ?? true}>
        <Button
          variant="ghost"
          size="icon-xs"
          class="ferris-dialog__close absolute end-4 top-4 rounded-sm"
          aria-label={local.closeLabel ?? "Close"}
          onClick={() => local.onClose()}
        >
          <span aria-hidden="true">×</span>
        </Button>
      </Show>

      <div class="flex flex-col gap-4 pt-4">{local.children}</div>

      <Show when={local.footer !== undefined}>
        <footer class="flex flex-col-reverse gap-2 pt-4 max-sm:[&>*]:w-full! sm:flex-row sm:justify-end">
          {local.footer}
        </footer>
      </Show>
    </dialog>
  );
}

/** Header/title/description parts for a custom dialog body. */
export function DialogHeader(props: JSX.HTMLAttributes<HTMLElement>) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <header
      {...rest}
      class={clsx("flex flex-col gap-2 pe-12 text-center sm:text-left", local.class)}
    />
  );
}

export function DialogTitle(props: JSX.HTMLAttributes<HTMLHeadingElement>) {
  const [local, rest] = splitProps(props, ["class"]);
  return <h3 {...rest} class={clsx("text-lg leading-none font-semibold", local.class)} />;
}

export function DialogDescription(props: JSX.HTMLAttributes<HTMLParagraphElement>) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <p {...rest} class={clsx("ferris-dialog__description text-sm", local.class)} />
  );
}

export function DialogBody(props: JSX.HTMLAttributes<HTMLDivElement>) {
  const [local, rest] = splitProps(props, ["class"]);
  return <div {...rest} class={clsx("flex flex-col gap-4", local.class)} />;
}

export function DialogFooter(props: JSX.HTMLAttributes<HTMLElement>) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <footer
      {...rest}
      class={clsx(
        "flex flex-col-reverse gap-2 max-sm:[&>*]:w-full! sm:flex-row sm:justify-end",
        local.class,
      )}
    />
  );
}
