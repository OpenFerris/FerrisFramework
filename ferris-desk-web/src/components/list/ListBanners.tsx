/**
 * The list's banners: a read failure, a bulk delete in flight and the partial
 * failure of the last bulk delete.
 *
 * `ListView` exposes `error` but not `BulkProgress::failed` (the core keeps
 * `failure_key` inside `BulkProgress`, and the view does not carry it). The
 * page therefore infers the failed *count* from the selection the core keeps
 * after `BulkFinished` and lists the names still loaded; the per-document
 * server reason is not available to the UI yet, which is why the banner says
 * "could not delete N of M" and names them instead of inventing a reason.
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";

export interface BulkReport {
  failed: number;
  total: number;
  /** The failed names still loaded; empty when the reload dropped them. */
  names: readonly string[];
}

export interface ErrorBannerProps {
  message: string;
  onRetry?: () => void;
  /** `warning` for a partial success, `error` for a failed read. */
  level?: "error" | "warning";
}

export function ErrorBanner(props: ErrorBannerProps) {
  const tone = () =>
    props.level === "warning"
      ? "border-warning/50 bg-warning/15 text-foreground"
      : "border-destructive/45 bg-destructive/10 text-destructive";
  return (
    <div
      class={`flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm ${tone()}`}
      role="alert"
    >
      <span class="min-w-0 flex-1">{props.message}</span>
      <Show when={props.onRetry}>
        {(retry) => (
          <Button variant="outline" size="sm" onClick={retry()}>
            {tOr("views.common.retry", "Retry")}
          </Button>
        )}
      </Show>
    </div>
  );
}

export function BulkRunningBanner(props: { total: number }) {
  return (
    <div
      class="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground"
      role="status"
      aria-live="polite"
    >
      {tOr("components.list.bulk.running", "Deleting the selected documents…")}
      <Show when={props.total > 0}> ({props.total})</Show>
    </div>
  );
}

export interface BulkFailureBannerProps {
  report: BulkReport;
  onClose: () => void;
}

export function BulkFailureBanner(props: BulkFailureBannerProps) {
  return (
    <div
      class="flex flex-wrap items-center gap-2 rounded-md border border-warning/50 bg-warning/15 px-3 py-2 text-sm"
      role="alert"
    >
      <span class="min-w-0 flex-1">
        {tOr(
          "components.bulk.partial",
          "Could not delete {failed} of {total} documents: {lines}",
          [
            ["failed", String(props.report.failed)],
            ["total", String(props.report.total)],
            ["lines", props.report.names.join(", ")],
          ],
        )}
      </span>
      <Button variant="ghost" size="sm" onClick={props.onClose}>
        {tOr("common.close", "Close")}
      </Button>
    </div>
  );
}
