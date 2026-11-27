/**
 * Invoke a Solid event-handler prop from inside a component's own handler.
 *
 * Solid types a JSX handler as `EventHandler | BoundEventHandler` (a tuple of
 * `[handler, data]` for delegated events), so a plain `props.onClick?.(event)`
 * does not typecheck. Every primitive that composes behaviour with the
 * caller's handler needs this one cast-free bridge.
 */

import type { JSX } from "@solidjs/web";

export function callHandler<T extends Element, E extends Event>(
  handler: JSX.EventHandlerUnion<T, E> | undefined,
  event: E & { currentTarget: T; target: Element },
): void {
  if (handler === undefined) {
    return;
  }
  if (typeof handler === "function") {
    handler(event);
    return;
  }
  handler[0](handler[1], event);
}
