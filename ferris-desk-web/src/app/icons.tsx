/**
 * The Desk's icon resolver.
 *
 * Metadata names its icons the Lucide way (`House`, `FileText`, `bar-chart-3`,
 * `panel-left`) and the shell, list and form surfaces all draw those names
 * through this one module. Names are resolved against a curated Lucide map:
 * importing the whole `icons` record would pull the complete catalogue into
 * the bundle, while the set below covers every name this repository uses plus
 * the common Frappe/Lucide spellings. An unknown name degrades to a visible
 * `Circle`, never to an empty SVG.
 *
 * Every glyph is `currentColor`: colour comes from the surrounding token class,
 * never from the icon.
 */

import { For, Show } from "solid-js";
import { Dynamic } from "@solidjs/web";
import type { JSX } from "@solidjs/web";
import {
  icons as LUCIDE,
  ArrowDown,
  ArrowUp,
  Bell,
  BookOpen,
  Boxes,
  Briefcase,
  Building2,
  Calendar,
  CaseSensitive,
  ChartColumn,
  ChartGantt,
  ChartPie,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsDown,
  ChevronsUp,
  Circle,
  CircleCheck,
  CircleX,
  ClipboardList,
  Clock,
  Columns3,
  Copy,
  CornerDownRight,
  Database,
  Download,
  Upload,
  Ellipsis,
  EllipsisVertical,
  Equal,
  ExternalLink,
  Eye,
  EyeOff,
  FileChartColumn,
  FileText,
  Filter,
  Folder,
  FolderOpen,
  FolderTree,
  FunnelX,
  Globe,
  Hammer,
  Heart,
  History,
  House,
  Inbox,
  Info,
  Kanban,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  LayoutPanelLeft,
  Link,
  List,
  ListTree,
  Lock,
  LogOut,
  Mail,
  Maximize,
  Menu,
  MessageSquare,
  Minimize,
  Minus,
  Monitor,
  Moon,
  Network,
  Package,
  Palette,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Paperclip,
  Pencil,
  Plug,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Server,
  Smartphone,
  Settings,
  Share2,
  Sheet,
  Shield,
  SquareCheck,
  Star,
  Sun,
  Table,
  Tag,
  Trash2,
  TrendingUp,
  TriangleAlert,
  Truck,
  Unlock,
  User,
  UserPlus,
  UserRound,
  Users,
  Wrench,
  X,
  Zap,
  type IconNode,
} from "lucide";

import { isIconUrl, isSvgMarkup, sanitizeSvg } from "@/lib/svg";

/**
 * Curated name → glyph map.
 *
 * Keys are normalised (lowercase, hyphen-separated) Lucide names; the extra
 * keys are the app's semantic aliases and the spellings the Frappe metadata
 * and the Leptos reference use. `iconFor` returns one of these keys.
 */
const ICONS: Record<string, IconNode> = {
  // Chrome and navigation.
  home: House,
  house: House,
  grid: LayoutGrid,
  "layout-grid": LayoutGrid,
  "layout-dashboard": LayoutDashboard,
  layout: LayoutGrid,
  dashboard: LayoutDashboard,
  search: Search,
  bell: Bell,
  menu: Menu,
  x: X,
  "chevron-down": ChevronDown,
  "chevron-up": ChevronUp,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "chevrons-up": ChevronsUp,
  "chevrons-down": ChevronsDown,
  panel: PanelLeft,
  "panel-left": PanelLeft,
  "panel-left-close": PanelLeftClose,
  "panel-left-open": PanelLeftOpen,
  "panel-right": PanelRight,
  "layout-panel-left": LayoutPanelLeft,
  "sidebar-close": PanelLeftClose,
  "sidebar-open": PanelLeftOpen,
  user: User,
  "user-round": UserRound,
  "user-plus": UserPlus,
  users: Users,
  logout: LogOut,
  "log-out": LogOut,
  log: LogOut,
  "sign-out": LogOut,
  external: ExternalLink,
  "external-link": ExternalLink,
  open: ExternalLink,
  refresh: RefreshCw,
  "refresh-cw": RefreshCw,
  help: Info,
  info: Info,
  "circle-help": Info,
  "help-circle": Info,
  palette: Palette,
  settings: Settings,
  "settings-2": Settings,
  gear: Settings,
  sliders: Settings,
  sun: Sun,
  moon: Moon,
  layers: Layers,
  submenu: Layers,
  book: BookOpen,
  "book-open": BookOpen,
  globe: Globe,
  language: Globe,
  maximize: Maximize,
  "maximize-2": Maximize,
  minimize: Minimize,
  "minimize-2": Minimize,
  check: Check,
  "check-check": CheckCheck,
  "circle-check": CircleCheck,
  "check-circle": CircleCheck,
  file: FileText,
  "file-text": FileText,
  "file-chart-column": FileChartColumn,
  "file-bar-chart": FileChartColumn,
  folder: Folder,
  "folder-open": FolderOpen,
  "folder-tree": FolderTree,
  calendar: Calendar,
  kanban: Kanban,
  "square-kanban": Kanban,
  tree: Network,
  "list-tree": ListTree,
  network: Network,
  gantt: ChartGantt,
  "chart-gantt": ChartGantt,
  "gantt-chart": ChartGantt,
  report: FileChartColumn,
  chart: ChartColumn,
  "chart-column": ChartColumn,
  "bar-chart": ChartColumn,
  "bar-chart-2": ChartColumn,
  "bar-chart-3": ChartColumn,
  "bar-chart-4": ChartColumn,
  "chart-pie": ChartPie,
  "pie-chart": ChartPie,
  inbox: Inbox,
  star: Star,
  dot: Circle,
  circle: Circle,
  "x-circle": CircleX,
  "circle-x": CircleX,
  "alert-triangle": TriangleAlert,
  "triangle-alert": TriangleAlert,
  clock: Clock,
  eye: Eye,
  "eye-off": EyeOff,
  lock: Lock,
  unlock: Unlock,
  minus: Minus,
  plus: Plus,
  more: Ellipsis,
  "more-horizontal": Ellipsis,
  "more-vertical": EllipsisVertical,
  ellipsis: Ellipsis,
  "ellipsis-vertical": EllipsisVertical,

  // List and form surfaces.
  filter: Filter,
  "filter-x": FunnelX,
  columns: Columns3,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  heart: Heart,
  message: MessageSquare,
  "message-square": MessageSquare,
  trash: Trash2,
  "trash-2": Trash2,
  download: Download,
  upload: Upload,
  printer: Printer,
  equal: Equal,
  "case-sensitive": CaseSensitive,
  list: List,
  "clipboard-list": ClipboardList,
  link: Link,
  package: Package,
  plug: Plug,
  shield: Shield,
  "trending-up": TrendingUp,
  zap: Zap,
  sheet: Sheet,
  table: Table,
  save: Save,
  copy: Copy,
  pencil: Pencil,
  rotate: RotateCw,
  paperclip: Paperclip,
  tag: Tag,
  "share-2": Share2,
  history: History,
  "corner-down-right": CornerDownRight,

  // App and workspace glyphs declared in metadata.
  boxes: Boxes,
  briefcase: Briefcase,
  "building-2": Building2,
  truck: Truck,
  receipt: Receipt,
  "square-check": SquareCheck,
  database: Database,
  server: Server,
  monitor: Monitor,
  smartphone: Smartphone,
  mail: Mail,
  hammer: Hammer,
  wrench: Wrench,
};

export type IconName = string | null | undefined;

/** Metadata spellings that do not survive a plain kebab-case conversion. */
const ALIASES: Record<string, string> = {
  panelsleft: "panel-left",
  panelleft: "panel-left",
  panelleftclose: "panel-left-close",
  panelleftopen: "panel-left-open",
  panelright: "panel-right",
  layoutpanelleft: "layout-panel-left",
  sidebar: "panel-left",
  layoutgrid: "grid",
  layoutdashboard: "layout-dashboard",
  "externallink": "external-link",
  "refreshcw": "refresh-cw",
  "checkcheck": "check-check",
  "circlecheck": "circle-check",
  "checkcircle": "circle-check",
  "circlex": "circle-x",
  "xcircle": "circle-x",
  "trianglealert": "triangle-alert",
  "alerttriangle": "alert-triangle",
  "filetext": "file-text",
  "chartcolumn": "chart-column",
  "chartpie": "chart-pie",
  "piechart": "chart-pie",
  "clipboardlist": "clipboard-list",
  "trendingup": "trending-up",
  "barchart": "bar-chart",
  "barchart2": "bar-chart-2",
  "barchart3": "bar-chart-3",
  "barchart4": "bar-chart-4",
  "filechartcolumn": "file-chart-column",
  "chartgantt": "chart-gantt",
  "ganttchart": "gantt-chart",
  "squarekanban": "square-kanban",
  "listtree": "list-tree",
  "building2": "building-2",
  "trash2": "trash-2",
  "settings2": "settings-2",
  "maximize2": "maximize-2",
  "minimize2": "minimize-2",
  "bar-chart2": "bar-chart-2",
  "bar-chart3": "bar-chart-3",
  "bar-chart4": "bar-chart-4",
  messagecircle: "message",
  messagesquare: "message-square",
  circlehelp: "circle-help",
  helpcircle: "circle-help",
  userround: "user-round",
  userplus: "user-plus",
};

/**
 * `"FileText"` → `"file-text"`, `"file_text"` → `"file-text"`,
 * `"barChart3"` → `"bar-chart3"`. Separators collapse and the rest lowercases;
 * the alias table repairs compact spellings that the split cannot see.
 */
function normalize(name: IconName): string {
  const raw = (name ?? "").trim();
  if (raw === "") {
    return "";
  }
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .toLowerCase();
}

/**
 * The complete Lucide catalogue, indexed so an app can name **any** icon by its
 * id — not only the ones this repository itself imports. Keys cover the
 * kebab-case id (`thermometer-snowflake`), the compact spelling
 * (`thermometersnowflake`) and the lowercased PascalCase name.
 */
const LUCIDE_INDEX: Map<string, IconNode> = (() => {
  const index = new Map<string, IconNode>();
  for (const [name, node] of Object.entries(LUCIDE)) {
    const id = normalize(name);
    index.set(id, node);
    index.set(id.replace(/-/g, ""), node);
    index.set(name.toLowerCase(), node);
  }
  return index;
})();

/** Whether a value is something the icon renderer can draw. */
export function isIcon(value: IconName): boolean {
  const raw = (value ?? "").trim();
  return raw !== "" && (isSvgMarkup(raw) || isIconUrl(raw) || iconFor(raw) !== "circle");
}

/**
 * Resolve a metadata name to the key of the glyph it names.
 *
 * The curated map and its semantic aliases win (they pin the glyphs the Desk
 * uses today); anything else is looked up in the full Lucide catalogue, so a
 * Lucide id an app picks itself resolves without a code change. Unknown names
 * fall back to `circle`, never to a blank icon.
 */
export function iconFor(name: IconName): string {
  const key = normalize(name);
  if (key === "") {
    return "circle";
  }
  if (key in ICONS) {
    return key;
  }
  const alias = ALIASES[key] ?? ALIASES[key.replace(/-/g, "")];
  if (alias !== undefined && alias in ICONS) {
    return alias;
  }
  if (key.replace(/-/g, "") in ICONS) {
    return key.replace(/-/g, "");
  }
  if (LUCIDE_INDEX.has(key) || LUCIDE_INDEX.has(key.replace(/-/g, ""))) {
    return key;
  }
  return "circle";
}

function nodeFor(name: IconName): IconNode {
  const key = iconFor(name);
  return ICONS[key] ?? LUCIDE_INDEX.get(key) ?? Circle;
}

export interface IconProps {
  name: IconName;
  class?: string;
  /** Screen-reader text; the glyph is decorative when this is omitted. */
  label?: string;
}

/**
 * One glyph. The value may be a Lucide id (`thermometer`), a small inline
 * `<svg>` (sanitised first) or an image URL/data URL. Everything the Desk and
 * the apps draw goes through this component, so a folder, a button or a
 * workspace can wear custom artwork without a second renderer.
 */
export function Icon(props: IconProps): JSX.Element {
  const size = (): string => props.class ?? "size-4";
  const raw = (): string => (props.name ?? "").trim();
  const svg = (): string | null => (isSvgMarkup(raw()) ? sanitizeSvg(raw()) : null);
  const url = (): string | null => (svg() === null && isIconUrl(raw()) ? raw() : null);
  const key = (): string => (svg() === null && url() === null ? iconFor(props.name) : "custom");
  const node = (): IconNode => nodeFor(props.name);

  return (
    <Show
      when={svg()}
      fallback={
        <Show
          when={url()}
          fallback={
            <svg
              class={size()}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.75"
              stroke-linecap="round"
              stroke-linejoin="round"
              // The desk tiles already use `data-icon` for the drag/drop id, so
              // the glyph exposes its Lucide name under a namespaced attribute.
              data-lucide={key()}
              data-icon-name={key()}
              aria-hidden={props.label === undefined ? "true" : undefined}
              role={props.label === undefined ? undefined : "img"}
              aria-label={props.label}
            >
              <For each={node()}>
                {([tag, attrs]) => <Dynamic component={tag} {...attrs} />}
              </For>
            </svg>
          }
        >
          {(src) => (
            <img
              src={src()}
              class={size()}
              alt={props.label ?? ""}
              aria-hidden={props.label === undefined ? "true" : undefined}
              data-icon-name="custom"
            />
          )}
        </Show>
      }
    >
      {(markup) => (
        <span
          class={`inline-flex items-center justify-center ${size()}`}
          role={props.label === undefined ? undefined : "img"}
          aria-label={props.label}
          aria-hidden={props.label === undefined ? "true" : undefined}
          data-icon-name="custom"
          innerHTML={markup()}
        />
      )}
    </Show>
  );
}
