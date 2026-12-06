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

/** Semantic surfaces the pickers offer; names, never colours. */
export const SURFACE_TOKENS: ReadonlyArray<readonly [string, string]> = [
  ["card", "views.dashboard.surface.card"],
  ["muted", "views.dashboard.surface.muted"],
  ["accent", "views.dashboard.surface.accent"],
  ["secondary", "views.dashboard.surface.secondary"],
  ["background", "views.dashboard.surface.background"],
  ["primary", "views.dashboard.surface.primary"],
  ["surface", "views.dashboard.surface.surface"],
  ["info", "views.dashboard.surface.info"],
  ["success", "views.dashboard.surface.success"],
  ["warning", "views.dashboard.surface.warning"],
  ["destructive", "views.dashboard.surface.destructive"],
];

/** Border tokens; `none` is the explicit "no border". */
export const BORDER_TOKENS: ReadonlyArray<readonly [string, string]> = [
  ["none", "views.dashboard.border.none"],
  ["border", "views.dashboard.border.border"],
  ["input", "views.dashboard.border.input"],
  ["primary", "views.dashboard.border.primary"],
  ["secondary", "views.dashboard.border.secondary"],
  ["muted", "views.dashboard.border.muted"],
  ["accent", "views.dashboard.border.accent"],
  ["destructive", "views.dashboard.border.destructive"],
  ["success", "views.dashboard.border.success"],
  ["warning", "views.dashboard.border.warning"],
  ["info", "views.dashboard.border.info"],
];

/** The elevation scale the render understands. */
export const SHADOW_TOKENS: ReadonlyArray<readonly [string, string]> = [
  ["none", "views.dashboard.shadow.none"],
  ["xs", "views.dashboard.shadow.xs"],
  ["sm", "views.dashboard.shadow.sm"],
  ["md", "views.dashboard.shadow.md"],
  ["lg", "views.dashboard.shadow.lg"],
];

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
    columns: local.columns ?? global.columns,
    row_height_px: local.row_height_px ?? global.row_height_px,
    max_rows: local.max_rows ?? global.max_rows,
    border_color: local.border_color ?? global.border_color,
    border_width: local.border_width ?? global.border_width,
    shadow: local.shadow ?? global.shadow,
    title_full_screen: local.title_full_screen ?? global.title_full_screen,
  };
  const override = config.style;
  return {
    background: override.background ?? base.background,
    background_custom: override.background_custom ?? base.background_custom,
    gap_px: override.gap_px ?? base.gap_px,
    padding_px: override.padding_px ?? base.padding_px,
    border_radius: override.border_radius ?? base.border_radius,
    columns: override.columns ?? base.columns,
    row_height_px: override.row_height_px ?? base.row_height_px,
    max_rows: override.max_rows ?? base.max_rows,
    border_color: override.border_color ?? base.border_color,
    border_width: override.border_width ?? base.border_width,
    shadow: override.shadow ?? base.shadow,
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

/** Maximum length of a free-form colour; a config row cannot carry a sheet. */
const MAX_COLOR_LEN = 64;

/**
 * A free-form colour, accepted only if it looks like one: `#hex`, a colour
 * function, a `var(--token)` reference or a plain keyword. Validation happens
 * at the edge because the value ends up in a `style` attribute; the token is
 * the preferred path and wins whenever it exists.
 */
function customColor(value: string | undefined): string | undefined {
  const clean = (value ?? "").trim();
  if (clean === "" || clean.length > MAX_COLOR_LEN) {
    return undefined;
  }
  if (clean.startsWith("#")) {
    const hex = clean.slice(1);
    return hex.length >= 3 && hex.length <= 8 && /^[0-9a-fA-F]+$/.test(hex)
      ? clean
      : undefined;
  }
  const varMatch = /^var\((--[A-Za-z0-9-]+)\)$/.exec(clean);
  if (varMatch !== null) {
    return clean;
  }
  const lower = clean.toLowerCase();
  if (["rgb(", "rgba(", "hsl(", "hsla(", "oklch(", "oklab(", "lab(", "lch(", "color("].some(
    (prefix) => lower.startsWith(prefix),
  )) {
    const safe =
      clean.endsWith(")") &&
      !lower.includes("url(") &&
      /^[A-Za-z0-9(),.%/\- +]+$/.test(clean);
    return safe ? clean : undefined;
  }
  return /^[A-Za-z]+$/.test(clean) ? clean : undefined;
}

function background(token: string | undefined, custom?: string): string | undefined {
  const clean = (token ?? "").trim();
  if (clean !== "") {
    if (clean.toLowerCase() === "none" || clean.toLowerCase() === "transparent") {
      return "transparent";
    }
    const reference = tokenRef(clean);
    if (reference !== undefined) {
      return reference;
    }
  }
  return customColor(custom);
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

/** Board custom properties (geometry and validated backgrounds only). */
export function boardVars(style: DashboardStyle): string {
  const vars: string[] = [];
  pushVar(vars, "--ferris-board-bg", background(style.background, style.background_custom));
  if (style.border_radius !== undefined) {
    pushVar(vars, "--ferris-board-radius", `${Math.min(style.border_radius, MAX_RADIUS)}px`);
  }
  if (style.padding_px !== undefined) {
    pushVar(vars, "--ferris-board-padding", `${Math.min(style.padding_px, MAX_PADDING)}px`);
  }
  if (style.columns !== undefined) {
    pushVar(vars, "--ferris-board-columns", String(Math.min(Math.max(style.columns, 1), 24)));
  }
  if (style.row_height_px !== undefined) {
    pushVar(vars, "--ferris-board-row-height", `${Math.min(Math.max(style.row_height_px, 24), 200)}px`);
  }
  if (style.border_color !== undefined) {
    const border = style.border_color.toLowerCase() === "none" ? "transparent" : tokenRef(style.border_color);
    pushVar(vars, "--ferris-board-border-color", border);
  }
  if (style.border_width !== undefined) {
    pushVar(vars, "--ferris-board-border-width", `${Math.min(style.border_width, MAX_BORDER_WIDTH)}px`);
  }
  pushVar(vars, "--ferris-board-shadow", shadow(style.shadow));
  return vars.join(" ");
}

/** Tile custom properties (tokens, numeric geometry, token shadows). */
export function tileVars(style: StyleSpec): string {
  const vars: string[] = [];
  pushVar(vars, "--ferris-tile-bg", background(style.background, style.background_custom));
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

/**
 * Every canonical fieldtype the wire vocabulary knows
 * (`ferris_schema::fieldtype::FIELDTYPES`). Kept in the same order so the
 * mapping below reads against the Rust list.
 */
const FIELD_TYPES: ReadonlySet<string> = new Set([
  "Data",
  "Link",
  "Dynamic Link",
  "Select",
  "Table",
  "Table MultiSelect",
  "Check",
  "Int",
  "Float",
  "Currency",
  "Percent",
  "Rating",
  "Duration",
  "Date",
  "Datetime",
  "Time",
  "Week",
  "Text",
  "Small Text",
  "Long Text",
  "Text Editor",
  "Markdown Editor",
  "Code",
  "HTML",
  "HTML Editor",
  "JSON",
  "Password",
  "Secret",
  "Color",
  "Image",
  "File",
  "Attach",
  "Attach Image",
  "Attachment Gallery",
  "Signature",
  "Barcode",
  "Geolocation",
  "Phone",
  "Email",
  "URL",
  "Read Only",
  "Button",
  "Heading",
  "Widget",
  "Tab Break",
  "Section Break",
  "Column Break",
]);

/**
 * Fieldtypes a widget parameter may be edited with: the form catalog minus the
 * document-bound entries, plus `Table MultiSelect`. `Read Only` is drawable
 * but carries no value; layout markers arrange the panel.
 */
const PARAM_FIELDTYPES: ReadonlySet<string> = new Set([
  "Data",
  "Text",
  "Small Text",
  "Long Text",
  "Text Editor",
  "Markdown Editor",
  "Code",
  "Link",
  "Dynamic Link",
  "Select",
  "Int",
  "Float",
  "Currency",
  "Percent",
  "Rating",
  "Duration",
  "Check",
  "Date",
  "Datetime",
  "Time",
  "Week",
  "Password",
  "Color",
  "Email",
  "Phone",
  "URL",
  "JSON",
  "Geolocation",
  "Signature",
  "Barcode",
  "Image",
  "File",
  "Attach",
  "Attach Image",
  "Table MultiSelect",
  "Tab Break",
  "Section Break",
  "Column Break",
  "Heading",
  "HTML",
  "Read Only",
]);

/** Fieldtypes that arrange the panel but never carry a stored value. */
const LAYOUT_FIELDTYPES: ReadonlySet<string> = new Set([
  "Tab Break",
  "Section Break",
  "Column Break",
  "Heading",
  "HTML",
]);

/** Canonical wire spelling of a fieldtype, or `undefined` when unknown. */
export function canonicalFieldtype(name: string): string | undefined {
  const trimmed = name.trim();
  return FIELD_TYPES.has(trimmed) ? trimmed : undefined;
}

/**
 * The form fieldtype that edits a widget parameter, mirroring
 * `views/dashboard/params/fieldtype.rs`: a canonical drawable fieldtype wins
 * as declared, then `options` means a select, then the legacy kinds map to
 * their equivalents, and anything unknown degrades to `Data`.
 */
export function paramFieldtype(param: WidgetParam): string {
  const canonical = canonicalFieldtype(param["value-type"]);
  if (canonical !== undefined && PARAM_FIELDTYPES.has(canonical)) {
    return canonical;
  }
  if (param.options.length > 0) {
    return "Select";
  }
  switch (param["value-type"]) {
    case "bool":
      return "Check";
    case "number":
      return "Float";
    case "doctype":
      return "Link";
    case "json":
      return "JSON";
    default:
      return "Data";
  }
}

export type ParamControl =
  | "layout"
  | "check"
  | "select"
  | "number"
  | "json"
  | "textarea"
  | "link"
  | "date"
  | "datetime"
  | "time"
  | "week"
  | "color"
  | "email"
  | "url"
  | "password"
  | "readonly"
  | "text";

/** The control a widget parameter is edited with. */
export function paramControl(param: WidgetParam): ParamControl {
  switch (paramFieldtype(param)) {
    case "Tab Break":
    case "Section Break":
    case "Column Break":
    case "Heading":
    case "HTML":
      return "layout";
    case "Check":
      return "check";
    case "Select":
      return "select";
    case "Int":
    case "Float":
    case "Currency":
    case "Percent":
    case "Rating":
    case "Duration":
      return "number";
    case "Date":
      return "date";
    case "Datetime":
      return "datetime";
    case "Time":
      return "time";
    case "Week":
      return "week";
    case "JSON":
    case "Code":
      return "json";
    case "Text":
    case "Small Text":
    case "Long Text":
    case "Text Editor":
    case "Markdown Editor":
      return "textarea";
    case "Link":
    case "Dynamic Link":
      return "link";
    case "Color":
      return "color";
    case "Email":
      return "email";
    case "URL":
      return "url";
    case "Password":
    case "Secret":
      return "password";
    case "Read Only":
      return "readonly";
    default:
      return "text";
  }
}

/**
 * Whether this parameter can write a value back. Layout markers and
 * display-only fields (`Read Only`, `HTML`, `Button`, `Table`, …) arrange the
 * panel but never create a `("", "")` key in the instance.
 */
export function paramCarriesValue(param: WidgetParam): boolean {
  const fieldtype = paramFieldtype(param);
  if (LAYOUT_FIELDTYPES.has(fieldtype)) {
    return false;
  }
  return !["Read Only", "Table", "Button", "Attachment Gallery"].includes(fieldtype);
}

/** Value of a parameter for an instance: stored first, definition's default next. */
export function paramValue(instance: WidgetInstance, param: WidgetParam): string {
  const stored = instance.params.find(([name]) => name === param.name);
  return stored === undefined ? (param.default ?? "") : stored[1];
}

/**
 * Write the edited values back with the contract's materialization rules
 * (`views/dashboard/params/sync.rs`): an empty value removes the key, a
 * non-check value equal to the definition's default is not frozen into the
 * instance, a `Check` always stores `"1"` when checked, and only stores `"0"`
 * when that overrides a default of `"1"`. Layout markers and display-only
 * fields are skipped.
 */
export function applyParams(
  instance: WidgetInstance,
  values: Record<string, string>,
  defs: WidgetParam[],
): WidgetInstance {
  const next = cloneWidget(instance);
  for (const param of defs) {
    if (param.hidden || !paramCarriesValue(param)) {
      continue;
    }
    const value = values[param.name];
    if (value === undefined) {
      continue;
    }
    const hadKey = next.params.some(([name]) => name === param.name);
    if (paramControl(param) === "check") {
      if (value === "1") {
        upsert(next, param.name, "1");
      } else if (param.default === "1") {
        upsert(next, param.name, "0");
      } else {
        next.params = next.params.filter(([name]) => name !== param.name);
      }
      continue;
    }
    if (value === "") {
      next.params = next.params.filter(([name]) => name !== param.name);
    } else if (!hadKey && value === (param.default ?? "")) {
      continue;
    } else {
      upsert(next, param.name, value);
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
