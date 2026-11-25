/**
 * The dashboard model's public surface.
 *
 * Types and readers live in `components/dashboard/model.ts`, the grid rules in
 * `grid.ts`, and the appearance/parameter rules in `appearance.ts`; every view
 * keeps importing from this one path. Each piece stays small enough to read,
 * and the split follows the contract modules they port.
 */

export * from "@/components/dashboard/model";
export * from "@/components/dashboard/grid";
export * from "@/components/dashboard/appearance";
