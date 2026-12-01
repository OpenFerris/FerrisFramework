/**
 * The hierarchy: rows to nodes, cycles to roots, and the expansion rules.
 *
 * Ported from `ferris-web/src/views/tree_view/model.rs`. Two guarantees are the
 * point of the module and are what the tests hold:
 *
 *   * **Every row survives.** A row whose parent is empty, unknown or part of a
 *     cycle becomes a root: the alternative is losing it from the page, which
 *     hides data instead of showing a broken link the reader can fix.
 *   * **A search keeps the path.** Matching nodes keep their ancestors, so a hit
 *     three levels deep is located in its branch instead of arriving orphaned.
 *
 * The view renders a flat list with `role="treeitem"`/`aria-level`, not nested
 * DOM: flattening is what lets a screen reader announce the level, and it makes
 * the visible order testable without a browser.
 */

import type { JsonValue } from "@/types/bridge";

import { prettify, readMeta, readString } from "./collection-meta";
import { asRow, cellText, rowName, type Row } from "./rows";

/** One node of the hierarchy, carrying its document. */
export interface TreeNode {
  row: Row;
  name: string;
  parent: string;
  children: TreeNode[];
}

/** A row of the rendered tree: the node plus the facts the ARIA tree needs. */
export interface FlatTreeRow {
  node: TreeNode;
  /** 1 for a root, 2 for its children, … */
  level: number;
  /** The node has children and its branch is open. */
  expanded: boolean;
  hasChildren: boolean;
  /** 1-based position among its siblings, and the sibling count. */
  posinset: number;
  setsize: number;
}

/** The expansion the user left open, persisted per module/doctype. */
export interface TreeExpansionState {
  expanded: string[];
  /**
   * Whether the declared default expansion was applied. Kept in the stored
   * value so a tree the user collapsed completely stays collapsed after a
   * reload.
   */
  initialized: boolean;
}

/* -------------------------------------------------------------------------- */
/* Metadata                                                                   */
/* -------------------------------------------------------------------------- */

export interface TreeConfig {
  module: string;
  /** Human title: the doctype label, or its prettified name. */
  title: string;
  /** The `Link` field that nests rows, or `null` when none is declared. */
  parentField: string | null;
  /** Field whose text labels a row. */
  labelField: string;
  /** Levels open on first paint (`tree_expanded_levels`, default 1). */
  levels: number;
  /** The parent setting as declared, before the conventional fallback. */
  declaredParentField: string | null;
  /** The label setting as declared; `null` when the title field is used. */
  declaredLabelField: string | null;
  /** Every declared field name, to detect stale view settings. */
  fields: string[];
}

/** One configured field the metadata no longer declares. */
export interface StaleTreeField {
  /** Catalogue key of the setting's label (`views.tree.parent_field`, …). */
  labelKey: string;
  field: string;
}

/** The configured fields this metadata does not declare, in display order. */
export function staleTreeFields(config: TreeConfig): StaleTreeField[] {
  const declared = new Set(config.fields);
  const configured: Array<[string, string | null]> = [
    ["views.tree.parent_field", config.declaredParentField],
    ["views.tree.label_field", config.declaredLabelField],
  ];
  const out: StaleTreeField[] = [];
  for (const [labelKey, field] of configured) {
    if (field !== null && !declared.has(field)) {
      out.push({ labelKey, field });
    }
  }
  return out;
}

/**
 * The conventional tree parent: a `Link` field named `parent` pointing at the
 * same doctype, as `conventional_parent` in the Rust model.
 */
export function conventionalParent(meta: unknown): string | null {
  const name = readString(meta, "name");
  if (name === "") {
    return null;
  }
  const found = readMeta(meta).fields.some(
    (field) =>
      field.fieldname === "parent" && field.fieldtype === "Link" && field.options === name,
  );
  return found ? "parent" : null;
}

/**
 * Read the tree settings out of the raw metadata body.
 *
 * A doctype that declares `in_tree_view` but no stored parent still works when
 * it follows the conventional `parent` self-link; anything else leaves
 * `parentField` null and the view explains the missing configuration.
 */
export function readTreeConfig(meta: unknown): TreeConfig {
  const base = readMeta(meta);
  const name = readString(meta, "name");
  const label = readString(meta, "label");
  const storedParent = readString(meta, "tree_parent_field");
  const storedLabel = readString(meta, "tree_label_field");
  const levels = record(meta)?.tree_expanded_levels;

  const declaredParent = storedParent !== "" ? storedParent : null;

  return {
    module: base.module,
    title: label !== "" ? label : name === "" ? "" : prettify(name),
    parentField: declaredParent ?? conventionalParent(meta),
    labelField: storedLabel !== "" ? storedLabel : base.titleField,
    levels: typeof levels === "number" && levels >= 0 ? Math.floor(levels) : 1,
    declaredParentField: declaredParent,
    declaredLabelField: storedLabel !== "" ? storedLabel : null,
    fields: base.fields.map((field) => field.fieldname),
  };
}

/* -------------------------------------------------------------------------- */
/* Building                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Build the hierarchy from `rows`.
 *
 * Children keep the source order of `rows` (the request asks for
 * `creation asc`), so two visits of the same data agree.
 */
export function buildTree(rows: readonly JsonValue[], parentField: string): TreeNode[] {
  const built: TreeNode[] = rows.map((value) => {
    const row = asRow(value);
    const parent = row[parentField];
    return {
      row,
      name: rowName(row),
      parent: typeof parent === "string" ? parent : "",
      children: [],
    };
  });

  const byName = new Map<string, number>();
  for (const [index, node] of built.entries()) {
    byName.set(node.name, index);
  }

  // Which rows are inside a cycle. A member of a cycle cannot be attached:
  // every member has an existing parent, so none would be a root and the whole
  // ring would vanish from the render.
  const inCycle = new Set<string>();
  for (const node of built) {
    const seen = new Set<string>();
    let current: TreeNode | undefined = node;
    while (current !== undefined) {
      if (seen.has(current.name)) {
        for (const name of seen) {
          inCycle.add(name);
        }
        break;
      }
      seen.add(current.name);
      const parentIndex = byName.get(current.parent);
      const parent = parentIndex === undefined ? undefined : built[parentIndex];
      if (parent === undefined) {
        break;
      }
      if (parent.name === current.name) {
        inCycle.add(current.name);
        break;
      }
      current = parent;
    }
  }

  const isRoot = (node: TreeNode): boolean =>
    node.parent === "" || !byName.has(node.parent) || inCycle.has(node.name);

  const childrenOf = new Map<string, TreeNode[]>();
  const roots: TreeNode[] = [];
  for (const node of built) {
    if (isRoot(node)) {
      roots.push(node);
    } else {
      const siblings = childrenOf.get(node.parent);
      if (siblings === undefined) {
        childrenOf.set(node.parent, [node]);
      } else {
        siblings.push(node);
      }
    }
  }

  const attach = (node: TreeNode, remaining: Map<string, TreeNode[]>): TreeNode => {
    const kids = remaining.get(node.name);
    if (kids !== undefined) {
      remaining.delete(node.name);
      node.children = kids.map((child) => attach(child, remaining));
    }
    return node;
  };

  return roots.map((root) => attach(root, childrenOf));
}

/** Counts nodes, for the "N documents" summary. */
export function countNodes(nodes: readonly TreeNode[]): number {
  let total = 0;
  for (const node of nodes) {
    total += 1 + countNodes(node.children);
  }
  return total;
}

/* -------------------------------------------------------------------------- */
/* Editing                                                                    */
/* -------------------------------------------------------------------------- */

/** Why a move is refused. `null` means the target is legal. */
export type ReparentRefusal = "unknown" | "self" | "descendant";

/** The node named `name`, or `null` when the tree does not carry it. */
export function findNode(nodes: readonly TreeNode[], name: string): TreeNode | null {
  for (const node of nodes) {
    if (node.name === name) {
      return node;
    }
    const found = findNode(node.children, name);
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** Every document name below `node`, `node` itself excluded. */
export function descendantNames(node: TreeNode): Set<string> {
  const out = new Set<string>();
  const walk = (current: TreeNode): void => {
    for (const child of current.children) {
      out.add(child.name);
      walk(child);
    }
  };
  walk(node);
  return out;
}

/**
 * Whether a document may be moved under `target`.
 *
 * `""` means "top level" and is always legal. A node cannot be its own parent,
 * and it cannot be moved inside its own subtree: that write would build the
 * cycle `buildTree` has to break, hiding the branch instead of moving it. The
 * rule is an affordance — the server still authorizes the write — but a legal
 * client never proposes the cycle in the first place.
 */
export function reparentRefusal(
  roots: readonly TreeNode[],
  name: string,
  target: string,
): ReparentRefusal | null {
  const node = findNode(roots, name);
  if (node === null) {
    return "unknown";
  }
  if (target === "") {
    return null;
  }
  if (target === name) {
    return "self";
  }
  if (descendantNames(node).has(target)) {
    return "descendant";
  }
  return findNode(roots, target) === null ? "unknown" : null;
}

/** One entry of the "move to" picker: a legal target and its depth. */
export interface ReparentOption {
  name: string;
  label: string;
  /** 1 for a root, 2 for its children, … (the indentation the picker paints). */
  level: number;
}

/**
 * The legal parents for `name`, depth first, root excluded.
 *
 * The document itself and its whole subtree are left out: the picker must not
 * offer a target the write would have to refuse. The root is not an entry; the
 * dialog renders it as its own "top level" choice.
 */
export function reparentOptions(
  roots: readonly TreeNode[],
  labelField: string,
  name: string,
): ReparentOption[] {
  const node = findNode(roots, name);
  if (node === null) {
    return [];
  }
  const blocked = descendantNames(node);
  blocked.add(name);
  const out: ReparentOption[] = [];
  const walk = (nodes: readonly TreeNode[], level: number): void => {
    for (const current of nodes) {
      if (blocked.has(current.name)) {
        continue;
      }
      out.push({ name: current.name, label: nodeLabel(current, labelField), level });
      walk(current.children, level + 1);
    }
  };
  walk(roots, 1);
  return out;
}

/** The `PATCH` body that reparents a document; `""` clears the link. */
export function reparentBody(parentField: string, parent: string): Record<string, string> {
  return { [parentField]: parent };
}

/** `rows` with one document's parent changed. The input is never mutated. */
export function withParent(
  rows: readonly JsonValue[],
  name: string,
  parentField: string,
  parent: string,
): JsonValue[] {
  return rows.map((value) => {
    const row = asRow(value);
    return rowName(row) === name ? { ...row, [parentField]: parent } : value;
  });
}

/**
 * `rows` without the named document.
 *
 * The children keep their now-dangling parent link; `buildTree` promotes each
 * of them to a root, so deleting a branch never hides the documents under it.
 */
export function withoutRow(rows: readonly JsonValue[], name: string): JsonValue[] {
  return rows.filter((value) => rowName(asRow(value)) !== name);
}

/* -------------------------------------------------------------------------- */
/* Search                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The rows a search leaves visible: matching nodes and their ancestors.
 *
 * A node matches by its document name or its visible label: the tree paints
 * the label (a subject, a code), and searching only the id would leave a user
 * who typed what they can see with an empty page.
 */
export function filterTree(
  nodes: readonly TreeNode[],
  needle: string,
  labelField: string,
): TreeNode[] {
  const search = needle.trim().toLowerCase();
  if (search === "") {
    return nodes.map((node) => node);
  }
  return nodes.flatMap((node) => {
    const kept = keep(node, search, labelField);
    return kept === null ? [] : [kept];
  });
}

function nodeMatches(node: TreeNode, needle: string, labelField: string): boolean {
  if (node.name.toLowerCase().includes(needle)) {
    return true;
  }
  const label = node.row[labelField];
  return typeof label === "string" && label.toLowerCase().includes(needle);
}

function keep(node: TreeNode, needle: string, labelField: string): TreeNode | null {
  const matches = nodeMatches(node, needle, labelField);
  const kept: TreeNode[] = [];
  for (const child of node.children) {
    const survivor = keep(child, needle, labelField);
    if (survivor !== null) {
      kept.push(survivor);
    }
  }
  if (!matches && kept.length === 0) {
    return null;
  }
  return { ...node, children: kept };
}

/* -------------------------------------------------------------------------- */
/* Expansion                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Every node name below the roots that opens on first paint.
 *
 * `levels` is the count of levels expanded: `0` leaves every root collapsed,
 * `1` opens the roots, `2` their children, and so on. A leaf is never inserted:
 * expanding it would paint a toggle that does nothing.
 */
export function defaultExpanded(nodes: readonly TreeNode[], levels: number): Set<string> {
  const open = new Set<string>();
  const walk = (node: TreeNode, depth: number): void => {
    if (depth >= levels || node.children.length === 0) {
      return;
    }
    open.add(node.name);
    for (const child of node.children) {
      walk(child, depth + 1);
    }
  };
  for (const root of nodes) {
    walk(root, 0);
  }
  return open;
}

/**
 * The expansion the render should honour.
 *
 * While searching, every branch that survived the filter opens: collapsing
 * them would hide the matches behind a closed ancestor.
 */
export function effectiveExpansion(
  roots: readonly TreeNode[],
  stored: readonly string[],
  searching: boolean,
): Set<string> {
  if (searching) {
    return defaultExpanded(roots, Number.MAX_SAFE_INTEGER);
  }
  return new Set(stored);
}

/**
 * Depth-first list of the rows on screen, honouring `expanded`.
 *
 * A node is listed after its parent and before its own children, which is the
 * order `aria-posinset`/`aria-setsize` describe.
 */
export function flattenTree(
  roots: readonly TreeNode[],
  expanded: ReadonlySet<string>,
): FlatTreeRow[] {
  const out: FlatTreeRow[] = [];
  const walk = (nodes: readonly TreeNode[], level: number): void => {
    for (const [index, node] of nodes.entries()) {
      const hasChildren = node.children.length > 0;
      const open = hasChildren && expanded.has(node.name);
      out.push({
        node,
        level,
        expanded: open,
        hasChildren,
        posinset: index + 1,
        setsize: nodes.length,
      });
      if (open) {
        walk(node.children, level + 1);
      }
    }
  };
  walk(roots, 1);
  return out;
}

/* -------------------------------------------------------------------------- */
/* Persistence                                                                */
/* -------------------------------------------------------------------------- */

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Defensive read of the persisted expansion; malformed state is "fresh". */
export function parseTreeState(raw: string | null): TreeExpansionState {
  if (raw === null || raw.trim() === "") {
    return { expanded: [], initialized: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return { expanded: [], initialized: false };
  }
  const source = record(parsed);
  if (source === null) {
    return { expanded: [], initialized: false };
  }
  const expanded = Array.isArray(source.expanded)
    ? source.expanded.filter((entry): entry is string => typeof entry === "string")
    : [];
  return { expanded, initialized: source.initialized === true };
}

/** The bytes written to `localStorage`; the shape `parseTreeState` reads. */
export function serializeTreeState(state: TreeExpansionState): string {
  return JSON.stringify({ expanded: state.expanded, initialized: state.initialized });
}

/** The visible label of a node, falling back to the document name. */
export function nodeLabel(node: TreeNode, labelField: string): string {
  const label = cellText(node.row, labelField);
  return label.trim() === "" ? node.name : label;
}
