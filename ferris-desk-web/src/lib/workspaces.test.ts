/**
 * The workspace-page contract: the wire parser, the link resolver, `Card Break`
 * grouping and the aggregate operations.
 *
 * These are the decisions the renderer depends on and none of them needs a
 * browser, so they are pinned here: a renamed field or a changed route rule
 * fails this file before it reaches a screen.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseDeskModule, parseWorkspacePages, type DeskModule } from "@/app/types";
import { activeWorkspaceIndex, navLabels, toWorkspaces } from "./modules";
import {
  aggregate,
  blockHref,
  chartAggregate,
  docViewSuffix,
  doctypeHref,
  groupLinkCards,
  markWorkspacesWithPages,
  numberCardOperation,
  pageNamesWithBlocks,
  parseAggregate,
  resolveWorkspaceLink,
  visibleBlocks,
  workspaceOpenRoute,
  workspacePageName,
  workspacePageRoute,
} from "./workspaces";

const PAGE_JSON = {
  name: "ops",
  label: "Operations",
  module: "Selling",
  icon: "Boxes",
  standard: true,
  public: true,
  for_user: null,
  sequence_id: 3,
  hidden: false,
  kind: "Workspace",
  parent_page: null,
  roles: ["Desk User"],
  items: [{ kind: "doctype", label: "Item", doctype: "Item" }],
  blocks: {
    links: [
      { idx: 1, type: "Card Break", label: "Management", icon: "Folder" },
      {
        idx: 2,
        type: "Link",
        label: "Items",
        link_type: "DocType",
        link_to: "Item",
        icon: "Package",
      },
      { idx: 3, type: "Link", label: "Hidden", link_type: "DocType", link_to: "Item", hidden: true },
      { idx: 4, type: "Link", label: "Docs", link_type: "Page", link_to: "/dashboard" },
      { idx: 5, type: "Card Break", label: "Empty" },
    ],
    shortcuts: [
      { idx: 1, type: "DocType", label: "New item", link_to: "Item", doc_view: "New" },
      { idx: 2, type: "URL", label: "Wiki", url: "https://wiki.test" },
    ],
    charts: [{ idx: 1, chart_name: "Sales", label: "Sales" }],
    number_cards: [{ idx: 1, number_card_name: "Open", label: "Open" }],
    quick_lists: [{ idx: 1, document_type: "ToDo", label: "Todos", filter: '{"status":"Open"}' }],
    custom_blocks: [{ idx: 1, custom_block_name: "Intro", label: "Intro" }],
  },
};

function page(): DeskModule {
  const parsed = parseDeskModule(PAGE_JSON);
  if (parsed === null) {
    throw new Error("fixture does not parse");
  }
  return parsed;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("parseDeskModule", () => {
  it("keeps the page flags, roles and every block table", () => {
    const parsed = page();
    expect(parsed.standard).toBe(true);
    expect(parsed.public).toBe(true);
    expect(parsed.sequence_id).toBe(3);
    expect(parsed.kind).toBe("Workspace");
    expect(parsed.roles).toEqual(["Desk User"]);
    expect(parsed.blocks?.links).toHaveLength(5);
    expect(parsed.blocks?.shortcuts[0]?.doc_view).toBe("New");
    expect(parsed.blocks?.charts[0]?.chart_name).toBe("Sales");
    expect(parsed.blocks?.number_cards[0]?.number_card_name).toBe("Open");
    expect(parsed.blocks?.quick_lists[0]?.filter).toBe('{"status":"Open"}');
    expect(parsed.blocks?.custom_blocks[0]?.custom_block_name).toBe("Intro");
    expect(parsed.blocks?.links[1]?.hidden).toBe(false);
    expect(parsed.blocks?.links[2]?.hidden).toBe(true);
  });

  it("accepts the in-process `kind` alias for a block's `type` column", () => {
    const parsed = parseDeskModule({
      name: "ops",
      blocks: { links: [{ kind: "Card Break", label: "Management" }] },
    });
    expect(parsed?.blocks?.links[0]?.type).toBe("Card Break");
  });

  it("reads an older page without the page fields as an empty page", () => {
    const parsed = parseDeskModule({
      name: "sales",
      label: "Sales",
      items: [{ kind: "doctype", label: "Sales Order", doctype: "Sales Order" }],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.standard).toBe(false);
    expect(parsed?.blocks?.links).toEqual([]);
    expect(parsed?.blocks?.shortcuts).toEqual([]);
    expect(parsed?.roles).toEqual([]);
  });

  it("reads GET /api/workspaces as a list of pages and drops a nameless row", () => {
    const pages = parseWorkspacePages([PAGE_JSON, { label: "No name" }, 7]);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.name).toBe("ops");
  });
});

describe("resolveWorkspaceLink", () => {
  it("routes a DocType link to its module list", () => {
    expect(doctypeHref("Selling", "Item")).toBe("/desk/Selling/Item");
    expect(blockHref(page(), page().blocks!.links[1]!)?.href).toBe("/desk/Selling/Item");
  });

  it("honours doc_view on a shortcut", () => {
    expect(docViewSuffix("Kanban")).toBe("/kanban");
    expect(docViewSuffix("Report Builder")).toBe("/report");
    expect(docViewSuffix("Image")).toBe("");
    expect(blockHref(page(), page().blocks!.shortcuts[0]!, "shortcut")?.href).toBe(
      "/desk/Selling/Item/new",
    );
  });

  it("prefers a stored route for Report, Page and Dashboard links", () => {
    expect(resolveWorkspaceLink("Selling", "Page", "/dashboard")?.href).toBe("/dashboard");
    expect(resolveWorkspaceLink("Selling", "Report", "/report/ops")?.href).toBe("/report/ops");
    expect(resolveWorkspaceLink("Selling", "Dashboard", "/sales")?.href).toBe("/sales");
  });

  it("falls back to the Desk's own route when link_to is a name", () => {
    expect(resolveWorkspaceLink("Selling", "Report", "Ops Report")?.href).toBe(
      "/report/Ops%20Report",
    );
    expect(resolveWorkspaceLink("Selling", "Page", "home")?.href).toBe("/home");
    expect(resolveWorkspaceLink("Selling", "Dashboard", "sales")?.href).toBe(
      "/desk/Selling/Dashboard/sales",
    );
  });

  it("opens a URL shortcut in a new tab and refuses a javascript: target", () => {
    const wiki = blockHref(page(), page().blocks!.shortcuts[1]!, "shortcut");
    expect(wiki).toEqual({ href: "https://wiki.test", external: true });
    expect(resolveWorkspaceLink("Selling", "URL", null, "javascript:alert(1)")).toBeNull();
  });

  it("never treats a protocol-relative target as an internal route", () => {
    expect(resolveWorkspaceLink("Selling", "Page", "//evil.test")?.href).toBe(
      "/%2F%2Fevil.test",
    );
  });

  it("treats an unknown link type as a DocType, the table's usual target", () => {
    expect(resolveWorkspaceLink("Selling", "", "Item")?.href).toBe("/desk/Selling/Item");
  });
});

describe("groupLinkCards", () => {
  it("groups Link rows under their Card Break and drops hidden rows", () => {
    const cards = groupLinkCards(page().blocks?.links);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.label).toBe("Management");
    expect(cards[0]?.links.map((link) => link.label)).toEqual(["Items", "Docs"]);
  });

  it("returns one untitled card when the page stores no breaks", () => {
    const cards = groupLinkCards([
      { ...page().blocks!.links[1]!, idx: 1 },
      { ...page().blocks!.links[1]!, idx: 2, label: "Second" },
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.label).toBe("");
    expect(cards[0]?.links).toHaveLength(2);
  });

  it("filters hidden blocks on its own", () => {
    const visible = visibleBlocks([
      { ...page().blocks!.links[1]!, idx: 1 },
      { ...page().blocks!.links[1]!, idx: 2, hidden: true },
    ]);
    expect(visible).toHaveLength(1);
  });
});

describe("workspace routes", () => {
  it("encodes the page route and decodes it back", () => {
    expect(workspacePageRoute("Ops Desk")).toBe("/workspace/Ops%20Desk");
    expect(workspacePageName("/workspace/Ops%20Desk")).toBe("Ops Desk");
    expect(workspacePageName("/workspace/ops/extra")).toBe("ops");
    expect(workspacePageName("/desk/ops")).toBeNull();
  });

  it("recognises /workspace/{name} when choosing the active workspace", () => {
    const workspaces = toWorkspaces([
      { name: "sales", label: "Sales", module: "Selling", items: [] },
      { name: "ops", label: "Operations", module: "Selling", items: [] },
    ]);
    expect(activeWorkspaceIndex(workspaces, "/workspace/ops", null)).toBe(1);
    expect(activeWorkspaceIndex(workspaces, "/desk/Selling/Item", null)).toBe(0);
  });

  it("lets a matching pick decide between workspaces that share a module", () => {
    const shared = { kind: "doctype", label: "Item", doctype: "Item", route: "/desk/Selling/Item" };
    const workspaces = toWorkspaces([
      { name: "sales", label: "Sales", module: "Selling", items: [shared] },
      { name: "ops", label: "Operations", module: "Selling", items: [shared] },
      {
        name: "build",
        label: "Build",
        module: "Build",
        items: [{ kind: "doctype", label: "Task", doctype: "Task", route: "/desk/Build/Task" }],
      },
    ]);

    expect(activeWorkspaceIndex(workspaces, "/desk/Selling/Item", "sales")).toBe(0);
    expect(activeWorkspaceIndex(workspaces, "/desk/Selling/Item", "ops")).toBe(1);
    // A stale pick from another module must not outrank the route's own
    // workspace: the URL is the authority, the pin only breaks ties.
    expect(activeWorkspaceIndex(workspaces, "/desk/Selling/Item", "build")).toBe(0);
    // An unknown route keeps the explicit choice.
    expect(activeWorkspaceIndex(workspaces, "/settings", "ops")).toBe(1);
  });

  it("opens the page only when the page list found blocks", () => {
    const [workspace] = toWorkspaces([
      {
        name: "ops",
        label: "Operations",
        module: "Selling",
        items: [{ kind: "doctype", label: "Item", doctype: "Item", route: "/desk/Selling/Item" }],
      },
    ]);
    expect(workspace).toBeDefined();
    expect(workspaceOpenRoute(workspace!)).toBe("/desk/Selling/Item");

    const [marked] = markWorkspacesWithPages([workspace!], [page()]);
    expect(marked?.hasPage).toBe(true);
    expect(workspaceOpenRoute(marked!)).toBe("/workspace/ops");
    expect([...pageNamesWithBlocks([page()])]).toEqual(["ops"]);
  });

  it("labels a workspace by its own name in the breadcrumbs", () => {
    const labels = navLabels(
      toWorkspaces([{ name: "ops", label: "Operations", module: "Selling", items: [] }]),
    );
    expect(labels.workspace("ops")).toBe("Operations");
    expect(labels.workspace("unknown")).toBe("unknown");
  });
});

describe("aggregates", () => {
  it("maps the Number Card function select to the server's operation", () => {
    expect(numberCardOperation("Count")).toBe("count");
    expect(numberCardOperation("Sum")).toBe("sum");
    expect(numberCardOperation("Average")).toBe("avg");
    expect(numberCardOperation("Minimum")).toBe("min");
    expect(numberCardOperation("Maximum")).toBe("max");
    expect(numberCardOperation("something else")).toBe("count");
  });

  it("totals a chart's value field, or counts its rows", () => {
    expect(chartAggregate({ valueField: "grand_total", chartType: "Bar" })).toEqual({
      operation: "sum",
      field: "grand_total",
    });
    expect(chartAggregate({ valueField: "", chartType: "Donut" })).toEqual({
      operation: "count",
      field: null,
    });
  });

  it("keeps a null average and a truncated total instead of inventing zero", () => {
    const parsed = parseAggregate({
      doctype: "ToDo",
      operation: "avg",
      field: "qty",
      value: null,
      count: 0,
      scanned: 0,
      total: 0,
      truncated: false,
    });
    expect(parsed?.value).toBeNull();
    expect(parsed?.count).toBe(0);
    expect(parseAggregate({ doctype: "ToDo" })).toBeNull();
  });

  it("keeps an exact decimal aggregate as its canonical string", () => {
    const parsed = parseAggregate({
      doctype: "Sales Invoice",
      operation: "sum",
      field: "grand_total",
      value: "100.00",
      count: 2,
      scanned: 2,
      total: 2,
      truncated: false,
    });
    expect(parsed?.value).toBe("100");
    expect(typeof parsed?.value).toBe("string");
    expect(
      parseAggregate({
        doctype: "ToDo",
        operation: "sum",
        field: "qty",
        value: "not a decimal",
        count: 0,
        scanned: 0,
        total: 0,
        truncated: false,
      })?.value,
    ).toBeNull();
  });

  it("posts the operation, field and stored filter to the aggregate route", async () => {
    const calls: Array<{ input: RequestInfo | URL; body: string | undefined }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, body: typeof init?.body === "string" ? init.body : undefined });
      return new Response(
        JSON.stringify({
          doctype: "ToDo",
          operation: "sum",
          field: "qty",
          value: 12,
          count: 2,
          scanned: 2,
          total: 2,
          truncated: false,
        }),
        { status: 200 },
      );
    });

    const result = await aggregate("ToDo", "sum", "qty", '[["status","=","Open"]]');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.value).toBe(12);
    }
    expect(String(calls[0]?.input)).toBe("/api/resource/ToDo/aggregate");
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      operation: "sum",
      field: "qty",
      filters: '[["status","=","Open"]]',
    });
  });

  it("refuses an aggregate without a DocType before touching the network", async () => {
    const result = await aggregate("", "count", null, null);
    expect(result.ok).toBe(false);
  });
});
