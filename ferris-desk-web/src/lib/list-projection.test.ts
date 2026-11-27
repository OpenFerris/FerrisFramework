import { describe, expect, it } from "vitest";

import type { BulkProgress, ListView } from "@/types/bridge";
import {
  DEFAULT_PAGE_SIZE,
  listProjection,
  readBulkProgress,
  readMessageKey,
} from "./list-projection";

/** A view as the current generated binding declares it. */
function view(over: Partial<ListView> = {}): ListView {
  return {
    doctype: "Role",
    columns: [],
    rows: [],
    total: 0,
    loading: false,
    loading_more: false,
    error: null,
    selection_count: 0,
    selected: [],
    all_page_checked: false,
    has_more: false,
    page_size: 20,
    only_liked: false,
    order: "creation desc",
    sort: ["creation", true],
    bulk_confirm: false,
    bulk_running: false,
    bulk_failure: null,
    ...over,
    // `bulk_progress` lands in the binding additively: casting through `unknown`
    // keeps this fixture valid before and after ts-rs regenerates `ListView`.
  } as unknown as ListView;
}

describe("listProjection", () => {
  it("reads the core projection", () => {
    const progress: BulkProgress = {
      done: 2,
      total: 5,
      failed: [["a", "forbidden"]],
      running: true,
      fatal: null,
      batch: ["a", "b", "c", "d", "e"],
    };
    const projected = listProjection({
      ...view({
        selected: ["a", "b"],
        page_size: 50,
        only_liked: true,
        bulk_failure: {
          key: "views.list.bulk_partial",
          args: [
            ["failed", "1"],
            ["total", "3"],
          ],
        },
      }),
      bulk_progress: progress,
    } as unknown as ListView);
    expect(projected.pageSize).toBe(50);
    expect(projected.selected).toEqual(["a", "b"]);
    expect(projected.onlyLiked).toBe(true);
    expect(projected.bulkProgress).toEqual(progress);
    expect(projected.bulkFailure?.key).toBe("views.list.bulk_partial");
    expect(projected.bulkFailure?.args).toEqual([
      ["failed", "1"],
      ["total", "3"],
    ]);
  });

  it("uses the Desk's page size when a stale artifact omits it", () => {
    const stale = view() as unknown as Record<string, unknown>;
    delete stale.page_size;
    delete stale.selected;
    delete stale.only_liked;
    delete stale.bulk_failure;
    delete stale.bulk_progress;
    const projected = listProjection(stale as unknown as ListView);
    expect(projected.pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(projected.selected).toEqual([]);
    expect(projected.onlyLiked).toBe(false);
    expect(projected.bulkFailure).toBeNull();
    expect(projected.bulkProgress).toBeNull();
  });

  it("does not trust a non-numeric page size", () => {
    const stale = { ...view(), page_size: "20" } as unknown as ListView;
    expect(listProjection(stale).pageSize).toBe(DEFAULT_PAGE_SIZE);
  });

  it("keeps only string names in the selection", () => {
    const stale = {
      ...view(),
      selected: ["a", 3, null, "b"],
    } as unknown as ListView;
    expect(listProjection(stale).selected).toEqual(["a", "b"]);
  });

  it("treats a malformed bulk failure as absent", () => {
    const stale = { ...view(), bulk_failure: { args: [] } } as unknown as ListView;
    expect(listProjection(stale).bulkFailure).toBeNull();
  });
});

describe("readBulkProgress", () => {
  it("reads the core's done/total and the failed names", () => {
    expect(
      readBulkProgress({
        done: 3,
        total: 7,
        failed: [["TASK-1", "not permitted"]],
        running: true,
        fatal: null,
        batch: ["TASK-1"],
      }),
    ).toEqual({
      done: 3,
      total: 7,
      failed: [["TASK-1", "not permitted"]],
      running: true,
      fatal: null,
      batch: ["TASK-1"],
    });
  });

  it("does not trust a malformed progress object", () => {
    expect(readBulkProgress({ done: "3", total: -1, failed: [["a", 2], ["b", "x"]] })).toEqual({
      done: 0,
      total: 0,
      failed: [["b", "x"]],
      running: false,
      fatal: null,
      batch: [],
    });
    expect(readBulkProgress(null)).toBeNull();
  });
});

describe("readMessageKey", () => {
  it("drops non-string arguments instead of failing the banner", () => {
    expect(
      readMessageKey({
        key: "views.list.bulk_partial",
        args: [
          ["failed", "1"],
          ["total", 3],
          ["extra"],
        ],
      }),
    ).toEqual({ key: "views.list.bulk_partial", args: [["failed", "1"]] });
  });

  it("rejects an empty key", () => {
    expect(readMessageKey({ key: "", args: [] })).toBeNull();
    expect(readMessageKey(null)).toBeNull();
  });
});
