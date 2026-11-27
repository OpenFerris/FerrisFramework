
/**
 * The list's banners: a read failure, a bulk delete in flight and the partial
 * failure of the last bulk delete.
 *
 * `ListView.bulk_failure` is the catalogue key the core builds
 * (`BulkProgress::failure_key`); the banner translates that key instead of
 * inferring a count from the selection or inventing a per-document reason.
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { messageText } from "@/lib/list-projection";
import type { BulkProgress, MessageKey } from "@/types/bridge";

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

/**
 * The bulk delete in flight.
 *
 * `ListView.bulk_progress` carries the core's `done`/`total`, so the line reads
 * "Deleting {done} of {total}…" exactly as `list_view.rs` does. A stale wasm
 * artifact that answers no progress falls back to the generic line plus the
 * selection size: the banner never prints `NaN of undefined`.
 */
export interface BulkRunningBannerProps {
  progress: BulkProgress | null;
  /** Selection size, the fallback count when the core projects no progress. */
  fallbackTotal?: number;
}

export function BulkRunningBanner(props: BulkRunningBannerProps) {
  return (
    <div
      class="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground"
      role="status"
      aria-live="polite"
    >
      <Show
        when={props.progress}
        fallback={
          <>
            {tOr("components.list.bulk.running", "Deleting the selected documents…")}
            <Show when={(props.fallbackTotal ?? 0) > 0}> ({props.fallbackTotal})</Show>
          </>
        }
      >
        {(progress) =>
          tOr("views.list.deleting_progress", "Deleting {done} of {total}…", [
            ["done", String(progress().done)],
            ["total", String(progress().total)],
          ])
        }
      </Show>
    </div>
  );
}

export interface BulkFailureBannerProps {
  /** The core's projected failure: a catalogue key and its arguments. */
  message: MessageKey;
}

/**
 * The partial-failure banner.
 *
 * `list_view.rs` renders the bulk report through the same `ListErrorBanner` as
 * a read failure (`banner_error = bulk_failure.or(error)`), so it is the
 * destructive tone, not a warning: the operation the user asked for did not
 * fully happen.
 */
export function BulkFailureBanner(props: BulkFailureBannerProps) {
  return <ErrorBanner message={messageText(props.message)} />;
}
