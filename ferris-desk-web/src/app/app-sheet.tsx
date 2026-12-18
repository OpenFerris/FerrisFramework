/**
 * The Desk's one bottom-sheet shell, extracted from the search palette.
 *
 * Every phone surface that used to grow its own slide-up/handle/drag code
 * (the search palette, the document and view menus, the filter builder, the
 * column picker) now renders its body inside this builder. It owns:
 *
 * - the scrim (tap to dismiss);
 * - the panel at the bottom edge, its enter/leave travel and safe-area pad;
 * - the handle's pointer drag: the panel follows the finger and leaves when
 *   the drag or the flick passes the threshold;
 * - `prefers-reduced-motion`: the final frame without travel.
 *
 * The consumer owns only its content and how to close its own state. `onClose`
 * runs after the exit travel, so a menu can stay mounted through the animation.
 */

import { createEffect, createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

export interface AppSheetProps {
  open: boolean;
  /** Runs once the sheet has finished leaving (or immediately on reduced motion). */
  onClose: () => void;
  /** Accessible name when the panel is a dialog; menus/popovers label themselves. */
  label?: string;
  role?: "dialog" | "presentation";
  /** `dialog` centres the panel on tablets/desktop; `sheet` keeps it at the bottom. */
  variant?: "sheet" | "dialog";
  class?: string;
  /** Extra classes for the scrolling body (consumer padding). */
  bodyClass?: string;
  /** Forwarded to the panel; the search palette traps focus here. */
  onKeyDown?: (event: KeyboardEvent) => void;
  /** Exposes the panel element to the consumer (focus, scroll, querySelector). */
  onPanel?: (element: HTMLDivElement) => void;
  children: JSX.Element;
}

export function AppSheet(props: AppSheetProps) {
  const [rendered, setRendered] = createSignal(props.open);
  const [closing, setClosing] = createSignal(false);
  const [dragY, setDragY] = createSignal(0);
  const [dragging, setDragging] = createSignal(false);
  let panel: HTMLDivElement | undefined;
  let pointer: number | null = null;
  let originY = 0;
  let closeTimer: number | undefined;

  const reduce = (): boolean =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const finish = (): void => {
    if (!rendered() || !closing()) {
      return;
    }
    if (closeTimer !== undefined) {
      window.clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    setRendered(false);
    setClosing(false);
    setDragY(0);
    setDragging(false);
    pointer = null;
    props.onClose();
  };

  const leave = (): void => {
    if (closing()) {
      return;
    }
    if (reduce()) {
      finish();
      return;
    }
    setClosing(true);
    closeTimer = window.setTimeout(finish, 900);
  };

  createEffect(
    () => props.open,
    (open) => {
      if (open) {
        if (closeTimer !== undefined) {
          window.clearTimeout(closeTimer);
          closeTimer = undefined;
        }
        setRendered(true);
        setClosing(false);
        setDragY(0);
        return;
      }
      if (rendered()) {
        leave();
      }
    },
  );

  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    pointer = event.pointerId;
    originY = event.clientY;
    setDragging(true);
    try {
      (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    } catch {
      // A synthetic or already-released pointer cannot be captured; the drag
      // still tracks the events that do arrive.
    }
    event.preventDefault();
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging() || event.pointerId !== pointer) {
      return;
    }
    setDragY(Math.max(0, event.clientY - originY));
  };

  const endDrag = (dismiss: boolean): void => {
    if (!dragging()) {
      return;
    }
    const travelled = dragY();
    pointer = null;
    setDragging(false);
    if (dismiss && travelled > 110) {
      setDragY(0);
      leave();
      return;
    }
    setDragY(0);
  };

  return (
    <Show when={rendered()}>
      <div
        class={[
          "ferris-app-sheet",
          {
            "ferris-app-sheet--dialog": props.variant === "dialog",
          },
        ]}
        data-state={closing() ? "closed" : "open"}
      >
        <div
          class="ferris-app-sheet__scrim"
          aria-hidden="true"
          onClick={leave}
        />
        <div
          ref={(element) => {
            panel = element;
            props.onPanel?.(element);
          }}
          role={props.role === "dialog" ? "dialog" : undefined}
          aria-modal={props.role === "dialog" ? "true" : undefined}
          aria-label={props.role === "dialog" ? props.label : undefined}
          tabindex={props.role === "dialog" ? "-1" : undefined}
          class={["ferris-app-sheet__panel", props.class]}
          data-state={closing() ? "closed" : "open"}
          data-dragging={dragging() ? "true" : undefined}
          style={{ "--app-sheet-drag-y": `${dragY()}px` }}
          onKeyDown={props.onKeyDown}
          onTransitionEnd={(event) => {
            if (event.target === panel && event.propertyName === "transform") {
              finish();
            }
          }}
        >
          <div
            class="ferris-app-sheet__handle"
            aria-hidden="true"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={() => endDrag(true)}
            onPointerCancel={() => endDrag(false)}
            onLostPointerCapture={() => endDrag(false)}
          />
          <div class={["ferris-app-sheet__body", props.bodyClass]}>
            {props.children}
          </div>
        </div>
      </div>
    </Show>
  );
}
