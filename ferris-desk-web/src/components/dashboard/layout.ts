/**
 * The dashboard stage contract: the two fixed logical canvases and the
 * placement/sizing shapes every consumer speaks. Coordinates and footprints are
 * exact stage cells (desktop 64 × 36, mobile 36 × 64); there is no declared
 * scaling unit.
 *
 * These are the constants and types of `contract::layout`; the executable port
 * of its functions (clamp order, `normalize`, placement search) lives in
 * `grid.ts`, which reads them through `model.ts`. Keep the two in step with the
 * server, which runs `normalize` again on `PUT`: a clamp only one side knows is
 * exactly how a saved layout comes back shifted.
 */

/** Instances one dashboard may hold; anything past it is dropped. */
export const MAX_ITEMS = 64;
/** Nesting levels of widget containers allowed; deeper children are dropped. */
export const MAX_NESTING_DEPTH = 8;
/** The one host widget that may carry inner-grid children. */
export const CONTAINER_WIDGET = "host.container";
/** Historical default separation, retained for the board style's fallback. */
export const DEFAULT_GAP_PX = 4;

/** One of the two fixed dashboard stages. */
export interface Stage {
  columns: number;
  rows: number;
  widthPx: number;
  heightPx: number;
  gapPx: number;
}

/** Desktop / landscape: 1280 × 720, 64 × 36, 20 px cells, 4 px gap. */
export const DESKTOP_STAGE: Stage = {
  columns: 64,
  rows: 36,
  widthPx: 1280,
  heightPx: 720,
  gapPx: 4,
};

/** Mobile / portrait: 360 × 640, 36 × 64, 10 px cells, 2 px gap. */
export const MOBILE_STAGE: Stage = {
  columns: 36,
  rows: 64,
  widthPx: 360,
  heightPx: 640,
  gapPx: 2,
};

/** Logical square cell size, in pixels. */
export function cellPx(stage: Stage): number {
  return stage.widthPx / stage.columns;
}

/** The grid a container's children occupy: one inner cell per stage cell of
 * the container's placed box, with the same logical cell size and gap. */
export function innerStage(stage: Stage, columns: number, rows: number): Stage {
  const safeColumns = Math.max(Math.trunc(columns) || 1, 1);
  const safeRows = Math.max(Math.trunc(rows) || 1, 1);
  const cell = cellPx(stage);
  return {
    columns: safeColumns,
    rows: safeRows,
    widthPx: safeColumns * cell,
    heightPx: safeRows * cell,
    gapPx: stage.gapPx,
  };
}

/** Map a desktop-stage column coordinate proportionally into another stage.
 * Used only for the legacy fallback deriving mobile from a desktop seed. */
export function scaleColumnsFrom(source: Stage, target: Stage, value: number): number {
  return Math.round((value * target.columns) / source.columns);
}

/** Map a desktop-stage row coordinate proportionally into another stage. */
export function scaleRowsFrom(source: Stage, target: Stage, value: number): number {
  return Math.round((value * target.rows) / source.rows);
}

export interface GridSize {
  span: number;
  rows: number;
}

export interface Sizing {
  size: GridSize;
  min: GridSize;
}

export interface Placement {
  col: number;
  row: number;
  span: number;
  rows: number;
}
