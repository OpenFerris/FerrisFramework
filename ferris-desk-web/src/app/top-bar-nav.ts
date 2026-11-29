/**
 * The trail and route-state arithmetic behind the shell's top bar.
 *
 * The bar is the only place a route paints its actions (`AGENTS.md` §3), so its
 * chrome derives everything from two inputs: the breadcrumb trail the server
 * already translated (`./crumbs`) and the state a form publishes into the
 * registry (`components/form/form-bar.tsx`). The derivation lives here, apart
 * from the JSX, so the painting in `./top-bar` stays readable.
 *
 * These are plain functions, not signals: the caller passes `props.crumbs` or
 * the current registry state on every read, which keeps the same reactivity the
 * bar had when the expressions were inline.
 */

import type {
  FormBarButton,
  FormBarIcon,
  FormBarState,
} from "@/components/form/form-bar";

import type { Crumb } from "./crumbs";

/** Index of the crumb that names the current page, or the last one. */
export function currentIndex(crumbs: Crumb[]): number {
  for (let index = crumbs.length - 1; index >= 0; index -= 1) {
    if (crumbs[index]?.current === true) {
      return index;
    }
  }
  return crumbs.length - 1;
}

/**
 * The label of the page on screen: the form's own title wins over the crumb's
 * (a document's `name` is rebased on `title` while editing).
 */
export function currentCrumbLabel(crumbs: Crumb[], title: string | null): string {
  for (let index = crumbs.length - 1; index >= 0; index -= 1) {
    const crumb = crumbs[index];
    if (crumb !== undefined && crumb.current) {
      return title ?? crumb.label;
    }
  }
  return title ?? crumbs[crumbs.length - 1]?.label ?? "";
}

/**
 * The phone trail: the nearest ancestor with a real page is the way back, and
 * the immediate parent (the DocType list of a form) names the document's home
 * above its own id — `desk/top_bar` in the Leptos `TopBar`.
 */
export function backCrumb(crumbs: Crumb[]): Crumb | null {
  for (let index = currentIndex(crumbs) - 1; index >= 0; index -= 1) {
    const crumb = crumbs[index];
    if (crumb?.href !== undefined) {
      return crumb;
    }
  }
  return null;
}

/** The immediate linkable parent, only when there is a linkable trail above it. */
export function parentCrumb(crumbs: Crumb[]): Crumb | null {
  const index = currentIndex(crumbs);
  if (index < 2) {
    return null;
  }
  const previous = crumbs[index - 1];
  return previous?.href !== undefined ? previous : null;
}

/** The dashboard-style full-screen mode (`TopBarChromeSpec`). */
export function isFullscreen(state: FormBarState | null): boolean {
  return state?.chrome?.fullscreen === true;
}

/** Actions the route keeps on screen while full-screen is active. */
export function visibleActions(state: FormBarState | null): FormBarIcon[] {
  if (!isFullscreen(state)) {
    return state?.actions ?? [];
  }
  return (state?.actions ?? []).filter((action) => action.keepInFullscreen === true);
}

/** Labelled buttons that survive full-screen only when marked for it. */
export function visibleButtons(state: FormBarState | null): FormBarButton[] {
  if (!isFullscreen(state)) {
    return state?.buttons ?? [];
  }
  return (state?.buttons ?? []).filter((button) => button.keepInFullscreen === true);
}
