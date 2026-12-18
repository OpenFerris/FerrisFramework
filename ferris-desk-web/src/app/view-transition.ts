/**
 * Route changes as one continuous surface.
 *
 * A route replacement swaps the whole page at once; without help the new page
 * simply cuts in over the old one. The browser's View Transition API snapshots
 * the screen, runs the navigation and crossfades the two states, so the old
 * page fades out while the new one settles in. Browsers without the API (and
 * `prefers-reduced-motion`) fall back to the plain navigation, which keeps the
 * short CSS entry animation from `app.css`.
 */

import { useNavigate, type NavigateOptions, type Navigator } from "@solidjs/router";

/**
 * Run `update` inside a view transition when the browser supports it.
 *
 * `data-view-transition` on `<html>` tells the stylesheet to suppress the route
 * entry animation for that frame: the crossfade is the transition, so the page
 * must not fade twice.
 */
let running = 0;

/** Whether a view transition is running right now (used to skip the fallback). */
export function viewTransitionActive(): boolean {
  return running > 0;
}

export function withViewTransition(
  update: () => void | Promise<void>,
  kind?: string,
): void {
  if (typeof document === "undefined") {
    update();
    return;
  }
  const reduce =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (typeof document.startViewTransition !== "function" || reduce) {
    update();
    return;
  }
  let ran = false;
  const updateOnce = (): void | Promise<void> => {
    if (!ran) {
      ran = true;
      return update();
    }
    return undefined;
  };
  let cleared = false;
  const clear = (): void => {
    if (cleared) {
      return;
    }
    cleared = true;
    if (running > 0) {
      running -= 1;
    }
    delete document.documentElement.dataset.viewTransition;
    delete document.documentElement.dataset.viewTransitionKind;
  };
  running += 1;
  document.documentElement.dataset.viewTransition = "";
  if (kind !== undefined) {
    document.documentElement.dataset.viewTransitionKind = kind;
  }
  try {
    const transition = document.startViewTransition(updateOnce);
    transition.finished.then(clear, clear);
    // A transition that never settles (a backgrounded tab, a cancelled paint)
    // must not leave the page with its entry animation disabled.
    window.setTimeout(clear, 3000);
  } catch {
    clear();
    updateOnce();
  }
}

/**
 * `useNavigate` whose navigations crossfade.
 *
 * The shell, the bars and the route-owned pages share this hook so every
 * internal destination enters the same way; an anchor click that the router
 * handles still lands on the page, with the CSS entry animation as fallback.
 */
export function useViewTransitionNavigate(): Navigator {
  const navigate = useNavigate();
  return ((to: Parameters<Navigator>[0], options?: Partial<NavigateOptions>) => {
    withViewTransition(() => {
      navigate(to, options);
    });
  }) as Navigator;
}

/**
 * Crossfade the plain links the router handles on its own.
 *
 * The shell bars, the tabs and the route-owned buttons already call the wrapped
 * `navigate`. Everything else (a list row's title, a link in a form, a card on
 * a dashboard) is an ordinary same-origin anchor that the router would swap
 * instantly. This capture listener takes those clicks, skips the chrome that
 * owns its own navigation (page history, drawer, tabs, external targets) and
 * runs the destination inside the same transition.
 */
export function installViewTransitionLinks(navigate: (to: string) => void): () => void {
  if (typeof document === "undefined") {
    return () => undefined;
  }
  const onClick = (event: MouseEvent): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const anchor =
      event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!(anchor instanceof HTMLAnchorElement)) {
      return;
    }
    if (anchor.target !== "" && anchor.target !== "_self") {
      return;
    }
    if (anchor.hasAttribute("download")) {
      return;
    }
    // The chrome owns its own navigation: page history, the workspace drawer,
    // the tab bar, the top bar and the workspace switcher.
    if (
      anchor.closest(
        "[data-nav-root], [data-slot='sidebar'], .ferris-mobile-nav, .ferris-topbar, .ferris-workspace-switcher",
      ) !== null
    ) {
      return;
    }
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin) {
      return;
    }
    if (
      url.pathname === window.location.pathname &&
      url.search === window.location.search
    ) {
      // Same page (a hash or a query toggle): the router's own handling is
      // enough and there is nothing to crossfade.
      return;
    }
    event.preventDefault();
    // `navigate` is the wrapped navigation; it owns the transition, so a
    // second `startViewTransition` here would abort the first one.
    navigate(`${url.pathname}${url.search}${url.hash}`);
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}
