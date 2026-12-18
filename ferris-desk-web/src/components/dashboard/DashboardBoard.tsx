/**
 * The dashboard surface: one absolutely positioned tile per widget, the pointer
 * gestures that move and resize it, and the fixed logical stage it draws on.
 *
 * The board is one of two fixed stages (64 × 36 desktop at 1280 × 720, 36 × 64
 * mobile at 360 × 640). The stage fills the board's width, so 720p, 1080p and
 * 1440p show the same layout at different scales; when the scaled stage is
 * taller than the view, the board scrolls vertically instead of shrinking. A
 * widget that does not fit the stage is not rendered, and the stage is never
 * moved or resized to make it fit.
 *
 * Geometry is the only inline style in the Desk that is data-dependent: a box
 * "starts at column 3 and measures 4×2" cannot be a Tailwind class, and dynamic
 * class names do not survive the purge. Colours still arrive as `var(--token)`
 * custom properties (`--ferris-tile-*`), never as literals, and the motion lives
 * in `.ferris-dashboard-tile` (`components.css`).
 *
 * A `host.container` tile paints a nested `DashboardTile` grid inside its own
 * box; the tile component owns that recursion and the gesture arithmetic at
 * both levels, while the board owns the single scale and drag session.
 */

import { createMemo, createSignal, For, onSettled } from "solid-js";

import {
  cellPx,
  placementOf,
  sizingFor,
  type AppUi,
  type Placement,
  type Stage,
  type WidgetInstance,
} from "@/lib/dashboard";
import { DashboardTile, type ActiveDrag } from "./DashboardTile";

export interface DashboardBoardProps {
  apps: AppUi[];
  owner: string;
  stage: Stage;
  instances: () => WidgetInstance[];
  editing: () => boolean;
  boardVars: () => string;
  selectedId: () => string | null;
  refresh: () => number;
  documentData?: Record<string, unknown> | null;
  onSelect: (id: string | null) => void;
  onRemove: (id: string) => void;
  onPlace: (id: string, placement: Placement) => void;
}

export function DashboardBoard(props: DashboardBoardProps) {
  const [preview, setPreview] = createSignal<{ id: string; placement: Placement } | null>(null);
  const [dragging, setDragging] = createSignal<ActiveDrag | null>(null);
  const [board, setBoard] = createSignal({ width: 0, height: 0 });

  let boardRef: HTMLDivElement | undefined;
  onSettled(() => {
    if (boardRef === undefined) {
      return;
    }
    const measure = (): void => {
      if (boardRef !== undefined) {
        const computed = getComputedStyle(boardRef);
        const width =
          boardRef.clientWidth -
          parseFloat(computed.paddingLeft) -
          parseFloat(computed.paddingRight);
        const height =
          boardRef.clientHeight -
          parseFloat(computed.paddingTop) -
          parseFloat(computed.paddingBottom);
        setBoard({ width: Math.max(0, width), height: Math.max(0, height) });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(boardRef);
    return () => observer.disconnect();
  });

  /** The instances that fit the fixed stage; the rest are not rendered. */
  const rendered = createMemo(() =>
    props.instances().filter((widget) => {
      const sizing = sizingFor(props.apps, props.owner, widget.widget, props.stage);
      const span = widget.span ?? sizing.size.span;
      const rows = widget.rows ?? sizing.size.rows;
      const col = widget.col ?? 0;
      const row = widget.row ?? 0;
      return (
        span > 0 &&
        rows > 0 &&
        col >= 0 &&
        row >= 0 &&
        span <= props.stage.columns &&
        rows <= props.stage.rows &&
        col + span <= props.stage.columns &&
        row + rows <= props.stage.rows
      );
    }),
  );

  /**
   * The landscape stage fills the board's width: the cell pitch follows the
   * view, so a wider screen shows a bigger dashboard instead of shrinking it
   * to fit the height, and the board scrolls when it is taller than the view.
   *
   * The portrait stage is the phone canvas: scaling it to a desktop width
   * would blow the phone UI up 4–5×, so it also fits the view's height and is
   * never wider than the board.
   */
  const scale = createMemo(() => {
    const { width, height } = board();
    if (width <= 0 || height <= 0) {
      return 0;
    }
    const widthScale = width / props.stage.widthPx;
    const portrait = props.stage.heightPx > props.stage.widthPx;
    return portrait
      ? Math.min(widthScale, height / props.stage.heightPx)
      : widthScale;
  });

  /** Whether the scaled stage fits the view's height (it is centred then). */
  const fitsVertically = createMemo(() => {
    const { height } = board();
    return height <= 0 || props.stage.heightPx * scale() <= height + 0.5;
  });

  const drag = {
    preview,
    setPreview,
    dragging,
    setDragging,
  };

  return (
    <div
      ref={(node) => (boardRef = node)}
      class={`ferris-dashboard-board flex min-h-0 flex-1 justify-center ${
        fitsVertically() ? "items-center" : "items-start"
      }`}
      style={props.boardVars()}
      onClick={(event) => {
        if (props.editing() && event.target === event.currentTarget) {
          props.onSelect(null);
        }
      }}
    >
      {/* The wrapper owns the *scaled* size so the scroll container sees the
          real content height; the inner box keeps the logical stage size and
          is scaled from its top-left corner. */}
      <div
        class="relative shrink-0"
        style={
          scale() > 0
            ? `width: ${props.stage.widthPx * scale()}px; height: ${props.stage.heightPx * scale()}px;`
            : "width: 0; height: 0;"
        }
      >
        <div
          class="absolute left-0 top-0 origin-top-left"
          style={`width: ${props.stage.widthPx}px; height: ${props.stage.heightPx}px; transform: scale(${scale()});`}
          onClick={(event) => {
            if (props.editing() && event.target === event.currentTarget) {
              props.onSelect(null);
            }
          }}
        >
          <For each={rendered()}>
            {(widget) => (
              <DashboardTile
                apps={props.apps}
                owner={props.owner}
                id={widget.id}
                instance={() => props.instances().find((entry) => entry.id === widget.id)}
                stage={() => props.stage}
                nested={false}
                scale={scale}
                editing={props.editing}
                selectedId={props.selectedId}
                refresh={props.refresh}
                docData={props.documentData ?? null}
                drag={drag}
                onSelect={props.onSelect}
                onPlace={props.onPlace}
              />
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
