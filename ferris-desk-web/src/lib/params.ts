/**
 * The one parameter type an action and a widget share.
 *
 * `DocType Action.params` and `Dashboard Widget.params` are the same `Widget
 * Param` child DocType, so the Desk has one wire type and one editing engine.
 * This module is the action side's import path; it re-exports the dashboard's
 * declaration rather than declaring a second shape that could drift.
 *
 * Layout markers (`Tab Break`, `Section Break`, `Column Break`), `depends_on`,
 * `hidden`, `read_only`, `placeholder`, `required`, `options` and `default`
 * all arrive through the same type; the dashboard owns how they are painted and
 * validated (`dashboard/param-layout.ts`).
 */

export type { WidgetParam } from "@/components/dashboard/types";

import type { WidgetParam } from "@/components/dashboard/types";

/** The alias an action declaration reads; identical to `WidgetParam`. */
export type ParamDef = WidgetParam;
