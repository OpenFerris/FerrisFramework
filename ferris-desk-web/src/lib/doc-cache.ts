/**
 * One document read per (doctype, name) per short window.
 *
 * `GET /api/resource/{doctype}/{name}` (or `/api/single/{doctype}`) is
 * immutable for the seconds a route needs it, but several surfaces ask for
 * the same document in sequence: the document route decides form vs dashboard,
 * the form then loads its fields, the sidebar resolves roles. Without a client
 * cache every one is a new request.
 *
 * The cache is deliberately small and in-memory: a successful body lives for
 * 30 s, an in-flight read is shared, and a failed read is not kept (a Retry
 * must actually retry). Editing a document calls [`invalidateDoc`] so the next
 * screen sees the new value immediately.
 */

import { apiGet } from "@/lib/effects";

const TTL_MS = 30_000;

interface Entry {
  body: unknown;
  at: number;
}

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown | null>>();

function key(doctype: string, name: string): string {
  return `${doctype.trim()}::${name.trim()}`;
}

/** Drop one document, or the whole cache when no name is given. */
export function invalidateDoc(doctype?: string, name?: string): void {
  if (doctype === undefined) {
    entries.clear();
    inflight.clear();
    return;
  }
  if (name === undefined) {
    const prefix = `${doctype.trim()}::`;
    for (const k of [...entries.keys()]) {
      if (k.startsWith(prefix)) entries.delete(k);
    }
    for (const k of [...inflight.keys()]) {
      if (k.startsWith(prefix)) inflight.delete(k);
    }
    return;
  }
  const k = key(doctype, name);
  entries.delete(k);
  inflight.delete(k);
}

/** A cached body without starting a request. */
export function peekDoc(doctype: string, name: string): unknown | null {
  const k = key(doctype, name);
  const cached = entries.get(k);
  if (cached === undefined || Date.now() - cached.at >= TTL_MS) {
    return null;
  }
  return cached.body;
}

/**
 * Read a document, sharing the cache and any in-flight request.
 *
 * `null` means the read failed or the document is missing.
 */
export function loadDoc(doctype: string, name: string, single: boolean): Promise<unknown | null> {
  const k = key(doctype, name);
  const now = Date.now();
  const cached = entries.get(k);
  if (cached !== undefined && now - cached.at < TTL_MS) {
    return Promise.resolve(cached.body);
  }
  const pending = inflight.get(k);
  if (pending !== undefined) {
    return pending;
  }
  const path = single
    ? `/api/single/${encodeURIComponent(doctype.trim())}`
    : `/api/resource/${encodeURIComponent(doctype.trim())}/${encodeURIComponent(name.trim())}`;
  const request = (async () => {
    try {
      const outcome = await apiGet(path);
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        return null;
      }
      entries.set(k, { body: outcome.body, at: Date.now() });
      return outcome.body;
    } finally {
      inflight.delete(k);
    }
  })();
  inflight.set(k, request);
  return request;
}
