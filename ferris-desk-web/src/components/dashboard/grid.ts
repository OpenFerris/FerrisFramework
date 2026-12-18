import {
  CONTAINER_WIDGET,
  MAX_ITEMS,
  MAX_NESTING_DEPTH,
  UNGROUPED,
  innerStage,
  type AppUi,
  type Dashboard,
  type GridSize,
  type Placement,
  type Sizing,
  type Stage,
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

/** The fallback footprint for a widget kind on `stage`, in stage cells. */
export function gridSizeForKind(stage: Stage, kind: string): GridSize {
  if (stage.columns === 36) {
    return {
      span: kind === "stat" ? 9 : kind === "table" ? 36 : 18,
      rows: 16,
    };
  }
  return {
    span: kind === "stat" ? 16 : kind === "table" ? 64 : 32,
    rows: 9,
  };
}

/**
 * Declared `size`/`min` resolved into the effective pair, clamped in `stage`.
 * Both are already exact cells of the active stage; nothing is scaled.
 */
export function resolveSizing(
  stage: Stage,
  kind: string,
  size?: GridSize,
  min?: GridSize,
): Sizing {
  const floor =
    min === undefined
      ? { span: 1, rows: 1 }
      : {
          span: clamp(min.span, 1, stage.columns),
          rows: clamp(min.rows, 1, stage.rows),
        };
  const resolved = size ?? gridSizeForKind(stage, kind);
  return {
    size: {
      span: clamp(resolved.span, floor.span, stage.columns),
      rows: clamp(resolved.rows, floor.rows, stage.rows),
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
 * Fixed stage-cell floors for the host widgets: a KPI is at least 3×3 and an
 * action at least 2×2, so a stale catalogue minimum cannot shrink them below
 * these floors.
 */
function hostFloor(name: string): GridSize | undefined {
  if (name === "stat") {
    return { span: 3, rows: 3 };
  }
  if (name === "action") {
    return { span: 2, rows: 2 };
  }
  return undefined;
}

/** The host definition name in a `host.<name>` reference, if it is one. */
function hostReferenceName(reference: string): string | undefined {
  const clean = reference.trim();
  const dot = clean.lastIndexOf(".");
  if (dot <= 0 || clean.slice(0, dot) !== "host") {
    return undefined;
  }
  return clean.slice(dot + 1);
}

function withHostFloor(sizing: Sizing, name: string, stage: Stage): Sizing {
  const host = hostFloor(name);
  if (host === undefined) {
    return sizing;
  }
  const min = {
    span: Math.min(host.span, stage.columns),
    rows: Math.min(host.rows, stage.rows),
  };
  return {
    min,
    size: {
      span: clamp(sizing.size.span, min.span, stage.columns),
      rows: clamp(sizing.size.rows, min.rows, stage.rows),
    },
  };
}

/**
 * The effective sizing of one reference against the catalog: the definition's
 * declared `size`/`min`, else the kind default, clamped exactly like
 * `contract::layout::GridSize::resolve`, plus the fixed host floors.
 */
export function sizingFor(
  apps: AppUi[],
  owner: string,
  reference: string,
  stage: Stage,
): Sizing {
  const resolved = resolveRefIn(apps, owner, reference);
  if (resolved === null) {
    // Even without a catalog entry, a `host.stat`/`host.action` reference
    // keeps its stage-cell floor on both stages (resize/drag use this min).
    const name = hostReferenceName(reference);
    const sizing = resolveSizing(stage, "");
    return name === undefined ? sizing : withHostFloor(sizing, name, stage);
  }
  const name = resolved.owner === "host" ? resolved.def.name : undefined;
  const mobile = stage.columns === 36;
  const sizing = resolveSizing(
    stage,
    resolved.def.type,
    mobile ? (resolved.def.mobile_size ?? resolved.def.size) : resolved.def.size,
    name === undefined
      ? mobile
        ? (resolved.def.mobile_min ?? resolved.def.min)
        : resolved.def.min
      : undefined,
  );
  return name === undefined ? sizing : withHostFloor(sizing, name, stage);
}

export function sizingMap(
  apps: AppUi[],
  owner: string,
  widgets: WidgetInstance[],
  stage: Stage,
): Map<string, Sizing> {
  const map = new Map<string, Sizing>();
  for (const widget of widgets) {
    if (!map.has(widget.widget)) {
      map.set(widget.widget, sizingFor(apps, owner, widget.widget, stage));
    }
  }
  return map;
}

/** The placement an instance asks for, footprint clamped and `col` in reach. */
export function placementOf(
  widget: WidgetInstance,
  sizing: Sizing,
  stage: Stage,
): Placement {
  const span = clamp(widget.span ?? sizing.size.span, sizing.min.span, stage.columns);
  const rows = clamp(widget.rows ?? sizing.size.rows, sizing.min.rows, stage.rows);
  const col = clamp(widget.col ?? 0, 0, Math.max(stage.columns - span, 0));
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

/**
 * Whether a placement can be committed as-is: inside the stage and clear of
 * every other widget. A drag/resize whose drop is out of the grid or overlaps
 * another tile is rejected and leaves the layout untouched.
 */
export function placementIsFree(
  placement: Placement,
  occupied: Placement[],
  stage: Stage,
): boolean {
  const inside =
    placement.span >= 1 &&
    placement.rows >= 1 &&
    placement.col >= 0 &&
    placement.row >= 0 &&
    placement.col + placement.span <= stage.columns &&
    placement.row + placement.rows <= stage.rows;
  return inside && !occupied.some((other) => overlaps(placement, other));
}

/** Topmost, then leftmost free cell for a `span × rows` box. */
function firstFreeSlot(
  placed: Placement[],
  span: number,
  rows: number,
  stage: Stage,
): [number, number] | null {
  const maxCol = Math.max(stage.columns - span, 0);
  const maxRow = Math.max(stage.rows - rows, 0);
  for (let row = 0; row <= maxRow; row += 1) {
    for (let col = 0; col <= maxCol; col += 1) {
      const candidate: Placement = { col, row, span, rows };
      if (!placed.some((other) => overlaps(candidate, other))) {
        return [col, row];
      }
    }
  }
  return null;
}

export function cloneWidget(widget: WidgetInstance): WidgetInstance {
  const children =
    widget.children === undefined ? undefined : widget.children.map(cloneWidget);
  return {
    ...widget,
    params: widget.params.map(([name, value]) => [name, value] as [string, string]),
    style: widget.style === undefined ? undefined : { ...widget.style },
    ...(children === undefined ? {} : { children }),
  };
}

function normalizeLevel(
  widgets: WidgetInstance[],
  sizing: (reference: string, stage: Stage) => Sizing,
  stage: Stage,
  depth: number,
  seen: Set<string>,
): WidgetInstance[] {
  const out: WidgetInstance[] = [];
  const placed: Placement[] = [];
  const count = Math.min(widgets.length, MAX_ITEMS);

  for (let index = 0; index < count; index += 1) {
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

    // Host floors in stage cells: a KPI is at least 3×3 and an action at least
    // 2×2. Actions keep the 2×2 floor like every host widget and can be
    // resized taller; only the floor prevents shrinking one cell.
    if (reference === "host.action") {
      const base = sizing(reference, stage);
      const floorSpan = Math.min(2, stage.columns);
      const floorRows = Math.min(2, stage.rows);
      widget.span = clamp(widget.span ?? base.size.span, floorSpan, stage.columns);
      widget.rows = clamp(widget.rows ?? base.size.rows, floorRows, stage.rows);
    } else if (reference === "host.stat") {
      const base = sizing(reference, stage);
      widget.span = clamp(
        widget.span ?? base.size.span,
        Math.min(3, stage.columns),
        stage.columns,
      );
      widget.rows = clamp(
        widget.rows ?? base.size.rows,
        Math.min(3, stage.rows),
        stage.rows,
      );
    }

    let box = placementOf(widget, sizing(widget.widget, stage), stage);
    if (box.row + box.rows > stage.rows || placed.some((other) => overlaps(box, other))) {
      const slot = firstFreeSlot(placed, box.span, box.rows, stage);
      if (slot === null) {
        // No cell left: the widget is not rendered and the stage is not
        // expanded. Same rule as `contract::layout::normalize`.
        continue;
      }
      box = { ...box, col: slot[0], row: slot[1] };
    }
    widget.col = box.col;
    widget.row = box.row;
    widget.span = box.span;
    widget.rows = box.rows;

    if (reference === CONTAINER_WIDGET && depth < MAX_NESTING_DEPTH) {
      const inner = innerStage(stage, box.span, box.rows);
      const children = normalizeLevel(
        widget.children ?? [],
        sizing,
        inner,
        depth + 1,
        seen,
      );
      if (children.length > 0) {
        widget.children = children;
      } else {
        delete widget.children;
      }
    } else {
      delete widget.children;
    }

    placed.push(box);
    out.push(widget);
  }
  return out;
}

/**
 * Normalize a list in place-free form: drop empty references, dedupe ids, cap
 * the count and re-place every overlapping box at the first free cell. Same
 * semantics as `contract::layout::normalize`, idempotent on its own output.
 *
 * A `host.container` instance normalizes its `children` recursively on its own
 * inner grid (one cell per stage cell of its placed footprint), sharing the id
 * set across the tree.
 */
export function normalizeWidgets(
  widgets: WidgetInstance[],
  sizing: (reference: string, stage: Stage) => Sizing,
  stage: Stage,
): WidgetInstance[] {
  return normalizeLevel(widgets, sizing, stage, 0, new Set<string>());
}

/** Normalize against the catalogue with one sizing pass. */
export function normalizeForCatalog(
  apps: AppUi[],
  owner: string,
  widgets: WidgetInstance[],
  stage: Stage,
): WidgetInstance[] {
  return normalizeWidgets(
    widgets,
    (reference, targetStage) => sizingFor(apps, owner, reference, targetStage),
    stage,
  );
}

/**
 * Absolute tile box as inline geometry in pixels (never a colour, never a
 * class). `pitch` is the stage's square cell pitch (stage width / columns);
 * the gap lives inside the pitch, so a span of `n` cells measures
 * `n * pitch - gap` and consecutive columns are exactly `pitch` apart.
 */
export function tileStyle(placement: Placement, gap: number, pitch: number): string {
  const { col, row, span, rows } = placement;
  const width = span * pitch - gap;
  const height = rows * pitch - gap;
  return `left: ${col * pitch}px; top: ${row * pitch}px; width: ${width}px; height: ${height}px;`;
}

export function maxSpanFrom(col: number, stage: Stage): number {
  return Math.max(stage.columns - col, 1);
}

/** A unique instance id inside the dashboard, derived from the definition. */
export function freshInstanceId(existing: WidgetInstance[], base: string): string {
  const taken = new Set<string>();
  const collect = (list: WidgetInstance[]): void => {
    for (const widget of list) {
      taken.add(widget.id);
      collect(widget.children ?? []);
    }
  };
  collect(existing);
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
      // A private definition stays resolvable for explicit fixture/DocType
      // layouts but is not offered by the visual editor palette.
      if (def.visible_in_editor === false) {
        continue;
      }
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
