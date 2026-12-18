/**
 * A doctype's documents rendered as a dashboard
 * (`/desk/:module/:doctype/:name` when the metadata declares `view: "dashboard"`).
 *
 * This page answers only *which* dashboard the document opens — the same four
 * bindings as `views/dashboard_doc_view.rs` — and then mounts the one engine:
 *
 *   - native    — the document is a `Dashboard` record; its own name is the id,
 *                 and the layout endpoint reads the widgets from the database.
 *   - document  — the doctype's own fields carry the board; the layout endpoint
 *                 is `/api/dashboard-layout/doc/{doctype}/{name}`.
 *   - wrapper   — the document's link field names the dashboard record.
 *   - fixed     — the metadata names one dashboard every document opens.
 *
 * Resolution is a pure function of metadata, document and feed
 * (`dashboardBinding`), so a reload draws the same thing from the same data.
 */

import { useParams } from "@solidjs/router";
import { createMinimumLoading } from "@/lib/loading";
import { createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js";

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
import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import { DashboardGrid } from "@/components/dashboard/DashboardGrid";
import { fetchFeed } from "@/components/dashboard/data";
import { loadDoc } from "@/lib/doc-cache";
import { loadMeta } from "@/lib/meta-cache";
import { isSingle } from "@/lib/meta";
import {
  dashboardBinding,
  documentStyle,
  formatLabel,
  formatWidgets,
  isDashboardMeta,
  NATIVE_OWNER,
  widgetInstances,
  type Dashboard,
  type UiFeed,
} from "@/lib/dashboard";

type Resolved =
  | { kind: "unlinked"; field: string }
  | { kind: "missing"; id: string }
  | {
      kind: "board";
      owner: string;
      id: string;
      label: string;
      seed: ReturnType<typeof widgetInstances>;
      mobileSeed: ReturnType<typeof widgetInstances>;
      document: { doctype: string; name: string } | null;
      documentData: Record<string, unknown> | null;
      declaredStyle: ReturnType<typeof documentStyle>;
    };

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "not-dashboard" }
  | { kind: "ready"; resolved: Resolved; apps: UiFeed["apps"] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringField(doc: Record<string, unknown>, field: string): string {
  const value = doc[field];
  return typeof value === "string" ? value : "";
}

function inFeed(feed: UiFeed | null, id: string): { owner: string; dashboard: Dashboard } | null {
  if (feed === null) {
    return null;
  }
  for (const app of feed.apps) {
    const dashboard = app.dashboards.find((entry) => entry.id === id);
    if (dashboard !== undefined) {
      return { owner: app.owner, dashboard };
    }
  }
  return null;
}

export default function DashboardDocPage() {
  const params = useParams();
  const doctype = () => params.doctype ?? "";
  const name = () => params.name ?? "";

  const [state, setState] = createSignal<State>({ kind: "loading" });
  const loading = createMinimumLoading(() => state().kind === "loading");
  const ready = createMemo(() => {
    const current = state();
    return current.kind === "ready" ? current : null;
  });
  let disposed = false;
  let token = 0;

  const load = async (): Promise<void> => {
    const current = ++token;
    const stale = (): boolean => disposed || current !== token;
    const type = doctype();
    const docname = name();
    if (type === "" || docname === "") {
      setState({ kind: "error", message: t("views.common.route_no_document") });
      return;
    }
    setState({ kind: "loading" });

    const metaBody = await loadMeta(type);
    if (stale()) {
      return;
    }
    if (metaBody === null) {
      setState({ kind: "error", message: t("views.common.load_failed", [["name", type]]) });
      return;
    }
    if (!isDashboardMeta(metaBody)) {
      setState({ kind: "not-dashboard" });
      return;
    }

    const single = isSingle(metaBody);
    const [docBody, feedOutcome] = await Promise.all([
      loadDoc(type, single ? "" : docname, single),
      fetchFeed(),
    ]);
    if (stale()) {
      return;
    }
    if (docBody === null) {
      setState({ kind: "error", message: t("views.common.load_failed", [["name", docname]]) });
      return;
    }
    const doc = isRecord(docBody) ? docBody : {};
    const feed = feedOutcome.ok ? feedOutcome.value : null;
    const apps = feed?.apps ?? [];
    const binding = dashboardBinding(metaBody, docname);

    if (binding.kind === "link") {
      const target = stringField(doc, binding.field).trim();
      if (target === "") {
        setState({ kind: "ready", resolved: { kind: "unlinked", field: binding.field }, apps });
        return;
      }
      const found = inFeed(feed, target);
      setState({
        kind: "ready",
        apps,
        resolved:
          found === null
            ? {
                kind: "board",
                owner: NATIVE_OWNER,
                id: target,
                label: stringField(doc, "label") || target,
                seed: [],
                mobileSeed: [],
                document: null,
                documentData: isRecord(doc) ? doc : null,
                declaredStyle: documentStyle(doc["style"]),
              }
            : {
                kind: "board",
                owner: found.owner,
                id: target,
                label: found.dashboard.label || stringField(doc, "label") || target,
                seed: found.dashboard.widgets,
                mobileSeed: found.dashboard.mobile_widgets ?? [],
                document: null,
                documentData: isRecord(doc) ? doc : null,
                declaredStyle: found.dashboard.style,
              },
      });
      return;
    }

    if (binding.kind === "document") {
      setState({
        kind: "ready",
        apps,
        resolved: {
          kind: "board",
          owner: NATIVE_OWNER,
          id: docname,
          label: stringField(doc, formatLabel(binding.format)) || docname,
          seed: widgetInstances(doc[formatWidgets(binding.format)]),
          mobileSeed: [],
          document: { doctype: type, name: docname },
          documentData: isRecord(doc) ? doc : null,
          declaredStyle: undefined,
        },
      });
      return;
    }

    const found = inFeed(feed, binding.id);
    if (found !== null) {
      setState({
        kind: "ready",
        apps,
        resolved: {
          kind: "board",
          owner: found.owner,
          id: binding.id,
          label:
            found.dashboard.label || stringField(doc, "label") || binding.id,
          seed: found.dashboard.widgets,
          mobileSeed: found.dashboard.mobile_widgets ?? [],
          document: null,
          documentData: isRecord(doc) ? doc : null,
          declaredStyle: found.dashboard.style,
        },
      });
      return;
    }
    if (binding.native) {
      setState({
        kind: "ready",
        apps,
        resolved: {
          kind: "board",
          owner: NATIVE_OWNER,
          id: binding.id,
          label: stringField(doc, "label") || binding.id,
          seed: [],
          mobileSeed: [],
          document: null,
          documentData: isRecord(doc) ? doc : null,
          declaredStyle: documentStyle(doc["style"]),
        },
      });
      return;
    }
    // A fixed declaration can only be placed by the feed. An empty answer is
    // "not found"; a failed one is an error to retry, never a false claim that
    // the dashboard does not exist.
    if (!feedOutcome.ok) {
      setState({
        kind: "error",
        message: feedOutcome.message,
      });
      return;
    }
    setState({
      kind: "ready",
      apps,
      resolved: { kind: "missing", id: binding.id },
    });
  };

  onSettled(() => {
    void load();
  });
  onCleanup(() => {
    disposed = true;
  });

  return (
    <div class="flex h-full min-h-0 flex-col overflow-auto">
      <Show when={loading()}>
        <div class="flex flex-col gap-3 p-4" role="status" aria-live="polite">
          <span class="sr-only">{t("common.loading")}</span>
          <Skeleton class="h-8 w-56" />
          <Skeleton class="h-48 w-full" />
        </div>
      </Show>

      <Show when={!loading() && state().kind === "error"}>
        <div class="p-4">
          <Notice
            message={(state() as { message: string }).message}
            actionLabel={t("views.common.retry")}
            onAction={() => void load()}
          />
        </div>
      </Show>

      <Show when={state().kind === "not-dashboard"}>
        <div class="p-4">
          <Empty>
            <EmptyMedia variant="icon">
              <Icon name="dashboard" class="size-5" />
            </EmptyMedia>
            <EmptyTitle>{doctype()}</EmptyTitle>
            <EmptyDescription>
              {tOr(
                "views.dashboard_doc.not_dashboard",
                "This DocType does not open its documents as a dashboard.",
              )}
            </EmptyDescription>
            <EmptyContent>
              <Button as="a" variant="outline" href="/desk">
                {t("views.common.go_to_desk")}
              </Button>
            </EmptyContent>
          </Empty>
        </div>
      </Show>

      <Show when={!loading() && ready()}>
        {(current) => {
          const resolved = current().resolved;
          if (resolved.kind === "unlinked") {
            return (
              <div class="p-4">
                <div
                  class="rounded-xl border border-dashed p-6"
                  data-name="DashboardDocUnlinked"
                >
                  <p class="text-sm font-medium">{t("views.dashboard_doc.unlinked_title")}</p>
                  <p class="mt-1 text-xs text-muted-foreground">
                    {t("views.dashboard_doc.unlinked_before")}
                    <code>{resolved.field}</code>
                    {t("views.dashboard_doc.unlinked_after")}
                  </p>
                </div>
              </div>
            );
          }
          if (resolved.kind === "missing") {
            return (
              <div class="p-4">
                <div
                  class="rounded-xl border border-destructive/40 bg-destructive/10 p-6"
                  data-name="DashboardDocMissing"
                >
                  <p class="text-sm font-medium">{t("views.dashboard_doc.missing_title")}</p>
                  <p class="mt-1 text-xs text-muted-foreground">
                    {t("views.dashboard_doc.missing_before")}
                    <code>{resolved.id}</code>
                    {t("views.dashboard_doc.missing_after")}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    class="mt-3"
                    onClick={() => void load()}
                  >
                    {t("views.common.retry")}
                  </Button>
                </div>
              </div>
            );
          }
          return (
            <DashboardGrid
              apps={current().apps}
              owner={resolved.owner}
              dashboardId={resolved.id}
              label={resolved.label}
              seed={resolved.seed}
              mobileSeed={resolved.mobileSeed}
              document={resolved.document}
              documentData={resolved.documentData}
              declaredStyle={resolved.declaredStyle}
            />
          );
        }}
      </Show>
    </div>
  );
}
