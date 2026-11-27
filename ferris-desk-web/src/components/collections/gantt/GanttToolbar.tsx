
import { ariaBool } from "@/lib/aria";
/**
 * Zoom and page actions for the Gantt view.
 *
 * The zoom is a pressed-button group (`aria-pressed`), not a `<select>`: three
 * options are faster to compare and the current one stays readable. The buttons
 * are labelled controls with a visible word, so the state is not colour-only.
 */


import { For } from "solid-js";

import { Button } from "@/components/ui/button";
import { tOr } from "@/app/text";
import { GANTT_ZOOMS, type GanttZoom } from "@/lib/gantt";

const ZOOM_LABELS: Record<GanttZoom, string> = {
  day: "views.gantt.zoom_day",
  week: "views.gantt.zoom_week",
  month: "views.gantt.zoom_month",
};

const ZOOM_FALLBACKS: Record<GanttZoom, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
};

export interface GanttToolbarProps {
  zoom: GanttZoom;
  newHref: string;
  busy: boolean;
  onZoom: (zoom: GanttZoom) => void;
  onReload: () => void;
}

export function GanttToolbar(props: GanttToolbarProps) {
  return (
    <div class="flex flex-wrap items-center gap-2">
      <div
        role="group"
        aria-label={tOr("views.gantt.zoom", "Zoom")}
        class="flex items-center gap-1 rounded-lg border border-border p-0.5"
      >
        <For each={GANTT_ZOOMS}>
          {(zoom) => (
            <Button
              size="sm"
              variant={props.zoom === zoom ? "secondary" : "ghost"}
              aria-pressed={ariaBool(props.zoom === zoom)}
              onClick={() => props.onZoom(zoom)}
            >
              {tOr(ZOOM_LABELS[zoom], ZOOM_FALLBACKS[zoom])}
            </Button>
          )}
        </For>
      </div>
      <Button variant="outline" size="sm" disabled={props.busy} onClick={() => props.onReload()}>
        {tOr("views.common.reload", "Reload")}
      </Button>
      <a
        class="ferris-button ferris-button--outline inline-flex h-8 items-center justify-center gap-2 rounded-md border px-3 text-sm font-medium"
        href={props.newHref}
      >
        {tOr("views.common.new", "New")}
      </a>
    </div>
  );
}
