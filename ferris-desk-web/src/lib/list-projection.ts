/**
 * The list state the core now projects.
 *
 * `ListView` carries `selected`, `page_size`, `only_liked`, `bulk_failure` and
 * `bulk_progress` (`ferris-desk-core/src/list.rs`), so the page no longer keeps
 * a second authority for them. This module is only a defensive reader for the
 * wasm boundary: a stale `pkg/` can answer a view without the new keys, and
 * reading `undefined` as a checked row or a crash would be worse than the empty
 * defaults the old view stood for.
 *
 * `MessageKey` and `ListView` still come from `bindings/`; nothing here
 * redefines a DTO.
 */

import type { BulkProgress, ListView, MessageKey } from "@/types/bridge";
import { t } from "@/app/text";

/** The rows fetched by one request when the core does not say (the Desk: 20). */
export const DEFAULT_PAGE_SIZE = 20;

export interface ListProjection {
  /** Rows per request. */
  pageSize: number;
  /** The checked document names. */
  selected: readonly string[];
  /** The "only my favourites" state. */
  onlyLiked: boolean;
  /** The key of the last partial bulk delete, or `null`. */
  bulkFailure: MessageKey | null;
  /** The core's bulk-delete progress, or `null` on a stale artifact. */
  bulkProgress: BulkProgress | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readStringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

function readCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : 0;
}

/**
 * Read the core's bulk progress defensively.
 *
 * `BulkProgress` is a generated binding, but a stale `pkg/` can answer a view
 * without it; the banner then falls back to the generic "deleting…" line
 * instead of painting `NaN of undefined`.
 */
export function readBulkProgress(value: unknown): BulkProgress | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const failed: Array<[string, string]> = [];
  if (Array.isArray(record.failed)) {
    for (const entry of record.failed) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
        failed.push([entry[0], entry[1]]);
      }
    }
  }
  return {
    total: readCount(record.total),
    done: readCount(record.done),
    failed,
    running: record.running === true,
    fatal: typeof record.fatal === "string" ? record.fatal : null,
    batch: [...readStringArray(record.batch)],
  };
}

/** Parse a `MessageKey` defensively; a malformed one is not a banner. */
export function readMessageKey(value: unknown): MessageKey | null {
  const record = asRecord(value);
  if (record === null || typeof record.key !== "string" || record.key === "") {
    return null;
  }
  const args: Array<[string, string]> = [];
  if (Array.isArray(record.args)) {
    for (const entry of record.args) {
      if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
        args.push([entry[0], entry[1]]);
      }
    }
  }
  return { key: record.key, args };
}

/** Read the projection of a `ListView`, tolerating a stale wasm artifact. */
export function listProjection(view: ListView | null): ListProjection {
  if (view === null) {
    return {
      pageSize: DEFAULT_PAGE_SIZE,
      selected: [],
      onlyLiked: false,
      bulkFailure: null,
      bulkProgress: null,
    };
  }
  const projected = view as ListView & {
    page_size?: unknown;
    selected?: unknown;
    only_liked?: unknown;
    bulk_failure?: unknown;
    bulk_progress?: unknown;
  };
  const rawPageSize = projected.page_size;
  const pageSize =
    typeof rawPageSize === "number" && Number.isFinite(rawPageSize) && rawPageSize > 0
      ? Math.trunc(rawPageSize)
      : DEFAULT_PAGE_SIZE;
  return {
    pageSize,
    selected: readStringArray(projected.selected),
    onlyLiked: projected.only_liked === true,
    bulkFailure: readMessageKey(projected.bulk_failure),
    bulkProgress: readBulkProgress(projected.bulk_progress),
  };
}

/**
 * The text of a `MessageKey` from the server.
 *
 * The catalogue is the Desk's; a key the current catalogue does not know
 * returns the key itself (the shared translator's contract), which is still
 * more honest than inventing a reason for the failed deletion.
 */
export function messageText(message: MessageKey): string {
  return t(message.key, message.args);
}
