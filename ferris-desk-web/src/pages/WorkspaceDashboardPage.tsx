/**
 * `/desk/workspace/:workspace`: the workspace's native dashboard.
 *
 * The workspace contributes its identity, navigation and dashboard id; the
 * board itself is the normal `DashboardGrid`, so editing, layout overrides and
 * widget rendering are exactly the same as any other dashboard. A workspace
 * with no board (or one whose id is no longer published) explains the binding
 * and links to the workspace form instead of drawing an empty grid.
 */

import { useViewTransitionNavigate } from "@/app/view-transition";
import { createMemo, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t } from "@/app/text";
import { useWorkspaceRoute } from "@/app/workspace-route";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Notice } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardGrid } from "@/components/dashboard/DashboardGrid";
import { findDashboard } from "@/lib/dashboard";
import { useUiFeed } from "@/lib/ui-feed";
import { documentHref } from "@/lib/workspaces";
import { createMinimumLoading } from "@/lib/loading";

export default function WorkspaceDashboardPage() {
  const workspace = useWorkspaceRoute();
  const feed = useUiFeed();
  const navigate = useViewTransitionNavigate();

  const dashboardId = (): string => workspace?.dashboard ?? workspace?.name ?? "";
  const found = createMemo(() => findDashboard(feed.apps(), dashboardId()));

  const loading = createMinimumLoading(
    () => feed.loading() && feed.apps().length === 0,
  );
  const error = (): string | null => (feed.apps().length === 0 ? feed.error() : null);

  return (
    <div class="flex h-full min-h-0 flex-col">
      <Show when={loading()}>
        <div class="flex flex-col gap-3 p-4" role="status" aria-live="polite">
          <span class="sr-only">{t("common.loading")}</span>
          <Skeleton class="h-8 w-56" />
          <Skeleton class="h-48 w-full" />
        </div>
      </Show>

      <Show when={error()}>
        {(message) => (
          <div class="p-4">
            <Notice
              message={message()}
              actionLabel={t("views.common.retry")}
              onAction={() => void feed.refresh()}
            />
          </div>
        )}
      </Show>

      <Show when={!loading() && error() === null && found()}>
        {(entry) => (
          <DashboardGrid
            apps={feed.apps()}
            owner={entry().owner}
            dashboardId={entry().dashboard.id}
            label={
              entry().dashboard.label.trim() === ""
                ? entry().dashboard.id
                : entry().dashboard.label
            }
            seed={entry().dashboard.widgets}
            mobileSeed={entry().dashboard.mobile_widgets}
            declaredStyle={entry().dashboard.style}
          />
        )}
      </Show>

      <Show when={!loading() && error() === null && !found() && workspace !== null}>
        <div class="p-4">
          <Empty>
            <EmptyMedia variant="icon">
              <Icon name="LayoutDashboard" class="size-5" />
            </EmptyMedia>
            <EmptyTitle>
              {workspace?.dashboard === null
                ? t("desk.workspace.dashboard_missing")
                : t("desk.workspace.dashboard_unavailable", [["id", dashboardId()]])}
            </EmptyTitle>
            <EmptyDescription>{t("desk.workspace.dashboard_missing_body")}</EmptyDescription>
            <EmptyContent>
              <Button
                variant="outline"
                onClick={() =>
                  workspace !== null &&
                  void navigate(documentHref("Build", "Workspace", workspace.name))
                }
              >
                <Icon name="pencil" class="size-4" />
                {t("desk.workspace.edit_binding")}
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      </Show>
    </div>
  );
}
