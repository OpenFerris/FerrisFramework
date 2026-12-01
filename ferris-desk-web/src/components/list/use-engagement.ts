/**
 * The list's engagement: the like/comment counts of the loaded rows and the
 * like toggle.
 *
 * The engine keeps likes in `tab_like`, not in a document field, so a list
 * reads them per page: `POST /api/engagement/{doctype}` with the names it just
 * loaded. An append asks only for the suffix — an infinite list grows, and
 * re-reading every name per page would make the payload quadratic (the hosted
 * Desk's `use_engagement` does the same).
 *
 * The state is presentation only: the server decides whether a like landed and
 * reports the resulting count, so the heart never guesses.
 */

import { createTrackedEffect, createSignal, type Accessor } from "solid-js";

import { t } from "@/app/text";
import { pathSegment } from "@/app/routing";
import { apiRequest, errorText, pushToast } from "@/lib/effects";
import type { JsonValue } from "@/types/bridge";

export interface RowEngagement {
  liked: boolean;
  likeCount: number;
  commentCount: number;
}

export type EngagementMap = Record<string, RowEngagement>;

export const emptyEngagement = (): RowEngagement => ({
  liked: false,
  likeCount: 0,
  commentCount: 0,
});

/** Parse one `EngagementPage` defensively, keeping only the requested names. */
export function readEngagement(body: unknown, names: readonly string[]): EngagementMap {
  const out: EngagementMap = {};
  if (body === null || typeof body !== "object") {
    return out;
  }
  const record = body as {
    liked?: unknown;
    like_counts?: unknown;
    comment_counts?: unknown;
  };
  const liked = new Set(
    Array.isArray(record.liked)
      ? record.liked.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const counts = (value: unknown): Record<string, number> => {
    const map: Record<string, number> = {};
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (typeof raw === "number") {
          map[key] = raw;
        }
      }
    }
    return map;
  };
  const likes = counts(record.like_counts);
  const comments = counts(record.comment_counts);
  for (const name of names) {
    out[name] = {
      liked: liked.has(name),
      likeCount: likes[name] ?? 0,
      commentCount: comments[name] ?? 0,
    };
  }
  return out;
}

export interface ListEngagement {
  /** The map the rows read; a missing name means "no engagement yet". */
  engagement: Accessor<EngagementMap>;
  /** A like write is in flight (the hosted Desk has one global gate too). */
  likePending: Accessor<boolean>;
  toggleLike: (name: string) => Promise<void>;
}

function namesOf(rows: readonly JsonValue[]): string[] {
  const names: string[] = [];
  for (const row of rows) {
    if (row !== null && typeof row === "object" && !Array.isArray(row)) {
      const name = (row as { name?: unknown }).name;
      if (typeof name === "string" && name !== "") {
        names.push(name);
      }
    }
  }
  return names;
}

/**
 * Follow the loaded rows with one engagement read per reset and one per append.
 *
 * A failed read is deliberately silent: counts decorate a row, and a 403 on
 * them must not replace the list the user can still use.
 */
export function createListEngagement(
  doctype: Accessor<string>,
  rows: Accessor<readonly JsonValue[]>,
): ListEngagement {
  const [engagement, setEngagement] = createSignal<EngagementMap>({});
  const [likePending, setLikePending] = createSignal(false);
  let generation = 0;
  let requested: string[] = [];
  let lastDoctype = "";

  createTrackedEffect(() => {
    const type = doctype();
    const names = namesOf(rows());
    if (type === "" || type !== lastDoctype) {
      lastDoctype = type;
      generation += 1;
      requested = [];
      setEngagement({});
      if (type === "" || names.length === 0) {
        return;
      }
    }
    if (names.length === 0) {
      if (requested.length !== 0) {
        requested = [];
        generation += 1;
        setEngagement({});
      }
      return;
    }
    const appended =
      names.length > requested.length &&
      requested.every((name, index) => names[index] === name);
    const unchanged =
      !appended &&
      names.length === requested.length &&
      names.every((name, index) => requested[index] === name);
    if (unchanged) {
      return;
    }
    const asked = appended ? names.slice(requested.length) : names;
    requested = names;
    if (!appended) {
      generation += 1;
    }
    const mine = generation;

    void (async () => {
      const outcome = await apiRequest({
        method: "POST",
        path: `/api/engagement/${pathSegment(type)}`,
        body: { names: asked },
      });
      if (mine !== generation) {
        return;
      }
      if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
        return;
      }
      const page = readEngagement(outcome.body, asked);
      setEngagement((current) => (appended ? { ...current, ...page } : page));
    })();
  });

  const toggleLike = async (name: string): Promise<void> => {
    if (name === "" || likePending()) {
      return;
    }
    setLikePending(true);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/engagement/${pathSegment(doctype())}/${pathSegment(name)}/like`,
      body: {},
    });
    setLikePending(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      pushToast("error", errorText(outcome, t("views.list.like_failed")));
      return;
    }
    const body = (outcome.body ?? {}) as { liked?: unknown; count?: unknown };
    const liked = body.liked === true;
    const count = typeof body.count === "number" ? body.count : 0;
    setEngagement((current) => ({
      ...current,
      [name]: { ...(current[name] ?? emptyEngagement()), liked, likeCount: count },
    }));
  };

  return { engagement, likePending, toggleLike };
}
