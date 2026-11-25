/**
 * The Desk's route table, in the Leptos Desk's order.
 *
 *   /login                        sign-in, outside the chrome
 *   /                             dashboards (M5)          -> placeholder
 *   /desk                         the desk grid (M5)        -> placeholder
 *   /desk/:module/:doctype        list
 *   /desk/:module/:doctype/new    new document (compat route, see below)
 *   /desk/:module/:doctype/:name  DocRoute: layout / collection / form
 *   /report/:name                 legacy section routes
 *   /kanban/:doctype
 *   /calendar[/:doctype]
 *   /tree/:doctype
 *   /gantt/:doctype
 *   /settings[/…]                 M6                       -> placeholder
 *   /…                            app/plugin page (M7)      -> placeholder
 *
 * The catch-all is last on purpose: every specific route wins and only a path
 * nothing else claims falls through to the plugin page, never to a silent 404.
 *
 * `/desk/:module/:doctype/new` is declared as a literal as well as being a
 * valid `:name`: the Leptos form treats the `new` segment as "unsaved document"
 * (`form_service.rs::is_new`), while the ported `FormPage` still decides "new"
 * by an empty `name`. Keeping the literal route makes the URL behave the same
 * (and the form page treats it as a blank document) until M3 unifies the rule.
 */

import { Route, Router, useLocation, useParams } from "@solidjs/router";
import { createMemo, For, Match, Switch, type JSX } from "solid-js";

import { dismissToast, toasts } from "@/lib/effects";
import { SessionProvider } from "@/app/session";
import { ThemeProvider } from "@/app/theme";
import { AppFrame } from "@/app/shell";
import { st } from "@/app/text";
import { resolveDocSegment, type CollectionView } from "@/app/routing";
import FormPage from "@/pages/FormPage";
import ListPage from "@/pages/ListPage";
import LoginPage from "@/pages/LoginPage";
import Placeholder from "@/pages/Placeholder";

function Toaster() {
  return (
    <div class="fd-toaster" aria-live="polite" aria-relevant="additions">
      <For each={toasts()}>
        {(toast) => (
          <div class="fd-toast" data-level={toast.level}>
            <span class="fd-toast__text">{toast.text}</span>
            <button
              type="button"
              class="fd-toast__close"
              aria-label="Dismiss notification"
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
        <AppFrame>{props.children}</AppFrame>
        <Toaster />
      </ThemeProvider>
    </SessionProvider>
  );
}

function collectionName(view: CollectionView): string {
  switch (view) {
    case "list":
      return st("desk.breadcrumb.list");
    case "kanban":
      return st("desk.breadcrumb.kanban");
    case "calendar":
      return st("desk.breadcrumb.calendar");
    case "tree":
      return st("desk.breadcrumb.tree");
    case "gantt":
      return st("desk.breadcrumb.gantt");
    case "report":
      return st("desk.breadcrumb.report");
  }
}

/**
 * `/desk/:module/:doctype/:name`: the third segment is a collection keyword, the
 * layout editor, or a document name — the same dispatcher as `DocRoute`.
 */
function DocRoute() {
  const params = useParams();
  const segment = createMemo(() => resolveDocSegment(params.name));
  const collection = (): CollectionView | null => {
    const resolved = segment();
    return resolved.kind === "collection" ? resolved.view : null;
  };
  const doctype = (): string => params.doctype ?? "";
  const module = (): string => params.module ?? "";

  return (
    <Switch
      fallback={
        <FormPage />
      }
    >
      <Match when={segment().kind === "layout"}>
        <Placeholder
          view={st("desk.breadcrumb.layout")}
          name={doctype()}
          note={module()}
          path={`/desk/${module()}/${doctype()}/layout`}
        />
      </Match>

      <Match when={collection() !== null}>
        <Switch
          fallback={
            <Placeholder
              view={collection() === null ? "" : collectionName(collection() as CollectionView)}
              name={doctype()}
              note={module()}
              path={`/desk/${module()}/${doctype()}/${params.name ?? ""}`}
            />
          }
        >
          <Match when={collection() === "list"}>
            <ListPage />
          </Match>
        </Switch>
      </Match>
    </Switch>
  );
}

function DashboardPlaceholder() {
  return <Placeholder view="Dashboard" path="/" />;
}

function DesktopPlaceholder() {
  return <Placeholder view="Desktop" path="/desk" />;
}

function ReportPlaceholder() {
  const params = useParams();
  return (
    <Placeholder
      view={st("desk.breadcrumb.report")}
      name={params.name ?? ""}
      path={`/report/${params.name ?? ""}`}
    />
  );
}

function KanbanPlaceholder() {
  const params = useParams();
  return (
    <Placeholder
      view={st("desk.breadcrumb.kanban")}
      name={params.doctype ?? ""}
      path={`/kanban/${params.doctype ?? ""}`}
    />
  );
}

function CalendarPlaceholder() {
  const params = useParams();
  return (
    <Placeholder
      view={st("desk.breadcrumb.calendar")}
      name={params.doctype ?? ""}
      path={params.doctype === undefined ? "/calendar" : `/calendar/${params.doctype}`}
    />
  );
}

function TreePlaceholder() {
  const params = useParams();
  return (
    <Placeholder
      view={st("desk.breadcrumb.tree")}
      name={params.doctype ?? ""}
      path={`/tree/${params.doctype ?? ""}`}
    />
  );
}

function GanttPlaceholder() {
  const params = useParams();
  return (
    <Placeholder
      view={st("desk.breadcrumb.gantt")}
      name={params.doctype ?? ""}
      path={`/gantt/${params.doctype ?? ""}`}
    />
  );
}

function SettingsPlaceholder() {
  const params = useParams();
  return (
    <Placeholder
      view={st("nav.settings")}
      note={params.rest ?? ""}
      path={params.rest === undefined ? "/settings" : `/settings/${params.rest}`}
    />
  );
}

function PluginPagePlaceholder() {
  const location = useLocation();
  return <Placeholder view="Plugin page" path={location.pathname} />;
}

export default function App() {
  return (
    <Router root={Root}>
      <Route path="/login" component={LoginPage} />
      <Route path="/" component={DashboardPlaceholder} />
      <Route path="/desk" component={DesktopPlaceholder} />
      <Route path="/desk/:module/:doctype" component={ListPage} />
      <Route path="/desk/:module/:doctype/new" component={FormPage} />
      <Route path="/desk/:module/:doctype/:name" component={DocRoute} />
      <Route path="/report/:name" component={ReportPlaceholder} />
      <Route path="/kanban/:doctype" component={KanbanPlaceholder} />
      <Route path="/calendar" component={CalendarPlaceholder} />
      <Route path="/calendar/:doctype" component={CalendarPlaceholder} />
      <Route path="/tree/:doctype" component={TreePlaceholder} />
      <Route path="/gantt/:doctype" component={GanttPlaceholder} />
      <Route path="/settings" component={SettingsPlaceholder} />
      <Route path="/settings/*rest" component={SettingsPlaceholder} />
      <Route path="*" component={PluginPagePlaceholder} />
    </Router>
  );
}
