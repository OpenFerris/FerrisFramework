/**
 * A floor for the first loading surface.
 *
 * A local server answers the first page read in a few milliseconds: the
 * skeleton flashes for one frame and the content replaces it with a visible
 * pop. Holding the first loading state for a short, deliberate time makes the
 * change read as a load instead of a glitch. Cached and prefetched openings
 * paint immediately; only a genuinely cold open waits.
 */

/** How long a cold first load keeps its skeleton (between half and one second). */
export const MIN_LOADING_MS = 700;

import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";

/**
 * A loading flag that stays true for at least `minimumMs`.
 *
 * Pages bind their skeleton to this accessor instead of the raw fetch state:
 * a cold open holds the skeleton long enough to read as a load, while later
 * refreshes that never dropped the content are unaffected.
 */
export function createMinimumLoading(
  pending: Accessor<boolean>,
  minimumMs: number = MIN_LOADING_MS,
): Accessor<boolean> {
  const [loading, setLoading] = createSignal(pending());
  let startedAt = pending() ? Date.now() : 0;
  let timer: number | undefined;
  createEffect(
    () => pending(),
    (value) => {
      if (timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
      }
      if (value) {
        if (!loading()) {
          startedAt = Date.now();
        }
        setLoading(true);
        return;
      }
      const remaining = Math.max(0, minimumMs - (Date.now() - startedAt));
      if (remaining === 0) {
        setLoading(false);
        return;
      }
      timer = window.setTimeout(() => {
        timer = undefined;
        setLoading(false);
      }, remaining);
    },
  );
  onCleanup(() => {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  });
  return loading;
}

/** Resolve once `minimumMs` have elapsed since `startedAt` (never negative). */
export function minimumElapsed(
  startedAt: number,
  minimumMs: number = MIN_LOADING_MS,
): Promise<void> {
  const remaining = minimumMs - (Date.now() - startedAt);
  if (remaining <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => window.setTimeout(resolve, remaining));
}
