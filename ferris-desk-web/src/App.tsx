
/**
 * The Desk's route table, in the Leptos Desk's order
 * (`ferris-web/src/app/routes.rs`).
 *
 *   /login                        sign-in, outside the chrome
 *   /desk/reset                   password recovery, outside the chrome
 *   /desk/verify-email            email verification, outside the chrome
 *   /                             dashboards
 *   /desk                         the desk grid
 *   /desk/:module/:doctype        list (a Single renders its form in place)
 *   /desk/:module/:doctype/new    new document (compat route, see below)
 *   /desk/:module/:doctype/:name  DocRoute: layout / collection / document
 *   /report/:name                 legacy section routes
 *   /desk/workspace/:workspace    a workspace's native dashboard
 *   /desk/workspace/:workspace/:doctype[/new|/:name]
 *                                 the DocTypes and documents inside it
 *   /kanban/:doctype
 *   /calendar[/:doctype]
 *   /tree/:doctype
 *   /gantt/:doctype
 *   /settings[/…]
 *   /…                            app/plugin page (M7)
 *
 * The catch-all is last on purpose: every specific route wins and only a path
 * nothing else claims falls through to the plugin page, never to a silent 404.
 *
 * `/desk/:module/:doctype/new` is declared as a literal as well as being a
 * valid `:name`: Solid Router ranks the literal above the parameter, and the
 * form treats a blank name as an unsaved document.
 */

import { createRouter, intentPreload, useNavigate, useParams } from "@solidjs/router";
import { createMemo, lazy, Loading, Match, onSettled, Switch } from "solid-js";
import { Errored } from "@solidjs/web";
import type { JSX } from "@solidjs/web";

import { SessionProvider } from "@/app/session";
import { PreferencesProvider } from "@/app/preferences";
import { AppFrame } from "@/app/shell";
import { ThemeProvider } from "@/app/theme";
import { WorkspaceBoundary } from "@/app/workspace-route";
import { reloadableView } from "@/app/reload";
import { resolveDocSegment } from "@/app/routing";
import { prefetchMeta, prefetchDesk, prefetchDocument, prefetchWorkspace } from "@/lib/prefetch";
import { st } from "@/app/text";
import { Toaster } from "@/components/ui/toast";
import { UiFeedProvider } from "@/lib/ui-feed";

// One chunk per screen: the first paint only downloads the shell and the
// route the user opened. `LoginPage` and the two recovery screens stay eager —
// they are the anonymous entry points, and a second round trip before a form
// the user needs right now would only delay it.
import LoginPage from "@/pages/LoginPage";
import PasswordResetPage from "@/pages/PasswordResetPage";
import VerifyEmailPage from "@/pages/VerifyEmailPage";

const CalendarPage = lazy(() => import("@/pages/CalendarPage"));
const CollectionIndexPage = lazy(() => import("@/pages/CollectionIndexPage"));
const ConsolePage = lazy(() => import("@/pages/ConsolePage"));
const DesktopPage = lazy(() => import("@/pages/DesktopPage"));
const DocumentRoute = lazy(() => import("@/app/document-route"));
const FormPage = lazy(() => import("@/pages/FormPage"));
const GanttPage = lazy(() => import("@/pages/GanttPage"));
const KanbanPage = lazy(() => import("@/pages/KanbanPage"));
const ListPage = lazy(() => import("@/pages/ListPage"));
const PluginPage = lazy(() => import("@/pages/PluginPage"));
const ReportPage = lazy(() => import("@/pages/ReportPage"));
const SettingsPage = lazy(() => import("@/pages/SettingsPage"));
const TreePage = lazy(() => import("@/pages/TreePage"));
const WorkspaceCollectionPage = lazy(() => import("@/pages/WorkspaceCollectionPage"));
const WorkspaceDashboardPage = lazy(() => import("@/pages/WorkspaceDashboardPage"));

function Root(props: { children?: JSX.Element }) {
  return (
    <SessionProvider>
      <PreferencesProvider>
        <ThemeProvider>
          <UiFeedProvider>
            <AppFrame>
              <Errored
                fallback={(error, reset) => (
                  <div class="m-4 flex flex-col items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-5" role="alert" data-name="RouteError">
                    <div class="flex flex-col gap-1">
                      <h2 class="text-base font-semibold text-foreground">{st("common.error")}</h2>
                      <p class="max-w-2xl text-sm text-muted-foreground">
                        {String(error())}
                      </p>
                    </div>
                    <button
                      type="button"
                      class="inline-flex h-8 items-center rounded-md border border-input px-3 text-sm font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      onClick={() => reset()}
                    >
                      {st("views.common.retry")}
                    </button>
                  </div>
                )}
              >
                <Loading
                  fallback={
                    <div class="flex w-full flex-col gap-3 p-4" role="status" aria-live="polite">
                      <span class="sr-only">{st("common.loading")}</span>
                      <div data-slot="skeleton" class="h-8 w-48 animate-pulse rounded-md bg-foreground/10" />
                      <div data-slot="skeleton" class="h-32 w-full animate-pulse rounded-xl bg-foreground/10" />
                    </div>
                  }
                >
                  {props.children}
                </Loading>
              </Errored>
            </AppFrame>
            <Toaster />
          </UiFeedProvider>
        </ThemeProvider>
      </PreferencesProvider>
    </SessionProvider>
  );
}

/**
 * `/desk/:module/:doctype/:name`: the third segment is a collection keyword, the
 * layout editor, or a document name — the same dispatcher as `DocRoute`.
 */
/** `/` has no screen of its own: the Desk is the entry point. */
function DeskRedirect() {
  const navigate = useNavigate();
  onSettled(() => {
    void navigate("/desk", { replace: true });
  });
  return null;
}

function DocRoute() {
  const params = useParams();
  const segment = createMemo(() => resolveDocSegment(params.name));
  const collection = createMemo(() => {
    const resolved = segment();
    return resolved.kind === "collection" ? resolved.view : null;
  });

  return (
    <Switch fallback={<DocumentRoute />}>
      <Match when={segment().kind === "layout"}>
        <FormPage />
      </Match>
      <Match when={collection() === "list"}>
        <ListPage />
      </Match>
      <Match when={collection() === "kanban"}>
        <KanbanPage />
      </Match>
      <Match when={collection() === "calendar"}>
        <CalendarPage />
      </Match>
      <Match when={collection() === "tree"}>
        <TreePage />
      </Match>
      <Match when={collection() === "gantt"}>
        <GanttPage />
      </Match>
      <Match when={collection() === "report"}>
        <ReportPage />
      </Match>
    </Switch>
  );
}

/** One workspace screen: the boundary reads the binding, the page paints it. */
function WorkspaceHome(): JSX.Element {
  return (
    <WorkspaceBoundary>
      <WorkspaceDashboardPage />
    </WorkspaceBoundary>
  );
}

function WorkspaceCollection(): JSX.Element {
  return (
    <WorkspaceBoundary>
      <WorkspaceCollectionPage />
    </WorkspaceBoundary>
  );
}

function WorkspaceNew(): JSX.Element {
  return (
    <WorkspaceBoundary>
      <FormPage />
    </WorkspaceBoundary>
  );
}

function WorkspaceDoc(): JSX.Element {
  return (
    <WorkspaceBoundary>
      <DocumentRoute />
    </WorkspaceBoundary>
  );
}

/** A path no Desk route claimed: an app-declared page (`/pages/PluginPage`). */
const Router = createRouter({
  // Hovering or focusing a link warms the route chunk before the click, so a
  // lazy page paints from cache instead of downloading on navigation.
  preloadLinks: intentPreload(),
  routes: [
    { path: "/login", component: reloadableView(LoginPage) },
    { path: "/desk/reset", component: reloadableView(PasswordResetPage) },
    { path: "/desk/verify-email", component: reloadableView(VerifyEmailPage) },
    { path: "/", component: reloadableView(DeskRedirect) },
    { path: "/desk", component: reloadableView(DesktopPage) },
    { path: "/desk/console", component: reloadableView(ConsolePage) },
    /* The workspace family is literal and must outrank `/desk/:module/:doctype`:
       the second segment is the workspace id, not a module. */
    { path: "/desk/workspace/:workspace", component: reloadableView(WorkspaceHome), preload: ({ params }) => { void prefetchWorkspace(params.workspace ?? ""); } },
    { path: "/desk/workspace/:workspace/:doctype/new", component: reloadableView(WorkspaceNew), preload: ({ params }) => { void prefetchWorkspace(params.workspace ?? ""); void prefetchMeta(params.doctype ?? ""); void prefetchDesk("form"); } },
    { path: "/desk/workspace/:workspace/:doctype/:name", component: reloadableView(WorkspaceDoc), preload: ({ params }) => { void prefetchWorkspace(params.workspace ?? ""); void prefetchMeta(params.doctype ?? ""); void prefetchDesk("form"); if (params.name && params.name !== "new") { void prefetchDocument(params.doctype ?? "", params.name ?? "", false); } } },
    { path: "/desk/workspace/:workspace/:doctype", component: reloadableView(WorkspaceCollection), preload: ({ params }) => { void prefetchWorkspace(params.workspace ?? ""); void prefetchMeta(params.doctype ?? ""); void prefetchDesk("list"); } },
    { path: "/desk/:module/:doctype", component: reloadableView(CollectionIndexPage), preload: ({ params }) => { void prefetchMeta(params.doctype ?? ""); void prefetchDesk("list"); } },
    { path: "/desk/:module/:doctype/new", component: reloadableView(FormPage), preload: ({ params }) => { void prefetchMeta(params.doctype ?? ""); void prefetchDesk("form"); } },
    { path: "/desk/:module/:doctype/:name", component: reloadableView(DocRoute), preload: ({ params }) => { void prefetchMeta(params.doctype ?? ""); void prefetchDesk("form"); if (params.name && params.name !== "new") { void prefetchDocument(params.doctype ?? "", params.name ?? "", false); } } },
    { path: "/report/:name", component: reloadableView(ReportPage) },
    { path: "/kanban/:doctype", component: reloadableView(KanbanPage), preload: ({ params }) => { void prefetchMeta(params.doctype ?? ""); void prefetchDesk("list"); } },
    { path: "/calendar", component: reloadableView(CalendarPage), preload: () => { void prefetchDesk("list"); } },
    { path: "/calendar/:doctype", component: reloadableView(CalendarPage), preload: ({ params }) => { void prefetchMeta(params.doctype ?? ""); void prefetchDesk("list"); } },
    { path: "/tree/:doctype", component: reloadableView(TreePage), preload: ({ params }) => { void prefetchMeta(params.doctype ?? ""); void prefetchDesk("list"); } },
    { path: "/gantt/:doctype", component: reloadableView(GanttPage), preload: ({ params }) => { void prefetchMeta(params.doctype ?? ""); void prefetchDesk("list"); } },
    { path: "/settings", component: reloadableView(SettingsPage) },
    { path: "/settings/*rest", component: reloadableView(SettingsPage) },
    { path: "*", component: reloadableView(PluginPage) },
  ],
});

export default function App() {
  return <Router>{props => <Root>{props.children}</Root>}</Router>;
}
