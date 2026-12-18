/**
 * One metadata read per DocType per short window.
 *
 * `GET /api/doctype/meta/{doctype}` is immutable for the seconds a route or a
 * dispatch needs it, but several surfaces ask for the same DocType in sequence:
 * the document route decides form vs dashboard, the form then loads its fields,
 * the sidebar resolves roles. The server marks `/api/*` `no-store`, so without a
 * client cache every one is a new request.
 *
 * The cache is deliberately small and in-memory: a successful body lives for
 * 30 s, an in-flight read is shared, and a failed read is not kept (a Retry must
 * actually retry). Editing a DocType calls [`invalidateMeta`] so the builder's
 * next screen sees the new shape immediately.
 */

import { apiGet } from "@/lib/effects";

const TTL_MS = 30_000;

interface Entry {
  body: unknown;
  at: number;
}

const entries = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown | null>>();

/** Drop one DocType, or the whole cache when no name is given. */
export function invalidateMeta(doctype?: string): void {
  const key = (doctype ?? "").trim();
  if (key === "") {
    entries.clear();
  } else {
    entries.delete(key);
    inflight.delete(key);
  }
}

/**
 * Read a DocType's metadata, sharing the cache and any in-flight request.
 *
 * `null` means the read failed or the DocType is missing; callers already own
 * the error/empty states. A cached body is returned without a request.
 */
export function loadMeta(doctype: string): Promise<unknown | null> {
  const key = doctype.trim();
  if (key === "") {
    return Promise.resolve(null);
  }
  const now = Date.now();
  const cached = entries.get(key);
  if (cached !== undefined && now - cached.at < TTL_MS) {
    return Promise.resolve(cached.body);
  }
  const pending = inflight.get(key);
  if (pending !== undefined) {
    return pending;
  }
  const request = (async () => {
    try {
      const outcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(key)}`);
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        return null;
      }
      entries.set(key, { body: outcome.body, at: Date.now() });
      return outcome.body;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, request);
  return request;
}

/** A cached body without starting a request; used to avoid a loading flash. */
export function peekMeta(doctype: string): unknown | null {
  const key = doctype.trim();
  if (key === "") {
    return null;
  }
  const cached = entries.get(key);
  return cached !== undefined && Date.now() - cached.at < TTL_MS ? cached.body : null;
}
