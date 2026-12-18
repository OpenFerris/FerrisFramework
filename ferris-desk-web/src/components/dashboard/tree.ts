/** Nested grid geometry and tree helpers for `host.container` children. */
import {
  CONTAINER_WIDGET,
  innerStage,
  type Placement,
  type Sizing,
  type Stage,
  type WidgetInstance,
} from "./model";
import { placementIsFree, placementOf } from "./grid";

/**
 * A nested tile's box inside a container's inner grid, expressed as CSS
 * percentages plus the logical gap so it scales with the container's content
 * box (padding included) at every nesting level. Mirrors `tileStyle`'s gap-
 * inside-pitch convention: the column pitch is one cell plus the gap.
 */
export function nestedTileStyle(
  placement: Placement,
  columns: number,
  rows: number,
  gap: number,
): string {
  const cols = Math.max(Math.trunc(columns) || 1, 1);
  const rws = Math.max(Math.trunc(rows) || 1, 1);
  const value = (raw: number): string => {
    const rounded = Math.round(raw * 1e6) / 1e6;
    return String(Object.is(rounded, -0) ? 0 : rounded);
  };
  const pct = (raw: number): string => `${value(raw)}%`;
  const axis = (percent: number, offset: number): string => {
    const clean = Math.round(offset * 1e6) / 1e6;
    if (Math.abs(clean) < 1e-9) {
      return pct(percent);
    }
    return `calc(${pct(percent)} ${clean < 0 ? "-" : "+"} ${value(Math.abs(clean))}px)`;
  };
  return [
    `left: ${axis((placement.col / cols) * 100, (placement.col * gap) / cols)}`,
    `top: ${axis((placement.row / rws) * 100, (placement.row * gap) / rws)}`,
    `width: ${axis((placement.span / cols) * 100, ((placement.span / cols) - 1) * gap)}`,
    `height: ${axis((placement.rows / rws) * 100, ((placement.rows / rws) - 1) * gap)}`,
  ].join("; ") + ";";
}

/** The children of a widget instance, empty for a normal leaf widget. */
export function widgetChildren(widget: WidgetInstance): WidgetInstance[] {
  return widget.children ?? [];
}

/** Find one instance by id anywhere in the dashboard tree (containers included). */
export function findWidgetInTree(
  widgets: WidgetInstance[],
  id: string,
): WidgetInstance | undefined {
  for (const widget of widgets) {
    if (widget.id === id) {
      return widget;
    }
    if (widget.children !== undefined && widget.children.length > 0) {
      const found = findWidgetInTree(widget.children, id);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

function mapLevel(
  widgets: WidgetInstance[],
  id: string,
  update: (widget: WidgetInstance) => WidgetInstance,
): { widgets: WidgetInstance[]; changed: boolean } {
  let changed = false;
  const out: WidgetInstance[] = [];
  for (const widget of widgets) {
    if (widget.id === id) {
      const next = update(widget);
      if (next !== widget) {
        changed = true;
      }
      out.push(next);
      continue;
    }
    if (widget.children !== undefined && widget.children.length > 0) {
      const nested = mapLevel(widget.children, id, update);
      if (nested.changed) {
        changed = true;
        out.push({ ...widget, children: nested.widgets });
        continue;
      }
    }
    out.push(widget);
  }
  return { widgets: changed ? out : widgets, changed };
}

/** Replace one instance by id at any depth, keeping the rest untouched. */
export function updateWidgetInTree(
  widgets: WidgetInstance[],
  id: string,
  update: (widget: WidgetInstance) => WidgetInstance,
): WidgetInstance[] {
  return mapLevel(widgets, id, update).widgets;
}

function removeLevel(widgets: WidgetInstance[], id: string): WidgetInstance[] | null {
  let changed = false;
  const out: WidgetInstance[] = [];
  for (const widget of widgets) {
    if (widget.id === id) {
      changed = true;
      continue;
    }
    if (widget.children !== undefined && widget.children.length > 0) {
      const nested = removeLevel(widget.children, id);
      if (nested !== null) {
        changed = true;
        if (nested.length === 0) {
          const { children: _removed, ...rest } = widget;
          out.push(rest);
        } else {
          out.push({ ...widget, children: nested });
        }
        continue;
      }
    }
    out.push(widget);
  }
  return changed ? out : null;
}

/** Remove one instance (and its subtree) by id at any depth. */
export function removeWidgetFromTree(
  widgets: WidgetInstance[],
  id: string,
): WidgetInstance[] {
  return removeLevel(widgets, id) ?? widgets;
}

/**
 * Validate and commit one placement at any depth. The target's siblings are
 * its own grid level (top-level board or a container's inner grid), and an
 * out-of-grid/overlapping drop or one below the widget minimum returns `null`
 * without modifying anything, so the tile snaps back.
 */
export function placeWidgetInTree(
  widgets: WidgetInstance[],
  id: string,
  placement: Placement,
  sizing: (reference: string, stage: Stage) => Sizing,
  stage: Stage,
): WidgetInstance[] | null {
  type Visit =
    | { state: "none"; widgets: WidgetInstance[] }
    | { state: "invalid"; widgets: WidgetInstance[] }
    | { state: "placed"; widgets: WidgetInstance[] };

  const visit = (list: WidgetInstance[], levelStage: Stage): Visit => {
    const direct = list.findIndex((widget) => widget.id === id);
    if (direct !== -1) {
      const target = list[direct]!;
      const targetSizing = sizing(target.widget, levelStage);
      if (
        placement.span < targetSizing.min.span ||
        placement.rows < targetSizing.min.rows
      ) {
        return { state: "invalid", widgets: list };
      }
      const occupied = list
        .filter((_, index) => index !== direct)
        .map((widget) =>
          placementOf(widget, sizing(widget.widget, levelStage), levelStage),
        );
      if (!placementIsFree(placement, occupied, levelStage)) {
        return { state: "invalid", widgets: list };
      }
      const next = list.map((widget, index) =>
        index === direct
          ? {
              ...widget,
              col: placement.col,
              row: placement.row,
              span: placement.span,
              rows: placement.rows,
            }
          : widget,
      );
      return { state: "placed", widgets: next };
    }

    let changed = false;
    const out: WidgetInstance[] = [];
    for (const widget of list) {
      if (
        widget.widget === CONTAINER_WIDGET &&
        widget.children !== undefined &&
        widget.children.length > 0
      ) {
        const parentBox = placementOf(
          widget,
          sizing(widget.widget, levelStage),
          levelStage,
        );
        const inner = innerStage(levelStage, parentBox.span, parentBox.rows);
        const nested = visit(widget.children, inner);
        if (nested.state === "invalid") {
          return nested;
        }
        if (nested.state === "placed") {
          changed = true;
          out.push({ ...widget, children: nested.widgets });
          continue;
        }
      }
      out.push(widget);
    }
    return changed
      ? { state: "placed", widgets: out }
      : { state: "none", widgets: list };
  };

  const result = visit(widgets, stage);
  return result.state === "placed" ? result.widgets : null;
}

