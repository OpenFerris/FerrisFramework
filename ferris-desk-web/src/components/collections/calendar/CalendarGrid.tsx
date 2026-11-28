
/**
 * The month (or week) grid.
 *
 * A real `<table>`: the weekday header is a row of `<th scope="col">`, every
 * day is a `<td>`, and the caption names the period. On phones the table is
 * hidden and the page renders `CalendarAgenda` instead; both read the same
 * `byDay` map, so they cannot disagree about what happened on a day.
 */

import { createMemo, For } from "solid-js";

import { tOr } from "@/app/text";
import {
  WEEKDAY_NAMES,
  weekdayKey,
  type CalendarEntry,
  type CalendarScale,
} from "@/lib/collection-calendar";

import { CalendarDayCell } from "./CalendarDayCell";

export interface CalendarGridProps {
  heading: string;
  days: string[];
  anchor: string;
  today: string;
  scale: CalendarScale;
  byDay: Map<string, CalendarEntry[]>;
  eventHref: (name: string) => string;
  createHref: (day: string) => string;
}

export function CalendarGrid(props: CalendarGridProps) {
  const weekdayName = (index: number): string =>
    tOr(weekdayKey(index), WEEKDAY_NAMES[index] ?? "");
  const weeks = createMemo(() => {
    const rows: string[][] = [];
    for (let index = 0; index < props.days.length; index += 7) {
      rows.push(props.days.slice(index, index + 7));
    }
    return rows;
  });

  return (
    <div class="hidden overflow-hidden rounded-lg border border-border bg-card sm:block">
      <table class="w-full table-fixed border-collapse" aria-label={props.heading}>
        <caption class="sr-only">{props.heading}</caption>
        <thead>
          <tr>
            <For each={[0, 1, 2, 3, 4, 5, 6]}>
              {(index) => (
                <th
                  scope="col"
                  class="border-b border-border bg-muted/40 px-1 py-2 text-center text-[11px] font-medium text-muted-foreground"
                  abbr={weekdayName(index)}
                >
                  <span aria-hidden="true">{weekdayName(index).slice(0, 1)}</span>
                  <span class="sr-only">{weekdayName(index)}</span>
                </th>
              )}
            </For>
          </tr>
        </thead>
        <tbody>
          <For each={weeks()}>
            {(week) => (
              <tr>
                <For each={week}>
                  {(day) => (
                    <CalendarDayCell
                      day={day}
                      anchor={props.anchor}
                      today={props.today}
                      cells={props.days.length}
                      entries={props.byDay.get(day) ?? []}
                      eventHref={props.eventHref}
                      createHref={props.createHref}
                    />
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
  );
}
