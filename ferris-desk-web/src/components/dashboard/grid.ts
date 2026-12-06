import {
  CELL_HEIGHT_PX,
  COLUMN,
  DEFAULT_ROWS,
  MAX_ITEMS,
  MAX_ROWS,
  UNGROUPED,
  type AppUi,
  type Dashboard,
  type GridSize,
  type Placement,
  type Sizing,
  type UiFeed,
  type WidgetDef,
  type WidgetInstance,
} from "./model";

/* -------------------------------------------------------------------------- */
/* Grid math (port of contract::layout)                                       */
/* -------------------------------------------------------------------------- */

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(Math.trunc(value), low), high);
}

/** Lexicographic comparison by code point, matching Rust's `String` order. */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The fallback footprint for a widget kind: stat 3, table 12, else 6. */
export function gridSizeForKind(kind: string): GridSize {
  const span = kind === "stat" ? 3 : kind === "table" ? COLUMN : COLUMN / 2;
  return { span, rows: DEFAULT_ROWS };
}

/** Declared `size`/`min` resolved into the effective pair, clamped in-grid. */
export function resolveSizing(
  kind: string,
  size?: GridSize,
  min?: GridSize,
): Sizing {
  const floor = {
    span: clamp(min?.span ?? 1, 1, COLUMN),
    rows: clamp(min?.rows ?? 1, 1, MAX_ROWS),
  };
  const declared = size ?? gridSizeForKind(kind);
  return {
    size: {
      span: clamp(declared.span, floor.span, COLUMN),
      rows: clamp(declared.rows, floor.rows, MAX_ROWS),
    },
    min: floor,
  };
}

/** Resolve one reference against the feed catalogue (`owner.name` / bare name). */
export function resolveRefIn(
  apps: AppUi[],
  defaultOwner: string,
  reference: string,
): { owner: string; def: WidgetDef } | null {
  const dot = reference.indexOf(".");
  const owner = dot === -1 ? defaultOwner : reference.slice(0, dot);
  const name = dot === -1 ? reference : reference.slice(dot + 1);
  const app = apps.find((candidate) => candidate.owner === owner);
  const def = app?.widgets.find((candidate) => candidate.name === name);
  return def === undefined ? null : { owner, def };
}

/**
 * The effective sizing of one reference against the catalog: the definition's
 * declared `size`/`min`, else the kind default, clamped exactly like
 * `contract::layout::GridSize::resolve`.
 */
export function sizingFor(apps: AppUi[], owner: string, reference: string): Sizing {
  const resolved = resolveRefIn(apps, owner, reference);
  if (resolved === null) {
    return resolveSizing("");
  }
  return resolveSizing(resolved.def.type, resolved.def.size, resolved.def.min);
}

const sizingOf = sizingFor;

export function sizingMap(
  apps: AppUi[],
  owner: string,
  widgets: WidgetInstance[],
): Map<string, Sizing> {
  const map = new Map<string, Sizing>();
  for (const widget of widgets) {
    if (!map.has(widget.widget)) {
      map.set(widget.widget, sizingOf(apps, owner, widget.widget));
    }
  }
  return map;
}

/** The placement an instance asks for, footprint clamped and `col` in reach. */
export function placementOf(widget: WidgetInstance, sizing: Sizing, columns: number = COLUMN): Placement {
  const span = clamp(widget.span ?? sizing.size.span, sizing.min.span, columns);
  const rows = clamp(widget.rows ?? sizing.size.rows, sizing.min.rows, MAX_ROWS);
  const col = clamp(widget.col ?? 0, 0, Math.max(columns - span, 0));
  return { col, row: Math.max(Math.trunc(widget.row ?? 0), 0), span, rows };
}

function overlaps(a: Placement, b: Placement): boolean {
  return (
    a.col < b.col + b.span &&
    b.col < a.col + a.span &&
    a.row < b.row + b.rows &&
    b.row < a.row + a.rows
  );
}

/** Topmost, then leftmost free cell for a `span × rows` box. */
function firstFreeSlot(placed: Placement[], span: number, rows: number): [number, number] {
  const maxCol = Math.max(COLUMN - span, 0);
  const bottom = placed.reduce((max, box) => Math.max(max, box.row + box.rows), 0);
  for (let row = 0; row <= bottom; row += 1) {
    for (let col = 0; col <= maxCol; col += 1) {
      const candidate: Placement = { col, row, span, rows };
      if (!placed.some((other) => overlaps(candidate, other))) {
        return [col, row];
      }
    }
  }
  return [0, bottom];
}

export function cloneWidget(widget: WidgetInstance): WidgetInstance {
  return {
    ...widget,
    params: widget.params.map(([name, value]) => [name, value] as [string, string]),
    style: widget.style === undefined ? undefined : { ...widget.style },
  };
}

/**
 * Normalize a list in place-free form: drop empty references, dedupe ids, cap
 * the count and re-place every overlapping box at the first free cell. Same
 * semantics as `contract::layout::normalize`, idempotent on its own output.
 */
export function normalizeWidgets(
  widgets: WidgetInstance[],
  sizing: (reference: string) => Sizing,
): WidgetInstance[] {
  const out: WidgetInstance[] = [];
  const placed: Placement[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < Math.min(widgets.length, MAX_ITEMS); index += 1) {
    const widget = cloneWidget(widgets[index]!);
    const reference = widget.widget.trim();
    if (reference === "") {
      continue;
    }
    widget.widget = reference;

    let id = widget.id.trim();
    if (id === "") {
      id = `item-${index + 1}`;
    }
    if (seen.has(id)) {
      let suffix = index + 1;
      while (seen.has(`${id}-${suffix}`)) {
        suffix += 1;
      }
      id = `${id}-${suffix}`;
    }
    seen.add(id);
    widget.id = id;

    let box = placementOf(widget, sizing(widget.widget));
    if (placed.some((other) => overlaps(box, other))) {
      const [col, row] = firstFreeSlot(placed, box.span, box.rows);
      box = { ...box, col, row };
    }
    widget.col = box.col;
    widget.row = box.row;
    widget.span = box.span;
    widget.rows = box.rows;
    placed.push(box);
    out.push(widget);
  }
  return out;
}

/** Normalize against the catalogue with one sizing pass. */
export function normalizeForCatalog(
  apps: AppUi[],
  owner: string,
  widgets: WidgetInstance[],
): WidgetInstance[] {
  const sizes = sizingMap(apps, owner, widgets);
  return normalizeWidgets(widgets, (reference) => sizes.get(reference) ?? resolveSizing(""));
}

/** Row step in pixels: one cell plus the board gap. */
export function rowStep(gap: number): number {
  return CELL_HEIGHT_PX + gap;
}

function colGaps(gap: number): number {
  return (COLUMN - 1) * gap;
}

/** Absolute tile box as inline geometry (never a colour, never a class). */
export function tileStyle(placement: Placement, gap: number, columns: number = COLUMN, rowHeight: number = CELL_HEIGHT_PX): string {
  const { col, row, span, rows } = placement;
  const step = rowHeight + gap;
  const gaps = (columns - 1) * gap;
  const spanMinusOne = Math.max(span - 1, 0);
  return (
    `left: calc((100% - ${gaps}px) / ${columns} * ${col} + ${col} * ${gap}px); ` +
    `top: calc(${row} * ${step}px); ` +
    `width: calc((100% - ${gaps}px) / ${columns} * ${span} + ${spanMinusOne} * ${gap}px); ` +
    `height: calc(${rows} * ${step}px - ${gap}px);`
  );
}

/** Board height as inline geometry, never below one row. */
export function boardHeight(endRows: number, gap: number): string {
  const rows = Math.max(endRows, 1);
  return `height: calc(${rows} * ${rowStep(gap)}px - ${gap}px);`;
}

export function maxSpanFrom(col: number, columns: number = COLUMN): number {
  return Math.max(columns - col, 1);
}

/** A unique instance id inside the dashboard, derived from the definition. */
export function freshInstanceId(existing: WidgetInstance[], base: string): string {
  const taken = new Set(existing.map((widget) => widget.id));
  const clean = base.replace(/[^A-Za-z0-9]/g, "") || "widget";
  let suffix = 0;
  while (true) {
    const candidate = suffix === 0 ? clean : `${clean}-${suffix}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
    suffix += 1;
  }
}

export function newInstance(
  existing: WidgetInstance[],
  owner: string,
  def: WidgetDef,
): WidgetInstance {
  return {
    id: freshInstanceId(existing, def.name),
    widget: `${owner}.${def.name}`,
    params: [],
  };
}

export interface CatalogEntry {
  owner: string;
  def: WidgetDef;
}

export interface CatalogGroup {
  key: string;
  entries: CatalogEntry[];
}

/** Widgets grouped by their free-form `category`, untagged last. */
export function catalogByCategory(apps: AppUi[]): CatalogGroup[] {
  const named = new Map<string, CatalogEntry[]>();
  const untagged: CatalogEntry[] = [];
  for (const app of apps) {
    for (const def of app.widgets) {
      const entry = { owner: app.owner, def };
      const category = def.category;
      if (category === undefined || category === "") {
        untagged.push(entry);
      } else {
        const bucket = named.get(category);
        if (bucket === undefined) {
          named.set(category, [entry]);
        } else {
          bucket.push(entry);
        }
      }
    }
  }
  const byOwnerAndName = (a: CatalogEntry, b: CatalogEntry): number =>
    compareText(a.owner, b.owner) || compareText(a.def.name, b.def.name);
  const groups = [...named.entries()]
    .sort(([a], [b]) => compareText(a, b))
    .map(([key, entries]) => ({ key, entries: entries.sort(byOwnerAndName) }));
  if (untagged.length > 0) {
    groups.push({ key: UNGROUPED, entries: untagged.sort(byOwnerAndName) });
  }
  return groups;
}

/** Every board the feed declares, in registration order. */
export function dashboardsOf(feed: UiFeed | null): Array<{ owner: string; dashboard: Dashboard }> {
  if (feed === null) {
    return [];
  }
  return feed.apps.flatMap((app) =>
    app.dashboards.map((dashboard) => ({ owner: app.owner, dashboard })),
  );
}

/** The first dashboard flagged `default` (the server keeps at most one). */
export function defaultDashboard(
  feed: UiFeed | null,
): { owner: string; dashboard: Dashboard } | null {
  return (
    dashboardsOf(feed).find((entry) => entry.dashboard.default) ?? null
  );
}
