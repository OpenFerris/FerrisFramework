
/**
 * The calendar on a phone: an agenda instead of a seven-column grid.
 *
 * Same `byDay` map as the grid, days with events only, oldest first. A day
 * header is a heading (`h3`) and its "+" is a real link that opens the form
 * with that day pre-filled.
 */


import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import {
  agendaDays,
  longDay,
  MONTH_NAMES,
  monthKey,
  WEEKDAY_NAMES,
  weekdayIndex,
  weekdayKey,
  type CalendarEntry,
} from "@/lib/collection-calendar";

export interface CalendarAgendaProps {
  byDay: Map<string, CalendarEntry[]>;
  /** The period's anchor day: what the empty state offers to create on. */
  anchor: string;
  today: string;
  eventHref: (name: string) => string;
  createHref: (day: string) => string;
}

export function CalendarAgenda(props: CalendarAgendaProps) {
  const monthName = (month: number): string =>
    tOr(monthKey(month), MONTH_NAMES[month - 1] ?? "");
  const weekdayName = (index: number): string =>
    tOr(weekdayKey(index), WEEKDAY_NAMES[index] ?? "");
  const groups = () => agendaDays(props.byDay);

  return (
    <div class="flex flex-col gap-3 sm:hidden" data-name="CalendarAgenda">
      <Show
        when={groups().length > 0}
        fallback={
          <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border p-4 text-center">
            <p class="text-sm text-muted-foreground" role="status">
              {tOr("views.calendar.no_events", "No document falls in the shown period.")}
            </p>
            {/* The grid's day links are desktop-only; the agenda needs its own
                way to open the new-document form inside the shown period. */}
            <Button
              as="a"
              variant="outline"
              size="sm"
              class="max-md:h-10"
              href={props.createHref(props.anchor)}
            >
              {tOr("views.common.create_document", "Create document")}
            </Button>
          </div>
        }
      >
        <For each={groups()}>
          {(group) => (
            <section class="overflow-hidden rounded-lg border border-border bg-card" aria-labelledby={`agenda-${group.day}`}>
              <header class="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
                <h3
                  class="min-w-0 truncate text-sm font-medium text-foreground"
                  id={`agenda-${group.day}`}
                >
                  {weekdayName(weekdayIndex(group.day))} {longDay(group.day, monthName)}
                  <Show when={group.day === props.today}>
                    <span class="ms-2 rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-primary-foreground">
                      {tOr("views.calendar.today", "Today")}
                    </span>
                  </Show>
                </h3>
                <a
                  class="inline-flex size-8 shrink-0 items-center justify-center rounded-md border border-border text-base font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                  href={props.createHref(group.day)}
                  aria-label={tOr("views.common.create_document", "Create document")}
                  title={tOr("views.common.create_document", "Create document")}
                >
                  +
                </a>
              </header>
              <ul class="divide-y divide-border">
                <For each={group.entries}>
                  {(entry) => (
                    <li>
                      <a
                        class="flex min-h-10 min-w-0 items-center gap-2 px-3 py-2 text-sm text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                        href={props.eventHref(entry.name)}
                      >
                        <Show when={entry.when !== ""}>
                          <span class="shrink-0 text-xs text-muted-foreground tabular-nums">
                            {entry.when}
                          </span>
                        </Show>
                        <span class="min-w-0 truncate">{entry.label}</span>
                        <Show when={entry.multiDay}>
                          <span class="ms-auto shrink-0 text-xs text-muted-foreground">
                            ↔
                          </span>
                        </Show>
                      </a>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          )}
        </For>
      </Show>
    </div>
  );
}
