/**
 * The local store: the `persist`/`forget` effects and the view-state keys.
 *
 * Storage may be full or disabled in a browser; persistence is a preference,
 * never a reason to lose the edit on screen, so every read and write swallows
 * its failure.
 */

/** `view_key` in `ferris-desk-core/src/list.rs`, kept byte-compatible. */
export function viewKey(module: string, doctype: string, viewId: string): string {
  return `ferris.view.${module}.${doctype}.${viewId}`;
}

/**
 * One observer for the preference bridge. `writePersisted`/`removePersisted`
 * are also the storage primitives of the list and tree views, so the
 * PreferencesProvider subscribes here instead of duplicating every key.
 */
export type PersistObserver = (key: string, value: string | null) => void;
let persistObserver: PersistObserver | null = null;

export function setPersistObserver(observer: PersistObserver | null): void {
  persistObserver = observer;
}

export function readPersisted(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePersisted(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    persistObserver?.(key, value);
  } catch {
    // Storage may be full or disabled. Persistence is a preference, never a
    // reason to lose the edit on screen.
  }
}

export function removePersisted(key: string): void {
  try {
    window.localStorage.removeItem(key);
    persistObserver?.(key, null);
  } catch {
    // See above.
  }
}
