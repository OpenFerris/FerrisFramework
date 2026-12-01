/**
 * The optional facets of `FormView` that the core grows one release at a time.
 *
 * Neighbour navigation, the like state of the open document and the
 * `allow_print` entitlement are projected by `ferris-desk-core` as
 * `FormView.neighbors`, `liked`, `like_count` and `allow_print`. This module
 * reads them defensively — a form served by an older core (or a payload built
 * before the fields existed) still saves and submits — and keeps the
 * compatibility knowledge in one place so call sites do not each cast the view.
 *
 * `null` means "the projection is absent", never "false": hiding a print button
 * because a response forgot the field is different from the server saying
 * `allow_print: false`.
 */

import type { FormView } from "@/types/bridge";

export interface FormNeighbors {
  prev: string | null;
  next: string | null;
}

export interface FormProjection {
  neighbors: FormNeighbors | null;
  liked: boolean | null;
  likeCount: number | null;
  allowPrint: boolean | null;
}

const EMPTY: FormProjection = {
  neighbors: null,
  liked: null,
  likeCount: null,
  allowPrint: null,
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nameOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** `FormView.neighbors`, when the core carries it. */
export function readNeighbors(value: unknown): FormNeighbors | null {
  const source = record(value);
  if (source === null) {
    return null;
  }
  // Both missing keys is still an answer: an only document has no neighbours.
  const prev = nameOf(source["prev"]);
  const next = nameOf(source["next"]);
  if (!("prev" in source) && !("next" in source)) {
    return null;
  }
  return { prev, next };
}

/** Read the optional projection off a `FormView`. */
export function readFormProjection(view: FormView | null): FormProjection {
  if (view === null) {
    return EMPTY;
  }
  const source = view as unknown as Record<string, unknown>;
  const liked = typeof source["liked"] === "boolean" ? source["liked"] : null;
  const likeCount =
    typeof source["like_count"] === "number" && Number.isFinite(source["like_count"])
      ? source["like_count"]
      : null;
  const allowPrint =
    typeof source["allow_print"] === "boolean" ? source["allow_print"] : null;
  return {
    neighbors: readNeighbors(source["neighbors"]),
    liked,
    likeCount,
    allowPrint,
  };
}

/**
 * The `GET /api/resource/{doctype}/{name}/neighbors` answer.
 *
 * Used only while the core projection is absent: once `FormView.neighbors`
 * exists this read is skipped, so the two sources cannot disagree.
 */
export function parseNeighbors(body: unknown): FormNeighbors {
  const source = record(body);
  if (source === null) {
    return { prev: null, next: null };
  }
  return { prev: nameOf(source["prev"]), next: nameOf(source["next"]) };
}

/** `DynMeta.allow_print`, the metadata fallback for the print affordance. */
export function readAllowPrint(meta: unknown): boolean | null {
  const source = record(meta);
  return source !== null && typeof source["allow_print"] === "boolean"
    ? source["allow_print"]
    : null;
}

export interface FormEngagementState {
  liked: boolean;
  likeCount: number;
}

/**
 * The `EngagementPage` answer for one document, while the core projection is
 * absent. The endpoint answers maps keyed by docname; a missing name is zero.
 */
export function readEngagementPage(body: unknown, name: string): FormEngagementState {
  const source = record(body);
  if (source === null) {
    return { liked: false, likeCount: 0 };
  }
  const liked = new Set(
    Array.isArray(source["liked"])
      ? source["liked"].filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const counts = record(source["like_counts"]);
  const count = counts === null ? 0 : counts[name];
  return {
    liked: liked.has(name),
    likeCount: typeof count === "number" && Number.isFinite(count) ? count : 0,
  };
}

