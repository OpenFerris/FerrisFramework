/**
 * The one way a collection page (kanban, calendar, …) turns the list engine
 * into rows.
 *
 * There is no kanban/calendar reducer in `ferris-desk-core`: both are list
 * queries with a different projection. So they open the **list** artifact and
 * use the list contract for everything it already owns — filters, paging,
 * loading, errors and the generation token — instead of growing a second fetch
 * path. `src/lib/effects.ts` stays the only module that performs I/O.
 *
 * The page-size step is deliberate: `list_open` asks for the default 20-row
 * page, and a board or a month is read in one bigger page. The initialise
 * envelope's request is therefore **not executed**; the `SetPageSize` envelope
 * issues the only request, with the metadata, the filters and the size already
 * applied. One screen, one request.
 */

import type { ListFilter } from "@bindings/ListFilter";
import type { SavedViewState } from "@bindings/SavedViewState";

import { t } from "@/app/text";
import { listCommand, type ListHooks } from "./effects";
import { openList, type ListArtifact } from "./wasm";

/** The order both collection views read in (the Desk's `creation asc`). */
export const COLLECTION_ORDER = "creation asc";

/** The view ids, which are also the persisted view keys' last segment. */
export const KANBAN_VIEW = "kanban";
export const CALENDAR_VIEW = "calendar";

/** Rows one kanban page asks for; "load more" appends the next page. */
export const KANBAN_PAGE = 100;

/** Rows one calendar window asks for (`PAGE` in the Desk's calendar view). */
export const CALENDAR_PAGE = 500;

/** The saved view a collection opens with: its filters and its order. */
export function savedView(filters: ListFilter[], orderBy = COLLECTION_ORDER): SavedViewState {
  return {
    filters,
    search: "",
    extra: { order_by: orderBy, visible_columns: null, quick_filters: null },
  };
}

export interface OpenCollectionOptions {
  artifact: ListArtifact;
  doctype: string;
  /** The DocType's module, for the persisted view key. */
  module: string;
  viewId: string;
  /** The metadata object exactly as `/api/doctype/meta/{doctype}` returned it. */
  metaJson: string;
  filters: ListFilter[];
  pageSize: number;
  orderBy?: string;
  hooks: ListHooks;
}

export type OpenCollectionResult =
  | { ok: true; handle: number }
  | { ok: false; message: string };

/**
 * Open a list handle bound to `doctype` and load its first page at `pageSize`.
 *
 * The caller owns the handle and must `list_close` it; every view change lands
 * through `hooks.onEnvelope`, which the page scopes to its own load token.
 */
export async function openCollection(
  options: OpenCollectionOptions,
): Promise<OpenCollectionResult> {
  const saved = savedView(options.filters, options.orderBy ?? COLLECTION_ORDER);
  const opened = openList(
    options.artifact,
    options.doctype,
    options.module,
    options.viewId,
    options.metaJson,
    JSON.stringify(saved),
  );
  if (!opened.ok) {
    return {
      ok: false,
      message: t("views.common.view_open_failed", [
        ["view", options.viewId],
        ["code", opened.error.code],
        ["message", opened.error.message],
      ]),
    };
  }

  // Project the bound view so the page can paint columns/cells before the
  // first page lands, then ask for the page this view actually shows.
  options.hooks.onEnvelope(opened.value);
  await listCommand(options.artifact, opened.value.handle, { SetPageSize: options.pageSize }, options.hooks);
  return { ok: true, handle: opened.value.handle };
}

/** Release a handle obtained from [`openCollection`]. Idempotent on the wasm side. */
export function closeCollection(artifact: ListArtifact | null, handle: number | null): void {
  if (artifact !== null && handle !== null) {
    artifact.list_close(handle);
  }
}
