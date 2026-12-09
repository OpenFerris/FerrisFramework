/**
 * The dashboard grid contract: column count, row defaults and caps, tile
 * separation, and the placement/sizing shapes every consumer speaks.
 *
 * These are the constants and types of `contract::layout`; the executable port
 * of its functions (clamp order, `normalize`, placement search) lives in
 * `grid.ts`, which reads them through `model.ts`. Keep the two in step with the
 * server, which runs `normalize` again on `PUT`: a clamp only one side knows is
 * exactly how a saved layout comes back shifted.
 */

/** The unit widget definitions declare `size`/`min` in: 12 = the full width. */
export const DECLARED_COLUMNS = 12;
/** Grid columns of the fixed `grid-48` board: cells are square. */
export const COLUMN = 48;
/** Upper bound on a board's column count; the grid is fixed at [`COLUMN`]. */
export const MAX_COLUMNS = 48;
/** Sub-cells per declared column: the bridge from [`DECLARED_COLUMNS`] to [`COLUMN`]. */
export const GRID_SCALE = COLUMN / DECLARED_COLUMNS;
/** Rows a widget occupies when neither the instance nor its definition says. */
export const DEFAULT_ROWS = 3;
/** Instances one dashboard may hold; anything past it is dropped. */
export const MAX_ITEMS = 64;
/** Upper bound on a widget's height, in rows. */
export const MAX_ROWS = 64;
/** Fixed separation between two tiles, in CSS pixels. */
export const DEFAULT_GAP_PX = 4;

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
