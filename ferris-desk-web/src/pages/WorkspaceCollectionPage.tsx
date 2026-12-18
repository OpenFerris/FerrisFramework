/**
 * `/desk/workspace/:workspace/:doctype`: one DocType inside a workspace.
 *
 * The workspace route keeps the collection mode in `?view=` (`list`, `kanban`,
 * `calendar`, `tree`, `gantt`, `report`). Without `view` the route is the
 * DocType index: it resolves the account's remembered view or the declared
 * `default_view` and replaces the URL with the explicit `?view=` one, so the
 * switcher can always pick `list` without being redirected back.
 */

import { useLocation, useNavigate, useParams } from "@solidjs/router";
import { createEffect, createMemo, Match, Switch } from "solid-js";

import { useCollectionIndex } from "@/app/collection-index";
import { useWorkspaceRoute } from "@/app/workspace-route";
import { PageLoading } from "@/components/ui/page";
import { isCollectionView, type CollectionView } from "@/lib/list-views";
import CalendarPage from "@/pages/CalendarPage";
import GanttPage from "@/pages/GanttPage";
import KanbanPage from "@/pages/KanbanPage";
import ListPage from "@/pages/ListPage";
import ReportPage from "@/pages/ReportPage";
import TreePage from "@/pages/TreePage";

export default function WorkspaceCollectionPage() {
  const params = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const workspace = useWorkspaceRoute();
  const doctype = () => params.doctype ?? "";

  const requestedView = createMemo<CollectionView | null>(() => {
    const raw = new URLSearchParams(location.search).get("view");
    return isCollectionView(raw) ? raw : null;
  });

  // Only the unparameterised index waits for metadata/preferences; an explicit
  // `?view=` paints its page immediately.
  const index = useCollectionIndex(() =>
    requestedView() === null ? doctype() : "",
  );
  let redirectedTo: string | null = null;

  createEffect(
    () => {
      const view = index.view();
      const type = doctype().trim();
      if (
        requestedView() !== null ||
        view === null ||
        view === "list" ||
        type === ""
      ) {
        return null;
      }
      const query = new URLSearchParams(location.search);
      query.set("view", view);
      return `${location.pathname}?${query.toString()}${location.hash}`;
    },
    (href) => {
      if (href === null) {
        redirectedTo = null;
        return;
      }
      if (href === redirectedTo) {
        return;
      }
      redirectedTo = href;
      navigate(href, { replace: true });
    },
  );

  // The boundary mounted this page, so the workspace exists; the guard keeps
  // the type honest for a direct unit render.
  if (workspace === null) {
    return null;
  }

  const activeView = (): CollectionView | null => {
    const explicit = requestedView();
    if (explicit !== null) {
      return explicit;
    }
    return index.view() === "list" ? "list" : null;
  };

  return (
    <Switch
      fallback={
        <div class="p-4" role="status" aria-live="polite">
          <PageLoading lines={3} />
        </div>
      }
    >
      <Match when={activeView() === "list"}>
        <ListPage />
      </Match>
      <Match when={activeView() === "kanban"}>
        <KanbanPage />
      </Match>
      <Match when={activeView() === "calendar"}>
        <CalendarPage />
      </Match>
      <Match when={activeView() === "tree"}>
        <TreePage />
      </Match>
      <Match when={activeView() === "gantt"}>
        <GanttPage />
      </Match>
      <Match when={activeView() === "report"}>
        <ReportPage />
      </Match>
    </Switch>
  );
}
