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
import { workspaceCollectionRoute } from "./modules";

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

/** Whether a wire/URL string names a collection view. */
export function isCollectionView(value: unknown): value is CollectionView {
  return typeof value === "string" && (COLLECTION_VIEWS as readonly string[]).includes(value);
}

/** Decode one persisted or wire view id; anything else is absent. */
export function parseCollectionView(value: unknown): CollectionView | null {
  return isCollectionView(value) ? value : null;
}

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

/**
 * The explicit route of one view, used by the switcher.
 *
 * The index (`/desk/:module/:doctype`) resolves to the remembered/default
 * view, so picking "List" must name `…/list` explicitly or it would bounce
 * back to a non-list default. Other views already have their own suffix.
 */
export function collectionViewRoute(
  view: CollectionView,
  module: string,
  doctype: string,
): string {
  const base = collectionRoute("list", module, doctype);
  return view === "list" ? `${base}/list` : collectionRoute(view, module, doctype);
}

/** The label the Desk paints for a mode. */
function collectionLabel(view: CollectionView): string {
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
 * The view the DocType declaration asks the index to open.
 *
 * `default_view` is optional and defaults to the list; a value naming a mode
 * the DocType does not enable degrades to the list instead of a dead route.
 */
export function declaredDefaultView(meta: ListMeta): CollectionView {
  const declared = parseCollectionView(meta.defaultView);
  return declared !== null && viewEnabled(meta, declared) ? declared : "list";
}

/**
 * The view the collection index opens for this user.
 *
 * The last view the account opened wins while the DocType still enables it;
 * otherwise the declared `default_view` applies and the list is the fallback.
 */
export function effectiveCollectionView(
  meta: ListMeta,
  remembered: CollectionView | null,
): CollectionView {
  if (remembered !== null && viewEnabled(meta, remembered)) {
    return remembered;
  }
  return declaredDefaultView(meta);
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
  workspace?: string | null,
): CollectionViewMode[] {
  if (meta === null) {
    return [];
  }
  const inWorkspace = workspace !== undefined && workspace !== null && workspace !== "";
  const href = (view: CollectionView): string =>
    inWorkspace
      ? workspaceCollectionRoute(workspace, doctype, view)
      : collectionViewRoute(view, module, doctype);
  if (meta.isSingle) {
    // `view.rs:89-95`: a Single has one document and no collection, so its only
    // mode is the form that edits it in place. The label is the core's own
    // chrome; the list route never paints this switcher (it renders `FormPage`).
    return [
      {
        id: "single",
        label: st("desk.breadcrumb.form"),
        href: inWorkspace
          ? workspaceCollectionRoute(workspace, doctype)
          : collectionRoute("list", module, doctype),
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
      href: href("list"),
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
      href: href(view),
      icon: MODE_ICONS[view],
    });
  }
  return out;
}
