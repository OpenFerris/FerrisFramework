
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
 *   /workspace/:name              a stored workspace page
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

import { createRouter, useNavigate, useParams } from "@solidjs/router";
import { createMemo, lazy, Loading, Match, onSettled, Switch } from "solid-js";
import { Errored } from "@solidjs/web";
import type { JSX } from "@solidjs/web";

import DocumentRoute from "@/app/document-route";
import { SessionProvider } from "@/app/session";
import { PreferencesProvider } from "@/app/preferences";
import { AppFrame } from "@/app/shell";
import { ThemeProvider } from "@/app/theme";
import { resolveDocSegment } from "@/app/routing";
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
const ConsolePage = lazy(() => import("@/pages/ConsolePage"));
const DesktopPage = lazy(() => import("@/pages/DesktopPage"));
const FormPage = lazy(() => import("@/pages/FormPage"));
const GanttPage = lazy(() => import("@/pages/GanttPage"));
const KanbanPage = lazy(() => import("@/pages/KanbanPage"));
const ListPage = lazy(() => import("@/pages/ListPage"));
const PluginPage = lazy(() => import("@/pages/PluginPage"));
const PortalPage = lazy(() => import("@/pages/PortalPage"));
const ReportPage = lazy(() => import("@/pages/ReportPage"));
const SettingsPage = lazy(() => import("@/pages/SettingsPage"));
const TreePage = lazy(() => import("@/pages/TreePage"));
const WorkspacePage = lazy(() => import("@/pages/WorkspacePage"));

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
                      <div class="h-8 w-48 animate-pulse rounded-md bg-foreground/10" />
                      <div class="h-32 w-full animate-pulse rounded-xl bg-foreground/10" />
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

/**
 * `/desk/email/inbox` is the documented inbox entry point.
 *
 * The generic list/form already renders `Inbound Email` — filters, columns,
 * status and the document form — so the dedicated route is a stable alias that
 * opens that list instead of a second, divergent table. The Reply action lives
 * in the form's own top bar.
 */
function InboxRedirect() {
  const navigate = useNavigate();
  onSettled(() => {
    void navigate(`/desk/email/${encodeURIComponent("Inbound Email")}`, { replace: true });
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

/** A path no Desk route claimed: an app-declared page (`/pages/PluginPage`). */
const Router = createRouter({
  routes: [
    { path: "/login", component: LoginPage },
    { path: "/desk/reset", component: PasswordResetPage },
    { path: "/desk/verify-email", component: VerifyEmailPage },
    { path: "/", component: DeskRedirect },
    { path: "/desk", component: DesktopPage },
    { path: "/desk/email/inbox", component: InboxRedirect },
    { path: "/desk/console", component: ConsolePage },
    { path: "/desk/portal/:form", component: PortalPage },
    { path: "/desk/:module/:doctype", component: ListPage },
    { path: "/desk/:module/:doctype/new", component: FormPage },
    { path: "/desk/:module/:doctype/:name", component: DocRoute },
    { path: "/report/:name", component: ReportPage },
    { path: "/workspace/:name", component: WorkspacePage },
    { path: "/kanban/:doctype", component: KanbanPage },
    { path: "/calendar", component: CalendarPage },
    { path: "/calendar/:doctype", component: CalendarPage },
    { path: "/tree/:doctype", component: TreePage },
    { path: "/gantt/:doctype", component: GanttPage },
    { path: "/settings", component: SettingsPage },
    { path: "/settings/*rest", component: SettingsPage },
    { path: "*", component: PluginPage },
  ],
});

export default function App() {
  return <Router>{props => <Root>{props.children}</Root>}</Router>;
}
