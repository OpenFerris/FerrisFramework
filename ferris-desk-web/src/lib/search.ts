/**
 * Global search: `GET /api/search?q=...`.
 *
 * The query is percent-encoded byte by byte exactly like
 * `ferris-web/src/desk/session.rs::search` (unreserved characters untouched,
 * everything else `%XX`), so a search for `ñ` or `a b` is one query, not a
 * mangled URL. The result distinguishes "no hits" from "the endpoint is not
 * there": an unavailable search must not read as a successful empty answer.
 */

import { parseSearchHits, type DeskSearchHit } from "@/app/types";
import { apiRequest } from "./effects";

export type SearchResult =
  | { kind: "hits"; hits: DeskSearchHit[] }
  | { kind: "unavailable"; message: string };

const UNRESERVED = /^[A-Za-z0-9\-_.~]$/;
const encoder = new TextEncoder();

/** Percent-encode one query string value (space becomes `%20`). */
export function encodeSearchQuery(value: string): string {
  let out = "";
  for (const byte of encoder.encode(value)) {
    const text = String.fromCharCode(byte);
    out += UNRESERVED.test(text) ? text : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

export async function searchDesk(query: string): Promise<SearchResult> {
  const trimmed = query.trim();
  if (trimmed === "") {
    return { kind: "hits", hits: [] };
  }
  const outcome = await apiRequest({
    method: "GET",
    path: `/api/search?q=${encodeSearchQuery(trimmed)}`,
    body: null,
  });
  if (!outcome.ok) {
    return { kind: "unavailable", message: outcome.message };
  }
  if (outcome.status === 404) {
    // `features.search` compiles the route out; the honest answer is
    // "unavailable", not "no results".
    return { kind: "unavailable", message: "HTTP 404" };
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    return { kind: "unavailable", message: `HTTP ${outcome.status}` };
  }
  return { kind: "hits", hits: parseSearchHits(outcome.body) };
}
