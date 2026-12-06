
/**
 * The 12-column dashboard surface: one absolutely positioned tile per widget,
 * the pointer gestures that move and resize it, and the board height.
 *
 * Geometry is the only inline style in the Desk that is data-dependent: a box
 * "starts at column 3 and measures 4×2" cannot be a Tailwind class, and dynamic
 * class names do not survive the purge. Colours still arrive as `var(--token)`
 * custom properties (`--ferris-tile-*`), never as literals, and the motion lives
 * in `.ferris-dashboard-tile` (`components.css`).
 *
 * The gesture arithmetic mirrors `views/dashboard/card.rs`: a pointer delta is
 * divided by the tile's own column width and by the board's row step, rounded,
 * then clamped by the contract's `COLUMN`/`MAX_ROWS`/definition minimum. Drag
 * is not the only path: every tile carries four move buttons and its settings
 * panel edits width/height, so a keyboard user can do the same thing.
 */

import { createMemo, createSignal, For, Show, type Accessor } from "solid-js";

import { Button } from "@/components/ui/button";
import { Icon } from "@/app/icons";
import { st, t, tOr } from "@/app/text";
import {
  boardHeight,
  CELL_HEIGHT_PX,
  COLUMN,
  MAX_ROWS,
  maxSpanFrom,
  ownsSurface,
  placementOf,
  resolveSizing,
  sizingFor,
  tileStyle,
  tileVars,
  widgetStyle,
  type AppUi,
  type Placement,
  type WidgetInstance,
} from "@/lib/dashboard";
import { WidgetHost } from "./WidgetHost";

interface ActiveDrag {
  id: string;
  gesture: "move" | "resize";
  originX: number;
  originY: number;
  start: Placement;
  cellW: number;
  rowStep: number;
  minSpan: number;
  minRows: number;
  maxRow: number;
}

export interface DashboardBoardProps {
  apps: AppUi[];
  owner: string;
  instances: Accessor<WidgetInstance[]>;
  gap: Accessor<number>;
  columns: Accessor<number>;
  rowHeight: Accessor<number>;
  editing: Accessor<boolean>;
  boardVars: Accessor<string>;
  selectedId: Accessor<string | null>;
  refresh: Accessor<number>;
  onSelect: (id: string | null) => void;
  onRemove: (id: string) => void;
  onPlace: (id: string, placement: Placement) => void;
}

export function DashboardBoard(props: DashboardBoardProps) {
  const [preview, setPreview] = createSignal<{ id: string; placement: Placement } | null>(null);
  const [dragging, setDragging] = createSignal<ActiveDrag | null>(null);
  const [dragOffset, setDragOffset] = createSignal<{ x: number; y: number }>({ x: 0, y: 0 });

  const ids = createMemo(() => props.instances().map((widget) => widget.id));

  const endRows = createMemo(() => {
    const boxes = props.instances().map((widget) => {
      const sizing = sizingFor(props.apps, props.owner, widget.widget);
      const box = placementOf(widget, sizing, props.columns());
      return box.row + box.rows;
    });
    const inFlight = preview();
    const previewEnd =
      inFlight === null ? 0 : inFlight.placement.row + inFlight.placement.rows;
    return Math.max(0, ...boxes, previewEnd);
  });

  const frameStyle = createMemo(() => `height: 100%; min-height: ${boardHeight(endRows(), props.gap()).replace('height: ', '')}`);

  // Commit a keyboard nudge through the same normalize path as a pointer drop.
  const nudge = (widget: WidgetInstance, dx: number, dy: number): void => {
    const sizing = sizingFor(props.apps, props.owner, widget.widget);
    const placed = placementOf(widget, sizing, props.columns());
    const col = Math.min(Math.max(placed.col + dx, 0), Math.max(props.columns() - placed.span, 0));
    const row = Math.max(placed.row + dy, 0);
    props.onPlace(widget.id, { ...placed, col, row });
  };

  return (
    <div class="ferris-dashboard-board min-h-0 flex-1" style={props.boardVars()}>
      <div class="relative min-w-0" style={frameStyle()}>
        {/* Grid backdrop shown while dragging for visual feedback. */}
        <Show when={dragging() !== null}>
          <div
            class="pointer-events-none absolute inset-0 z-0 opacity-30"
            style={{
              "background-image":
                "linear-gradient(to right, var(--border) 1px, transparent 1px), linear-gradient(to bottom, var(--border) 1px, transparent 1px)",
              "background-size": "calc(100% / 12) 40px",
            }}
            aria-hidden="true"
          />
        </Show>
        <For each={ids()}>
          {(id) => (
            <DashboardTile
              id={id}
              apps={props.apps}
              owner={props.owner}
              instances={props.instances}
              gap={props.gap}
              columns={props.columns}
              rowHeight={props.rowHeight}
              editing={props.editing}
              selectedId={props.selectedId}
              refresh={props.refresh}
              preview={preview}
              setPreview={setPreview}
              dragging={dragging}
              setDragging={setDragging}
              dragOffset={dragOffset}
              setDragOffset={setDragOffset}
              onSelect={props.onSelect}
              onRemove={props.onRemove}
              onPlace={props.onPlace}
              onNudge={nudge}
            />
          )}
        </For>
      </div>
    </div>
  );
}

interface TileProps {
  id: string;
  apps: AppUi[];
  owner: string;
  instances: Accessor<WidgetInstance[]>;
  gap: Accessor<number>;
  columns: Accessor<number>;
  rowHeight: Accessor<number>;
  editing: Accessor<boolean>;
  selectedId: Accessor<string | null>;
  refresh: Accessor<number>;
  preview: Accessor<{ id: string; placement: Placement } | null>;
  setPreview: (value: { id: string; placement: Placement } | null) => void;
  dragging: Accessor<ActiveDrag | null>;
  setDragging: (value: ActiveDrag | null) => void;
  dragOffset: Accessor<{ x: number; y: number }>;
  setDragOffset: (value: { x: number; y: number }) => void;
  onSelect: (id: string | null) => void;
  onRemove: (id: string) => void;
  onPlace: (id: string, placement: Placement) => void;
  onNudge: (widget: WidgetInstance, dx: number, dy: number) => void;
}

function DashboardTile(props: TileProps) {
  let tileRef: HTMLDivElement | undefined;

  const widget = createMemo(() => props.instances().find((entry) => entry.id === props.id));
  const sizing = createMemo(() => {
    const current = widget();
    return current === undefined
      ? resolveSizing("")
      : sizingFor(props.apps, props.owner, current.widget);
  });
  const placed = createMemo(() => {
    const current = widget();
    return current === undefined
      ? { col: 0, row: 0, span: 1, rows: 1 }
      : placementOf(current, sizing(), props.columns());
  });
  const shown = createMemo(() => {
    const inFlight = props.preview();
    return inFlight !== null && inFlight.id === props.id ? inFlight.placement : placed();
  });
  const appearance = createMemo(() => {
    const current = widget();
    return current === undefined ? {} : widgetStyle(props.apps, props.owner, current);
  });
  const boxStyle = createMemo(() => {
    const geometry = tileStyle(shown(), props.gap(), props.columns(), props.rowHeight());
    const vars = tileVars(appearance());
    const base = vars === "" ? geometry : `${geometry} ${vars}`;
    return base;
  });

  const begin = (gesture: "move" | "resize", event: PointerEvent): void => {
    if (!props.editing() || tileRef === undefined) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    tileRef.setPointerCapture(event.pointerId);
    const start = placed();
    const rect = tileRef.getBoundingClientRect();
    const min = sizing().min;
    const boardRect = tileRef.parentElement?.getBoundingClientRect();
    const boardH = boardRect?.height ?? window.innerHeight;
    const maxRow = Math.max(0, Math.floor(boardH / (props.rowHeight() + props.gap())) - start.rows);
    props.setDragging({
      id: props.id,
      gesture,
      originX: event.clientX,
      originY: event.clientY,
      start,
      cellW: rect.width / Math.max(start.span, 1) || 64,
      rowStep: props.rowHeight() + props.gap(),
      minSpan: min.span,
      minRows: min.rows,
      maxRow,
    });
    props.setPreview(null);
    props.setDragOffset({ x: 0, y: 0 });
  };

  const onMove = (event: PointerEvent): void => {
    const drag = props.dragging();
    if (drag === null || drag.id !== props.id) {
      return;
    }
    const dCols = Math.round((event.clientX - drag.originX) / drag.cellW);
    const dRows = Math.round((event.clientY - drag.originY) / drag.rowStep);
    const next =
      drag.gesture === "move"
        ? {
            col: Math.min(Math.max(drag.start.col + dCols, 0), Math.max(props.columns() - drag.start.span, 0)),
            row: Math.min(Math.max(drag.start.row + dRows, 0), drag.maxRow),
            span: drag.start.span,
            rows: drag.start.rows,
          }
        : {
            col: drag.start.col,
            row: drag.start.row,
            span: Math.min(
              Math.max(drag.start.span + dCols, drag.minSpan),
              Math.max(maxSpanFrom(drag.start.col, props.columns()), drag.minSpan),
            ),
            rows: Math.min(Math.max(drag.start.rows + dRows, drag.minRows), MAX_ROWS),
          };
    props.setPreview({ id: props.id, placement: next });
  };

  const onUp = (event: PointerEvent): void => {
    const drag = props.dragging();
    if (drag === null || drag.id !== props.id) {
      return;
    }
    try {
      tileRef?.releasePointerCapture(event.pointerId);
    } catch {
      // A lost capture already released it; the drop below is still valid.
    }
    props.setDragging(null);
    props.setDragOffset({ x: 0, y: 0 });
    const inFlight = props.preview();
    props.setPreview(null);
    if (inFlight !== null && inFlight.id === props.id) {
      // Check collision: if the target cell overlaps another tile, revert.
      const target = inFlight.placement;
      const occupied = props.instances().some((w) => {
        if (w.id === props.id) return false;
        const otherSizing = sizingFor(props.apps, props.owner, w.widget);
        const other = placementOf(w, otherSizing, props.columns());
        const colOverlap = target.col < other.col + other.span && target.col + target.span > other.col;
        const rowOverlap = target.row < other.row + other.rows && target.row + target.rows > other.row;
        return colOverlap && rowOverlap;
      });
      if (!occupied) {
        props.onPlace(props.id, inFlight.placement);
      }
    }
  };

  const moveBy = (dx: number, dy: number): void => {
    const current = widget();
    if (current !== undefined) {
      props.onNudge(current, dx, dy);
    }
  };

  /**
   * Arrow keys move the tile; Shift+arrows resize it. Only the tile itself
   * receives them, so the chrome's own controls keep their native keyboard
   * behaviour. This is the keyboard twin of the drag/resize gesture: the same
   * clamps and the same `onPlace` path, never a second geometry rule.
   */
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!props.editing() || event.target !== event.currentTarget) {
      return;
    }
    const current = widget();
    if (current === undefined) {
      return;
    }
    const currentPlacement = placed();
    const min = sizing().min;
    let next: Placement | null = null;
    switch (event.key) {
      case "ArrowLeft":
        next = event.shiftKey
          ? {
              ...currentPlacement,
              span: Math.max(currentPlacement.span - 1, min.span),
            }
          : {
              ...currentPlacement,
              col: Math.max(currentPlacement.col - 1, 0),
            };
        break;
      case "ArrowRight":
        next = event.shiftKey
          ? {
              ...currentPlacement,
              span: Math.min(currentPlacement.span + 1, Math.max(maxSpanFrom(currentPlacement.col, props.columns()), min.span)),
            }
          : {
              ...currentPlacement,
              col: Math.min(currentPlacement.col + 1, Math.max(props.columns() - currentPlacement.span, 0)),
            };
        break;
      case "ArrowUp":
        next = event.shiftKey
          ? { ...currentPlacement, rows: Math.max(currentPlacement.rows - 1, min.rows) }
          : { ...currentPlacement, row: Math.max(currentPlacement.row - 1, 0) };
        break;
      case "ArrowDown":
        next = event.shiftKey
          ? { ...currentPlacement, rows: Math.min(currentPlacement.rows + 1, MAX_ROWS) }
          : { ...currentPlacement, row: currentPlacement.row + 1 };
        break;
      default:
        return;
    }
    if (next === null) {
      return;
    }
    event.preventDefault();
    props.onPlace(props.id, next);
  };

  const title = createMemo(() => {
    const current = widget();
    if (current === undefined) {
      return "";
    }
    const def = props.apps
      .flatMap((app) => app.widgets.map((entry) => ({ owner: app.owner, def: entry })))
      .find((entry) => `${entry.owner}.${entry.def.name}` === current.widget);
    return current.label ?? def?.def.label ?? current.widget;
  });

  return (
    <div
      ref={(node) => (tileRef = node)}
      role="group"
      aria-label={title()}
      aria-current={props.selectedId() === props.id && props.editing() ? "true" : undefined}
      aria-keyshortcuts={
        props.editing() ? "ArrowLeft ArrowRight ArrowUp ArrowDown" : undefined
      }
      tabindex={props.editing() ? 0 : undefined}
      class={["ferris-dashboard-tile group/tile absolute flex min-w-0 flex-col overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", {
        "ferris-dashboard-tile--editing": props.editing(),
        "ring-2 ring-ring": props.selectedId() === props.id && props.editing(),
      }]}
      style={boxStyle()}
      data-dragging={props.dragging()?.id === props.id ? "true" : undefined}
      data-surface={ownsSurface(appearance()) ? "true" : undefined}
      onKeyDown={onKeyDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onLostPointerCapture={() => {
        if (props.dragging()?.id === props.id) {
          props.setDragging(null);
          props.setPreview(null);
        }
      }}
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      <Show when={props.editing() && widget() !== undefined}>
        <div
          class="ferris-dashboard-tile__chrome flex shrink-0 items-center gap-0.5 border-b px-1 py-0.5"
          onClick={(event) => event.stopPropagation()}
        >
          <span
            class="flex cursor-grab touch-none items-center rounded px-0.5 text-muted-foreground active:cursor-grabbing"
            aria-hidden="true"
            title={tOr("views.dashboard.drag_widget", "Drag widget")}
            onPointerDown={(event) => begin("move", event)}
          >
            <span>⠿</span>
          </span>
          <span class="min-w-0 flex-1 truncate px-1 text-[0.7rem] text-muted-foreground">
            <code>{widget()?.widget ?? ""}</code>
          </span>
          <span class="flex items-center" role="group" aria-label={t("views.dashboard.edit")}>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={tOr("views.dashboard.move_left", "Move widget left")}
              title={tOr("views.dashboard.move_left", "Move widget left")}
              onClick={() => moveBy(-1, 0)}
            >
              <span aria-hidden="true">←</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={tOr("views.dashboard.move_up", "Move widget up")}
              title={tOr("views.dashboard.move_up", "Move widget up")}
              onClick={() => moveBy(0, -1)}
            >
              <span aria-hidden="true">↑</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={tOr("views.dashboard.move_down", "Move widget down")}
              title={tOr("views.dashboard.move_down", "Move widget down")}
              onClick={() => moveBy(0, 1)}
            >
              <span aria-hidden="true">↓</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={tOr("views.dashboard.move_right", "Move widget right")}
              title={tOr("views.dashboard.move_right", "Move widget right")}
              onClick={() => moveBy(1, 0)}
            >
              <span aria-hidden="true">→</span>
            </Button>
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("views.dashboard.widget_settings")}
            title={t("views.dashboard.settings")}
            onClick={() => props.onSelect(props.id)}
          >
            <Icon name="settings" class="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("views.dashboard.remove_widget")}
            title={t("views.dashboard.remove")}
            onClick={() => props.onRemove(props.id)}
          >
            <Icon name="x" class="size-3.5" />
          </Button>
        </div>
      </Show>

      <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
        <Show
          when={widget()}
          fallback={<div class="h-full min-w-0" aria-hidden="true" />}
        >
          {(current) => (
            <WidgetHost
              apps={props.apps}
              defaultOwner={props.owner}
              reference={current().widget}
              instanceId={current().id}
              label={current().label}
              showTitle={current().show_title}
              subtitle={current().subtitle}
              showSubtitle={current().show_subtitle}
              params={current().params}
              refresh={props.refresh()}
            />
          )}
        </Show>
      </div>

      <Show when={props.editing()}>
        <button
          type="button"
          class="ferris-dashboard-tile__resize absolute right-0 bottom-0 size-4 cursor-nwse-resize touch-none rounded-tl-sm text-muted-foreground opacity-0 transition-opacity focus-visible:opacity-100 group-hover/tile:opacity-100"
          aria-label={t("views.dashboard.resize_widget")}
          onPointerDown={(event) => begin("resize", event)}
          onClick={(event) => event.stopPropagation()}
        >
          <span aria-hidden="true" class="text-[0.65rem]">
            ◢
          </span>
        </button>
      </Show>
      <Show when={widget() === undefined}>
        <span class="sr-only">{st("common.loading")}</span>
      </Show>
    </div>
  );
}
