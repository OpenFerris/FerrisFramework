/**
 * Global search: `GET /api/search?q=...`.
 *
 * The query is percent-encoded byte by byte exactly like
 * `ferris-web/src/desk/session.rs::search` (unreserved characters untouched,
 * everything else `%XX`), so a search for `ñ` or `a b` is one query, not a
 * mangled URL. The result distinguishes "no hits" from "the endpoint is not
 * there": an unavailable search must not read as a successful empty answer.
 */

import { parseSearchHits, type DeskSearchHit, type DeskSearchKind } from "@/app/types";
import { apiRequest } from "./effects";

export type SearchResult =
  | { kind: "hits"; hits: DeskSearchHit[] }
  | { kind: "unavailable"; message: string };

/** A static Desk action the palette offers beside the server hits. */
export interface DeskSearchCommand {
  /** Stable id, also matched as a keyword. */
  id: string;
  /** Catalogue key resolved by the palette. */
  labelKey: string;
  route: string;
  /** When set, only a caller holding one of these roles sees the command. */
  roles?: readonly string[];
}

/**
 * The static actions the palette matches locally.
 *
 * They are affordances, not authorization: the route behind each one still
 * reauthorizes. `console` is hidden from a non-superuser because the surface
 * would only answer a 403.
 */
export const DESK_COMMANDS: readonly DeskSearchCommand[] = [
  {
    id: "desk",
    labelKey: "desk.search.command.desk",
    route: "/desk",
  },
  {
    id: "settings",
    labelKey: "desk.search.command.settings",
    route: "/settings",
  },
  {
    id: "console",
    labelKey: "desk.search.command.console",
    route: "/desk/console",
    roles: ["System Manager", "Administrator"],
  },
];

/** The palette group for one hit kind. */
export function searchGroupFor(kind: DeskSearchKind): string {
  switch (kind) {
    case "page":
      return "desk.search.group.pages";
    case "report":
      return "desk.search.group.reports";
    case "command":
      return "desk.search.group.commands";
    default:
      return "desk.search.group.documents";
  }
}

/**
 * Commands matching a query and allowed for the caller's roles.
 *
 * A command matches its id, route or English label keyword, so "console" and
 * "/desk/console" both find it. An empty query matches nothing: the palette's
 * empty state is favourites and recents, not every action.
 */
export function matchCommands(
  query: string,
  roles: readonly string[],
): DeskSearchCommand[] {
  const text = query.trim().toLowerCase();
  if (text === "") {
    return [];
  }
  return DESK_COMMANDS.filter((command) => {
    const allowed = command.roles === undefined || command.roles.some((role) => roles.includes(role));
    if (!allowed) {
      return false;
    }
    return (
      command.id.includes(text) ||
      command.route.toLowerCase().includes(text) ||
      command.labelKey.toLowerCase().includes(text)
    );
  });
}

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
