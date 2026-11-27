/**
 * Toast — the presentational half of the notification surface.
 *
 * The store is *not* duplicated here: `src/lib/effects.ts` owns the queue,
 * `App.tsx` owns the toaster, and `pushToast`/`dismissToast` are the API a view
 * calls. This file exposes the class contract (`.ferris-toast`,
 * `.ferris-toast__text`, `.ferris-toast__close`, `.ferris-toaster`) and the
 * markup, so the shell can render a toast without inventing a second look and
 * a test can mount one without a store.
 *
 * `level` is the core's `Level` (`info|success|warning|error`), the same value
 * the WASM effects emit; an error announces itself (`role="alert"`), the rest
 * are polite status messages.
 */

import { splitProps } from "@/lib/solid-compat";

import type { Level } from "@bindings/Level";
import clsx from "clsx";
import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

const LEVEL_BORDER: Record<Level, string> = {
  info: "border-s-primary",
  success: "border-s-success",
  warning: "border-s-warning",
  error: "border-s-destructive",
};

export interface ToastProps {
  level?: Level;
  children?: JSX.Element;
  /** When provided, renders the dismiss button. */
  onDismiss?: () => void;
  dismissLabel?: string;
  class?: string;
}

export function Toast(props: ToastProps) {
  const [local, rest] = splitProps(props, [
    "level",
    "children",
    "onDismiss",
    "dismissLabel",
    "class",
  ]);
  const level = () => local.level ?? "info";

  return (
    <div
      {...rest}
      class={clsx(
        "ferris-toast flex items-start gap-2 rounded-md border border-s-4 bg-popover px-3 py-2.5",
        "text-sm text-popover-foreground shadow-lg",
        LEVEL_BORDER[level()],
        local.class,
      )}
      data-level={level()}
      role={level() === "error" ? "alert" : "status"}
    >
      <span class="ferris-toast__text flex-1">{local.children}</span>
      <Show when={local.onDismiss !== undefined}>
        <button
          type="button"
          class="ferris-toast__close px-1 text-muted-foreground hover:text-foreground"
          aria-label={local.dismissLabel ?? "Dismiss notification"}
          onClick={() => local.onDismiss?.()}
        >
          <span aria-hidden="true">×</span>
        </button>
      </Show>
    </div>
  );
}

export interface ToasterProps extends JSX.HTMLAttributes<HTMLDivElement> {}

/** The fixed stack that hosts toasts; the caller maps its store into it. */
export function Toaster(props: ToasterProps) {
  const [local, rest] = splitProps(props, ["class", "children"]);
  return (
    <div
      {...rest}
      class={clsx(
        "ferris-toaster fixed end-4 bottom-4 z-60 grid w-[min(24rem,calc(100vw-2rem))] gap-2",
        local.class,
      )}
      aria-live="polite"
      aria-relevant="additions"
    >
      {local.children}
    </div>
  );
}
