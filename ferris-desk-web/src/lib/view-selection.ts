/**
 * The account's last opened collection view per DocType.
 *
 * It lives in `User.view_preferences` (and the matching `localStorage` cache
 * key), the same preference envelope the saved list state uses. The key starts
 * with `ferris.view.` so the PreferencesProvider bridge persists it to the
 * server automatically; the dedicated `last_view.` segment keeps it apart from
 * any view's saved filters/columns.
 */

import { readPersisted, writePersisted } from "./effects/persist";
import { parseCollectionView, type CollectionView } from "./list-views";

const LAST_VIEW_PREFIX = "ferris.view.last_view.";

/** The preference/localStorage key holding one DocType's last opened view. */
export function lastViewKey(doctype: string): string {
  return `${LAST_VIEW_PREFIX}${encodeURIComponent(doctype.trim())}`;
}

/** Read the remembered view from a `view_preferences` object. */
export function rememberedView(
  viewPreferences: Record<string, unknown>,
  doctype: string,
): CollectionView | null {
  return parseCollectionView(viewPreferences[lastViewKey(doctype)]);
}

/**
 * Remember `view` as the last view opened for `doctype`.
 *
 * A repeated open of the same view is a no-op so navigating between documents
 * or reloading a page does not send an identical preferences write every time.
 */
export function rememberView(doctype: string, view: CollectionView): void {
  const type = doctype.trim();
  if (type === "") {
    return;
  }
  const key = lastViewKey(type);
  if (readPersisted(key) === view) {
    return;
  }
  writePersisted(key, view);
}
