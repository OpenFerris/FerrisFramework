import { describe, expect, it } from "vitest";

import type { ListView } from "@/types/bridge";
import { DEFAULT_PAGE_SIZE, listProjection, readMessageKey } from "./list-projection";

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
  };
}

describe("listProjection", () => {
  it("reads the core projection", () => {
    const projected = listProjection(
      view({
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
    );
    expect(projected.pageSize).toBe(50);
    expect(projected.selected).toEqual(["a", "b"]);
    expect(projected.onlyLiked).toBe(true);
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
    const projected = listProjection(stale as unknown as ListView);
    expect(projected.pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(projected.selected).toEqual([]);
    expect(projected.onlyLiked).toBe(false);
    expect(projected.bulkFailure).toBeNull();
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
