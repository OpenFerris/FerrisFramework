// @vitest-environment jsdom
/**
 * The table's three states are three different screens, and the difference is
 * the point: a first load draws the table's shape (skeletons) and must not
 * claim a count, an empty result set says whether the doctype is empty or the
 * filters matched nothing. The geometry (a measured grid template) is covered
 * by the parity audit, not here.
 */

import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { DeclaredAction } from "@/lib/form-doctype";
import type { ListView } from "@/types/bridge";

import { ListTable, type ListTableProps } from "./ListTable";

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
  // The row menu focuses its first item on open; jsdom implements no scrolling
  // and no Web Animations, which the popup's presence checks call.
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.getAnimations = (() => []) as typeof Element.prototype.getAnimations;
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

function renderTable(
  view: ListView,
  filtered = false,
  extra: Partial<ListTableProps> = {},
) {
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
      submittable
      scrollRevision={0}
      onLoadMore={noop}
      onSort={noop}
      onSelectAll={noop}
      onSelectRow={noop}
      onToggleLike={noop}
      onToggleOnlyLiked={noop}
      onOpen={noop}
      onCreate={noop}
      onClearFilters={noop}
      {...extra}
    />
  ));
}

/** One row action declaration; only the fields the row menu reads matter. */
function rowAction(overrides: Partial<DeclaredAction> = {}): DeclaredAction {
  return {
    name: "acknowledge",
    doctype: "Task",
    label: "Acknowledge",
    actionType: "Server Action",
    action: "myapp.tasks.acknowledge",
    context: "document",
    target: "document",
    placement: "menu",
    group: "",
    order: 0,
    icon: "",
    variant: "default",
    description: "",
    requires: "",
    visibleIf: "",
    enabledIf: "",
    showDisabled: false,
    confirm: false,
    confirmMessage: "",
    params: [],
    successMessage: "Acknowledged",
    refresh: "auto",
    resultView: "toast",
    rowAction: true,
    hidden: false,
    app: "",
    managed: false,
    ...overrides,
  };
}

/** A loaded page with one row, enough for the row menu to exist. */
function viewWithRow(overrides: Partial<ListView> = {}): ListView {
  return listView({
    rows: [
      {
        name: "TASK-1",
        subject: "Fix the printer",
        status: "Open",
        docstatus: 0,
        modified: "2026-01-02T03:04:05Z",
      },
    ],
    total: 1,
    ...overrides,
  });
}

/** A loaded page with more rows behind it, for the scroll tests. */
function pageView(overrides: Partial<ListView> = {}): ListView {
  const rows = Array.from({ length: 20 }, (_, index) => ({
    name: `TASK-${index + 1}`,
    subject: `Task ${index + 1}`,
    status: "Open",
    docstatus: 0,
    modified: "2026-01-02T03:04:05Z",
  }));
  return listView({ rows, total: 100, has_more: true, ...overrides });
}

/** The scroll box, with the geometry jsdom does not compute. */
function viewportWith(metrics: {
  clientHeight: number;
  scrollHeight: number;
  scrollTop: number;
}): HTMLElement {
  const viewport = document.querySelector(
    '[data-slot="table-viewport"]',
  ) as HTMLElement;
  Object.defineProperty(viewport, "clientHeight", {
    configurable: true,
    value: metrics.clientHeight,
  });
  Object.defineProperty(viewport, "scrollHeight", {
    configurable: true,
    value: metrics.scrollHeight,
  });
  Object.defineProperty(viewport, "scrollTop", {
    configurable: true,
    writable: true,
    value: metrics.scrollTop,
  });
  return viewport;
}

/** The shared grid template every header and row must carry. */
function gridTemplates(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="row"]')).map(
    (row) => row.style.gridTemplateColumns,
  );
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

  it("stretches the header background to the table's horizontal floor", () => {
    // The head is a sticky block and its child row carries the measured
    // `min-width`; without the same floor on the block the card background
    // stops at the viewport and a long row scrolls past its end.
    renderTable(viewWithRow());
    const head = document.querySelector(".ferris-table__head") as HTMLElement;
    const row = document.querySelector(".ferris-table__row--head") as HTMLElement;

    expect(head.style.minWidth).not.toBe("");
    expect(head.style.minWidth).toBe(row.style.minWidth);
    expect(Number.parseFloat(head.style.minWidth)).toBeGreaterThanOrEqual(720);
  });

  it("adds no row-action column when the DocType declares none", () => {
    renderTable(viewWithRow());

    const table = screen.getByRole("table", { name: "Task documents" });
    // Two metadata columns, the select track, status and meta = five columns.
    expect(table.getAttribute("aria-colcount")).toBe("5");
    expect(screen.queryByRole("columnheader", { name: "Actions" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Actions for/ }),
    ).toBeNull();
  });

  it("omits the status track for a non-submittable DocType", () => {
    // No metadata column called "Status" here, so the query isolates the
    // hardcoded lifecycle header.
    const columns = [
      {
        fieldname: "subject",
        label: "Subject",
        width: null,
        sortable: true,
        fieldtype: "Data",
        options: null,
      },
    ];
    renderTable(viewWithRow({ columns }));
    const table = screen.getByRole("table", { name: "Task documents" });
    const withStatus = Number(table.getAttribute("aria-colcount"));
    expect(screen.getByRole("columnheader", { name: "Status" })).toBeTruthy();
    cleanup();

    renderTable(viewWithRow({ columns }), false, { submittable: false });
    const plain = screen.getByRole("table", { name: "Task documents" });
    expect(screen.queryByRole("columnheader", { name: "Status" })).toBeNull();
    expect(Number(plain.getAttribute("aria-colcount"))).toBe(withStatus - 1);
  });

  it("adds one shared row-action track for the header and every row", () => {
    renderTable(viewWithRow(), false, { rowActions: [rowAction()] });

    const table = screen.getByRole("table", { name: "Task documents" });
    expect(table.getAttribute("aria-colcount")).toBe("6");
    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeTruthy();

    const templates = gridTemplates();
    // The header and the virtual row are two separate CSS grids; they must
    // receive the exact same measured template, including the extra track.
    expect(templates).toHaveLength(2);
    expect(templates[0]).toBe(templates[1]);
    expect(templates[0]).toContain("2.5rem");
    // A track is either a bare token or `minmax(px, 1fr)`; the row-action
    // track is appended, so the header keeps one more than the bare count.
    expect(templates[0]).toMatch(/ 2\.5rem$/);
  });

  it("keeps the metadata template unchanged when the row column is added", () => {
    const { unmount } = render(() => (
      <ListTable
        view={viewWithRow()}
        module="Desk"
        doctype="Task"
        titleField="subject"
        selected={new Set<string>()}
        engagement={{}}
        likePending={false}
        filtered={false}
        onlyLiked={false}
        canCreate
        submittable
        scrollRevision={0}
        onLoadMore={vi.fn()}
        onSort={vi.fn()}
        onSelectAll={vi.fn()}
        onSelectRow={vi.fn()}
        onToggleLike={vi.fn()}
        onToggleOnlyLiked={vi.fn()}
        onOpen={vi.fn()}
        onCreate={vi.fn()}
        onClearFilters={vi.fn()}
      />
    ));
    const without = gridTemplates()[0] ?? "";
    unmount();
    cleanup();

    renderTable(viewWithRow(), false, { rowActions: [rowAction()] });
    const withColumn = gridTemplates()[0] ?? "";

    // Only the trailing track is appended; the measured columns keep their
    // order and widths, so adding the menu never reshuffles the table.
    expect(withColumn.startsWith(`${without} `)).toBe(true);
    expect(withColumn.slice(without.length + 1)).toBe("2.5rem");
  });

  it("runs a row action with its row and does not open the document", async () => {
    const onOpen = vi.fn();
    const onRowAction = vi.fn();
    renderTable(viewWithRow(), false, {
      onOpen,
      rowActions: [rowAction()],
      onRowAction,
    });

    const trigger = screen.getByRole("button", { name: /Actions for/ });
    fireEvent.click(trigger);
    expect(onOpen).not.toHaveBeenCalled();

    // The popup renders with `popover="manual"`; the accessibility-tree query
    // treats that as hidden under jsdom, so find the row by its text and click
    // its menuitem ancestor.
    const label = await screen.findByText("Acknowledge");
    const item = label.closest('[role="menuitem"]');
    expect(item).toBeTruthy();
    fireEvent.click(item as Element);

    expect(onRowAction).toHaveBeenCalledTimes(1);
    const [sent, row] = onRowAction.mock.calls[0] as [
      DeclaredAction,
      Record<string, unknown>,
    ];
    expect(sent.name).toBe("acknowledge");
    expect(row["name"]).toBe("TASK-1");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps the column but hides an action the row's rules refuse", () => {
    renderTable(viewWithRow(), false, {
      rowActions: [rowAction()],
      rowActionEnabled: () => false,
    });

    // The track and its header stay (the template is shared)…
    expect(screen.getByRole("columnheader", { name: "Actions" })).toBeTruthy();
    // …but this row offers no trigger.
    expect(
      screen.queryByRole("button", { name: /Actions for/ }),
    ).toBeNull();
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

  it("has no pager: the list grows on scroll", () => {
    renderTable(pageView());

    expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Previous page" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Rows per page" })).toBeNull();
    expect(screen.queryByText(/Page \d+ of \d+/)).toBeNull();
  });

  it("asks for the next page when the viewport nears the end", () => {
    const onLoadMore = vi.fn();
    renderTable(pageView(), false, { onLoadMore });

    const viewport = viewportWith({
      clientHeight: 400,
      scrollHeight: 2000,
      scrollTop: 1400,
    });
    fireEvent.scroll(viewport);

    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("does not ask again while the viewport is still far from the end", () => {
    const onLoadMore = vi.fn();
    renderTable(pageView(), false, { onLoadMore });

    const viewport = viewportWith({
      clientHeight: 400,
      scrollHeight: 2000,
      scrollTop: 0,
    });
    fireEvent.scroll(viewport);

    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it("does not ask for a page the server has none of", () => {
    const onLoadMore = vi.fn();
    renderTable(
      pageView({ total: 20, has_more: false }),
      false,
      { onLoadMore },
    );

    const viewport = viewportWith({
      clientHeight: 400,
      scrollHeight: 2000,
      scrollTop: 1600,
    });
    fireEvent.scroll(viewport);

    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it("tops up a page that does not cover the viewport", async () => {
    const onLoadMore = vi.fn();
    renderTable(pageView(), false, { onLoadMore });

    // The fill check is queued after the render; give the box a real
    // geometry first, then let the microtask run.
    viewportWith({ clientHeight: 800, scrollHeight: 400, scrollTop: 0 });
    await Promise.resolve();

    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("paints the append in flight over the last rows", () => {
    renderTable(pageView({ loading_more: true }));

    expect(screen.getByRole("status").textContent).toContain("Loading more…");
  });
});
