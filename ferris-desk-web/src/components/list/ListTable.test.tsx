// @vitest-environment jsdom
/**
 * The table's three states are three different screens, and the difference is
 * the point: a first load draws the table's shape (skeletons) and must not
 * claim a count, an empty result set says whether the doctype is empty or the
 * filters matched nothing. The geometry (a measured grid template) is covered
 * by the parity audit, not here.
 */

import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { ListView } from "@/types/bridge";

import { ListTable } from "./ListTable";

/** jsdom ships no `matchMedia`; the table uses it for the phone row height. */
const noMedia = {
  matches: false,
  media: "",
  onchange: null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  addListener: () => undefined,
  removeListener: () => undefined,
  dispatchEvent: () => false,
};

let originalMatchMedia: typeof window.matchMedia | undefined;
let canvasContext: ReturnType<typeof vi.spyOn> | undefined;

beforeAll(() => {
  originalMatchMedia = window.matchMedia;
  window.matchMedia = (() => noMedia) as unknown as typeof window.matchMedia;
  // jsdom has no 2D canvas (the table falls back to a width estimate); stub it
  // so the missing implementation is not reported as a page error.
  canvasContext = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(null);
});

afterAll(() => {
  if (originalMatchMedia !== undefined) {
    window.matchMedia = originalMatchMedia;
  }
  canvasContext?.mockRestore();
});

afterEach(() => {
  cleanup();
});

function listView(overrides: Partial<ListView> = {}): ListView {
  return {
    doctype: "Task",
    columns: [
      {
        fieldname: "subject",
        label: "Subject",
        width: null,
        sortable: true,
        fieldtype: "Data",
        options: null,
      },
      {
        fieldname: "status",
        label: "Status",
        width: null,
        sortable: false,
        fieldtype: "Data",
        options: null,
      },
    ],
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
    page: 0,
    page_count: 1,
    only_liked: false,
    order: "modified desc",
    sort: ["modified", true],
    bulk_confirm: false,
    bulk_running: false,
    bulk_failure: null,
    bulk_progress: {
      total: 0,
      done: 0,
      failed: [],
      running: false,
      fatal: null,
      batch: [],
    },
    ...overrides,
  };
}

function renderTable(view: ListView, filtered = false) {
  const noop = vi.fn();
  render(() => (
    <ListTable
      view={view}
      module="Desk"
      doctype="Task"
      titleField="subject"
      selected={new Set<string>()}
      engagement={{}}
      likePending={false}
      filtered={filtered}
      onlyLiked={false}
      canCreate
      onPage={noop}
      onPageSize={noop}
      onSort={noop}
      onSelectAll={noop}
      onSelectRow={noop}
      onToggleLike={noop}
      onToggleOnlyLiked={noop}
      onOpen={noop}
      onCreate={noop}
      onClearFilters={noop}
    />
  ));
}

describe("ListTable", () => {
  it("draws a loading table without claiming a count", () => {
    renderTable(listView({ loading: true }));

    const table = screen.getByRole("table", { name: "Task documents" });
    expect(table.getAttribute("aria-busy")).toBe("true");
    // Skeletons keep the table's shape while the page is in flight…
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    // …and the header does not announce "0 of 0" for data it has not seen.
    expect(screen.queryByText("0 of 0")).toBeNull();
    expect(screen.queryByText("No documents yet.")).toBeNull();
  });

  it("separates an empty doctype from an empty filter result", () => {
    renderTable(listView());

    expect(screen.getByText("No documents yet.")).toBeTruthy();
    // With no rows and no filters the count is accurate, and it is shown.
    expect(screen.getByText("0 of 0")).toBeTruthy();
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBe(0);
  });

  it("offers to clear the filters when they are what emptied the list", () => {
    renderTable(listView(), true);

    expect(
      screen.getByText("No results match the applied filters."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeTruthy();
    expect(screen.queryByText("No documents yet.")).toBeNull();
  });

  it("centres the empty state over the viewport instead of below the table", () => {
    renderTable(listView());

    const table = screen.getByRole("table", { name: "Task documents" });
    const empty = screen.getByText("No documents yet.").closest(
      '[data-slot="empty"]',
    ) as HTMLElement | null;
    const overlay = empty?.closest('[data-slot="list-empty"]') as HTMLElement | null;

    expect(empty).toBeTruthy();
    expect(overlay).toBeTruthy();
    // ARIA: the message is not a child of `role="table"` (which only accepts
    // rowgroups/rows); it is a positioned sibling covering the viewport.
    expect(table.contains(empty)).toBe(false);
    expect(overlay?.parentElement?.contains(table)).toBe(true);
    expect(overlay?.parentElement?.className).toContain("relative");
    expect(overlay?.className).toContain("absolute");
    expect(overlay?.className).toContain("bottom-0");
    // It starts below the sticky header, so the columns and their count stay
    // visible and the empty state gets the height that is left.
    expect(overlay?.style.top).toBe("39px");
    expect(screen.getByRole("columnheader", { name: "Subject" })).toBeTruthy();
    expect(screen.getByText("0 of 0")).toBeTruthy();
  });
});
