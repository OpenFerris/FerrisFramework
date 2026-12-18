
/**
 * `/`: the default declared dashboard, or the index of every dashboard the
 * loaded apps publish.
 *
 * Mirrors `views/home.rs`: the registry keeps at most one `default: true`, so
 * "first default wins" is the whole rule. With no default but dashboards that
 * declare a route, this is an index of cards; with nothing declared at all it
 * says so instead of drawing an empty board.
 */


import { createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Notice, PageHeader } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { Icon } from "@/app/icons";
import { t } from "@/app/text";
import { DashboardGrid } from "@/components/dashboard/DashboardGrid";
import { fetchFeed } from "@/components/dashboard/data";
import {
  dashboardsOf,
  defaultDashboard,
  type Dashboard,
  type UiFeed,
} from "@/lib/dashboard";
import { createMinimumLoading } from "@/lib/loading";

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; feed: UiFeed };

export default function DashboardPage() {
  const [state, setState] = createSignal<State>({ kind: "loading" });
  const ready = createMemo(() => {
    const current = state();
    return current.kind === "ready" ? current : null;
  });
  const loading = createMinimumLoading(() => state().kind === "loading");
  let disposed = false;

  const load = async (): Promise<void> => {
    setState({ kind: "loading" });
    const result = await fetchFeed();
    if (disposed) {
      return;
    }
    setState(
      result.ok
        ? { kind: "ready", feed: result.value }
        : { kind: "error", message: result.message },
    );
  };

  onSettled(() => {
    void load();
  });

  onCleanup(() => {
    disposed = true;
  });

  return (
    <div class="flex h-full min-h-0 flex-col overflow-hidden">
      <Show when={loading()}>
        <div class="flex flex-col gap-3 p-4" role="status" aria-live="polite">
          <span class="sr-only">{t("common.loading")}</span>
          <Skeleton class="h-8 w-56" />
          <Skeleton class="h-48 w-full" />
        </div>
      </Show>

      <Show when={state().kind === "error"}>
        <div class="p-4">
          <Notice
            message={(state() as { message: string }).message}
            actionLabel={t("views.common.reload")}
            onAction={() => void load()}
          />
        </div>
      </Show>

      <Show when={!loading() && ready()}>
        {(current) => {
          const found = defaultDashboard(current().feed);
          if (found !== null) {
            return (
              <DashboardGrid
                apps={current().feed.apps}
                owner={found.owner}
                dashboardId={found.dashboard.id}
                label={found.dashboard.label}
                seed={found.dashboard.widgets}
                mobileSeed={found.dashboard.mobile_widgets}
                declaredStyle={found.dashboard.style}
              />
            );
          }
          return <DashboardIndex boards={dashboardsOf(current().feed)} />;
        }}
      </Show>
    </div>
  );
}

function DashboardIndex(props: { boards: Array<{ owner: string; dashboard: Dashboard }> }) {
  const routable = () => props.boards.filter((entry) => entry.dashboard.route.trim() !== "");

  return (
    <section class="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4">
      <PageHeader title={t("views.home.title")} description={t("views.home.description")} />

      <Show
        when={routable().length > 0}
        fallback={
          <Empty>
            <EmptyMedia variant="icon">
              <Icon name="dashboard" class="size-5" />
            </EmptyMedia>
            <EmptyTitle>
              {props.boards.length === 0
                ? t("views.home.empty_title")
                : t("views.home.no_route_title")}
            </EmptyTitle>
            <EmptyDescription>
              {props.boards.length === 0
                ? t("views.home.empty_description")
                : t("views.home.no_route_description")}
            </EmptyDescription>
            <EmptyContent>
              <Button as="a" variant="outline" href="/desk">
                {t("views.home.open_desk")}
              </Button>
            </EmptyContent>
          </Empty>
        }
      >
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <For each={routable()}>
            {(entry) => (
              <a
                href={entry.dashboard.route}
                class="group flex flex-col gap-3 rounded-lg border border-border bg-background p-4 transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:p-6"
              >
                <span class="flex items-start justify-between gap-3">
                  <span class="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <Icon name="grid" class="size-4" />
                  </span>
                  <Show when={entry.dashboard.default}>
                    <Badge variant="secondary" size="sm">
                      {t("views.home.default_badge")}
                    </Badge>
                  </Show>
                </span>
                <span class="flex min-w-0 flex-col gap-1">
                  <span class="truncate text-sm font-medium text-foreground">
                    {entry.dashboard.label === ""
                      ? entry.dashboard.id
                      : entry.dashboard.label}
                  </span>
                  <span class="truncate text-xs text-muted-foreground">
                    <code>{entry.dashboard.route}</code> · {entry.owner}
                  </span>
                </span>
              </a>
            )}
          </For>
        </div>
      </Show>
    </section>
  );
}
