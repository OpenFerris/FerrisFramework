/**
 * A right-swipe dismiss gesture for the full-screen phone views.
 *
 * The Desk's route swipe lives on the scroll box; these views are portalled
 * outside it, so they need their own gesture. A rightward drag past the
 * threshold dismisses the view; vertical scrolling and horizontal scrollers
 * keep their own behaviour. The touch is claimed at the screen edge so Safari
 * does not start its own back navigation before the view closes.
 */

export interface SwipeDismissHandlers {
  onTouchStart: (event: TouchEvent) => void;
  onTouchMove: (event: TouchEvent) => void;
  onTouchEnd: (event: TouchEvent) => void;
}

export interface SwipeDismissOptions {
  threshold?: number;
  /** Selector whose subtree must keep its own gestures (e.g. a nested dialog). */
  ignore?: string;
}

export function swipeDismiss(
  onDismiss: () => void,
  options: SwipeDismissOptions = {},
): SwipeDismissHandlers {
  const threshold = options.threshold ?? 72;
  let start: { x: number; y: number; at: number } | null = null;

  const ignored = (target: EventTarget | null): boolean => {
    if (!(target instanceof Element)) {
      return true;
    }
    if (options.ignore !== undefined && target.closest(options.ignore) !== null) {
      return true;
    }
    if (
      target.closest(
        "input, textarea, select, [contenteditable='true'], [data-swipe-ignore], [role='slider']",
      ) !== null
    ) {
      return true;
    }
    let node: Element | null = target;
    while (node !== null) {
      if (node.scrollWidth > node.clientWidth + 4) {
        const style = window.getComputedStyle(node);
        if (style.overflowX === "auto" || style.overflowX === "scroll") {
          return true;
        }
      }
      node = node.parentElement;
    }
    return false;
  };

  return {
    onTouchStart(event) {
      start = null;
      if (event.touches.length !== 1) {
        return;
      }
      const touch = event.touches[0];
      if (touch === undefined || ignored(event.target)) {
        return;
      }
      const interactive =
        event.target instanceof Element &&
        event.target.closest("button, a, [role='button'], [role='tab'], label") !== null;
      if (
        !interactive &&
        (touch.clientX <= 24 || touch.clientX >= window.innerWidth - 24)
      ) {
        // Safari decides its own edge-back from this touch; claim it so the
        // view closes instead of the route behind it changing. Controls at the
        // edge (the header back button) keep their normal tap.
        event.preventDefault();
      }
      start = { x: touch.clientX, y: touch.clientY, at: Date.now() };
    },
    onTouchMove(event) {
      if (start === null || event.touches.length !== 1) {
        return;
      }
      const touch = event.touches[0];
      if (touch === undefined) {
        return;
      }
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (dx > 12 && dx > Math.abs(dy) * 1.2) {
        event.preventDefault();
      }
    },
    onTouchEnd(event) {
      const current = start;
      start = null;
      if (current === null) {
        return;
      }
      const touch = event.changedTouches[0];
      if (touch === undefined) {
        return;
      }
      const dx = touch.clientX - current.x;
      const dy = touch.clientY - current.y;
      const elapsed = Date.now() - current.at;
      if (elapsed <= 700 && dx >= threshold && dx > Math.abs(dy) * 1.4) {
        onDismiss();
      }
    },
  };
}
