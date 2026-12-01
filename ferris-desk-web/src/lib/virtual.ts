/**
 * The list's row virtualizer, in Solid 2.
 *
 * TanStack's Solid adapter still targets 1.x (`onMount`, `createComputed`,
 * `mergeProps`, `solid-js/store`), so the Desk keeps a small fixed-height
 * windowing implementation with the same surface the table already uses:
 *
 *   createVirtualizer({ count, getScrollElement, estimateSize, overscan })
 *     -> { getVirtualItems(), getTotalSize(), measure() }
 *
 * It reads the live scroll offset and viewport height from the element, exposes
 * a reactive window, and never measures individual rows (every row has the
 * same height from `estimateSize`).
 */
import {
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
} from "solid-js";

export interface VirtualItem {
  index: number;
  start: number;
  size: number;
  end: number;
}

export interface VirtualizerOptions {
  get count(): number;
  getScrollElement: () => HTMLElement | null;
  estimateSize: () => number;
  overscan?: number;
}

export interface Virtualizer {
  getVirtualItems: () => VirtualItem[];
  getTotalSize: () => number;
  /** Drop cached geometry after a row-height change. */
  measure: () => void;
}

export function createVirtualizer(options: VirtualizerOptions): Virtualizer {
  const [offset, setOffset] = createSignal(0);
  const [viewport, setViewport] = createSignal(0);
  const [version, setVersion] = createSignal(0);
  const overscan = () => Math.max(0, options.overscan ?? 0);

  const getVirtualItems = createMemo<VirtualItem[]>(() => {
    // `version` is read so `measure()` invalidates the window after a height
    // change, exactly like the adapter this replaced.
    version();
    const count = options.count;
    const height = Math.max(1, options.estimateSize());
    const top = Math.max(0, offset());
    const heightOfViewport = viewport() > 0 ? viewport() : height * 10;
    const first = Math.max(0, Math.floor(top / height) - overscan());
    const last = Math.min(
      count,
      Math.ceil((top + heightOfViewport) / height) + overscan(),
    );
    const items: VirtualItem[] = [];
    for (let index = first; index < last; index += 1) {
      const start = index * height;
      items.push({ index, start, size: height, end: start + height });
    }
    return items;
  });

  const getTotalSize = createMemo(() =>
    Math.max(0, options.count) * Math.max(1, options.estimateSize()),
  );

  onSettled(() => {
    const element = options.getScrollElement();
    if (element === null) {
      return;
    }
    const syncViewport = (): void => {
      setViewport(element.clientHeight);
      setOffset(element.scrollTop);
    };
    const onScroll = (): void => {
      setOffset(element.scrollTop);
    };
    syncViewport();
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => setViewport(element.clientHeight));
    observer?.observe(element);
    
  
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  });

  return {
    getVirtualItems,
    getTotalSize,
    measure: () => setVersion((value) => value + 1),
  };
}
