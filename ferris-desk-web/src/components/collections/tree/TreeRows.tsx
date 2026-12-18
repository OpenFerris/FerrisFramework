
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
 * the parent field in the query; `FormPage` seeds every declared field the
 * query names. No new CSS: the chrome reuses the catalog
 * primitives and semantic tokens.
 *
 * Keyboard is the ARIA tree pattern on the flat list, with one roving
 * `tabindex=0`: Up/Down walk the visible rows, Home/End jump to the edges,
 * Right expands a collapsed parent or enters its first child, Left collapses an
 * expanded parent or returns to its parent, Enter opens the document and Space
 * toggles a branch. The toggle button and "add child" link stay in the Tab
 * order with their labels; the treeitem is the roving focus target, so the
 * arrows never hijack a link or a button.
 */


import { createMemo, createSignal, For, Show } from "solid-js";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import { Icon } from "@/app/icons";
import { tOr } from "@/app/text";
import { nodeLabel, type FlatTreeRow, type TreeNode } from "@/lib/tree";
import { documentPath } from "@/lib/rows";
import { useWorkspaceRoute } from "@/app/workspace-route";
import { workspaceDocumentRoute } from "@/lib/modules";

/** One indentation step, in rem. Geometry only. */
const INDENT_REM = 1.25;

export interface TreeRowsProps {
  rows: readonly FlatTreeRow[];
  module: string;
  doctype: string;
  labelField: string;
  /** The field "add child" pre-fills; `null` disables the action. */
  parentField: string | null;
  /** The metadata grants `write`: the row offers "Move to…". */
  canWrite: boolean;
  /** The metadata grants `delete`: the row offers "Delete". */
  canDelete: boolean;
  /** The document a request is in flight for; its actions are disabled. */
  busy: string | null;
  onToggle: (name: string) => void;
  /** Open the reparent dialog for this node. */
  onMove: (node: TreeNode) => void;
  /** Open the delete confirmation for this node. */
  onDelete: (node: TreeNode) => void;
}

/** Index of the parent of `index`, read from the flat `level`s; `-1` at a root. */
function parentIndexOf(rows: readonly FlatTreeRow[], index: number): number {
  const level = rows[index]?.level ?? 1;
  for (let candidate = index - 1; candidate >= 0; candidate -= 1) {
    const row = rows[candidate];
    if (row !== undefined && row.level < level) {
      return candidate;
    }
  }
  return -1;
}

export function TreeRows(props: TreeRowsProps) {
  let treeEl: HTMLDivElement | undefined;
  /** The row that owns the roving `tabindex=0`; `null` until a row is seen. */
  const [active, setActive] = createSignal<string | null>(null);

  const workspace = useWorkspaceRoute();
  const formPath = (name: string): string =>
    workspace === null
      ? documentPath(props.module, props.doctype, name)
      : workspaceDocumentRoute(workspace.name, props.doctype, name);

  const addChildPath = (node: TreeNode): string => {
    const base = `${formPath("new")}`;
    if (props.parentField === null) {
      return base;
    }
    return `${base}?${encodeURIComponent(props.parentField)}=${encodeURIComponent(node.name)}`;
  };

  // The roving target falls back to the first row when the remembered document
  // left the visible rows (a collapse, a search, a reload).
  const activeName = createMemo(() => {
    const name = active();
    if (name !== null && props.rows.some((row) => row.node.name === name)) {
      return name;
    }
    return props.rows[0]?.node.name ?? null;
  });

  const items = (): HTMLElement[] =>
    treeEl === undefined
      ? []
      : Array.from(treeEl.querySelectorAll<HTMLElement>('[role="treeitem"]'));

  /** Focus the row at `index` and keep it in the scrollport. */
  const focusIndex = (index: number): void => {
    const target = items()[index];
    if (target === undefined) {
      return;
    }
    const name = target.dataset.document;
    if (name !== undefined) {
      setActive(name);
    }
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest" });
  };

  // Tab reaches the row and its controls; whichever row receives focus becomes
  // the roving target, so Tab-in lands on the row the reader last used.
  const syncActive = (event: FocusEvent): void => {
    if (!(event.target instanceof HTMLElement)) {
      return;
    }
    const item = event.target.closest('[role="treeitem"]');
    if (!(item instanceof HTMLElement)) {
      return;
    }
    const name = item.dataset.document;
    if (name !== undefined) {
      setActive(name);
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    // Only the treeitem itself owns the arrows; a focused link or button keeps
    // its native Enter/Space behaviour.
    if (
      !(event.target instanceof HTMLElement) ||
      event.target.getAttribute("role") !== "treeitem"
    ) {
      return;
    }
    const nodes = items();
    const index = nodes.indexOf(event.target);
    const row = props.rows[index];
    if (index < 0 || row === undefined) {
      return;
    }

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusIndex(index + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusIndex(index - 1);
        break;
      case "Home":
        event.preventDefault();
        focusIndex(0);
        break;
      case "End":
        event.preventDefault();
        focusIndex(nodes.length - 1);
        break;
      case "ArrowRight":
        if (!row.hasChildren) {
          break;
        }
        event.preventDefault();
        if (row.expanded) {
          // The flat order puts the first child right after its parent.
          focusIndex(index + 1);
        } else {
          props.onToggle(row.node.name);
        }
        break;
      case "ArrowLeft": {
        if (row.hasChildren && row.expanded) {
          event.preventDefault();
          props.onToggle(row.node.name);
          break;
        }
        const parent = parentIndexOf(props.rows, index);
        if (parent >= 0) {
          event.preventDefault();
          focusIndex(parent);
        }
        break;
      }
      case "Enter": {
        const link = event.target.querySelector("a[data-tree-link]");
        if (link instanceof HTMLAnchorElement) {
          event.preventDefault();
          link.click();
        }
        break;
      }
      case " ":
        if (row.hasChildren) {
          event.preventDefault();
          props.onToggle(row.node.name);
        }
        break;
      default:
        break;
    }
  };

  return (
    <div
      ref={(el) => {
        treeEl = el;
      }}
      role="tree"
      aria-label={tOr("views.tree.aria", "Document tree")}
      class="flex flex-col gap-0.5"
      onKeyDown={onKeyDown}
      onFocusIn={syncActive}
    >
      {/* `For keyed={false}` (the old `Index`) reuses each row's DOM when the
          expansion changes, so expanding with Right keeps focus on the row. */}
      <For each={props.rows} keyed={false}>
        {(entry) => {
          const label = () => nodeLabel(entry().node, props.labelField);
          const toggleLabel = () =>
            entry().expanded
              ? tOr("views.tree.collapse_aria", "Collapse “{label}”", [["label", label()]])
              : tOr("views.tree.expand_aria", "Expand “{label}”", [["label", label()]]);
          return (
            <div
              role="treeitem"
              tabindex={activeName() === entry().node.name ? 0 : -1}
              aria-level={entry().level}
              aria-posinset={entry().posinset}
              aria-setsize={entry().setsize}
              aria-expanded={ariaBool(entry().hasChildren ? entry().expanded : undefined)}
              data-document={entry().node.name}
              class="flex min-w-0 items-center gap-1 rounded-md border border-transparent py-1 pe-1 transition-colors hover:border-border hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/50 focus-visible:outline-none focus-within:border-border focus-within:bg-muted/40 max-md:min-h-10"
              style={{ "padding-inline-start": `calc(${entry().level - 1} * ${INDENT_REM}rem)` }}
            >
              <Show
                when={entry().hasChildren}
                fallback={
                  <span class="inline-block size-9 shrink-0 max-md:size-10" aria-hidden="true" />
                }
              >
                <Button
                  variant="ghost"
                  size="icon"
                  class="max-md:size-10"
                  aria-label={toggleLabel()}
                  aria-expanded={ariaBool(entry().expanded)}
                  onClick={() => props.onToggle(entry().node.name)}
                >
                  <span aria-hidden="true" class="text-xs">
                    {entry().expanded ? "▾" : "▸"}
                  </span>
                </Button>
              </Show>

              <a
                href={formPath(entry().node.name)}
                data-tree-link
                class="min-w-0 flex-1 truncate rounded-sm text-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                {label()}
              </a>

              <Show when={entry().hasChildren}>
                <Badge variant="secondary" size="sm">
                  {entry().node.children.length}
                </Badge>
              </Show>

              <span class="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                {entry().node.name}
              </span>

              <Show when={props.parentField !== null}>
                <a
                  href={addChildPath(entry().node)}
                  aria-label={tOr("views.tree.add_child_aria", "Add a child of “{label}”", [
                    ["label", label()],
                  ])}
                  title={tOr("views.tree.add_child", "Add child")}
                  class="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                  {tOr("views.tree.add_child", "Add child")}
                </a>
              </Show>

              <Show when={props.canWrite || props.canDelete}>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    class="inline-flex size-7 shrink-0 items-center justify-center rounded-md border-0 bg-transparent px-0 text-muted-foreground hover:bg-muted hover:text-foreground max-md:size-10"
                    aria-label={tOr("views.tree.actions_aria", "Actions for “{label}”", [
                      ["label", label()],
                    ])}
                    disabled={props.busy === entry().node.name}
                  >
                    <Icon name="more" class="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" class="w-44">
                    <Show when={props.canWrite}>
                      <DropdownMenuItem onSelect={() => props.onMove(entry().node)}>
                        <Icon name="corner-down-right" class="size-4 shrink-0" />
                        <span class="truncate">{tOr("views.tree.move", "Move to…")}</span>
                      </DropdownMenuItem>
                    </Show>
                    <Show when={props.canDelete}>
                      <DropdownMenuItem
                        class="text-destructive data-highlighted:text-destructive"
                        onSelect={() => props.onDelete(entry().node)}
                      >
                        <Icon name="trash" class="size-4 shrink-0" />
                        <span class="truncate">{tOr("views.common.delete", "Delete")}</span>
                      </DropdownMenuItem>
                    </Show>
                  </DropdownMenuContent>
                </DropdownMenu>
              </Show>
            </div>
          );
        }}
      </For>
    </div>
  );
}
