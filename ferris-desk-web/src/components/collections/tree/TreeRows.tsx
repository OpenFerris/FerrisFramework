
import { ariaBool } from "@/lib/aria";
/**
 * The rendered tree: a flat ARIA tree of the visible rows.
 *
 * `@/lib/tree` flattens the hierarchy, so this component does not recurse. The
 * flat shape is what lets `aria-level`/`aria-posinset`/`aria-setsize` describe
 * the branch truthfully; the indentation is `padding-inline-start` (geometry,
 * not colour), so it mirrors under RTL.
 *
 * The toggle is a real `<button>` with `aria-expanded` and a label that names
 * the document. The row's document is a link to its form, the document name is
 * shown next to its label, and "add child" points at the new-document form with
 * the parent field in the query. `FormPage` owns whether it seeds that field
 * (today it only reads `?restore`). No new CSS: the chrome reuses the catalog
 * primitives and semantic tokens.
 */


import { For, Show } from "solid-js";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { tOr } from "@/app/text";
import { nodeLabel, type FlatTreeRow, type TreeNode } from "@/lib/tree";
import { documentPath } from "@/lib/rows";

/** One indentation step, in rem. Geometry only. */
const INDENT_REM = 1.25;

export interface TreeRowsProps {
  rows: readonly FlatTreeRow[];
  module: string;
  doctype: string;
  labelField: string;
  /** The field "add child" pre-fills; `null` disables the action. */
  parentField: string | null;
  onToggle: (name: string) => void;
}

export function TreeRows(props: TreeRowsProps) {
  const formPath = (name: string): string => documentPath(props.module, props.doctype, name);

  const addChildPath = (node: TreeNode): string => {
    const base = `${formPath("new")}`;
    if (props.parentField === null) {
      return base;
    }
    return `${base}?${encodeURIComponent(props.parentField)}=${encodeURIComponent(node.name)}`;
  };

  return (
    <div
      role="tree"
      aria-label={tOr("views.tree.aria", "Document tree")}
      class="flex flex-col gap-0.5"
    >
      <For each={props.rows}>
        {(entry) => {
          const label = () => nodeLabel(entry.node, props.labelField);
          const toggleLabel = () =>
            entry.expanded
              ? tOr("views.tree.collapse_aria", "Collapse “{label}”", [["label", label()]])
              : tOr("views.tree.expand_aria", "Expand “{label}”", [["label", label()]]);
          return (
            <div
              role="treeitem"
              aria-level={entry.level}
              aria-posinset={entry.posinset}
              aria-setsize={entry.setsize}
              aria-expanded={ariaBool(entry.hasChildren ? entry.expanded : undefined)}
              data-document={entry.node.name}
              class="flex min-w-0 items-center gap-1 rounded-md border border-transparent py-1 pe-1 transition-colors hover:border-border hover:bg-muted/40 focus-within:border-border focus-within:bg-muted/40 max-md:min-h-10"
              style={{ "padding-inline-start": `calc(${entry.level - 1} * ${INDENT_REM}rem)` }}
            >
              <Show
                when={entry.hasChildren}
                fallback={<span class="inline-block size-9 shrink-0" aria-hidden="true" />}
              >
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={toggleLabel()}
                  aria-expanded={ariaBool(entry.expanded)}
                  onClick={() => props.onToggle(entry.node.name)}
                >
                  <span aria-hidden="true" class="text-xs">
                    {entry.expanded ? "▾" : "▸"}
                  </span>
                </Button>
              </Show>

              <a
                href={formPath(entry.node.name)}
                class="min-w-0 flex-1 truncate rounded-sm text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                {label()}
              </a>

              <Show when={entry.hasChildren}>
                <Badge variant="secondary" size="sm">
                  {entry.node.children.length}
                </Badge>
              </Show>

              <span class="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                {entry.node.name}
              </span>

              <Show when={props.parentField !== null}>
                <a
                  href={addChildPath(entry.node)}
                  aria-label={tOr("views.tree.add_child_aria", "Add a child of “{label}”", [
                    ["label", label()],
                  ])}
                  title={tOr("views.tree.add_child", "Add child")}
                  class="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {tOr("views.tree.add_child", "Add child")}
                </a>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}
