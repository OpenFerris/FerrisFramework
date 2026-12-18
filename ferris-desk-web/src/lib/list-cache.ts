/**
 * The list projection the tab last painted, keyed by route and fixed filters.
 *
 * A list is the most common navigation target and the wasm handle is closed
 * when the page leaves, so returning to a list used to clear the table, show a
 * skeleton and wait for `list_open` + its effects. This cache is a paint only:
 * the page still opens a fresh handle and revalidates, which keeps writes,
 * permissions and another tab's filters authoritative. A failed revalidation
 * leaves the cached rows instead of blanking them.
 *
 * It lives outside the page so the session can drop it when the identity
 * changes; a cached projection belongs to the user who loaded it.
 */

import type { ListView } from "@/types/bridge";

/** A cached projection, its metadata and when it was painted. */
export interface CachedList {
  view: ListView | null;
  metaRaw: unknown;
  single: boolean;
  at: number;
}

const TTL_MS = 5 * 60_000;
/** Keep the tab's paint cache small: a list page is a whole page of rows. */
const MAX_ENTRIES = 24;
const entries = new Map<string, CachedList>();

/** The key a list paints under: route plus the workspace's fixed filters. */
export function listCacheKey(
  module: string,
  doctype: string,
  fixed: readonly { field: string; op: string; value: string }[],
): string {
  const fixedKey = fixed.map((filter) => `${filter.field}:${filter.op}:${filter.value}`).join("|");
  return `${module}::${doctype}::${fixedKey}`;
}

/** The cached projection for `key`, or `null` when absent or too old. */
export function peekList(key: string): CachedList | null {
  const cached = entries.get(key);
  return cached !== undefined && Date.now() - cached.at < TTL_MS ? cached : null;
}

/** Record the projection a handle just produced. */
export function rememberList(key: string, entry: Omit<CachedList, "at">): void {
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

/**
 * Drop one DocType's lists, or every list when no name is given.
 *
 * The session calls this without a name; a write path may pass a DocType to
 * drop every fixed-filter variant of it.
 */
export function invalidateListCache(doctype?: string): void {
  const name = (doctype ?? "").trim();
  if (name === "") {
    entries.clear();
    return;
  }
  const needle = `::${name}::`;
  for (const key of [...entries.keys()]) {
    if (key.includes(needle)) {
      entries.delete(key);
    }
  }
}
