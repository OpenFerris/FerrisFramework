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
import { st, t } from "@/app/text";
import {
  CELL_HEIGHT_PX,
  COLUMN,
  MAX_ROWS,
  maxSpanFrom,
  ownsSurface,
  placementOf,
  resolveSizing,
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
}

export interface DashboardBoardProps {
  apps: AppUi[];
  owner: string;
  instances: Accessor<WidgetInstance[]>;
  gap: Accessor<number>;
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

  const ids = createMemo(() => props.instances().map((widget) => widget.id));

  const endRows = createMemo(() => {
    const boxes = props.instances().map((widget) => {
      const sizing = resolveSizing(
        "",
        widget.span === undefined ? undefined : { span: widget.span, rows: widget.rows ?? 3 },
      );
      const box = placementOf(widget, sizing);
      return box.row + box.rows;
    });
    const inFlight = preview();
    const previewEnd =
      inFlight === null ? 0 : inFlight.placement.row + inFlight.placement.rows;
    return Math.max(0, ...boxes, previewEnd);
  });

  const frameStyle = createMemo(
    () =>
      `height: calc(${Math.max(endRows(), 1)} * ${CELL_HEIGHT_PX + props.gap()}px - ${props.gap()}px);`,
  );

  // Commit a keyboard nudge through the same normalize path as a pointer drop.
  const nudge = (widget: WidgetInstance, dx: number, dy: number): void => {
    const sizing = resolveSizing(
      "",
      widget.span === undefined ? undefined : { span: widget.span, rows: widget.rows ?? 3 },
    );
    const placed = placementOf(widget, sizing);
    const col = Math.min(Math.max(placed.col + dx, 0), Math.max(COLUMN - placed.span, 0));
    const row = Math.max(placed.row + dy, 0);
    props.onPlace(widget.id, { ...placed, col, row });
  };

  return (
    <div class="ferris-dashboard-board min-h-0 flex-1" style={props.boardVars()}>
      <div class="relative min-w-0" style={frameStyle()}>
        <For each={ids()}>
          {(id) => (
            <DashboardTile
              id={id}
              apps={props.apps}
              owner={props.owner}
              instances={props.instances}
              gap={props.gap}
              editing={props.editing}
              selectedId={props.selectedId}
              refresh={props.refresh}
              preview={preview}
              setPreview={setPreview}
              dragging={dragging}
              setDragging={setDragging}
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
  editing: Accessor<boolean>;
  selectedId: Accessor<string | null>;
  refresh: Accessor<number>;
  preview: Accessor<{ id: string; placement: Placement } | null>;
  setPreview: (value: { id: string; placement: Placement } | null) => void;
  dragging: Accessor<ActiveDrag | null>;
  setDragging: (value: ActiveDrag | null) => void;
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
    return resolveSizing(
      "",
      current?.span === undefined
        ? undefined
        : { span: current.span, rows: current.rows ?? 3 },
    );
  });
  const placed = createMemo(() => {
    const current = widget();
    return current === undefined
      ? { col: 0, row: 0, span: 1, rows: 1 }
      : placementOf(current, sizing());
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
    const geometry = tileStyle(shown(), props.gap());
    const vars = tileVars(appearance());
    return vars === "" ? geometry : `${geometry} ${vars}`;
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
    props.setDragging({
      id: props.id,
      gesture,
      originX: event.clientX,
      originY: event.clientY,
      start,
      cellW: rect.width / Math.max(start.span, 1) || 64,
      rowStep: CELL_HEIGHT_PX + props.gap(),
      minSpan: min.span,
      minRows: min.rows,
    });
    props.setPreview(null);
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
            col: Math.min(Math.max(drag.start.col + dCols, 0), Math.max(COLUMN - drag.start.span, 0)),
            row: Math.max(drag.start.row + dRows, 0),
            span: drag.start.span,
            rows: drag.start.rows,
          }
        : {
            col: drag.start.col,
            row: drag.start.row,
            span: Math.min(
              Math.max(drag.start.span + dCols, drag.minSpan),
              Math.max(maxSpanFrom(drag.start.col), drag.minSpan),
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
    const inFlight = props.preview();
    props.setPreview(null);
    if (inFlight !== null && inFlight.id === props.id) {
      props.onPlace(props.id, inFlight.placement);
    }
  };

  const moveBy = (dx: number, dy: number): void => {
    const current = widget();
    if (current !== undefined) {
      props.onNudge(current, dx, dy);
    }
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
      class="ferris-dashboard-tile group/tile absolute flex min-w-0 flex-col overflow-hidden"
      classList={{
        "ferris-dashboard-tile--editing": props.editing(),
        "ring-2 ring-ring": props.selectedId() === props.id && props.editing(),
      }}
      style={boxStyle()}
      data-dragging={props.dragging()?.id === props.id ? "true" : undefined}
      data-surface={ownsSurface(appearance()) ? "true" : undefined}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onLostPointerCapture={() => {
        if (props.dragging()?.id === props.id) {
          props.setDragging(null);
          props.setPreview(null);
        }
      }}
      onClick={() => {
        if (props.editing()) {
          props.onSelect(props.id);
        }
      }}
    >
      <Show when={props.editing() && widget() !== undefined}>
        <div
          class="ferris-dashboard-tile__chrome flex shrink-0 items-center gap-0.5 border-b px-1 py-0.5"
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            class="flex cursor-grab touch-none items-center rounded px-0.5 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
            aria-label={t("views.dashboard.resize_widget")}
            title={t("views.dashboard.resize_widget")}
            onPointerDown={(event) => begin("move", event)}
          >
            <span aria-hidden="true">⠿</span>
          </button>
          <span class="min-w-0 flex-1 truncate px-1 text-[0.7rem] text-muted-foreground">
            <code>{widget()?.widget ?? ""}</code>
          </span>
          <span class="flex items-center" role="group" aria-label={t("views.dashboard.edit")}>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Move widget left"
              title="Move left"
              onClick={() => moveBy(-1, 0)}
            >
              <span aria-hidden="true">←</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Move widget up"
              title="Move up"
              onClick={() => moveBy(0, -1)}
            >
              <span aria-hidden="true">↑</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Move widget down"
              title="Move down"
              onClick={() => moveBy(0, 1)}
            >
              <span aria-hidden="true">↓</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Move widget right"
              title="Move right"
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
