/**
 * The Desk's catch-all: an app-declared dashboard, website page or a real 404.
 *
 * Mirrors `ferris-web/src/views/plugin_page.rs`. Resolution is pure
 * (`lib/plugin-routes.ts`): an exact dashboard route wins, then a website
 * pattern (`:param` swallows one segment), then the existing `NotFound` screen.
 *
 * The feed is live: before it lands the page shows the same skeleton as every
 * other feed-driven surface; a failed feed is a real error with Retry, never a
 * skeleton that never ends; a successfully empty feed is a genuine 404.
 *
 * An app page has no DocType of its own, so it publishes no `DocType Action`
 * rows. The WIT contract has no top-bar slot and none is invented here; an app
 * that needs an action ships it inside its own dashboard or page.
 */

import { createMemo } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useLocation } from "@solidjs/router";

import { t } from "@/app/text";
import { Notice } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { DashboardGrid } from "@/components/dashboard/DashboardGrid";
import { WebsitePage } from "@/components/ext/WebsitePage";
import { resolvePluginRoute } from "@/lib/plugin-routes";
import { useUiFeed } from "@/lib/ui-feed";
import NotFound from "@/pages/NotFound";

export default function PluginPage(): JSX.Element {
  const feed = useUiFeed();
  const location = useLocation();

  const content = createMemo<JSX.Element>(() => {
    const apps = feed.apps();
    if (apps.length === 0) {
      const error = feed.error();
      if (error !== null) {
        return <FeedError message={error} onRetry={() => void feed.refresh()} />;
      }
      if (feed.loading()) {
        return <FeedLoading />;
      }
      return <NotFound />;
    }

    const current = resolvePluginRoute(apps, location.pathname);
    if (current.kind === "dashboard") {
      const { owner, dashboard } = current;
      return (
        <div class="flex h-full min-h-0 flex-col p-4">
          <DashboardGrid
            apps={apps}
            owner={owner}
            dashboardId={dashboard.id}
            label={dashboard.label === "" ? dashboard.id : dashboard.label}
            seed={dashboard.widgets}
            mobileSeed={dashboard.mobile_widgets}
            declaredStyle={dashboard.style}
          />
        </div>
      );
    }
    if (current.kind === "website") {
      return <WebsitePage owner={current.owner} route={current.route} />;
    }
    return <NotFound />;
  });

  return <div class="h-full min-h-0" data-plugin-page="true">{content()}</div>;
}

function FeedLoading(): JSX.Element {
  return (
    <div class="flex flex-col gap-4 p-4" role="status" aria-live="polite">
      <span class="sr-only">{t("common.loading")}</span>
      <Skeleton class="h-8 w-full max-w-48" />
      <Skeleton class="h-4 w-full max-w-80" />
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Skeleton class="h-28 w-full rounded-xl" />
        <Skeleton class="h-28 w-full rounded-xl" />
        <Skeleton class="h-28 w-full rounded-xl" />
      </div>
    </div>
  );
}

function FeedError(props: { message: string; onRetry: () => void }): JSX.Element {
  return (
    <div class="flex flex-col gap-3 p-4">
      <Notice
        message={props.message}
        actionLabel={t("views.common.retry")}
        onAction={props.onRetry}
      />
      <p class="text-sm text-muted-foreground">{t("views.plugin.feed_error_body")}</p>
    </div>
  );
}
