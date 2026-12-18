/**
 * The report page limits shared by the definition reader, the builder dialog
 * and the grouped/plain request mappings.
 *
 * `DEFAULT_REPORT_LIMIT` is what an absent limit means; `MAX_REPORT_LIMIT` is
 * the range the server accepts for `limit_page_length`. Keeping both here
 * avoids a runtime import cycle between the definition module and the
 * aggregate module.
 */

import type { ReportDefinition } from "./report-builder";

/** Rows read when the definition leaves the page limit blank. */
export const DEFAULT_REPORT_LIMIT = 500;

/** The server clamps `limit_page_length` to this range (see `DocStore::list`). */
export const MAX_REPORT_LIMIT = 1000;

/** Rows one run reads; an absent definition limit keeps the Desk's 500 cap. */
export function reportPageLength(definition: Pick<ReportDefinition, "limit">): number {
  return definition.limit ?? DEFAULT_REPORT_LIMIT;
}
