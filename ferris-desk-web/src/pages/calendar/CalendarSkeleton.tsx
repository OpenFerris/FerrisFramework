/**
 * The calendar's first-paint skeleton: the grid's shape (a weekday strip and
 * six weeks of cells) while the first window is in flight.
 *
 * It paints nothing about the data — no day numbers, no rows — so it cannot
 * disagree with the window the server answers with.
 */

import { For, Show } from "solid-js";

import { t, tOr } from "@/app/text";
import { Skeleton } from "@/components/ui/skeleton";
import { WEEKDAY_NAMES, weekdayKey } from "@/lib/collection-calendar";

export function CalendarSkeleton() {
  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <span class="sr-only">{t("views.common.loading")}</span>
      <div
        class="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-7"
        aria-hidden="true"
      >
        <For each={WEEKDAY_NAMES}>
          {(name, index) => (
            <div class="bg-muted px-2 py-1.5 text-xs font-medium text-muted-foreground">
              {tOr(weekdayKey(index()), name.slice(0, 1))}
            </div>
          )}
        </For>
        <For each={Array.from({ length: 42 }, (_, index) => index)}>
          {(index) => (
            <div class="min-h-16 bg-background p-2 sm:min-h-20">
              <Skeleton class="mb-2 h-3 w-6" />
              <Show when={index % 4 === 1}>
                <Skeleton class="h-4 w-full" />
              </Show>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
