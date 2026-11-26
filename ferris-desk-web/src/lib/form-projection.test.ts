import { describe, expect, it } from "vitest";

import {
  parseNeighbors,
  readAllowPrint,
  readEngagementPage,
  readFormProjection,
  readNeighbors,
} from "./form-projection";
import type { FormView } from "@/types/bridge";

/** The smallest FormView that still type-checks; the reader ignores it all. */
function view(extra: Record<string, unknown> = {}): FormView {
  return {
    mode: "edit",
    doctype: "Task",
    title: "Task",
    name: "T-1",
    docstatus: 0,
    is_new: false,
    is_single: false,
    fields: [],
    tabs: [],
    default_tab: "",
    sections: [],
    dirty: false,
    loading: false,
    saving: false,
    error: null,
    error_detail: null,
    notice: null,
    actions: {
      can_save: true,
      can_submit: false,
      can_cancel: false,
      can_amend: false,
      can_delete: true,
      can_duplicate: true,
      can_rename: true,
    },
    ...extra,
  } as unknown as FormView;
}

describe("readNeighbors", () => {
  it("reads both ends and keeps a missing neighbour as null", () => {
    expect(readNeighbors({ prev: "T-1", next: "T-3" })).toEqual({
      prev: "T-1",
      next: "T-3",
    });
    expect(readNeighbors({ prev: null, next: "T-3" })).toEqual({
      prev: null,
      next: "T-3",
    });
    expect(readNeighbors({ prev: "T-1", next: "" })).toEqual({
      prev: "T-1",
      next: null,
    });
  });

  it("treats an absent projection differently from an empty one", () => {
    expect(readNeighbors(undefined)).toBeNull();
    expect(readNeighbors({})).toBeNull();
    // The core may project `{}` when the only document has no neighbours.
    expect(readNeighbors({ prev: null, next: null })).toEqual({ prev: null, next: null });
  });
});

describe("readFormProjection", () => {
  it("returns nulls for an older core without the new fields", () => {
    expect(readFormProjection(view())).toEqual({
      neighbors: null,
      liked: null,
      likeCount: null,
      allowPrint: null,
    });
    expect(readFormProjection(null).liked).toBeNull();
  });

  it("reads the projected fields when they are present", () => {
    const projection = readFormProjection(
      view({
        neighbors: { prev: "T-1", next: null },
        liked: true,
        like_count: 12,
        allow_print: false,
      }),
    );
    expect(projection).toEqual({
      neighbors: { prev: "T-1", next: null },
      liked: true,
      likeCount: 12,
      allowPrint: false,
    });
  });

  it("does not turn malformed values into false", () => {
    const projection = readFormProjection(
      view({ liked: "yes", like_count: "3", allow_print: 1 }),
    );
    expect(projection.liked).toBeNull();
    expect(projection.likeCount).toBeNull();
    expect(projection.allowPrint).toBeNull();
  });
});

describe("parseNeighbors", () => {
  it("defensively reads the endpoint answer", () => {
    expect(parseNeighbors({ prev: "A", next: "C" })).toEqual({ prev: "A", next: "C" });
    expect(parseNeighbors(null)).toEqual({ prev: null, next: null });
    expect(parseNeighbors({ prev: 4 })).toEqual({ prev: null, next: null });
  });
});

describe("readAllowPrint", () => {
  it("reads the metadata entitlement", () => {
    expect(readAllowPrint({ allow_print: true })).toBe(true);
    expect(readAllowPrint({ allow_print: false })).toBe(false);
    expect(readAllowPrint({})).toBeNull();
    expect(readAllowPrint(null)).toBeNull();
  });
});

describe("readEngagementPage", () => {
  it("picks the open document out of the page maps", () => {
    expect(
      readEngagementPage(
        { liked: ["T-1"], like_counts: { "T-1": 3, "T-2": 9 } },
        "T-1",
      ),
    ).toEqual({ liked: true, likeCount: 3 });
    expect(readEngagementPage({ liked: [], like_counts: {} }, "T-1")).toEqual({
      liked: false,
      likeCount: 0,
    });
    expect(readEngagementPage(null, "T-1")).toEqual({ liked: false, likeCount: 0 });
  });
});
