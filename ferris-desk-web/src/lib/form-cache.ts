/**
 * The form the tab last opened, keyed by `(doctype, name)`.
 *
 * The network reads are already cached (`meta-cache`/`doc-cache`), but the page
 * still cleared `view` and waited for `form_open` before painting, so moving
 * between a document and its list flashed a skeleton. The cached projection is
 * a paint only: the page always reopens the handle from fresh metadata and
 * document, and the envelope replaces the cached view. A successful write drops
 * the entry so a re-open can never show the pre-write document.
 *
 * It lives outside the page so the session can drop it when the identity
 * changes; a cached document belongs to the user who loaded it.
 */

import type { FormView, JsonValue } from "@/types/bridge";

/** A cached form projection and the document it was built from. */
export interface CachedForm {
  view: FormView;
  doc: JsonValue;
  metaState: unknown;
  titleField: string | null;
  activeTab: string | null;
  at: number;
}

const TTL_MS = 2 * 60_000;
/** Keep the tab's paint cache small: a form view carries the whole document. */
const MAX_ENTRIES = 16;
const entries = new Map<string, CachedForm>();

/** The key a form paints under. A new document has no name yet. */
export function formCacheKey(doctype: string, name: string, isNew: boolean): string {
  return `${doctype.trim()}::${isNew ? "new" : name.trim()}`;
}

/** The cached form for `key`, or `null` when absent or too old. */
export function peekForm(key: string): CachedForm | null {
  const cached = entries.get(key);
  return cached !== undefined && Date.now() - cached.at < TTL_MS ? cached : null;
}

/** Record the form a handle just produced. */
export function rememberForm(key: string, entry: Omit<CachedForm, "at">): void {
  if (!entries.has(key) && entries.size >= MAX_ENTRIES) {
    let oldestKey: string | null = null;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [candidate, cached] of entries) {
      if (cached.at < oldestAt) {
        oldestAt = cached.at;
        oldestKey = candidate;
      }
    }
    if (oldestKey !== null) {
      entries.delete(oldestKey);
    }
  }
  entries.set(key, { ...entry, at: Date.now() });
}

/** Drop one cache entry by key (a successful write). */
export function forgetForm(key: string): void {
  entries.delete(key);
}

/** Drop one document, one DocType, or every form when nothing is given. */
export function invalidateFormCache(doctype?: string, name?: string): void {
  if (doctype === undefined) {
    entries.clear();
    return;
  }
  const type = doctype.trim();
  if (name === undefined) {
    const prefix = `${type}::`;
    for (const key of [...entries.keys()]) {
      if (key.startsWith(prefix)) {
        entries.delete(key);
      }
    }
    return;
  }
  entries.delete(formCacheKey(type, name, false));
  entries.delete(formCacheKey(type, name, true));
}
