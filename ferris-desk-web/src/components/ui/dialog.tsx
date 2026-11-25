/**
 * Modal dialog on the native `<dialog>` element.
 *
 * `showModal()` gives us the focus trap, the inert background, Escape handling
 * and the top layer for free. The component only reflects an `open` prop into
 * `showModal()`/`close()` and routes `cancel`/backdrop clicks back to
 * `onClose`, so the page's state stays the single owner of "is it open".
 *
 * The title is a real `<h2>` referenced by `aria-labelledby`; the body is the
 * caller's markup. Destructive dialogs should pass `variant="destructive"` on
 * the confirm button, not here.
 */

import { createEffect, createUniqueId, Show, type JSX } from "solid-js";

export interface DialogProps {
  open: boolean;
  title: string;
  onClose: () => void;
  children?: JSX.Element;
  footer?: JSX.Element;
  /** Extra description read after the title, if the caller has one. */
  description?: string;
}

export function Dialog(props: DialogProps) {
  const titleId = createUniqueId();
  const descriptionId = createUniqueId();
  let element: HTMLDialogElement | undefined;

  createEffect(() => {
    const dialog = element;
    if (dialog === undefined) {
      return;
    }
    if (props.open && !dialog.open) {
      dialog.showModal();
    } else if (!props.open && dialog.open) {
      dialog.close();
    }
  });

  return (
    <dialog
      ref={(el) => (element = el)}
      class="fd-dialog"
      aria-labelledby={titleId}
      aria-describedby={props.description === undefined ? undefined : descriptionId}
      onCancel={(event) => {
        // Escape closes the dialog in the DOM; the page still owns the state.
        event.preventDefault();
        props.onClose();
      }}
      onClick={(event) => {
        // A click whose target is the dialog itself is a backdrop click.
        if (event.target === element) {
          props.onClose();
        }
      }}
    >
      <div class="fd-dialog__header">
        <h2 class="fd-dialog__title" id={titleId}>
          {props.title}
        </h2>
      </div>
      <Show when={props.description !== undefined}>
        <p class="fd-dialog__body" id={descriptionId}>
          {props.description}
        </p>
      </Show>
      <div class="fd-dialog__body">{props.children}</div>
      <Show when={props.footer !== undefined}>
        <div class="fd-dialog__footer">{props.footer}</div>
      </Show>
    </dialog>
  );
}
