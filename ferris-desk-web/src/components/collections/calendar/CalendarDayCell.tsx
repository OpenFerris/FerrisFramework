
/**
 * One day of the calendar grid.
 *
 * The day number is a **link** that opens the new-document form with the date
 * pre-filled (`?<date_field>=YYYY-MM-DD`), which is the pointer *and* keyboard
 * path to "create on this day"; the whole cell is never a click target. Events
 * are links to their form. A day is labelled with its full date so a screen
 * reader hears "Monday 3 November 2026", not a bare "3".
 */


import { For, Show } from "solid-js";

import { tOr } from "@/app/text";
import {
  dayParts,
  insideMonth,
  longDay,
  MONTH_NAMES,
  monthKey,
  WEEKDAY_NAMES,
  weekdayIndex,
  weekdayKey,
  type CalendarEntry,
} from "@/lib/collection-calendar";

export interface CalendarDayCellProps {
  day: string;
  anchor: string;
  today: string;
  cells: number;
  entries: CalendarEntry[];
  eventHref: (name: string) => string;
  createHref: (day: string) => string;
}

const VISIBLE_EVENTS = 3;

export function CalendarDayCell(props: CalendarDayCellProps) {
  const monthName = (month: number): string =>
    tOr(monthKey(month), MONTH_NAMES[month - 1] ?? "");
  const dayNumber = () => dayParts(props.day)?.day ?? 0;
  const weekdayName = (index: number): string =>
    tOr(weekdayKey(index), WEEKDAY_NAMES[index] ?? "");
  const longLabel = () =>
    `${weekdayName(weekdayIndex(props.day))} ${longDay(props.day, monthName)}`;
  const isToday = () => props.today === props.day;
  const faded = () => props.cells > 7 && !insideMonth(props.day, props.anchor);
  const hidden = () => Math.max(0, props.entries.length - VISIBLE_EVENTS);

  return (
    <td
      class={["group relative h-24 min-w-0 border-b border-e border-border/60 p-1 align-top text-xs transition-colors duration-[var(--motion-base)] hover:bg-muted/30 motion-reduce:transition-none", {
        "opacity-50": faded(),
        "ring-2 ring-inset ring-ring/60": isToday(),
      }]}
      data-date={props.day}
      data-today={isToday() ? "true" : undefined}
    >
      <div class="flex items-center justify-between gap-1">
        <a
          href={props.createHref(props.day)}
          class={
            isToday()
              ? "flex size-6 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
              : "flex size-6 items-center justify-center rounded-full text-xs font-medium text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
          }
          aria-label={tOr("views.calendar.create_on", "Create a document on {date}", [
            ["date", longLabel()],
          ])}
          aria-current={isToday() ? "date" : undefined}
          title={longLabel()}
        >
          <span aria-hidden="true">{dayNumber()}</span>
        </a>
        <Show when={props.entries.length > 0}>
          <span class="text-[10px] text-muted-foreground tabular-nums" aria-hidden="true">
            {props.entries.length}
          </span>
        </Show>
      </div>

      <ul class="mt-1 flex min-w-0 flex-col gap-0.5">
        <For each={props.entries.slice(0, VISIBLE_EVENTS)}>
          {(entry) => (
            <li class="min-w-0">
              <a
                href={props.eventHref(entry.name)}
                class="flex min-w-0 items-baseline gap-1 rounded-sm px-1 py-0.5 text-[11px] text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
                title={`${entry.label}${entry.when === "" ? "" : ` · ${entry.when}`}`}
              >
                <Show when={entry.when !== ""}>
                  <span class="shrink-0 text-muted-foreground tabular-nums">{entry.when}</span>
                </Show>
                <span class="min-w-0 truncate">{entry.label}</span>
                <Show when={entry.multiDay}>
                  <span class="shrink-0 text-muted-foreground" aria-hidden="true">
                    ↔
                  </span>
                </Show>
              </a>
            </li>
          )}
        </For>
      </ul>

      <Show when={hidden() > 0}>
        <span class="mt-0.5 block px-1 text-[10px] text-muted-foreground">
          {tOr("views.calendar.more", "+{count} more", [["count", String(hidden())]])}
        </span>
      </Show>
    </td>
  );
}
