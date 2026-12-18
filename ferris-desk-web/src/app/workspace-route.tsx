/**
 * The `/desk/workspace/:workspace` route family: one fetch of the workspace
 * binding, then the page it wraps.
 *
 * A workspace is navigation plus a dashboard id. The route loader reads
 * `GET /api/workspace/{name}` once, pins the rail to it and provides the module
 * and name every nested page needs to build its own links. A missing workspace
 * is a real error with Retry, never an empty shell.
 */

import { useParams } from "@solidjs/router";
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
  useContext,
} from "solid-js";
import type { JSX } from "@solidjs/web";

import { Notice } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/app/text";
import { pinWorkspace } from "@/app/workspace-selection";
import { workspaceCollectionRoute, workspaceDocumentRoute } from "@/lib/modules";
import { collectionRoute, type CollectionView } from "@/lib/list-views";
import { documentPath } from "@/lib/rows";
import { fetchWorkspacePage, peekWorkspacePage, workspaceModule } from "@/lib/workspaces";
import type { DeskModule } from "@/app/types";

export interface WorkspaceRouteValue {
  name: string;
  label: string;
  module: string;
  /** Dashboard id the page renders; `null` means the workspace name is tried. */
  dashboard: string | null;
}

const WorkspaceRouteContext = createContext<WorkspaceRouteValue | null>(null);

/** The workspace the current route names, or `null` outside one. */
export function useWorkspaceRoute(): WorkspaceRouteValue | null {
  return useContext(WorkspaceRouteContext) ?? null;
}

/** The module a route belongs to: the path's segment, or the workspace's. */
export function useDeskModule(): string {
  const params = useParams();
  const workspace = useWorkspaceRoute();
  return (params.module ?? workspace?.module ?? "").trim();
}

/**
 * The route builders a page uses. Inside a workspace they stay under
 * `/desk/workspace/{name}`; on the global DocType routes they keep the legacy
 * `/desk/{module}/{doctype}` shape.
 */
export function useDeskRoutes(): {
  module: () => string;
  collection: (doctype: string, view?: string | null) => string;
  document: (doctype: string, name: string) => string;
} {
  const params = useParams();
  const workspace = useWorkspaceRoute();
  const module = (): string => (params.module ?? workspace?.module ?? "").trim();
  return {
    module,
    collection: (doctype, view) =>
      workspace === null
        ? collectionRoute((view ?? "list") as CollectionView, module(), doctype)
        : workspaceCollectionRoute(workspace.name, doctype, view),
    document: (doctype, name) =>
      workspace === null
        ? documentPath(module(), doctype, name)
        : workspaceDocumentRoute(workspace.name, doctype, name),
  };
}

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; page: DeskModule };

export function WorkspaceBoundary(props: { children: JSX.Element }): JSX.Element {
  const params = useParams();
  const initialName = (): string => (params.workspace ?? "").trim();
  const [state, setState] = createSignal<State>((): State => {
    const cached = peekWorkspacePage(initialName());
    return cached === null ? { kind: "loading" } : { kind: "ready", page: cached };
  });
  const name = (): string => (params.workspace ?? "").trim();
  let disposed = false;
  let token = 0;

  const load = async (target: string): Promise<void> => {
    const current = ++token;
    const stale = (): boolean => disposed || current !== token;
    if (target === "") {
      setState({ kind: "error", message: t("views.common.route_no_doctype") });
      return;
    }
    // The boundary remounts for every page inside the same workspace. Paint the
    // binding the previous page already read instead of a skeleton, then let
    // `fetchWorkspacePage` answer from its cache (or refresh a stale entry).
    const cached = peekWorkspacePage(target);
    if (cached === null) {
      setState({ kind: "loading" });
    } else {
      pinWorkspace(target);
      setState({ kind: "ready", page: cached });
    }
    const result = await fetchWorkspacePage(target);
    if (stale()) {
      return;
    }
    if (!result.ok) {
      // A failed refresh must not erase a page that is still usable: keep the
      // cached binding and let the nested page surface its own error.
      if (cached === null) {
        setState({ kind: "error", message: result.message });
      }
      return;
    }
    pinWorkspace(target);
    setState({ kind: "ready", page: result.value });
  };

  createEffect(
    () => name(),
    (target) => {
      void load(target);
    },
  );

  onCleanup(() => {
    disposed = true;
  });

  const value = createMemo<WorkspaceRouteValue | null>(() => {
    const current = state();
    if (current.kind !== "ready") {
      return null;
    }
    const page = current.page;
    return {
      name: page.name,
      label: page.label !== undefined && page.label.trim() !== "" ? page.label : page.name,
      module: workspaceModule(page),
      dashboard:
        page.dashboard !== undefined && page.dashboard !== null && page.dashboard.trim() !== ""
          ? page.dashboard
          : null,
    };
  });

  return (
    <Show
      when={value()}
      fallback={
        <Show
          when={state().kind === "error"}
          fallback={
            <div class="flex flex-col gap-3 p-4" role="status" aria-live="polite">
              <span class="sr-only">{t("common.loading")}</span>
              <Skeleton class="h-8 w-56" />
              <Skeleton class="h-48 w-full" />
            </div>
          }
        >
          <div class="p-4">
            <Notice
              message={(state() as { message: string }).message}
              actionLabel={t("views.common.reload")}
              onAction={() => void load(name())}
            />
          </div>
        </Show>
      }
    >
      {(workspace) => (
        <WorkspaceRouteContext value={workspace()}>
          {props.children}
        </WorkspaceRouteContext>
      )}
    </Show>
  );
}
