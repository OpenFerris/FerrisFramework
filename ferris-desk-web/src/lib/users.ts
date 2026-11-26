/**
 * Resolve a user id to the person the Desk shows.
 *
 * Documents carry `owner`, `modified_by`, `assigned_to`, share users and
 * activity actors as **ids**; no screen should print one. The Desk resolves it
 * to `full_name`, then `email`, and caches the answer because the same few
 * people appear on every row and every form.
 *
 * The cache is bounded and expires (`MAX_PROFILES`, `PROFILE_TTL_MS`), so a
 * renamed or deleted person reaches the UI within the window instead of
 * staying frozen for the life of the tab. `clearUserCache` is called on
 * sign-out so one session's names never answer the next one.
 */

import { apiGet } from "./effects";

export interface UserProfile {
  /** `full_name`, or the email when it is empty. */
  label: string;
  email: string;
}

/** Cap on cached profiles: a handful of people per page, not a catalogue. */
const MAX_PROFILES = 512;
/** How long a resolved profile is trusted. */
const PROFILE_TTL_MS = 300_000;

interface Entry {
  profile: UserProfile;
  at: number;
}

const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<UserProfile | null>>();

/** The cached label, or `undefined` when there is no fresh entry. */
export function cachedUserLabel(id: string): string | undefined {
  const entry = cache.get(id);
  if (entry === undefined || Date.now() - entry.at >= PROFILE_TTL_MS) {
    return undefined;
  }
  return entry.profile.label;
}

/** Drop every cached name (sign-out, a profile update). */
export function clearUserCache(): void {
  cache.clear();
  inflight.clear();
}

function store(id: string, profile: UserProfile): UserProfile {
  if (cache.size >= MAX_PROFILES) {
    // Evict the oldest slice; the cache is an optimisation, not a store.
    const entries = [...cache.entries()].sort((left, right) => left[1].at - right[1].at);
    for (const [key] of entries.slice(0, Math.ceil(MAX_PROFILES / 4))) {
      cache.delete(key);
    }
  }
  cache.set(id, { profile, at: Date.now() });
  return profile;
}

/** Fetch one profile, deduplicating concurrent lookups for the same id. */
export function loadUser(id: string): Promise<UserProfile | null> {
  const cached = cache.get(id);
  if (cached !== undefined && Date.now() - cached.at < PROFILE_TTL_MS) {
    return Promise.resolve(cached.profile);
  }
  const running = inflight.get(id);
  if (running !== undefined) {
    return running;
  }
  const request = (async (): Promise<UserProfile | null> => {
    try {
      const outcome = await apiGet(`/api/resource/User/${encodeURIComponent(id)}`);
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        return null;
      }
      const body = outcome.body as Record<string, unknown> | null;
      const text = (key: string): string =>
        typeof body?.[key] === "string" ? (body[key] as string).trim() : "";
      const fullName = text("full_name");
      const email = text("email");
      const label = fullName !== "" ? fullName : email;
      if (label === "") {
        return null;
      }
      return store(id, { label, email });
    } catch {
      return null;
    } finally {
      inflight.delete(id);
    }
  })();
  inflight.set(id, request);
  return request;
}
