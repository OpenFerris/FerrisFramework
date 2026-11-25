import {
  DEFAULT_GAP_PX,
  MAX_BORDER_WIDTH,
  MAX_PADDING,
  MAX_RADIUS,
  type AppUi,
  type DashboardConfig,
  type DashboardStyle,
  type StyleSpec,
  type WidgetInstance,
  type WidgetParam,
} from "./model";
import { cloneWidget, resolveRefIn } from "./grid";

/* -------------------------------------------------------------------------- */
/* Appearance (port of views/dashboard/style.rs)                              */
/* -------------------------------------------------------------------------- */

/** Effective board style: saved override over declared style over global. */
export function boardStyle(
  global: DashboardStyle,
  declared: DashboardStyle | null | undefined,
  config: DashboardConfig,
): DashboardStyle {
  const local = declared ?? {};
  const base: DashboardStyle = {
    background: local.background ?? global.background,
    background_custom: local.background_custom ?? global.background_custom,
    gap_px: local.gap_px ?? global.gap_px,
    padding_px: local.padding_px ?? global.padding_px,
    border_radius: local.border_radius ?? global.border_radius,
    title_full_screen: local.title_full_screen ?? global.title_full_screen,
  };
  const override = config.style;
  return {
    background: override.background ?? base.background,
    background_custom: override.background_custom ?? base.background_custom,
    gap_px: override.gap_px ?? base.gap_px,
    padding_px: override.padding_px ?? base.padding_px,
    border_radius: override.border_radius ?? base.border_radius,
    title_full_screen: override.title_full_screen ?? base.title_full_screen,
  };
}

/** Board gap with the contract default. */
export function boardGap(style: DashboardStyle): number {
  return style.gap_px ?? DEFAULT_GAP_PX;
}

/** Effective instance style: its own override over its definition's default. */
export function widgetStyle(
  apps: AppUi[],
  owner: string,
  instance: WidgetInstance,
): StyleSpec {
  const declared = resolveRefIn(apps, owner, instance.widget)?.def.style ?? {};
  const own = instance.style ?? {};
  return {
    background: own.background ?? declared.background,
    background_custom: own.background_custom ?? declared.background_custom,
    border_color: own.border_color ?? declared.border_color,
    border_width: own.border_width ?? declared.border_width,
    border_radius: own.border_radius ?? declared.border_radius,
    padding: own.padding ?? declared.padding,
    shadow: own.shadow ?? declared.shadow,
  };
}

export function ownsSurface(style: StyleSpec): boolean {
  return (
    style.background !== undefined ||
    style.background_custom !== undefined ||
    style.border_width !== undefined ||
    style.border_color !== undefined ||
    style.shadow !== undefined
  );
}

function tokenRef(token: string | undefined): string | undefined {
  const clean = (token ?? "").trim();
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(clean)) {
    return undefined;
  }
  return `var(--${clean})`;
}

function background(token: string | undefined): string | undefined {
  const clean = (token ?? "").trim();
  if (clean === "") {
    return undefined;
  }
  if (clean.toLowerCase() === "none" || clean.toLowerCase() === "transparent") {
    return "transparent";
  }
  return tokenRef(clean);
}

function shadow(token: string | undefined): string | undefined {
  switch ((token ?? "").trim()) {
    case "none":
      return "none";
    case "xs":
      return "0 1px 2px 0 color-mix(in oklab, var(--foreground) 5%, transparent)";
    case "sm":
      return (
        "0 1px 3px 0 color-mix(in oklab, var(--foreground) 10%, transparent), " +
        "0 1px 2px -1px color-mix(in oklab, var(--foreground) 10%, transparent)"
      );
    case "md":
      return (
        "0 4px 6px -1px color-mix(in oklab, var(--foreground) 10%, transparent), " +
        "0 2px 4px -2px color-mix(in oklab, var(--foreground) 10%, transparent)"
      );
    case "lg":
      return (
        "0 10px 15px -3px color-mix(in oklab, var(--foreground) 10%, transparent), " +
        "0 4px 6px -4px color-mix(in oklab, var(--foreground) 10%, transparent)"
      );
    default:
      return undefined;
  }
}

function pushVar(out: string[], name: string, value: string | undefined): void {
  if (value !== undefined) {
    out.push(`${name}: ${value};`);
  }
}

/** Board custom properties (geometry and token backgrounds only). */
export function boardVars(style: DashboardStyle): string {
  const vars: string[] = [];
  pushVar(vars, "--ferris-board-bg", background(style.background));
  if (style.border_radius !== undefined) {
    pushVar(vars, "--ferris-board-radius", `${Math.min(style.border_radius, MAX_RADIUS)}px`);
  }
  if (style.padding_px !== undefined) {
    pushVar(vars, "--ferris-board-padding", `${Math.min(style.padding_px, MAX_PADDING)}px`);
  }
  return vars.join(" ");
}

/** Tile custom properties (tokens, numeric geometry, token shadows). */
export function tileVars(style: StyleSpec): string {
  const vars: string[] = [];
  pushVar(vars, "--ferris-tile-bg", background(style.background));
  const border =
    style.border_color === undefined
      ? undefined
      : style.border_color.toLowerCase() === "none"
        ? "transparent"
        : tokenRef(style.border_color);
  pushVar(vars, "--ferris-tile-border-color", border);
  if (style.border_width !== undefined) {
    pushVar(vars, "--ferris-tile-border-width", `${Math.min(style.border_width, MAX_BORDER_WIDTH)}px`);
  }
  if (style.border_radius !== undefined) {
    pushVar(vars, "--ferris-tile-radius", `${Math.min(style.border_radius, MAX_RADIUS)}px`);
  }
  if (style.padding !== undefined) {
    pushVar(vars, "--ferris-tile-padding", `${Math.min(style.padding, MAX_PADDING)}px`);
  }
  pushVar(vars, "--ferris-tile-shadow", shadow(style.shadow));
  return vars.join(" ");
}

/* -------------------------------------------------------------------------- */
/* Widget parameters                                                          */
/* -------------------------------------------------------------------------- */

export type ParamControl = "check" | "select" | "number" | "json" | "date" | "time" | "text";

/** The control a widget parameter is edited with. */
export function paramControl(param: WidgetParam): ParamControl {
  if (param.options.length > 0) {
    return "select";
  }
  const type = param["value-type"];
  switch (type) {
    case "bool":
    case "Check":
      return "check";
    case "number":
    case "Int":
    case "Float":
    case "Currency":
    case "Percent":
    case "Rating":
    case "Duration":
      return "number";
    case "json":
    case "JSON":
    case "Code":
    case "Text":
    case "Small Text":
    case "Long Text":
    case "Text Editor":
    case "Markdown Editor":
      return "json";
    case "Date":
      return "date";
    case "Datetime":
    case "Time":
      return "time";
    default:
      return "text";
  }
}

/** Value of a parameter for an instance: stored first, definition's default next. */
export function paramValue(instance: WidgetInstance, param: WidgetParam): string {
  const stored = instance.params.find(([name]) => name === param.name);
  return stored === undefined ? (param.default ?? "") : stored[1];
}

/**
 * Write the edited values back with the contract's materialization rules
 * (`views/dashboard/params/sync.rs`): empty removes the key, a Check becomes
 * `"1"`/`"0"` only when it differs from the default, and an untouched default
 * is never frozen into the instance.
 */
export function applyParams(
  instance: WidgetInstance,
  values: Record<string, string>,
  defs: WidgetParam[],
): WidgetInstance {
  const next = cloneWidget(instance);
  for (const param of defs) {
    if (param.hidden) {
      continue;
    }
    const value = values[param.name];
    if (value === undefined) {
      continue;
    }
    const hadKey = next.params.some(([name]) => name === param.name);
    const control = paramControl(param);
    const stored = control === "check" ? (value === "1" ? "1" : value === "0" ? "0" : "") : value;
    if (control === "check") {
      if (stored === "1") {
        if (!hadKey && param.default === "1") {
          continue;
        }
        upsert(next, param.name, "1");
      } else if (stored === "0") {
        if (param.default === "1") {
          upsert(next, param.name, "0");
        } else {
          next.params = next.params.filter(([name]) => name !== param.name);
        }
      }
      continue;
    }
    const trimmed = stored.trim();
    if (trimmed === "") {
      next.params = next.params.filter(([name]) => name !== param.name);
    } else if (!hadKey && trimmed === (param.default ?? "")) {
      continue;
    } else {
      upsert(next, param.name, trimmed);
    }
  }
  return next;
}

function upsert(widget: WidgetInstance, name: string, value: string): void {
  const existing = widget.params.find(([key]) => key === name);
  if (existing === undefined) {
    widget.params.push([name, value]);
  } else {
    existing[1] = value;
  }
}
