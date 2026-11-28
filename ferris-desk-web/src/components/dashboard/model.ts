/**
 * Dashboard wire shapes, grid placement and appearance rules.
 *
 * The contracts live in `FerrisCore/ferris-schema/src/contract/{layout,ui,
 * style}.rs` and the desktop renders them the same way `ferris-web/src/views/
 * dashboard` does. ts-rs does not export those structs yet (the known M1
 * exception, see `src/app/types.ts`), so the interfaces below are field-for-
 * field mirrors and every reader is defensive: a malformed payload degrades to
 * "declares nothing" instead of throwing.
 *
 * The grid functions are a direct port of `contract::layout` (same constants,
 * same clamp order, same `normalize` semantics) because the server runs that
 * function again on `PUT`: a clamp only one side knows is exactly how a saved
 * layout comes back shifted. Everything here is pure and unit-tested without a
 * browser; network I/O lives in `components/dashboard/data.ts`.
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
/** Ceilings of the appearance contract (`style.rs`). */
export const MAX_BORDER_WIDTH = 8;
export const MAX_RADIUS = 32;
export const MAX_PADDING = 64;
export const MAX_GAP = 64;

/** The owner tag the native `Dashboard` documents ride under. */
export const NATIVE_OWNER = "db";
/** Catalogue key of the palette's ungrouped shelf. */
export const UNGROUPED = "views.dashboard.palette.others";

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

export interface WidgetParam {
  name: string;
  label?: string;
  /** Wire name is `value-type`. */
  "value-type": string;
  default?: string;
  options: string[];
  required: boolean;
  description?: string;
  group?: string;
  placeholder?: string;
  depends_on?: string;
  read_only: boolean;
  hidden: boolean;
}

export interface StyleSpec {
  background?: string;
  background_custom?: string;
  border_color?: string;
  border_width?: number;
  border_radius?: number;
  padding?: number;
  shadow?: string;
}

export interface WidgetDef {
  name: string;
  label: string;
  component: string;
  type: string;
  params: WidgetParam[];
  description?: string;
  requires?: string;
  events: string[];
  icon?: string;
  category?: string;
  preview?: string;
  code_url?: string;
  style_url?: string;
  size?: GridSize;
  min?: GridSize;
  style?: StyleSpec;
}

export interface WidgetInstance {
  id: string;
  widget: string;
  label?: string;
  show_title?: boolean;
  subtitle?: string;
  show_subtitle?: boolean;
  params: Array<[string, string]>;
  span?: number;
  col?: number;
  row?: number;
  rows?: number;
  style?: StyleSpec;
}

export interface DashboardStyle {
  background?: string;
  background_custom?: string;
  gap_px?: number;
  padding_px?: number;
  border_radius?: number;
  title_full_screen?: boolean;
}

export interface DashboardConfig {
  dashboard_id?: string;
  style: DashboardStyle;
}

export interface Dashboard {
  id: string;
  label: string;
  route: string;
  default: boolean;
  style?: DashboardStyle;
  widgets: WidgetInstance[];
}

/**
 * One `ui_extensions` declaration: a custom element an app publishes for a
 * host surface (`ferris-web/src/ext/mod.rs` on the reference side). The Desk
 * mounts only the whole-view `form.view` declaration.
 *
 * `component: "iframe"` is the documented escape hatch: the Desk mounts a
 * same-origin `<iframe>` instead of `<ferris-iframe>`.
 */
export interface UiExtension {
  /** Declared surface; `form.view` is the one the Desk mounts. */
  slot: string;
  /** DocType this declaration is scoped to; absent applies to every one. */
  doctype?: string;
  /** Custom element (without the `ferris-` prefix), or `"iframe"`. */
  component: string;
  label?: string;
  /** Initial props; a `$field` value is projected from the row document. */
  props: Array<[string, string]>;
  /** Role/capability required to see the extension (client-side visibility). */
  requires?: string;
}

/** One website route an app publishes (`contract::WebsiteRoute`). */
export interface WebsiteRoute {
  path: string;
  component: string;
  /** `"page"` (default) or `"bare"` (no desk chrome). */
  type: string;
}

export interface Website {
  routes: WebsiteRoute[];
}

export interface AppUi {
  owner: string;
  /**
   * Declared extensions. Optional in TypeScript only so hand-written fixtures
   * written before M7 keep compiling; `parseUiFeed` always fills it in.
   */
  extensions?: UiExtension[];
  dashboards: Dashboard[];
  widgets: WidgetDef[];
  website?: Website;
  /** UI asset paths (scripts/stylesheets), served at `/plugins/{owner}/asset/…`. */
  assets?: string[];
}

export interface UiFeed {
  revision: string;
  apps: AppUi[];
}

export interface DashboardLayout {
  editable: boolean;
  customized: boolean;
  widgets: WidgetInstance[];
  config: DashboardConfig;
}

export interface DashboardSettings {
  style: DashboardStyle;
  editable: boolean;
}

export interface DocumentFormat {
  widgets?: string;
  layout?: string;
  label?: string;
  config?: string;
}

export type DashboardBinding =
  | { kind: "direct"; id: string; native: boolean }
  | { kind: "link"; field: string }
  | { kind: "document"; format: DocumentFormat };

/* -------------------------------------------------------------------------- */
/* Readers                                                                    */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function optionalBool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function gridSize(value: unknown): GridSize | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const span = optionalNumber(value.span);
  const rows = optionalNumber(value.rows);
  if (span === undefined && rows === undefined) {
    return undefined;
  }
  return { span: span ?? 1, rows: rows ?? 1 };
}

function parseStyle(value: unknown): StyleSpec | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const style: StyleSpec = {
    background: optionalText(value.background),
    background_custom: optionalText(value.background_custom),
    border_color: optionalText(value.border_color),
    border_width: optionalNumber(value.border_width),
    border_radius: optionalNumber(value.border_radius),
    padding: optionalNumber(value.padding),
    shadow: optionalText(value.shadow),
  };
  return hasKeys(style) ? style : undefined;
}

export function parseDashboardStyle(value: unknown): DashboardStyle {
  if (!isRecord(value)) {
    return {};
  }
  return {
    background: optionalText(value.background),
    background_custom: optionalText(value.background_custom),
    gap_px: optionalNumber(value.gap_px),
    padding_px: optionalNumber(value.padding_px),
    border_radius: optionalNumber(value.border_radius),
    title_full_screen: optionalBool(value.title_full_screen),
  };
}

function hasKeys(value: object): boolean {
  return Object.values(value).some((entry) => entry !== undefined);
}

function parseParams(value: unknown): Array<[string, string]> {
  if (!Array.isArray(value)) {
    return [];
  }
  const params: Array<[string, string]> = [];
  for (const entry of value) {
    if (Array.isArray(entry) && entry.length >= 2) {
      const name = text(entry[0]);
      const paramValue = text(entry[1]);
      if (name !== "") {
        params.push([name, paramValue]);
      }
    }
  }
  return params;
}

function parseWidgetParam(value: unknown): WidgetParam | null {
  if (!isRecord(value)) {
    return null;
  }
  const name = text(value.name);
  if (name === "") {
    return null;
  }
  return {
    name,
    label: optionalText(value.label),
    "value-type": text(value["value-type"], "string"),
    default: optionalText(value.default),
    options: Array.isArray(value.options)
      ? value.options.filter((option): option is string => typeof option === "string")
      : [],
    required: value.required === true,
    description: optionalText(value.description),
    group: optionalText(value.group),
    placeholder: optionalText(value.placeholder),
    depends_on: optionalText(value.depends_on),
    read_only: value.read_only === true,
    hidden: value.hidden === true,
  };
}

export function parseWidgetDef(value: unknown): WidgetDef | null {
  if (!isRecord(value)) {
    return null;
  }
  const name = text(value.name);
  if (name === "") {
    return null;
  }
  const params = Array.isArray(value.params)
    ? value.params
        .map(parseWidgetParam)
        .filter((param): param is WidgetParam => param !== null)
    : [];
  return {
    name,
    label: text(value.label),
    component: text(value.component),
    type: text(value.type),
    params,
    description: optionalText(value.description),
    requires: optionalText(value.requires),
    events: Array.isArray(value.events)
      ? value.events.filter((event): event is string => typeof event === "string")
      : [],
    icon: optionalText(value.icon),
    category: optionalText(value.category),
    preview: optionalText(value.preview),
    code_url: optionalText(value.code_url),
    style_url: optionalText(value.style_url),
    size: gridSize(value.size),
    min: gridSize(value.min),
    style: parseStyle(value.style),
  };
}

export function parseWidgetInstance(value: unknown): WidgetInstance | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    id: text(value.id),
    widget: text(value.widget),
    label: optionalText(value.label),
    show_title: optionalBool(value.show_title),
    subtitle: optionalText(value.subtitle),
    show_subtitle: optionalBool(value.show_subtitle),
    params: parseParams(value.params),
    span: optionalNumber(value.span),
    col: optionalNumber(value.col),
    row: optionalNumber(value.row),
    rows: optionalNumber(value.rows),
    style: parseStyle(value.style),
  };
}

function parseWidgets(value: unknown): WidgetInstance[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map(parseWidgetInstance)
    .filter((widget): widget is WidgetInstance => widget !== null);
}

/** One slot declaration, or `null` when it carries no slot or component. */
export function parseUiExtension(value: unknown): UiExtension | null {
  if (!isRecord(value)) {
    return null;
  }
  const slot = text(value.slot);
  const component = text(value.component);
  if (slot === "" || component === "") {
    return null;
  }
  return {
    slot,
    doctype: optionalText(value.doctype),
    component,
    label: optionalText(value.label),
    props: parseParams(value.props),
    requires: optionalText(value.requires),
  };
}

export function parseWebsiteRoute(value: unknown): WebsiteRoute | null {
  if (!isRecord(value)) {
    return null;
  }
  const path = text(value.path);
  const component = text(value.component);
  if (path === "" || component === "") {
    return null;
  }
  // The wire key is `type` (`#[serde(rename = "type")]`); `kind` is accepted
  // for fixtures written against the spec-side name.
  return {
    path,
    component,
    type: text(value.type ?? value.kind, "page"),
  };
}

export function parseWebsite(value: unknown): Website | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (!Array.isArray(value.routes)) {
    return { routes: [] };
  }
  return {
    routes: value.routes
      .map(parseWebsiteRoute)
      .filter((route): route is WebsiteRoute => route !== null),
  };
}

export function parseDashboard(value: unknown): Dashboard | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = text(value.id);
  if (id === "") {
    return null;
  }
  const style = parseDashboardStyle(value.style);
  return {
    id,
    label: text(value.label),
    route: text(value.route),
    default: value.default === true,
    style: hasKeys(style) ? style : undefined,
    widgets: parseWidgets(value.widgets),
  };
}

export function parseUiFeed(value: unknown): UiFeed | null {
  // The envelope is `{revision, apps}`; a bare array is accepted for a fixture
  // written against the older shape, never emitted by the server.
  const appsValue = Array.isArray(value) ? value : isRecord(value) ? value.apps : null;
  if (!Array.isArray(appsValue)) {
    return null;
  }
  const apps: AppUi[] = [];
  for (const entry of appsValue) {
    if (!isRecord(entry)) {
      continue;
    }
    const owner = text(entry.owner);
    if (owner === "") {
      continue;
    }
    apps.push({
      owner,
      extensions: Array.isArray(entry.extensions)
        ? entry.extensions
            .map(parseUiExtension)
            .filter((extension): extension is UiExtension => extension !== null)
        : [],
      dashboards: Array.isArray(entry.dashboards)
        ? entry.dashboards
            .map(parseDashboard)
            .filter((dashboard): dashboard is Dashboard => dashboard !== null)
        : [],
      widgets: Array.isArray(entry.widgets)
        ? entry.widgets
            .map(parseWidgetDef)
            .filter((def): def is WidgetDef => def !== null)
        : [],
      website: parseWebsite(entry.website),
      assets: Array.isArray(entry.assets)
        ? entry.assets.filter((asset): asset is string => typeof asset === "string")
        : [],
    });
  }
  return {
    revision: isRecord(value) ? text(value.revision) : "",
    apps,
  };
}

export function parseDashboardLayout(value: unknown): DashboardLayout | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    editable: value.editable === true,
    customized: value.customized === true,
    widgets: parseWidgets(value.widgets),
    config: {
      dashboard_id: isRecord(value.config) ? optionalText(value.config.dashboard_id) : undefined,
      style: parseDashboardStyle(isRecord(value.config) ? value.config.style : undefined),
    },
  };
}

export function parseDashboardSettings(value: unknown): DashboardSettings {
  const record = isRecord(value) ? value : {};
  return {
    style: parseDashboardStyle(record.style),
    editable: record.editable === true,
  };
}

export function parseDashboardView(value: unknown): DocumentFormat | null {
  if (!isRecord(value)) {
    return null;
  }
  if (value.document === undefined || value.document === null) {
    return null;
  }
  const format = isRecord(value.document) ? value.document : {};
  return {
    widgets: optionalText(format.widgets),
    layout: optionalText(format.layout),
    label: optionalText(format.label),
    config: optionalText(format.config),
  };
}

/** `DynMeta::view === "dashboard"` (`DocView` serializes snake_case). */
export function isDashboardMeta(meta: unknown): boolean {
  return isRecord(meta) && meta.view === "dashboard";
}

/**
 * Which dashboard `/desk/:module/:doctype/:name` opens, mirroring
 * `DashboardView::binding_for`: a wrapper wins, then the document binding,
 * then a fixed id, then the document itself (native).
 */
export function dashboardBinding(meta: unknown, docname: string): DashboardBinding {
  const view = isRecord(meta) && isRecord(meta.dashboard) ? meta.dashboard : {};
  const linkField = optionalText(view.link_field);
  if (linkField !== undefined) {
    return { kind: "link", field: linkField };
  }
  const format = parseDashboardView({ document: view.document });
  if (format !== null) {
    return { kind: "document", format };
  }
  const fixed = optionalText(view.dashboard);
  if (fixed !== undefined) {
    return { kind: "direct", id: fixed, native: false };
  }
  return { kind: "direct", id: docname, native: true };
}

/** `DocumentFormat` field with its canonical fallback. */
export function formatField(
  format: DocumentFormat,
  key: keyof DocumentFormat,
  canonical: string,
): string {
  const value = format[key];
  return value === undefined || value === "" ? canonical : value;
}

export function formatLabel(format: DocumentFormat): string {
  return formatField(format, "label", "label");
}

export function formatWidgets(format: DocumentFormat): string {
  return formatField(format, "widgets", "widgets");
}

/** A document's `widgets` field in either shape (`JSON` array or `Code` text). */
export function widgetInstances(value: unknown): WidgetInstance[] {
  if (Array.isArray(value)) {
    return parseWidgets(value);
  }
  if (typeof value === "string") {
    try {
      return parseWidgets(JSON.parse(value) as unknown);
    } catch {
      return [];
    }
  }
  return [];
}

/** A `style` field that is either a JSON object or its serialized text. */
export function documentStyle(value: unknown): DashboardStyle | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === "string") {
    try {
      return parseDashboardStyle(JSON.parse(value) as unknown);
    } catch {
      return undefined;
    }
  }
  return isRecord(value) ? parseDashboardStyle(value) : undefined;
}

/** One declaration paired with the app that made it. */
export interface SlotExtension {
  owner: string;
  extension: UiExtension;
}

/**
 * Whether a declaration applies to `current`.
 *
 * DocTypes compare case-insensitively. A declaration **without** a doctype
 * applies to every doctype; one **with** a doctype never matches the
 * document-less case (`current === null`), so a doctype-scoped declaration is
 * ignored instead of leaking into a surface with no document.
 */
export function doctypeMatches(
  declared: string | null | undefined,
  current: string | null | undefined,
): boolean {
  if (declared === null || declared === undefined || declared === "") {
    return true;
  }
  if (current === null || current === undefined || current === "") {
    return false;
  }
  return declared.toLowerCase() === current.toLowerCase();
}
