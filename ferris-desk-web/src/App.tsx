/**
 * The Desk's route table, in the Leptos Desk's order
 * (`ferris-web/src/app/routes.rs`).
 *
 *   /login                        sign-in, outside the chrome
 *   /                             dashboards
 *   /desk                         the desk grid
 *   /desk/:module/:doctype        list (a Single renders its form in place)
 *   /desk/:module/:doctype/new    new document (compat route, see below)
 *   /desk/:module/:doctype/:name  DocRoute: layout / collection / document
 *   /report/:name                 legacy section routes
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

import { Route, Router, useLocation, useParams } from "@solidjs/router";
import {
  createMemo,
  For,
  lazy,
  Match,
  Suspense,
  Switch,
  type JSX,
} from "solid-js";

import DocumentRoute from "@/app/document-route";
import { SessionProvider } from "@/app/session";
import { AppFrame } from "@/app/shell";
import { ThemeProvider } from "@/app/theme";
import { resolveDocSegment } from "@/app/routing";
import { dismissToast, toasts } from "@/lib/effects";
import { st } from "@/app/text";

// One chunk per screen: the first paint only downloads the shell and the
// route the user opened. `LoginPage` stays eager — it is the anonymous entry
// point, and a second round trip before the form would only delay sign-in.
import LoginPage from "@/pages/LoginPage";

const CalendarPage = lazy(() => import("@/pages/CalendarPage"));
const DashboardPage = lazy(() => import("@/pages/DashboardPage"));
const DesktopPage = lazy(() => import("@/pages/DesktopPage"));
const FormPage = lazy(() => import("@/pages/FormPage"));
const GanttPage = lazy(() => import("@/pages/GanttPage"));
const KanbanPage = lazy(() => import("@/pages/KanbanPage"));
const ListPage = lazy(() => import("@/pages/ListPage"));
const Placeholder = lazy(() => import("@/pages/Placeholder"));
const ReportPage = lazy(() => import("@/pages/ReportPage"));
const SettingsPage = lazy(() => import("@/pages/SettingsPage"));
const TreePage = lazy(() => import("@/pages/TreePage"));

function Toaster() {
  return (
    <div class="ferris-toaster" aria-live="polite" aria-relevant="additions">
      <For each={toasts()}>
        {(toast) => (
          <div
            class="ferris-toast"
            data-level={toast.level}
            data-lifetime={toast.level === "error" ? undefined : "6000"}
            role={toast.level === "error" ? "alert" : "status"}
          >
            <span class="ferris-toast__text">{toast.text}</span>
            <button
              type="button"
              class="ferris-toast__close"
              aria-label={st("common.close")}
              onClick={() => dismissToast(toast.id)}
            >
              ×
            </button>
          </div>
        )}
      </For>
    </div>
  );
}

function Root(props: { children?: JSX.Element }) {
  return (
    <SessionProvider>
      <ThemeProvider>
        <AppFrame>
          <Suspense
            fallback={
              <div class="flex w-full flex-col gap-3 p-4" role="status" aria-live="polite">
                <span class="sr-only">{st("common.loading")}</span>
                <div class="h-8 w-48 animate-pulse rounded-md bg-muted" />
                <div class="h-32 w-full animate-pulse rounded-xl bg-muted" />
              </div>
            }
          >
            {props.children}
          </Suspense>
        </AppFrame>
        <Toaster />
      </ThemeProvider>
    </SessionProvider>
  );
}

/**
 * `/desk/:module/:doctype/:name`: the third segment is a collection keyword, the
 * layout editor, or a document name — the same dispatcher as `DocRoute`.
 */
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

/** A path no Desk route claimed: an app-declared page (M7 mounts it). */
function PluginPage() {
  const location = useLocation();
  return <Placeholder view="Plugin page" path={location.pathname} />;
}

export default function App() {
  return (
    <Router root={Root}>
      <Route path="/login" component={LoginPage} />
      <Route path="/" component={DashboardPage} />
      <Route path="/desk" component={DesktopPage} />
      <Route path="/desk/:module/:doctype" component={ListPage} />
      <Route path="/desk/:module/:doctype/new" component={FormPage} />
      <Route path="/desk/:module/:doctype/:name" component={DocRoute} />
      <Route path="/report/:name" component={ReportPage} />
      <Route path="/kanban/:doctype" component={KanbanPage} />
      <Route path="/calendar" component={CalendarPage} />
      <Route path="/calendar/:doctype" component={CalendarPage} />
      <Route path="/tree/:doctype" component={TreePage} />
      <Route path="/gantt/:doctype" component={GanttPage} />
      <Route path="/settings" component={SettingsPage} />
      <Route path="/settings/*rest" component={SettingsPage} />
      <Route path="*" component={PluginPage} />
    </Router>
  );
}
