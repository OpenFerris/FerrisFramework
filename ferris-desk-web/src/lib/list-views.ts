/**
 * The collection views a DocType offers, and their canonical routes.
 *
 * Mirror of `FerrisCore/ferris-web-shared/src/meta/view.rs` (`view_enabled`,
 * `view_modes`, `collection_route`) and of the switcher
 * `TopBarAction::view_switcher` builds from it
 * (`FerrisCore/ferris-web-ui/src/components/desk/top_bar/specs.rs:172-211`).
 * The list page publishes the switcher only when there is something to switch
 * to, exactly like `ferris-web/src/views/list_view.rs:140-144`.
 *
 * The routes are the canonical `/desk/:module/:doctype/<kind>` ones; the shell
 * resolves the third segment through `app/routing.ts` (`DocRoute`), so the
 * legacy `/kanban/:doctype` bookmarks keep working without the switcher
 * linking to them.
 */

import { pathSegment } from "@/app/routing";
import { st } from "@/app/text";

import type { ListMeta } from "./list-meta";

/** The collection modes, in the Desk's reading order. */
export const COLLECTION_VIEWS = [
  "list",
  "kanban",
  "calendar",
  "tree",
  "gantt",
  "report",
] as const;

export type CollectionView = (typeof COLLECTION_VIEWS)[number];

/** One mode and where it lives. */
export interface CollectionViewMode {
  id: CollectionView | "single";
  label: string;
  href: string;
  /** Lucide name the bar paints beside the label. */
  icon: string;
}

/** The glyph each mode uses, matching Core's `collection_icon`. */
const MODE_ICONS: Record<CollectionView | "single", string> = {
  list: "list",
  kanban: "kanban",
  calendar: "calendar",
  tree: "folder-tree",
  gantt: "chart-gantt",
  report: "file-chart-column",
  single: "file-text",
};

/** The catalogue key of a mode's label (`desk.breadcrumb.*` in Core). */
const LABEL_KEYS: Record<CollectionView, string> = {
  list: "desk.breadcrumb.list",
  kanban: "desk.breadcrumb.kanban",
  calendar: "desk.breadcrumb.calendar",
  tree: "desk.breadcrumb.tree",
  gantt: "desk.breadcrumb.gantt",
  report: "desk.breadcrumb.report",
};

/**
 * `/desk/:module/:doctype` for the list, `/desk/:module/:doctype/<kind>` else.
 *
 * Verbatim `collection_route`: both segments go through `path_segment`, because
 * a DocType may be `Sales Invoice`.
 */
export function collectionRoute(
  view: CollectionView,
  module: string,
  doctype: string,
): string {
  const base = `/desk/${pathSegment(module)}/${pathSegment(doctype)}`;
  return view === "list" ? base : `${base}/${view}`;
}

/** The label the Desk paints for a mode. */
export function collectionLabel(view: CollectionView): string {
  return st(LABEL_KEYS[view]);
}

/**
 * Whether the DocType's definition turns `view` on.
 *
 * The list is the index every doctype has; the others are capability flags.
 * `is_tree` is Frappe's source of truth for the tree, so it alone enables the
 * mode even when the older `in_tree_view` flag is absent.
 */
export function viewEnabled(meta: ListMeta, view: CollectionView): boolean {
  if (meta.isSingle) {
    return view === "list";
  }
  switch (view) {
    case "list":
      return true;
    case "kanban":
      return meta.inKanban;
    case "calendar":
      return meta.inCalendar;
    case "tree":
      return meta.inTreeView || meta.isTree;
    case "gantt":
      return meta.inGantt;
    case "report":
      return meta.inReportView;
  }
}

/**
 * The modes the DocType offers, in UI order.
 *
 * `module` is the route's module, as the Desk passes it to `view_modes`.
 */
export function viewModes(
  meta: ListMeta | null,
  module: string,
  doctype: string,
): CollectionViewMode[] {
  if (meta === null) {
    return [];
  }
  if (meta.isSingle) {
    // `view.rs:89-95`: a Single has one document and no collection, so its only
    // mode is the form that edits it in place. The label is the core's own
    // chrome; the list route never paints this switcher (it renders `FormPage`).
    return [
      {
        id: "single",
        label: st("desk.breadcrumb.form"),
        href: collectionRoute("list", module, doctype),
        icon: MODE_ICONS.single,
      },
    ];
  }
  const out: CollectionViewMode[] = [];
  // The list is the entry point for a doctype reached from the sidebar; a
  // hidden doctype that does not declare `in_list_view` only offers the modes
  // it opts into.
  if (meta.inListView || !meta.hidden) {
    out.push({
      id: "list",
      label: collectionLabel("list"),
      href: collectionRoute("list", module, doctype),
      icon: MODE_ICONS.list,
    });
  }
  for (const view of COLLECTION_VIEWS) {
    if (view === "list" || !viewEnabled(meta, view)) {
      continue;
    }
    out.push({
      id: view,
      label: collectionLabel(view),
      href: collectionRoute(view, module, doctype),
      icon: MODE_ICONS[view],
    });
  }
  return out;
}
