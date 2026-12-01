/**
 * The tree's two reads: the DocType metadata and the paged document listing.
 *
 * Kept out of `@/lib/tree` (which is pure and has no transport) and out of the
 * page (which would grow into a second copy of the fetch rules). Every request
 * goes through `@/lib/effects`, so the tree has no `fetch` of its own.
 *
 * The walk stops after [`TREE_MAX_PAGES`] pages of [`TREE_PAGE`] rows: a tree
 * over more documents is a report, and the page says the view was truncated
 * instead of pretending the hierarchy is complete.
 */

import type { JsonValue } from "@/types/bridge";

import { t } from "@/app/text";
import { apiGet, apiRequest, errorText } from "@/lib/effects";

/** Rows fetched per request while walking the doctype. */
export const TREE_PAGE = 500;
/** Stop after this many pages: a tree over more rows is a report. */
export const TREE_MAX_PAGES = 5;

export interface TreeListBody {
  data: JsonValue[];
  total: number;
}

export function isTreeListBody(body: unknown): body is TreeListBody {
  if (body === null || typeof body !== "object") {
    return false;
  }
  const candidate = body as { data?: unknown; total?: unknown };
  return Array.isArray(candidate.data) && typeof candidate.total === "number";
}

export async function fetchTreeMeta(doctype: string): Promise<unknown> {
  const outcome = await apiGet(`/api/doctype/meta/${encodeURIComponent(doctype)}`);
  if (!outcome.ok) {
    throw new Error(outcome.message);
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    throw new Error(
      errorText(outcome, t("views.common.metadata_failed", [["doctype", doctype]])),
    );
  }
  return outcome.body;
}

export async function fetchTreePage(doctype: string, start: number): Promise<TreeListBody> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${encodeURIComponent(doctype)}/list`,
    body: {
      limit_start: start,
      limit_page_length: TREE_PAGE,
      order_by: "creation asc",
      filters: null,
      fields: null,
      search: null,
    },
  });
  if (!outcome.ok) {
    throw new Error(outcome.message);
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    throw new Error(errorText(outcome, t("views.tree.load_failed")));
  }
  if (!isTreeListBody(outcome.body)) {
    throw new Error(t("views.common.invalid_list_body"));
  }
  return outcome.body;
}

/** The `localStorage` key of the persisted expansion, per module/doctype. */
export function treeStorageKey(module: string, doctype: string): string {
  return `ferris.tree.${module}.${doctype}`;
}
