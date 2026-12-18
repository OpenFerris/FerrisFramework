/**
 * The infinite scroll behind the virtual list.
 *
 * The table owns the geometry; this hook owns the decision to ask for the next
 * page. It listens to the viewport (the same scroll box the virtualizer reads),
 * triggers before the user reaches the last row, tops up a page that does not
 * fill the box, and returns to the top when the result set starts over.
 *
 * Paging is not a control: there is no page size, no previous/next and no page
 * number. `has_more` / `loading_more` come from the core, which also refuses a
 * duplicate request; the checks here only avoid enqueueing one per scroll tick.
 */

import { createTrackedEffect, onSettled } from "solid-js";

/** How close to the end the next page is requested (about a dozen rows). */
const LOAD_MORE_THRESHOLD_PX = 480;

export interface InfiniteScrollState {
  /** The server has rows beyond the loaded prefix. */
  hasMore: () => boolean;
  /** The first page (or a reset) is in flight. */
  loading: () => boolean;
  /** An appended page is in flight. */
  loadingMore: () => boolean;
  /** The last request failed; retrying is a user decision, not a scroll. */
  failed: () => boolean;
  /** Bumped when the result set starts over (filter, search, sort). */
  revision: () => number;
}

/**
 * Wire the list viewport to `onLoadMore`.
 *
 * `getScrollElement` is read lazily because the element only exists after the
 * first render. A `clientHeight` of zero means the box is not laid out yet (a
 * hidden tab, or jsdom): no geometry, no request.
 */
export function createInfiniteScroll(
  getScrollElement: () => HTMLDivElement | undefined,
  state: InfiniteScrollState,
  onLoadMore: () => void,
): void {
  const nearEnd = (): boolean => {
    const element = getScrollElement();
    if (element === undefined || element.clientHeight === 0) {
      return false;
    }
    return (
      element.scrollTop + element.clientHeight >=
      element.scrollHeight - LOAD_MORE_THRESHOLD_PX
    );
  };

  const loadMore = (): void => {
    if (
      state.loading() ||
      state.loadingMore() ||
      !state.hasMore() ||
      state.failed()
    ) {
      return;
    }
    onLoadMore();
  };

  const maybeLoadMore = (): void => {
    if (nearEnd()) {
      loadMore();
    }
  };

  // A new query starts at its first row, not at the scroll offset of the
  // previous result set.
  createTrackedEffect(() => {
    state.revision();
    const element = getScrollElement();
    if (element !== undefined) {
      element.scrollTop = 0;
    }
  });

  // Every append and every reset changes the loaded prefix: after the render,
  // either the viewport still has room for another page or it does not.
  createTrackedEffect(() => {
    state.hasMore();
    state.loading();
    state.loadingMore();
    state.failed();
    queueMicrotask(maybeLoadMore);
  });

  // The scroll box is the table's own viewport (the head is sticky inside it).
  // The listener is passive and the check is a cheap arithmetic comparison.
  onSettled(() => {
    const element = getScrollElement();
    if (element === undefined) {
      return;
    }
    const onScroll = (): void => maybeLoadMore();
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => maybeLoadMore());
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  });
}
