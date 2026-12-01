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

/** Grid columns of the `grid-12` layout. */
export const COLUMN = 12;
/** Rows a widget occupies when neither the instance nor its definition says. */
export const DEFAULT_ROWS = 3;
/** Instances one dashboard may hold; anything past it is dropped. */
export const MAX_ITEMS = 64;
/** Row height, in CSS pixels, of the layout's `grid-auto-rows`. */
export const CELL_HEIGHT_PX = 72;
/** Upper bound on a widget's height, in rows. */
export const MAX_ROWS = 64;
/** Default separation between two tiles, in CSS pixels. */
export const DEFAULT_GAP_PX = 12;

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
