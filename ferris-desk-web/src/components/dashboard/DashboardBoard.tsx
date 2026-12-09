
/**
 * The dashboard surface: one absolutely positioned tile per widget, the pointer
 * gestures that move and resize it, and the row height the board draws with.
 *
 * The board never scrolls and never grows past its box. The configured row
 * height is a ceiling: when the content would not fit, the rows compress until
 * it does, down to [`MIN_ROW_HEIGHT`]. Drag and the move buttons clamp to the
 * rows that fit, so a widget can never be pushed below the fold.
 *
 * Geometry is the only inline style in the Desk that is data-dependent: a box
 * "starts at column 3 and measures 4×2" cannot be a Tailwind class, and dynamic
 * class names do not survive the purge. Colours still arrive as `var(--token)`
 * custom properties (`--ferris-tile-*`), never as literals, and the motion lives
 * in `.ferris-dashboard-tile` (`components.css`).
 *
 * The gesture arithmetic mirrors `views/dashboard/card.rs`: a pointer delta is
 * divided by the tile's own column pitch and by the board's row step, rounded,
 * then clamped by the contract's `MAX_COLUMNS`/`MAX_ROWS`/definition minimum.
 * Drag is not the only path: every tile carries four move buttons and its
 * settings panel edits width/height, so a keyboard user can do the same thing.
 */

import { createMemo, createSignal, For, onSettled, Show, type Accessor } from "solid-js";

import { Button } from "@/components/ui/button";
import { Icon } from "@/app/icons";
import { st, t, tOr } from "@/app/text";
import {
  COLUMN,
  DEFAULT_GAP_PX,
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
  /** Column pitch in pixels: one cell plus the board gap. */
  colStep: number;
  rowStep: number;
  minSpan: number;
  minRows: number;
  maxRow: number;
}

export interface DashboardBoardProps {
  apps: AppUi[];
  owner: string;
  instances: Accessor<WidgetInstance[]>;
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
  const [board, setBoard] = createSignal({ width: 0, height: 0 });

  let boardRef: HTMLDivElement | undefined;
  onSettled(() => {
    if (boardRef === undefined) {
      return;
    }
    const measure = (): void => {
      if (boardRef !== undefined) {
        setBoard({ width: boardRef.clientWidth, height: boardRef.clientHeight });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(boardRef);
    return () => observer.disconnect();
  });

  const ids = createMemo(() => props.instances().map((widget) => widget.id));

  /** The natural cell of a full-width 48-column grid. */
  const naturalCell = createMemo(() => {
    const width = board().width;
    if (width <= 0) {
      return 0;
    }
    return Math.max(0, (width - DEFAULT_GAP_PX * (COLUMN - 1)) / COLUMN);
  });

  /**
   * The rows the committed content spans: the bottom edge of the lowest tile.
   * The preview in flight is excluded, so dragging never resizes the grid under
   * the user's hand.
   */
  const contentRows = createMemo(() => {
    const ends = props.instances().map((widget) => {
      const sizing = sizingFor(props.apps, props.owner, widget.widget);
      const box = placementOf(widget, sizing, COLUMN);
      return box.row + box.rows;
    });
    return Math.max(1, ...ends);
  });

  /**
   * The square cell size: the full width across 48 columns, shrunk only when
   * the content would not otherwise fit the board. Cells always stay square, so
   * a tile's height follows its row span; the whole dashboard is visible without
   * scrolling the page.
   */
  const cell = createMemo(() => {
    const natural = naturalCell();
    const height = board().height;
    if (natural <= 0) {
      return 0;
    }
    if (height <= 0) {
      return natural;
    }
    const rows = Math.max(contentRows(), 1);
    const fit = (height - DEFAULT_GAP_PX * (rows - 1)) / rows;
    return Math.max(1, Math.min(natural, fit));
  });

  /** The grid's rendered width; centred in the board when the cell shrank. */
  const gridWidth = createMemo(() => COLUMN * cell() + (COLUMN - 1) * DEFAULT_GAP_PX);

  /**
   * The rows that fit in the board's height at the square cell size. The board
   * never scrolls, so a tile is never dragged below the last visible row.
   */
  const visibleRows = createMemo(() => {
    const height = board().height;
    const size = cell();
    if (height <= 0 || size <= 0) {
      return MAX_ROWS;
    }
    return Math.max(1, Math.floor((height + DEFAULT_GAP_PX) / (size + DEFAULT_GAP_PX)));
  });

  // Commit a keyboard nudge through the same normalize path as a pointer drop.
  const nudge = (widget: WidgetInstance, dx: number, dy: number): void => {
    const sizing = sizingFor(props.apps, props.owner, widget.widget);
    const placed = placementOf(widget, sizing, COLUMN);
    const col = Math.min(Math.max(placed.col + dx, 0), Math.max(COLUMN - placed.span, 0));
    const maxRow = Math.max(visibleRows() - placed.rows, 0);
    const row = Math.min(Math.max(placed.row + dy, 0), maxRow);
    props.onPlace(widget.id, { ...placed, col, row });
  };

  return (
    <div
      ref={(node) => (boardRef = node)}
      class="ferris-dashboard-board min-h-0 flex-1"
      style={props.boardVars()}
    >
      <div
        class="relative mx-auto h-full min-w-0"
        style={gridWidth() > 0 ? `width: ${gridWidth()}px;` : undefined}
      >
        <For each={ids()}>
          {(id) => (
            <DashboardTile
              id={id}
              apps={props.apps}
              owner={props.owner}
              instances={props.instances}
              cell={cell}
              editing={props.editing}
              selectedId={props.selectedId}
              refresh={props.refresh}
              maxRows={visibleRows}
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
  /** Measured square cell size, in pixels. */
  cell: Accessor<number>;
  editing: Accessor<boolean>;
  selectedId: Accessor<string | null>;
  refresh: Accessor<number>;
  maxRows: Accessor<number>;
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
    if (current === undefined) {
      return { col: 0, row: 0, span: 1, rows: 1 };
    }
    const box = placementOf(current, sizing(), COLUMN);
    // The board never scrolls: a stored row past the visible grid is pulled up
    // so its bottom edge still lands on screen.
    const row = Math.min(box.row, Math.max(props.maxRows() - box.rows, 0));
    return { ...box, row };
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
    const geometry = tileStyle(shown(), DEFAULT_GAP_PX, props.cell());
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
    const min = sizing().min;
    // The board never scrolls: `maxRows` is the number of square rows that fit
    // on screen, so a tile can never be dragged below it.
    const maxRow = Math.max(0, props.maxRows() - start.rows);
    const step = props.cell() + DEFAULT_GAP_PX;
    props.setDragging({
      id: props.id,
      gesture,
      originX: event.clientX,
      originY: event.clientY,
      start,
      colStep: step || 1,
      rowStep: step || 1,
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
    const dCols = Math.round((event.clientX - drag.originX) / drag.colStep);
    const dRows = Math.round((event.clientY - drag.originY) / drag.rowStep);
    const next =
      drag.gesture === "move"
        ? {
            col: Math.min(Math.max(drag.start.col + dCols, 0), Math.max(COLUMN - drag.start.span, 0)),
            row: Math.min(Math.max(drag.start.row + dRows, 0), drag.maxRow),
            span: drag.start.span,
            rows: drag.start.rows,
          }
        : {
            col: drag.start.col,
            row: drag.start.row,
            span: Math.min(
              Math.max(drag.start.span + dCols, drag.minSpan),
              Math.max(maxSpanFrom(drag.start.col, COLUMN), drag.minSpan),
              COLUMN,
            ),
            rows: Math.min(
              Math.max(drag.start.rows + dRows, drag.minRows),
              Math.max(props.maxRows() - drag.start.row, drag.minRows),
              MAX_ROWS,
            ),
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
        const other = placementOf(w, otherSizing, COLUMN);
        const colOverlap = target.col < other.col + other.span && target.col + target.span > other.col;
        const rowOverlap = target.row < other.row + other.rows && target.row + target.rows > other.row;
        return colOverlap && rowOverlap;
      });
      if (!occupied) {
        props.onPlace(props.id, inFlight.placement);
      }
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
              span: Math.min(currentPlacement.span + 1, Math.max(maxSpanFrom(currentPlacement.col, COLUMN), min.span)),
            }
          : {
              ...currentPlacement,
              col: Math.min(currentPlacement.col + 1, Math.max(COLUMN - currentPlacement.span, 0)),
            };
        break;
      case "ArrowUp":
        next = event.shiftKey
          ? { ...currentPlacement, rows: Math.max(currentPlacement.rows - 1, min.rows) }
          : { ...currentPlacement, row: Math.max(currentPlacement.row - 1, 0) };
        break;
      case "ArrowDown":
        next = event.shiftKey
          ? {
              ...currentPlacement,
              rows: Math.min(
                currentPlacement.rows + 1,
                Math.max(props.maxRows() - currentPlacement.row, min.rows),
                MAX_ROWS,
              ),
            }
          : {
              ...currentPlacement,
              row: Math.min(
                currentPlacement.row + 1,
                Math.max(props.maxRows() - currentPlacement.rows, 0),
              ),
            };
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

          {/* A single-pointer alternative to dragging: one button per
              direction, clamped exactly like the keyboard arrows. */}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("views.dashboard.move_up")}
            title={t("views.dashboard.move_up")}
            onClick={() => {
              const current = widget();
              if (current !== undefined) {
                props.onNudge(current, 0, -1);
              }
            }}
          >
            <Icon name="chevron-up" class="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("views.dashboard.move_down")}
            title={t("views.dashboard.move_down")}
            onClick={() => {
              const current = widget();
              if (current !== undefined) {
                props.onNudge(current, 0, 1);
              }
            }}
          >
            <Icon name="chevron-down" class="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("views.dashboard.move_left")}
            title={t("views.dashboard.move_left")}
            onClick={() => {
              const current = widget();
              if (current !== undefined) {
                props.onNudge(current, -1, 0);
              }
            }}
          >
            <Icon name="chevron-left" class="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("views.dashboard.move_right")}
            title={t("views.dashboard.move_right")}
            onClick={() => {
              const current = widget();
              if (current !== undefined) {
                props.onNudge(current, 1, 0);
              }
            }}
          >
            <Icon name="chevron-right" class="size-3.5" />
          </Button>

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
