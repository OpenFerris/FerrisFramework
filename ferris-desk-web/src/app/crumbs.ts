/**
 * Route-derived breadcrumb trails for the top bar.
 *
 * Mirrors `ferris-web/src/app/breadcrumbs.rs`: the trail is built from the same
 * route table, an ancestor is a link only when it has a real page (the module
 * segment has none), and the labels come from the navigation the server already
 * translated. A document name keeps its own casing; chrome labels are looked up
 * in the catalogue.
 */

import type { NavLabels, Workspace } from "@/lib/modules";
import { crumbLabel, percentDecode } from "./routing";
import { st } from "./text";

export interface Crumb {
  label: string;
  href?: string;
  current: boolean;
}

function link(label: string, href: string): Crumb {
  return { label: crumbLabel(label), href, current: false };
}

function plain(label: string): Crumb {
  return { label: crumbLabel(label), current: false };
}

function current(label: string): Crumb {
  return { label: crumbLabel(label), current: true };
}

/** Catalogue key of a collection-view segment, or `null` for a document. */
export function collectionBreadcrumbKey(segment: string): string | null {
  switch (segment.toLowerCase()) {
    case "list":
      return "desk.breadcrumb.list";
    case "kanban":
      return "desk.breadcrumb.kanban";
    case "calendar":
      return "desk.breadcrumb.calendar";
    case "tree":
      return "desk.breadcrumb.tree";
    case "gantt":
      return "desk.breadcrumb.gantt";
    case "report":
      return "desk.breadcrumb.report";
    default:
      return null;
  }
}

function settingsSection(segment: string): string {
  switch (segment) {
    case "permissions":
      return st("desk.breadcrumb.permissions");
    case "doctypes":
      return st("desk.breadcrumb.doctypes");
    case "security":
      return st("desk.breadcrumb.security");
    case "about":
      return st("desk.breadcrumb.about");
    case "general":
      return st("desk.breadcrumb.general");
    default:
      return segment;
  }
}

/**
 * The module crumb: the active workspace's own label.
 *
 * Two workspaces can share a module (`Selling`), so the feed's first
 * declaration is not necessarily the one the rail shows. When the active
 * workspace declares this module its label is the truth; otherwise fall back to
 * the feed's module label, as before.
 */
function moduleLabel(module: string, active: Workspace | null, labels: NavLabels): string {
  if (active !== null && active.module === module) {
    return active.label;
  }
  return labels.module(module);
}

/**
 * The trail for `pathname`, in reading order. Empty when the page has none.
 *
 * `active` is the workspace the rail is showing (see `activeWorkspaceIndex`);
 * it only affects the module crumb, so a route shared by two workspaces is
 * labelled with the one the user has open.
 */
export function trail(
  pathname: string,
  labels: NavLabels,
  active: Workspace | null = null,
): Crumb[] {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  const home = st("nav.desk");

  if (segments[0] !== "desk") {
    if (segments.length === 2 && segments[0] === "report") {
      return [plain(st("desk.breadcrumb.report")), current(segments[1] ?? "")];
    }
    if (segments.length === 2 && segments[0] === "kanban") {
      return [plain(st("desk.breadcrumb.kanban")), current(labels.doctype(segments[1] ?? ""))];
    }
    if (segments.length === 2 && segments[0] === "tree") {
      return [plain(st("desk.breadcrumb.tree")), current(labels.doctype(segments[1] ?? ""))];
    }
    if (segments.length === 2 && segments[0] === "gantt") {
      return [plain(st("desk.breadcrumb.gantt")), current(labels.doctype(segments[1] ?? ""))];
    }
    if (segments.length === 2 && segments[0] === "calendar") {
      return [plain(st("desk.breadcrumb.calendar")), current(labels.doctype(segments[1] ?? ""))];
    }
    if (segments.length === 1 && segments[0] === "calendar") {
      return [current(st("desk.breadcrumb.calendar"))];
    }
    if (segments.length >= 1 && segments[0] === "settings") {
      if (segments.length === 1) {
        return [current(st("nav.settings"))];
      }
      return [
        plain(st("nav.settings")),
        current(settingsSection(segments[segments.length - 1] ?? "")),
      ];
    }
    return [];
  }

  // `/desk/workspace/:workspace[/:doctype[/new|/:name]]`: the workspace owns
  // the second segment, so the generic module branch must not read it as one.
  if (segments[1] === "workspace") {
    const rawWorkspace = segments[2] ?? "";
    const workspaceName = percentDecode(rawWorkspace);
    const workspaceBase = `/desk/workspace/${rawWorkspace}`;
    const workspaceLabel =
      active !== null && active.name === workspaceName
        ? active.label
        : labels.workspace(workspaceName);
    const head = [link(home, "/desk"), link(workspaceLabel, workspaceBase)];
    const rawDoctype = segments[3];
    if (rawDoctype === undefined) {
      return head;
    }
    const doctypeLabel = labels.doctype(percentDecode(rawDoctype));
    const doctypeBase = `${workspaceBase}/${rawDoctype}`;
    const tail = segments[4];
    if (tail === undefined) {
      return [...head, current(doctypeLabel)];
    }
    return [
      ...head,
      link(doctypeLabel, doctypeBase),
      tail === "new"
        ? current(st("desk.breadcrumb.new"))
        : current(percentDecode(tail)),
    ];
  }

  const module = segments[1];
  const doctype = segments[2];
  if (module === undefined || doctype === undefined) {
    return [];
  }
  const head = [link(home, "/desk"), plain(moduleLabel(module, active, labels))];
  if (segments.length === 3) {
    return [...head, current(labels.doctype(doctype))];
  }
  const tail = segments[3];
  if (tail === undefined) {
    return head;
  }
  if (tail.toLowerCase() === "layout") {
    return [
      ...head,
      link(labels.doctype(doctype), `/desk/${module}/${doctype}`),
      current(st("desk.breadcrumb.layout")),
    ];
  }
  const collection = collectionBreadcrumbKey(tail);
  if (collection !== null) {
    return [
      ...head,
      link(labels.doctype(doctype), `/desk/${module}/${doctype}`),
      current(st(collection)),
    ];
  }
  return [
    ...head,
    link(labels.doctype(doctype), `/desk/${module}/${doctype}`),
    tail === "new"
      ? current(st("desk.breadcrumb.new"))
      : current(percentDecode(tail)),
  ];
}
