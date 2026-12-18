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
export * from "@/components/dashboard/tree";
export * from "@/components/dashboard/appearance";

import type { AppUi, Dashboard } from "@/components/dashboard/types";

/**
 * Resolve a dashboard id against the live feed.
 *
 * The workspace binds a dashboard by id (declared by an app or stored as a
 * `Dashboard` document); the owner only decides where the layout row lives, so
 * the first declaration wins exactly like `resolvePluginRoute`.
 */
export function findDashboard(
  apps: readonly AppUi[],
  id: string,
): { owner: string; dashboard: Dashboard } | null {
  const target = id.trim();
  if (target === "") {
    return null;
  }
  for (const app of apps) {
    const dashboard = app.dashboards.find((entry) => entry.id === target);
    if (dashboard !== undefined) {
      return { owner: app.owner, dashboard };
    }
  }
  return null;
}
