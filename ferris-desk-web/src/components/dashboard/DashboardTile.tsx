/**
 * One tile of a dashboard grid, recursively for the children of a
 * `host.container`.
 *
 * The tile owns the pointer/keyboard move-resize gesture, the absolute box and
 * the selected/editing chrome. A normal widget renders through `WidgetHost`; a
 * container instead paints its own heading and a relative inner grid whose
 * children are more `DashboardTile`s, each on the inner stage derived from the
 * container's placed span and rows. A child drag/resize only touches that
 * container's inner list; the shared drag signal carries the active instance id
 * so nested gestures never reach an ancestor tile.
 */

import { createMemo, For, Show, type Accessor } from "solid-js";

import { t, tOr } from "@/app/text";
import {
  CONTAINER_WIDGET,
  cellPx,
  innerStage,
  maxSpanFrom,
  nestedTileStyle,
  ownsSurface,
  placementOf,
  resolveRefIn,
  resolveSizing,
  sizingFor,
  tileStyle,
  tileVars,
  widgetStyle,
  type AppUi,
  type Placement,
  type Stage,
  type WidgetInstance,
} from "@/lib/dashboard";
import {
  WidgetHeader,
  WidgetHost,
  widgetHeaderInfo,
} from "./WidgetHost";
import { createVisibilityHidden } from "./use-visibility";
import { VISIBILITY_PARAM } from "./visibility-conditions";

export interface ActiveDrag {
  id: string;
  gesture: "move" | "resize";
  originX: number;
  originY: number;
  start: Placement;
  /** Rendered pixels per grid cell along each axis. */
  colStep: number;
  rowStep: number;
  minSpan: number;
  minRows: number;
}

export interface BoardDrag {
  preview: Accessor<{ id: string; placement: Placement } | null>;
  setPreview: (value: { id: string; placement: Placement } | null) => void;
  dragging: Accessor<ActiveDrag | null>;
  setDragging: (value: ActiveDrag | null) => void;
}

export interface DashboardTileProps {
  apps: AppUi[];
  owner: string;
  id: string;
  instance: Accessor<WidgetInstance | undefined>;
  /** The grid stage this tile is placed on (outer board or inner grid). */
  stage: Accessor<Stage>;
  /** True inside a container: percentage inner-grid geometry. */
  nested: boolean;
  /** Root board scale, for turning rendered lengths into cell steps. */
  scale: Accessor<number>;
  editing: Accessor<boolean>;
  selectedId: Accessor<string | null>;
  refresh: Accessor<number>;
  /** Current dashboard document fields, when the board is a document. */
  docData: Record<string, unknown> | null;
  drag: BoardDrag;
  onSelect: (id: string | null) => void;
  onPlace: (id: string, placement: Placement) => void;
}

export function DashboardTile(props: DashboardTileProps) {
  let tileRef: HTMLDivElement | undefined;
  /** Whether the pointer moved far enough to be a drag instead of a click. */
  let moved = false;

  const widget = () => props.instance();
  const resolved = createMemo(() => {
    const current = widget();
    return current === undefined
      ? null
      : resolveRefIn(props.apps, props.owner, current.widget);
  });
  const sizing = createMemo(() => {
    const current = widget();
    return current === undefined
      ? resolveSizing(props.stage(), "")
      : sizingFor(props.apps, props.owner, current.widget, props.stage());
  });
  const placed = createMemo<Placement>(() => {
    const current = widget();
    if (current === undefined) {
      return { col: 0, row: 0, span: 1, rows: 1 };
    }
    return placementOf(current, sizing(), props.stage());
  });
  const shown = createMemo<Placement>(() => {
    const inFlight = props.drag.preview();
    return inFlight !== null && inFlight.id === props.id
      ? inFlight.placement
      : placed();
  });
  const appearance = createMemo(() => {
    const current = widget();
    return current === undefined ? {} : widgetStyle(props.apps, props.owner, current);
  });
  const boxStyle = createMemo(() => {
    const stage = props.stage();
    const geometry = props.nested
      ? nestedTileStyle(shown(), stage.columns, stage.rows, stage.gapPx)
      : tileStyle(shown(), stage.gapPx, cellPx(stage));
    const vars = tileVars(appearance());
    return vars === "" ? geometry : `${geometry} ${vars}`;
  });
  const header = createMemo(() => {
    const current = widget();
    return widgetHeaderInfo(resolved(), {
      reference: current?.widget ?? "",
      label: current?.label,
      showTitle: current?.show_title,
      subtitle: current?.subtitle,
      showSubtitle: current?.show_subtitle,
      params: current?.params ?? [],
    });
  });
  const isContainer = (): boolean => widget()?.widget === CONTAINER_WIDGET;
  const children = createMemo(() => widget()?.children ?? []);
  const childStage = createMemo(() => {
    const stage = props.stage();
    const box = shown();
    return innerStage(stage, box.span, box.rows);
  });
  const visibilityCondition = createMemo(() => {
    const current = widget();
    return (
      current?.params.find(([name]) => name === VISIBILITY_PARAM)?.[1] ?? ""
    );
  });
  const hidden = createVisibilityHidden(
    visibilityCondition,
    () => props.docData,
    props.refresh,
  );
  // Visibility applies in view mode; the editor always paints the tile so it
  // stays selectable, and the grid box is never removed in either mode.
  const hiddenInView = (): boolean => !props.editing() && hidden();
  const styleText = createMemo(() => {
    const base = boxStyle();
    return hiddenInView() ? `${base} visibility: hidden;` : base;
  });

  const begin = (gesture: "move" | "resize", event: PointerEvent): void => {
    if (!props.editing() || widget() === undefined || tileRef === undefined || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    moved = false;
    tileRef.setPointerCapture(event.pointerId);
    const start = placed();
    const min = sizing().min;
    const scale = props.scale();
    const stage = props.stage();
    const rect = tileRef.getBoundingClientRect();
    const gapRendered = stage.gapPx * scale;
    const colStep =
      start.span > 0 ? (rect.width + gapRendered) / start.span : 1;
    const rowStep =
      start.rows > 0 ? (rect.height + gapRendered) / start.rows : 1;
    props.drag.setDragging({
      id: props.id,
      gesture,
      originX: event.clientX,
      originY: event.clientY,
      start,
      colStep: colStep || 1,
      rowStep: rowStep || 1,
      minSpan: min.span,
      minRows: min.rows,
    });
    props.drag.setPreview(null);
  };

  const onMove = (event: PointerEvent): void => {
    const drag = props.drag.dragging();
    if (drag === null || drag.id !== props.id) {
      return;
    }
    if (
      Math.abs(event.clientX - drag.originX) > 4 ||
      Math.abs(event.clientY - drag.originY) > 4
    ) {
      moved = true;
    }
    const stage = props.stage();
    const dCols = Math.round((event.clientX - drag.originX) / drag.colStep);
    const dRows = Math.round((event.clientY - drag.originY) / drag.rowStep);
    const next =
      drag.gesture === "move"
        ? {
            // Keep the raw target: a drop outside the stage is invalid and
            // must snap back instead of being clamped to the edge.
            col: drag.start.col + dCols,
            row: drag.start.row + dRows,
            span: drag.start.span,
            rows: drag.start.rows,
          }
        : {
            col: drag.start.col,
            row: drag.start.row,
            span: Math.min(
              Math.max(drag.start.span + dCols, drag.minSpan),
              Math.max(maxSpanFrom(drag.start.col, stage), drag.minSpan),
              stage.columns,
            ),
            rows: Math.min(
              Math.max(drag.start.rows + dRows, drag.minRows),
              Math.max(stage.rows - drag.start.row, drag.minRows),
              stage.rows,
            ),
          };
    props.drag.setPreview({ id: props.id, placement: next });
  };

  const onUp = (event: PointerEvent): void => {
    const drag = props.drag.dragging();
    if (drag === null || drag.id !== props.id) {
      return;
    }
    try {
      tileRef?.releasePointerCapture(event.pointerId);
    } catch {
      // A lost capture already released it; the drop below is still valid.
    }
    props.drag.setDragging(null);
    const inFlight = props.drag.preview();
    props.drag.setPreview(null);
    if (!moved) {
      tileRef?.focus();
      props.onSelect(props.id);
      return;
    }
    if (inFlight !== null && inFlight.id === props.id) {
      // `placeWidget` rejects a drop that overlaps another tile or leaves the
      // stage, leaving the original layout and order untouched.
      props.onPlace(props.id, inFlight.placement);
    }
  };

  /**
   * Arrow keys move the tile; Shift+arrows resize it. Only the tile itself
   * receives them, so the resize handle keeps its native keyboard behaviour.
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
    const stage = props.stage();
    const min = sizing().min;
    let next: Placement | null = null;
    switch (event.key) {
      case "ArrowLeft":
        next = event.shiftKey
          ? { ...currentPlacement, span: Math.max(currentPlacement.span - 1, min.span) }
          : { ...currentPlacement, col: Math.max(currentPlacement.col - 1, 0) };
        break;
      case "ArrowRight":
        next = event.shiftKey
          ? {
              ...currentPlacement,
              span: Math.min(
                currentPlacement.span + 1,
                Math.max(maxSpanFrom(currentPlacement.col, stage), min.span),
              ),
            }
          : {
              ...currentPlacement,
              col: Math.min(
                currentPlacement.col + 1,
                Math.max(stage.columns - currentPlacement.span, 0),
              ),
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
                Math.max(stage.rows - currentPlacement.row, min.rows),
                stage.rows,
              ),
            }
          : {
              ...currentPlacement,
              row: Math.min(
                currentPlacement.row + 1,
                Math.max(stage.rows - currentPlacement.rows, 0),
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

  return (
    <div
      ref={(node) => (tileRef = node)}
      role="group"
      aria-label={header().title}
      aria-current={props.selectedId() === props.id && props.editing() ? "true" : undefined}
      aria-hidden={hiddenInView() ? "true" : undefined}
      aria-keyshortcuts={
        props.editing() ? "ArrowLeft ArrowRight ArrowUp ArrowDown" : undefined
      }
      tabindex={props.editing() ? 0 : undefined}
      class={["ferris-dashboard-tile group/tile absolute flex min-w-0 flex-col overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", {
        "ferris-dashboard-tile--editing cursor-grab touch-none select-none active:cursor-grabbing": props.editing(),
        "ring-2 ring-ring": props.selectedId() === props.id && props.editing(),
      }]}
      style={styleText()}
      data-dragging={props.drag.dragging()?.id === props.id ? "true" : undefined}
      data-surface={ownsSurface(appearance()) ? "true" : undefined}
      data-container={isContainer() ? "true" : undefined}
      data-hidden={hiddenInView() ? "true" : undefined}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.target instanceof Element && event.target.closest(".ferris-dashboard-tile__resize")) {
          return;
        }
        begin("move", event);
      }}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onLostPointerCapture={() => {
        if (props.drag.dragging()?.id === props.id) {
          props.drag.setDragging(null);
          props.drag.setPreview(null);
        }
      }}
    >
      <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
        <Show
          when={widget()}
          fallback={<div class="h-full min-w-0" aria-hidden="true" />}
        >
          {(current) => (
            <Show
              when={isContainer()}
              fallback={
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
                  editing={props.editing()}
                />
              }
            >
              <div
                class="flex h-full min-w-0 flex-col"
                data-widget={current().widget}
                data-instance={current().id}
              >
                <WidgetHeader
                  title={header().title}
                  subtitle={header().subtitle}
                  showTitle={header().showTitle}
                  showSubtitle={header().showSubtitle}
                />
                <div
                  class={[
                    "relative min-h-0 min-w-0 flex-1 overflow-hidden",
                    { "ferris-container-grid--editing": props.editing() },
                  ]}
                  style={
                    props.editing()
                      ? `background-size: ${100 / Math.max(childStage().columns, 1)}% ${100 / Math.max(childStage().rows, 1)}%;`
                      : undefined
                  }
                  data-container-grid="true"
                >
                  <Show when={children().length === 0 && props.editing()}>
                    <p class="pointer-events-none flex h-full items-center justify-center px-3 text-center text-[0.65rem] leading-snug text-muted-foreground">
                      {tOr(
                        "views.dashboard.container_empty",
                        "Empty container — select it and add widgets from the catalogue.",
                      )}
                    </p>
                  </Show>
                  <For each={children()}>
                    {(entry) => (
                      <DashboardTile
                        apps={props.apps}
                        owner={props.owner}
                        id={entry.id}
                        instance={() =>
                          (props.instance()?.children ?? []).find(
                            (child) => child.id === entry.id,
                          )
                        }
                        stage={childStage}
                        nested
                        scale={props.scale}
                        editing={props.editing}
                        selectedId={props.selectedId}
                        refresh={props.refresh}
                        docData={props.docData}
                        drag={props.drag}
                        onSelect={props.onSelect}
                        onPlace={props.onPlace}
                      />
                    )}
                  </For>
                </div>
              </div>
            </Show>
          )}
        </Show>
      </div>

      <Show when={props.editing()}>
        <button
          type="button"
          class="ferris-dashboard-tile__resize absolute right-0 bottom-0 z-10 size-4 cursor-nwse-resize touch-none rounded-tl-sm text-muted-foreground opacity-0 transition-opacity focus-visible:opacity-100 group-hover/tile:opacity-100"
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
        <span class="sr-only">{t("common.loading")}</span>
      </Show>
    </div>
  );
}
