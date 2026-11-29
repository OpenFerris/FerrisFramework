/**
 * The public locale policy (`GET /api/i18n`), fetched once per tab.
 *
 * Two boot paths need it: the session provider paints the locale picker and
 * the catalogue loader chooses which catalogue to download. They used to ask
 * the same endpoint twice on every page load. This module owns the request, so
 * both share one promise and one short-lived answer.
 *
 * The policy is public (the login page reads it before there is a session) and
 * practically static for a tab: a language change reloads the page, which
 * resets this cache. `invalidateLocalePolicy()` is the explicit escape hatch
 * for a retry, and a failed request is never cached.
 */

import { apiGet } from "./effects";

export interface LocalePolicy {
  default: string;
  supported: string[];
}

/** Short TTL: long enough to join the boot callers, short enough to recover. */
const TTL_MS = 30_000;

let cached: LocalePolicy | null = null;
let cachedAt = 0;
let inFlight: Promise<LocalePolicy | null> | null = null;

/** Drop the cached policy (and any request in flight) so the next read asks. */
export function invalidateLocalePolicy(): void {
  cached = null;
  cachedAt = 0;
  inFlight = null;
}

/**
 * Read the locale policy, coalescing concurrent callers into one request.
 *
 * `null` means the endpoint did not answer or answered something else; that
 * answer is not cached, so the session's retry asks again.
 */
export async function loadLocalePolicy(): Promise<LocalePolicy | null> {
  if (cached !== null && Date.now() - cachedAt < TTL_MS) {
    return cached;
  }
  if (inFlight !== null) {
    return inFlight;
  }
  const request = requestLocalePolicy();
  inFlight = request;
  try {
    const policy = await request;
    // `invalidateLocalePolicy()` may have run while this request was open:
    // then the answer belongs to a world nobody is reading any more.
    if (policy !== null && inFlight === request) {
      cached = policy;
      cachedAt = Date.now();
    }
    return policy;
  } finally {
    if (inFlight === request) {
      inFlight = null;
    }
  }
}

async function requestLocalePolicy(): Promise<LocalePolicy | null> {
  const outcome = await apiGet("/api/i18n");
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return null;
  }
  return parseLocalePolicy(outcome.body);
}

/** The wire shape `{default, supported}`; anything else is `null`. */
export function parseLocalePolicy(body: unknown): LocalePolicy | null {
  if (body === null || typeof body !== "object") {
    return null;
  }
  const candidate = body as { default?: unknown; supported?: unknown };
  if (typeof candidate.default !== "string" || !Array.isArray(candidate.supported)) {
    return null;
  }
  const supported = candidate.supported.filter(
    (tag): tag is string => typeof tag === "string" && tag.trim() !== "",
  );
  return { default: candidate.default, supported };
}
