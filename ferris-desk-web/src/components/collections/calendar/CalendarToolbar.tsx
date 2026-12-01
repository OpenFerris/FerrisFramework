
import { ariaBool } from "@/lib/aria";
/**
 * The calendar's navigation: heading, previous/next period, today and the
 * month/week scale.
 *
 * The Desk offers two scales (there is no day scale), so the switch is a
 * two-button `role="group"` with `aria-pressed`, not a select.
 */

import { tOr } from "@/app/text";
import { Icon } from "@/app/icons";
import { Button } from "@/components/ui/button";
import type { CalendarScale } from "@/lib/collection-calendar";

export interface CalendarToolbarProps {
  heading: string;
  scale: CalendarScale;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onScale: (scale: CalendarScale) => void;
}

export function CalendarToolbar(props: CalendarToolbarProps) {
  return (
    <div class="flex flex-wrap items-center gap-2">
      <span class="text-sm font-medium text-foreground" data-name="CalendarHeading" aria-live="polite">
        {props.heading}
      </span>
      <div class="ms-auto flex flex-wrap items-center gap-1">
        <Button
          variant="outline"
          size="icon-sm"
          class="max-md:size-10"
          aria-label={tOr("views.calendar.prev_period", "Previous period")}
          onClick={() => props.onPrev()}
        >
          <Icon name="chevron-right" class="size-4 rotate-180" />
        </Button>
        <Button variant="outline" size="sm" class="max-md:h-10" onClick={() => props.onToday()}>
          {tOr("views.calendar.today", "Today")}
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          class="max-md:size-10"
          aria-label={tOr("views.calendar.next_period", "Next period")}
          onClick={() => props.onNext()}
        >
          <Icon name="chevron-right" class="size-4" />
        </Button>
        <div
          class="ms-1 flex items-center rounded-md border border-border p-0.5"
          role="group"
          aria-label={tOr("views.calendar.scale_aria", "Calendar scale")}
        >
          <Button
            variant={props.scale === "month" ? "secondary" : "ghost"}
            size="sm"
            class="max-md:h-10"
            aria-pressed={ariaBool(props.scale === "month")}
            onClick={() => props.onScale("month")}
          >
            {tOr("views.calendar.month", "Month")}
          </Button>
          <Button
            variant={props.scale === "week" ? "secondary" : "ghost"}
            size="sm"
            class="max-md:h-10"
            aria-pressed={ariaBool(props.scale === "week")}
            onClick={() => props.onScale("week")}
          >
            {tOr("views.calendar.week", "Week")}
          </Button>
        </div>
      </div>
    </div>
  );
}
