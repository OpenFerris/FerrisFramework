/**
 * Dashboard wire shapes and appearance ceilings.
 *
 * The contracts live in `FerrisCore/ferris-schema/src/contract/{ui,style}.rs`
 * and the desktop renders them the same way `ferris-web/src/views/dashboard`
 * does. ts-rs does not export those structs yet (the known M1 exception, see
 * `src/app/types.ts`), so the interfaces below are field-for-field mirrors.
 *
 * This module is declarations only: no readers, no I/O, no grid math. The
 * defensive parsers live in `model.ts`, the grid contract in `layout.ts` and
 * its executable port in `grid.ts`; `model.ts` re-exports everything here so
 * `@/components/dashboard/model` stays the one import path.
 */

import type { GridSize } from "./layout";

/** The owner tag the native `Dashboard` documents ride under. */
export const NATIVE_OWNER = "db";
/** Catalogue key of the palette's ungrouped shelf. */
export const UNGROUPED = "views.dashboard.palette.others";

/** Ceilings of the appearance contract (`style.rs`). */
export const MAX_BORDER_WIDTH = 8;
export const MAX_RADIUS = 32;
export const MAX_PADDING = 64;
export const MAX_GAP = 64;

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
  /** Mobile-stage default footprint (36 × 64 cells). */
  mobile_size?: GridSize;
  /** Mobile-stage minimum footprint (36 × 64 cells). */
  mobile_min?: GridSize;
  style?: StyleSpec;
  /** Whether the visual editor palette offers this definition (default true). */
  visible_in_editor?: boolean;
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
  /** Children of a `host.container`, relative to its placed span and rows. */
  children?: WidgetInstance[];
}

export interface DashboardStyle {
  background?: string;
  background_custom?: string;
  gap_px?: number;
  columns?: number;
  row_height_px?: number;
  max_rows?: number;
  title_full_screen?: boolean;
  expandable?: boolean;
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
  /** Desktop arrangement in 64 × 36 stage cells. */
  widgets: WidgetInstance[];
  /** Independent mobile arrangement in 36 × 64 stage cells; empty derives proportionally. */
  mobile_widgets?: WidgetInstance[];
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
  mobile_widgets: WidgetInstance[];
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

/** One declaration paired with the app that made it. */
export interface SlotExtension {
  owner: string;
  extension: UiExtension;
}
