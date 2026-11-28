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

import { apiGet, apiRequest } from "./effects";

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
/** Ids that did not resolve, so a dirty activity feed is not re-fetched. */
const misses = new Map<string, number>();
const MISS_TTL_MS = 60_000;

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
  misses.clear();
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

/**
 * Resolve many ids with one list call.
 *
 * The activity timeline can name dozens of different actors. One
 * `GET /api/resource/User/{id}` per actor is an N+1 and floods the network with
 * 404s for historical ids. The list endpoint answers all of them in one
 * request; missing ids are remembered as misses, exactly like a 404 would.
 */
export async function prefetchUsers(ids: readonly string[]): Promise<void> {
  const now = Date.now();
  const unique = [...new Set(ids.map((id) => id.trim()).filter((id) => id !== ""))].filter((id) => {
    const cached = cache.get(id);
    if (cached !== undefined && now - cached.at < PROFILE_TTL_MS) {
      return false;
    }
    const missed = misses.get(id);
    return missed === undefined || now - missed >= MISS_TTL_MS;
  });
  const BATCH = 100;
  for (let start = 0; start < unique.length; start += BATCH) {
    const chunk = unique.slice(start, start + BATCH);
    const request = (async (): Promise<void> => {
      const outcome = await apiRequest({
        method: "POST",
        path: "/api/resource/User/list",
        body: {
          limit_start: 0,
          limit_page_length: chunk.length,
          filters: JSON.stringify([["name", "in", chunk.join(",")]]),
          order_by: null,
          search: null,
          fields: null,
        },
      });
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        for (const id of chunk) {
          misses.set(id, Date.now());
        }
        return;
      }
      const body =
        outcome.body !== null && typeof outcome.body === "object"
          ? (outcome.body as { data?: unknown })
          : null;
      const rows = Array.isArray(body?.data) ? body.data : [];
      const found = new Set<string>();
      for (const row of rows) {
        if (row === null || typeof row !== "object" || Array.isArray(row)) {
          continue;
        }
        const record = row as Record<string, unknown>;
        const name = typeof record["name"] === "string" ? record["name"] : "";
        if (name === "" || !chunk.includes(name)) {
          continue;
        }
        const fullName = typeof record["full_name"] === "string" ? record["full_name"].trim() : "";
        const email = typeof record["email"] === "string" ? record["email"].trim() : "";
        const label = fullName !== "" ? fullName : email;
        if (label !== "") {
          store(name, { label, email });
          found.add(name);
        }
      }
      for (const id of chunk) {
        if (!found.has(id)) {
          misses.set(id, Date.now());
        }
      }
    })();
    for (const id of chunk) {
      inflight.set(id, request.then(() => cache.get(id)?.profile ?? null));
    }
    await request;
    for (const id of chunk) {
      inflight.delete(id);
    }
  }
}

/** Fetch one profile, deduplicating concurrent lookups for the same id. */
export function loadUser(id: string): Promise<UserProfile | null> {
  const cached = cache.get(id);
  if (cached !== undefined && Date.now() - cached.at < PROFILE_TTL_MS) {
    return Promise.resolve(cached.profile);
  }
  const missed = misses.get(id);
  if (missed !== undefined && Date.now() - missed < MISS_TTL_MS) {
    return Promise.resolve(null);
  }
  const running = inflight.get(id);
  if (running !== undefined) {
    return running;
  }
  const request = (async (): Promise<UserProfile | null> => {
    try {
      const outcome = await apiGet(`/api/resource/User/${encodeURIComponent(id)}`);
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        misses.set(id, Date.now());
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
      misses.delete(id);
      return store(id, { label, email });
    } catch {
      misses.set(id, Date.now());
      return null;
    } finally {
      inflight.delete(id);
    }
  })();
  inflight.set(id, request);
  return request;
}
