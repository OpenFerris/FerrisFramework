/**
 * The Gantt board: the axis and one row per placed document.
 *
 * Presentational only. The page owns the fetch, the metadata configuration, the
 * model (`barsAndTimeline` / `ganttScale`) and the write; this component paints
 * what the model says, maps a row to the form link and turns a pointer drag
 * into the two dates it proposes.
 *
 * The row is a two-column table row, not an absolutely positioned canvas: the
 * document cell and one timeline lane. The lane is a CSS grid of the zoom's
 * columns so the bar can span real cells — no pixel math for the bar, and the
 * axis below can use the same template. Geometry (`grid-template-columns`,
 * `grid-column`, a progress percentage) is inline because it depends on the
 * data; colour is never inline, only `.ferris-*`/token utilities.
 *
 * Editing: when the DocType grants `write`, the bar is a button that opens the
 * date dialog (the keyboard path, `GanttDialogs`), and it can be dragged to
 * move or edge-dragged to resize. Pointer movement is converted to whole days
 * from the lane's own scale (`laneWidth / timeline.days`), so the same drag
 * means the same days at every zoom. The drag only previews; the page writes
 * and reverts, and `lib/gantt` clamps the range so an edge never crosses the
 * opposite one.
 *
 * The Desk draws no dependency arrows: a drag is a date write, and an arrow
 * would imply ordering the model does not enforce. The predecessor is reported
 * on the row as "after X", exactly like `gantt_view.rs`.
 */

import { For, Show, createSignal } from "solid-js";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { tOr } from "@/app/text";
import {
  barSpan,
  dayParts,
  formatDay,
  moveRange,
  offsetsIn,
  resizeRange,
  sameRange,
  type GanttBar,
  type GanttRange,
  type GanttScale,
  type GanttTimeline,
  type GanttZoom,
} from "@/lib/gantt";
import { documentPath } from "@/lib/rows";
import { useWorkspaceRoute } from "@/app/workspace-route";
import { workspaceDocumentRoute } from "@/lib/modules";

/** Column width per zoom, in pixels. Also the keyboard's scroll step. */
const CELL_WIDTH: Record<GanttZoom, number> = { day: 28, week: 64, month: 120 };

const LABEL_WIDTH = "14rem";

/** Pointer travel, in pixels, below which a press is a click and not a drag. */
const DRAG_THRESHOLD = 3;

type DragMode = "move" | "start" | "end";

interface DragState {
  bar: GanttBar;
  mode: DragMode;
  /** Client x where the press started. */
  x: number;
  /** The bar's range when the press started. */
  range: GanttRange;
}

export interface GanttBoardProps {
  doctype: string;
  module: string;
  title: string;
  bars: readonly GanttBar[];
  timeline: GanttTimeline;
  scale: GanttScale;
  zoom: GanttZoom;
  loaded: number;
  total: number;
  /** The metadata grants `write`: the bars are editable. */
  editable: boolean;
  /** The document a write is in flight for. */
  busy: string | null;
  /** Open the date dialog for this bar. */
  onEdit: (bar: GanttBar) => void;
  /** Persist the range the drag proposed. */
  onChange: (bar: GanttBar, range: GanttRange) => void;
}

function monthLabel(month: number): string {
  return tOr(`views.common.month_short.${month}`, String(month));
}

function weekdayLabel(weekday: number): string {
  return tOr(`views.common.weekday.${weekday}`, String(weekday));
}

/** The axis label of one column: a weekday, a week start or a month. */
function cellLabels(
  timeline: GanttTimeline,
  scale: GanttScale,
  cell: GanttScale["cells"][number],
): { primary: string; secondary: string } {
  const first = dayParts(timeline.origin + cell.startDay);
  if (scale.zoom === "day") {
    // The axis is a long run of days; marking the first cell and every first
    // of month with the month name keeps the boundary visible without a second
    // header row.
    const startsMonth = cell.index === 0 || first.day === 1;
    return {
      primary: String(first.day),
      secondary: startsMonth ? monthLabel(first.month) : weekdayLabel(first.weekday),
    };
  }
  if (scale.zoom === "week") {
    return { primary: `${monthLabel(first.month)} ${first.day}`, secondary: "" };
  }
  return { primary: monthLabel(first.month), secondary: String(first.year) };
}

export function GanttBoard(props: GanttBoardProps) {
  const [hint, setHint] = createSignal(false);
  /** The range the current drag would write; `null` when nothing is dragged. */
  const [preview, setPreview] = createSignal<{ name: string; range: GanttRange } | null>(null);

  let scroller: HTMLDivElement | undefined;
  let drag: DragState | null = null;
  /** The press travelled far enough to be a drag rather than a click. */
  let travelled = false;
  /**
   * When the last drag committed a write. The click that closes a drag must not
   * also open the dialog; a comparison instead of a timer keeps it deterministic.
   */
  let committedAt = 0;

  const laneWidth = () => props.scale.cells.length * CELL_WIDTH[props.zoom];
  const gridTemplate = () => `repeat(${props.scale.cells.length}, ${CELL_WIDTH[props.zoom]}px)`;

  const rowTemplate = () => `${LABEL_WIDTH} ${laneWidth()}px`;

  /** Pixels one calendar day occupies in the current window and zoom. */
  const pxPerDay = () =>
    laneWidth() / Math.max(1, props.timeline.days);

  const workspace = useWorkspaceRoute();
  const barLink = (bar: GanttBar): string =>
    workspace === null
      ? documentPath(props.module, props.doctype, bar.name)
      : workspaceDocumentRoute(workspace.name, props.doctype, bar.name);

  const rangeText = (bar: GanttBar): string =>
    `${formatDay(props.timeline.origin + bar.start)} → ${formatDay(props.timeline.origin + bar.end)}`;

  const barLabel = (bar: GanttBar): string => {
    const range = rangeText(bar);
    const progress = bar.progress === null ? "" : `, ${bar.progress}%`;
    return `${bar.label}: ${range}${progress}`;
  };

  const editLabel = (bar: GanttBar): string =>
    tOr("views.gantt.dates_edit_aria", "Edit the dates of “{label}”: {range}", [
      ["label", bar.label],
      ["range", rangeText(bar)],
    ]);

  /** The columns the bar (or its drag preview) touches. */
  const spanOf = (bar: GanttBar) => {
    const current = preview();
    if (current !== null && current.name === bar.name) {
      return barSpan(offsetsIn(current.range, props.timeline), props.scale);
    }
    return barSpan(bar, props.scale);
  };

  const previewing = (bar: GanttBar): boolean => preview()?.name === bar.name;

  const canDrag = (bar: GanttBar): boolean =>
    props.editable && props.busy !== bar.name;

  const begin = (event: PointerEvent, bar: GanttBar, mode: DragMode) => {
    if (!canDrag(bar) || event.button !== 0) {
      return;
    }
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    target.setPointerCapture(event.pointerId);
    drag = {
      bar,
      mode,
      x: event.clientX,
      range: { start: bar.firstDay, end: bar.lastDay },
    };
    travelled = false;
    setHint(true);
    // A native text selection or the anchor's own gesture would fight the drag.
    event.preventDefault();
  };

  const advance = (event: PointerEvent) => {
    if (drag === null) {
      return;
    }
    if (Math.abs(event.clientX - drag.x) > DRAG_THRESHOLD) {
      travelled = true;
    }
    if (!travelled) {
      return;
    }
    const days = Math.round((event.clientX - drag.x) / pxPerDay());
    let next: GanttRange;
    if (drag.mode === "move") {
      next = moveRange(drag.range, days);
    } else if (drag.mode === "start") {
      next = resizeRange(drag.range, "start", drag.range.start + days);
    } else {
      next = resizeRange(drag.range, "end", drag.range.end + days);
    }
    setPreview({ name: drag.bar.name, range: next });
  };

  const finish = (event: PointerEvent) => {
    const state = drag;
    drag = null;
    if (state === null) {
      return;
    }
    const target = event.currentTarget;
    if (target instanceof HTMLElement && target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
    const current = preview();
    setPreview(null);
    if (!travelled || current === null || sameRange(current.range, state.range)) {
      return;
    }
    committedAt = Date.now();
    props.onChange(state.bar, current.range);
  };

  const cancel = (event: PointerEvent) => {
    drag = null;
    setPreview(null);
    const target = event.currentTarget;
    if (target instanceof HTMLElement && target.hasPointerCapture(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
  };

  // A click that followed a drag is the end of the gesture, not a request to
  // edit; only an untouched press opens the dialog.
  const activate = (bar: GanttBar) => {
    if (Date.now() - committedAt < 500) {
      return;
    }
    if (!canDrag(bar)) {
      return;
    }
    props.onEdit(bar);
  };

  // A wide timeline is a horizontal scroll surface. The region is focusable and
  // the arrow keys move one column, which is the keyboard path a mouse gets
  // from the scrollbar.
  const scrollByColumns = (columns: number) => {
    scroller?.scrollBy({ left: columns * CELL_WIDTH[props.zoom] });
  };

  const progressFill = (bar: GanttBar) => (
    <Show when={bar.progress !== null}>
      <span
        aria-hidden="true"
        class="block h-full bg-primary"
        style={{ width: `${bar.progress ?? 0}%` }}
      />
    </Show>
  );

  return (
    <section class="flex flex-col gap-2" aria-label={props.title}>
      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          {tOr("views.gantt.bars", "{shown} of {total} bars", [
            ["shown", String(props.bars.length)],
            ["total", String(props.total)],
          ])}
        </span>
        <Show when={props.total > props.loaded}>
          <Badge variant="warning" size="sm">
            {tOr("views.common.showing_first", "Showing the first {count}", [
              ["count", String(props.loaded)],
            ])}
          </Badge>
        </Show>
        <Show when={props.timeline.truncated}>
          <Badge variant="warning" size="sm">
            {tOr("views.gantt.window_truncated", "{days}-day window: bars are clipped", [
              ["days", String(props.timeline.days)],
            ])}
          </Badge>
        </Show>
        <Show when={props.editable}>
          <span>
            {tOr(
              "views.gantt.drag_hint",
              "Drag a bar to move it, its edges to change the dates, or press it to type them.",
            )}
          </span>
        </Show>
      </div>

      <div
        ref={(element) => (scroller = element)}
        class="overflow-x-auto rounded-xl border border-border focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        role="region"
        aria-label={`${props.title}: ${tOr("views.gantt.description", "Documents as bars between their dates.")}`}
        tabindex={0}
        onFocus={() => setHint(true)}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") {
            event.preventDefault();
            scrollByColumns(1);
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            scrollByColumns(-1);
          } else if (event.key === "Home") {
            event.preventDefault();
            scroller?.scrollTo({ left: 0 });
          } else if (event.key === "End") {
            event.preventDefault();
            scroller?.scrollTo({ left: scroller.scrollWidth });
          }
        }}
      >
        <div
          class="min-w-max"
          role="table"
          aria-label={tOr("views.gantt.timeline", "{title} timeline", [
            ["title", props.title],
          ])}
          aria-colcount={2}
          aria-rowcount={props.bars.length + 1}
        >
          <div role="rowgroup">
            <div
              role="row"
              class="grid items-end gap-2 border-b border-border px-2 pb-1 pt-2"
              style={{ "grid-template-columns": rowTemplate() }}
            >
              <div role="columnheader" class="text-xs font-medium text-muted-foreground">
                {tOr("views.gantt.document_column", "Document")}
              </div>
              <div
                role="columnheader"
                class="grid"
                style={{ "grid-template-columns": gridTemplate() }}
              >
                <For each={props.scale.cells}>
                  {(cell) => {
                    const labels = cellLabels(props.timeline, props.scale, cell);
                    return (
                      <div class="flex min-w-0 flex-col items-center truncate border-s border-border/60 px-0.5 text-[10px] leading-tight text-muted-foreground">
                        <span class="truncate">{labels.secondary}</span>
                        <span class="truncate font-medium text-foreground">{labels.primary}</span>
                      </div>
                    );
                  }}
                </For>
              </div>
            </div>
          </div>

          <div role="rowgroup">
            <For each={props.bars}>
              {(bar) => {
                const span = () => spanOf(bar);
                return (
                  <div
                    role="row"
                    data-document={bar.name}
                    class="grid items-center gap-2 border-b border-border/40 px-2 py-1 last:border-b-0"
                    style={{ "grid-template-columns": rowTemplate() }}
                  >
                    <div role="rowheader" class="min-w-0">
                      <a
                        href={barLink(bar)}
                        class="flex min-w-0 flex-col gap-0.5 rounded-sm focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      >
                        <span class="truncate text-sm font-medium text-foreground hover:underline">
                          {bar.label}
                        </span>
                        <span class="flex min-w-0 flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                          <span>{rangeText(bar)}</span>
                          <Show when={bar.progress !== null}>
                            <Badge variant="info" size="sm">
                              {bar.progress}%
                            </Badge>
                          </Show>
                          <Show when={bar.after !== null}>
                            <span class="min-w-0 truncate">
                              {tOr("views.gantt.after", "after {target}", [
                                ["target", bar.after ?? ""],
                              ])}
                            </span>
                          </Show>
                        </span>
                      </a>
                    </div>

                    <div role="cell" class="relative h-8">
                      <div class="grid h-full" style={{ "grid-template-columns": gridTemplate() }}>
                        <For each={props.scale.cells}>
                          {(cell) => (
                            <div
                              aria-hidden="true"
                              class="h-full border-s border-border/30 first:border-s-0"
                              data-cell={cell.index}
                            />
                          )}
                        </For>
                        <Show when={span()}>
                          {(range) => (
                            <div
                              data-name="GanttBar"
                              data-dragging={previewing(bar) ? "" : undefined}
                              class={`relative row-start-1 m-0.5 rounded-md ${
                                previewing(bar) ? "ring-1 ring-ring" : ""
                              }`}
                              style={{
                                "grid-row": "1",
                                "grid-column": `${range().from + 1} / ${range().to + 2}`,
                              }}
                            >
                              <Show
                                when={canDrag(bar)}
                                fallback={
                                  <a
                                    href={barLink(bar)}
                                    aria-label={barLabel(bar)}
                                    class="block h-full w-full overflow-hidden rounded-md bg-primary/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                                  >
                                    {progressFill(bar)}
                                  </a>
                                }
                              >
                                <button
                                  type="button"
                                  aria-label={editLabel(bar)}
                                  aria-busy={props.busy === bar.name ? "true" : undefined}
                                  class={`block h-full w-full cursor-grab touch-none overflow-hidden rounded-md text-start focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                                    previewing(bar) ? "bg-primary/60" : "bg-primary/40"
                                  }`}
                                  onPointerDown={(event) => begin(event, bar, "move")}
                                  onPointerMove={advance}
                                  onPointerUp={finish}
                                  onPointerCancel={cancel}
                                  onClick={() => activate(bar)}
                                >
                                  {progressFill(bar)}
                                </button>
                                <span
                                  aria-hidden="true"
                                  class="absolute inset-y-0 start-0 w-1.5 cursor-ew-resize touch-none hover:bg-foreground/20"
                                  onPointerDown={(event) => begin(event, bar, "start")}
                                  onPointerMove={advance}
                                  onPointerUp={finish}
                                  onPointerCancel={cancel}
                                />
                                <span
                                  aria-hidden="true"
                                  class="absolute inset-y-0 end-0 w-1.5 cursor-ew-resize touch-none hover:bg-foreground/20"
                                  onPointerDown={(event) => begin(event, bar, "end")}
                                  onPointerMove={advance}
                                  onPointerUp={finish}
                                  onPointerCancel={cancel}
                                />
                              </Show>
                            </div>
                          )}
                        </Show>
                      </div>
                    </div>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      </div>

      <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span aria-live="polite">
          {hint()
            ? tOr(
                "views.gantt.keyboard_hint",
                "Use the arrow keys to move along the timeline; Home and End jump to its edges.",
              )
            : ""}
        </span>
        <div class="flex gap-1">
          <Button
            size="sm"
            variant="ghost"
            class="max-md:h-10"
            onClick={() => scroller?.scrollTo({ left: 0 })}
          >
            {tOr("views.gantt.scroll_start", "Start")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            class="max-md:h-10"
            onClick={() => scroller?.scrollTo({ left: scroller.scrollWidth })}
          >
            {tOr("views.gantt.scroll_end", "End")}
          </Button>
        </div>
      </div>
    </section>
  );
}
