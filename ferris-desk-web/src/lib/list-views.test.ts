/**
 * The view switcher's metadata mirror.
 *
 * Pins the rules `FerrisCore/ferris-web-shared/src/meta/view.rs` enforces, so
 * the Solid list offers exactly the modes the DocType declares: the list as the
 * index, the capability flags in reading order, `is_tree` as the tree source of
 * truth, every mode under the DocType's own URL, and a Single with only its
 * form.
 */

import { describe, expect, it } from "vitest";

import { readListMeta } from "./list-meta";
import {
  COLLECTION_VIEWS,
  collectionRoute,
  collectionViewRoute,
  declaredDefaultView,
  effectiveCollectionView,
  isCollectionView,
  viewEnabled,
  viewModes,
} from "./list-views";

function meta(flags: Record<string, unknown> = {}) {
  return readListMeta({ name: "Task", in_list_view: true, ...flags });
}

function ids(modes: ReturnType<typeof viewModes>): string[] {
  return modes.map((mode) => mode.id);
}

describe("collectionRoute", () => {
  it("keeps every mode under the doctype's own URL", () => {
    expect(collectionRoute("list", "test", "Sales Invoice")).toBe(
      "/desk/test/Sales%20Invoice",
    );
    expect(collectionRoute("report", "test", "Sales Invoice")).toBe(
      "/desk/test/Sales%20Invoice/report",
    );
  });

  it("names the list explicitly for the view switcher", () => {
    expect(collectionViewRoute("list", "test", "Sales Invoice")).toBe(
      "/desk/test/Sales%20Invoice/list",
    );
    expect(collectionViewRoute("calendar", "test", "Sales Invoice")).toBe(
      "/desk/test/Sales%20Invoice/calendar",
    );
  });
});

describe("viewEnabled", () => {
  it("is definition-driven, with the list always available", () => {
    const plain = meta();
    expect(COLLECTION_VIEWS.filter((view) => viewEnabled(plain, view))).toEqual(["list"]);
    expect(viewEnabled(meta({ in_kanban: true }), "kanban")).toBe(true);
    expect(viewEnabled(meta({ in_calendar: true }), "calendar")).toBe(true);
    expect(viewEnabled(meta({ in_gantt: true }), "gantt")).toBe(true);
    expect(viewEnabled(meta({ in_report_view: true }), "report")).toBe(true);
  });

  it("treats is_tree as the tree source of truth", () => {
    expect(viewEnabled(meta({ is_tree: true }), "tree")).toBe(true);
    expect(viewEnabled(meta({ in_tree_view: true }), "tree")).toBe(true);
  });
});

describe("viewModes", () => {
  it("returns the list alone when nothing else is declared", () => {
    expect(ids(viewModes(meta(), "test", "Task"))).toEqual(["list"]);
  });

  it("adds the declared modes in reading order", () => {
    const declared = meta({
      in_kanban: true,
      in_calendar: true,
      in_tree_view: true,
      in_gantt: true,
      in_report_view: true,
    });
    expect(ids(viewModes(declared, "test", "Task"))).toEqual([
      "list",
      "kanban",
      "calendar",
      "tree",
      "gantt",
      "report",
    ]);
  });

  it("offers a hidden doctype without in_list_view only through its URL", () => {
    expect(ids(viewModes(readListMeta({ name: "Task", hidden: true }), "test", "Task"))).toEqual(
      [],
    );
    expect(
      ids(viewModes(readListMeta({ name: "Task", hidden: true, in_list_view: true }), "test", "Task")),
    ).toEqual(["list"]);
  });

  it("gives a Single only its form mode", () => {
    const modes = viewModes(meta({ is_single: true, in_kanban: true }), "test", "System Settings");
    expect(ids(modes)).toEqual(["single"]);
    expect(modes[0]?.href).toBe("/desk/test/System%20Settings");
  });

  it("builds every mode from the declared route", () => {
    const modes = viewModes(meta({ in_kanban: true }), "test", "Sales Invoice");
    expect(modes.map((mode) => mode.href)).toEqual([
      "/desk/test/Sales%20Invoice/list",
      "/desk/test/Sales%20Invoice/kanban",
    ]);
  });

  it("names the explicit view inside a workspace too", () => {
    const modes = viewModes(meta({ in_calendar: true }), "test", "Sales Invoice", "sales");
    expect(modes.map((mode) => mode.href)).toEqual([
      "/desk/workspace/sales/Sales%20Invoice?view=list",
      "/desk/workspace/sales/Sales%20Invoice?view=calendar",
    ]);
  });

  it("has no mode before the metadata arrives", () => {
    expect(viewModes(null, "test", "Task")).toEqual([]);
  });
});

describe("default and remembered collection views", () => {
  it("defaults to the list when default_view is absent or disabled", () => {
    expect(declaredDefaultView(meta())).toBe("list");
    expect(declaredDefaultView(meta({ default_view: "calendar" }))).toBe("list");
    expect(declaredDefaultView(meta({ default_view: "calendar", in_calendar: true }))).toBe(
      "calendar",
    );
  });

  it("keeps a remembered view ahead of default_view while it is enabled", () => {
    const declared = meta({ in_calendar: true, in_kanban: true, default_view: "calendar" });
    expect(effectiveCollectionView(declared, null)).toBe("calendar");
    expect(effectiveCollectionView(declared, "kanban")).toBe("kanban");
    expect(effectiveCollectionView(declared, "list")).toBe("list");
    expect(effectiveCollectionView(declared, "tree")).toBe("calendar");
  });

  it("recognises only the six collection view ids", () => {
    expect(isCollectionView("calendar")).toBe(true);
    expect(isCollectionView("timeline")).toBe(false);
    expect(isCollectionView(null)).toBe(false);
  });
});
