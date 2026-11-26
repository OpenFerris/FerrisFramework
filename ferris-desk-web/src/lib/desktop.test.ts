import { describe, expect, it } from "vitest";

import type { DeskIcon } from "@/app/types";
import {
  addFolder,
  deleteFolder,
  editFolder,
  folderContaining,
  hideIcon,
  moveIcon,
  moveRelative,
  moveToFolder,
  parseDeskIcons,
  placementsOf,
} from "./desktop";

function workspace(id: string, hidden = false): DeskIcon {
  return {
    id,
    kind: "workspace",
    label: id,
    icon: "grid",
    color: null,
    items: [],
    hidden,
  };
}

function folder(id: string, items: DeskIcon[]): DeskIcon {
  return {
    id,
    kind: "folder",
    label: id,
    icon: "Folder",
    color: "blue",
    items,
    hidden: false,
  };
}

describe("desk arrangement", () => {
  it("files a workspace inside a folder and takes it out again", () => {
    const start = [workspace("a"), workspace("b"), folder("f1", [])];
    const filed = moveIcon(start, "a", { inside: "f1", after: false });
    expect(filed[1]?.items?.map((item) => item.id)).toEqual(["a"]);

    const back = moveToFolder(filed, "a", null);
    expect(back.some((icon) => icon.kind === "folder" && (icon.items ?? []).length > 0)).toBe(false);
    expect(back.map((icon) => icon.id)).toEqual(["b", "f1", "a"]);
  });

  it("reorders within its current list, including inside a folder", () => {
    const start = [workspace("a"), workspace("b"), workspace("c")];
    expect(moveRelative(start, "c", -1).map((icon) => icon.id)).toEqual(["a", "c", "b"]);
    expect(moveRelative(start, "a", -1).map((icon) => icon.id)).toEqual(["a", "b", "c"]);

    const nested = [folder("f1", [workspace("x"), workspace("y")])];
    expect(moveRelative(nested, "y", -1)[0]?.items?.map((item) => item.id)).toEqual(["y", "x"]);
  });

  it("files a workspace dropped onto a folder tile", () => {
    const start = [workspace("a"), folder("f1", [])];
    const filed = moveIcon(start, "a", { target: "f1", after: false });
    expect(filed[0]?.items?.map((item) => item.id)).toEqual(["a"]);
  });

  it("never nests a folder inside another one", () => {
    const start = [folder("f1", []), folder("f2", [])];
    const moved = moveIcon(start, "f2", { target: "f1", after: true });
    expect(moved.map((icon) => icon.id)).toEqual(["f1", "f2"]);
    expect(moved[0]?.items ?? []).toEqual([]);
  });

  it("hiding a filed workspace parks it at the root with the flag", () => {
    const start = [folder("f1", [workspace("x"), workspace("y")]), workspace("z")];
    const hidden = hideIcon(start, "x", true);
    expect(hidden[0]?.items?.map((item) => item.id)).toEqual(["y"]);
    expect(hidden[hidden.length - 1]).toMatchObject({ id: "x", hidden: true });
    expect(folderContaining(hidden, "x")).toBeNull();
  });

  it("deletes a folder and returns its members to the desk", () => {
    const start = [workspace("a"), folder("f1", [workspace("x"), workspace("y")])];
    expect(deleteFolder(start, "f1").map((icon) => icon.id)).toEqual(["a", "x", "y"]);
  });

  it("renames and dresses a folder without erasing empty fields", () => {
    const start = [folder("f1", [])];
    const edited = editFolder(start, "f1", "Operations", "Boxes", "amber");
    expect(edited[0]).toMatchObject({ label: "Operations", icon: "Boxes", color: "amber" });
    const same = editFolder(edited, "f1", "  ", "", "");
    expect(same[0]).toMatchObject({ label: "Operations", icon: "Boxes", color: null });
  });

  it("plans a new folder id around the existing ones", () => {
    const first = addFolder([workspace("a")], "New folder");
    expect(first.id).toBe("folder-2");
    const second = addFolder(first.icons, "Again");
    expect(second.id).toBe("folder-3");
  });

  it("serializes folders, hidden members and root workspaces as placements", () => {
    const placements = placementsOf([
      workspace("a"),
      folder("f1", [workspace("x"), workspace("y", true)]),
      workspace("h", true),
    ]);
    expect(placements[0]).toMatchObject({ workspace: "a", hidden: false });
    expect(placements[1]).toMatchObject({ folder: "f1", items: ["x"] });
    expect(placements[2]).toMatchObject({ workspace: "h", hidden: true });
    expect(placements[3]).toMatchObject({ workspace: "y", hidden: true });
  });
});

describe("desk readers", () => {
  it("keeps nested items and flags from the layout endpoint", () => {
    const icons = parseDeskIcons({
      icons: [
        { id: "a", kind: "workspace", label: "A", icon: "grid" },
        {
          id: "f1",
          kind: "folder",
          label: "F",
          color: "blue",
          items: [{ id: "x", kind: "workspace", label: "X", hidden: true }],
        },
      ],
    });
    expect(icons).toHaveLength(2);
    expect(icons[1]?.items?.[0]).toMatchObject({ id: "x", hidden: true });
  });

  it("ignores a malformed payload instead of throwing", () => {
    expect(parseDeskIcons(null)).toEqual([]);
    expect(parseDeskIcons({ icons: "nope" })).toEqual([]);
    expect(parseDeskIcons([{ kind: "workspace" }])).toEqual([]);
  });
});
