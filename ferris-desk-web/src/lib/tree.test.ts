import { describe, expect, it } from "vitest";

import type { JsonValue } from "@/types/bridge";

import {
  buildTree,
  conventionalParent,
  countNodes,
  defaultExpanded,
  descendantNames,
  effectiveExpansion,
  filterTree,
  flattenTree,
  parseTreeState,
  readTreeConfig,
  reparentBody,
  reparentOptions,
  reparentRefusal,
  serializeTreeState,
  staleTreeFields,
  withParent,
  withoutRow,
} from "./tree";

function row(name: string, parent: string): JsonValue {
  return { name, parent_task: parent };
}

const OPTIONS = "Project";

describe("buildTree", () => {
  it("attaches children under their parent in source order", () => {
    const tree = buildTree(
      [row("A", ""), row("B", "A"), row("C", "A"), row("D", "B")],
      "parent_task",
    );
    expect(tree).toHaveLength(1);
    expect(tree[0]?.name).toBe("A");
    expect(tree[0]?.children.map((node) => node.name)).toEqual(["B", "C"]);
    expect(tree[0]?.children[0]?.children[0]?.name).toBe("D");
    expect(countNodes(tree)).toBe(4);
  });

  it("turns an unknown parent into a root instead of hiding the row", () => {
    const tree = buildTree([row("A", ""), row("B", "missing")], "parent_task");
    expect(tree.map((node) => node.name)).toEqual(["A", "B"]);
  });

  it("keeps every member of a cycle, as roots", () => {
    const tree = buildTree([row("A", "B"), row("B", "A"), row("C", "A")], "parent_task");
    expect(countNodes(tree)).toBe(3);
    expect(tree.map((node) => node.name)).toEqual(expect.arrayContaining(["A", "B"]));
  });

  it("treats a self-parent as a root", () => {
    const tree = buildTree([row("A", "A"), row("B", "A")], "parent_task");
    expect(tree).toHaveLength(1);
    expect(tree[0]?.name).toBe("A");
    expect(tree[0]?.children.map((node) => node.name)).toEqual(["B"]);
  });
});

describe("filterTree", () => {
  it("keeps the path to every match", () => {
    const tree = filterTree(
      buildTree([row("A", ""), row("B", "A"), row("C", "B"), row("D", "")], "parent_task"),
      "c",
      "name",
    );
    expect(tree).toHaveLength(1);
    expect(tree[0]?.name).toBe("A");
    expect(tree[0]?.children[0]?.name).toBe("B");
    expect(tree[0]?.children[0]?.children[0]?.name).toBe("C");
  });

  it("hides everything when nothing matches", () => {
    expect(filterTree(buildTree([row("A", ""), row("B", "A")], "parent_task"), "zzz", "name")).toHaveLength(0);
  });

  it("matches the visible label too", () => {
    const rows: JsonValue[] = [
      { name: "TASK001", subject: "Raíz E2E", parent_task: "" },
      { name: "TASK002", subject: "Hija distinta", parent_task: "TASK001" },
    ];
    const byLabel = filterTree(buildTree(rows, "parent_task"), "hija", "subject");
    expect(byLabel).toHaveLength(1);
    expect(byLabel[0]?.children[0]?.name).toBe("TASK002");
  });
});

describe("expansion", () => {
  const tree = buildTree(
    [row("A", ""), row("B", "A"), row("C", "B"), row("D", "")],
    "parent_task",
  );

  it("follows the declared depth and never opens a leaf", () => {
    expect(defaultExpanded(tree, 0).size).toBe(0);
    const one = defaultExpanded(tree, 1);
    expect(one.has("A")).toBe(true);
    expect(one.has("B")).toBe(false);
    const all = defaultExpanded(tree, 10);
    expect(all.has("A")).toBe(true);
    expect(all.has("B")).toBe(true);
    expect(all.has("D")).toBe(false);
  });

  it("opens every surviving branch while searching", () => {
    const visible = filterTree(tree, "c", "name");
    const expanded = effectiveExpansion(visible, [], true);
    expect(expanded.has("A")).toBe(true);
    expect(expanded.has("B")).toBe(true);
  });

  it("honours the stored expansion otherwise", () => {
    expect([...effectiveExpansion(tree, ["A"], false)]).toEqual(["A"]);
  });
});

describe("flattenTree", () => {
  const tree = buildTree(
    [row("A", ""), row("B", "A"), row("C", "A"), row("D", "B")],
    "parent_task",
  );

  it("lists only the branches that are open, depth first", () => {
    const collapsed = flattenTree(tree, new Set());
    expect(collapsed.map((entry) => [entry.node.name, entry.level])).toEqual([["A", 1]]);

    const rootsOnly = flattenTree(tree, new Set(["A"]));
    expect(rootsOnly.map((entry) => [entry.node.name, entry.level])).toEqual([
      ["A", 1],
      ["B", 2],
      ["C", 2],
    ]);
    expect(rootsOnly[1]).toMatchObject({ posinset: 1, setsize: 2, hasChildren: true, expanded: false });
    expect(rootsOnly[2]).toMatchObject({ posinset: 2, setsize: 2, hasChildren: false, expanded: false });
  });

  it("descends into a child that is itself open", () => {
    const rows = flattenTree(tree, new Set(["A", "B"]));
    expect(rows.map((entry) => entry.node.name)).toEqual(["A", "B", "D", "C"]);
    expect(rows[2]?.level).toBe(3);
  });
});

describe("metadata", () => {
  it("falls back to the conventional parent self-link", () => {
    const meta = {
      name: OPTIONS,
      fields: [{ fieldname: "parent", fieldtype: "Link", options: OPTIONS }],
      tree_expanded_levels: 2,
    };
    expect(conventionalParent(meta)).toBe("parent");
    expect(readTreeConfig(meta)).toMatchObject({
      parentField: "parent",
      labelField: "name",
      levels: 2,
    });
  });

  it("leaves the parent null when nothing declares one", () => {
    expect(readTreeConfig({ name: OPTIONS, fields: [] }).parentField).toBeNull();
    expect(readTreeConfig(null).parentField).toBeNull();
  });

  it("names a configured field the metadata dropped", () => {
    const config = readTreeConfig({
      name: OPTIONS,
      fields: [{ fieldname: "subject", fieldtype: "Data" }],
      tree_parent_field: "parent_task",
      tree_label_field: "subject",
    });
    expect(config.parentField).toBe("parent_task");
    expect(staleTreeFields(config)).toEqual([
      { labelKey: "views.tree.parent_field", field: "parent_task" },
    ]);
  });
});

describe("moving a node", () => {
  const rows: JsonValue[] = [
    row("A", ""),
    row("B", "A"),
    row("C", "B"),
    row("D", "A"),
    row("E", ""),
  ];
  const tree = buildTree(rows, "parent_task");

  it("lists every descendant, the node itself excluded", () => {
    const a = tree.find((node) => node.name === "A");
    expect(a).toBeDefined();
    expect([...(a === undefined ? [] : descendantNames(a))].sort()).toEqual(["B", "C", "D"]);
  });

  it("refuses to move a node inside itself or its own subtree", () => {
    expect(reparentRefusal(tree, "A", "A")).toBe("self");
    expect(reparentRefusal(tree, "A", "B")).toBe("descendant");
    expect(reparentRefusal(tree, "A", "C")).toBe("descendant");
  });

  it("accepts a sibling, an ancestor and the top level", () => {
    expect(reparentRefusal(tree, "C", "A")).toBeNull();
    expect(reparentRefusal(tree, "C", "D")).toBeNull();
    expect(reparentRefusal(tree, "C", "")).toBeNull();
  });

  it("reports a document the tree does not carry", () => {
    expect(reparentRefusal(tree, "missing", "A")).toBe("unknown");
    expect(reparentRefusal(tree, "A", "missing")).toBe("unknown");
  });

  it("offers every legal target and no illegal one", () => {
    expect(reparentOptions(tree, "name", "A").map((option) => option.name)).toEqual(["E"]);
    expect(reparentOptions(tree, "name", "B").map((option) => option.name)).toEqual([
      "A",
      "D",
      "E",
    ]);
    expect(reparentOptions(tree, "name", "B").map((option) => option.level)).toEqual([1, 2, 1]);
  });

  it("rebuilds the hierarchy under the accepted parent without mutating the rows", () => {
    const moved = withParent(rows, "C", "parent_task", "D");
    expect(rows[2]).toEqual(row("C", "B"));
    const rebuilt = buildTree(moved, "parent_task");
    const d = rebuilt.find((node) => node.name === "A")?.children.find((n) => n.name === "D");
    expect(d?.children.map((node) => node.name)).toEqual(["C"]);
  });

  it("promotes a node to the top level with an empty parent", () => {
    const rebuilt = buildTree(withParent(rows, "C", "parent_task", ""), "parent_task");
    expect(rebuilt.map((node) => node.name)).toEqual(["A", "C", "E"]);
  });

  it("writes the parent field alone, as the partial update expects", () => {
    expect(reparentBody("parent_task", "B")).toEqual({ parent_task: "B" });
    expect(reparentBody("parent_task", "")).toEqual({ parent_task: "" });
  });
});

describe("deleting a node", () => {
  const rows: JsonValue[] = [
    row("A", ""),
    row("B", "A"),
    row("C", "B"),
    row("D", "A"),
    row("E", ""),
  ];

  it("drops the document and leaves the rest untouched", () => {
    const left = withoutRow(rows, "A");
    expect(left.map((value) => (value as { name: string }).name)).toEqual(["B", "C", "D", "E"]);
    expect(rows).toHaveLength(5);
  });

  it("keeps the children in the tree as roots instead of hiding them", () => {
    const rebuilt = buildTree(withoutRow(rows, "A"), "parent_task");
    expect(rebuilt.map((node) => node.name)).toEqual(["B", "D", "E"]);
    expect(rebuilt[0]?.children.map((node) => node.name)).toEqual(["C"]);
    expect(countNodes(rebuilt)).toBe(4);
  });

  it("is a no-op for a name the rows do not carry", () => {
    expect(withoutRow(rows, "missing")).toHaveLength(5);
  });
});

describe("persisted expansion", () => {
  it("survives a round trip", () => {
    const raw = serializeTreeState({ expanded: ["A", "B"], initialized: true });
    expect(parseTreeState(raw)).toEqual({ expanded: ["A", "B"], initialized: true });
  });

  it("treats malformed or foreign state as fresh", () => {
    expect(parseTreeState(null)).toEqual({ expanded: [], initialized: false });
    expect(parseTreeState("{oops")).toEqual({ expanded: [], initialized: false });
    expect(parseTreeState('{"expanded":[1,"A"],"initialized":"yes"}')).toEqual({
      expanded: ["A"],
      initialized: false,
    });
  });
});
