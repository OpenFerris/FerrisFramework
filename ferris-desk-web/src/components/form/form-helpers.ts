/**
 * Pure helpers the form page and its render pieces share.
 *
 * They are deliberately free of state and of the wasm handle: the section grid
 * is a function of the declared columns and field count, `isDesktop` reads the
 * viewport once for the sidebar's initial value, and `readTitleField` reads the
 * raw metadata defensively. Keeping them here lets `FormPage` stay wiring.
 */

/**
 * The section grid of `layout.rs` (`FormSectionView`): one column on a phone,
 * the declared count from `md` up. The four strings are literal because
 * Tailwind only emits classes it can see in the source.
 */
export function sectionGridClass(cols: number, fields: number, max = 4): string {
  // Frappe's standard forms pair fields in two columns. The declarations here
  // do not always carry Column Breaks, so a long one-column section would
  // otherwise be a 900px-tall stack. Keep the declared count when it already
  // splits (2–4), and give a long single-column section the same dense grid
  // from `md` up; a phone stays single-column. `max` lets a narrow surface
  // (the dashboard's settings sheet) cap the declared count.
  const count = Math.min(Math.max(1, max), Math.max(1, cols, fields >= 6 ? 2 : 1));
  if (count === 1) {
    return "grid grid-cols-1 gap-4";
  }
  if (count === 2) {
    return "grid grid-cols-1 gap-4 md:grid-cols-2";
  }
  if (count === 3) {
    return "grid grid-cols-1 gap-4 md:grid-cols-3";
  }
  return "grid grid-cols-1 gap-4 md:grid-cols-4";
}

export function isDesktop(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(min-width: 1024px)").matches;
}

/** `DynMeta.title_field`, read defensively from the raw metadata object. */
export function readTitleField(meta: unknown): string | null {
  if (meta === null || typeof meta !== "object") {
    return null;
  }
  const value = (meta as { title_field?: unknown }).title_field;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}
