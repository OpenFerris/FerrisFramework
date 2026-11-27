
import { ariaBool } from "@/lib/aria";
/**
 * The shell's small icon set.
 *
 * The Desk names its icons in metadata (`DeskModule.icon`, `DeskSidebarEntry.icon`)
 * and the Leptos build resolves those names against a Lucide catalogue. The
 * Solid shell only needs the chrome's own glyphs in M1, so this module keeps a
 * handful of hand-drawn paths and maps the metadata names onto them; an
 * unknown name degrades to a dot instead of an empty square.
 *
 * Every glyph is `currentColor`: colour comes from the surrounding token class,
 * never from the icon.
 */

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";

const SHAPES: Record<string, string[]> = {
  home: ["M3 10.5 12 3l9 7.5V21H3z", "M9 21v-6h6v6"],
  grid: ["M4 4h6v6H4z", "M14 4h6v6h-6z", "M4 14h6v6H4z", "M14 14h6v6h-6z"],
  search: ["M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z", "m20 20-4-4"],
  bell: ["M6 9a6 6 0 0 1 12 0c0 7 3 7 3 9H3c0-2 3-2 3-9", "M10 21h4"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  x: ["m6 6 12 12", "m18 6-12 12"],
  "chevron-down": ["m6 9 6 6 6-6"],
  "chevron-right": ["m9 6 6 6-6 6"],
  "chevron-left": ["m15 6-6 6 6 6"],
  panel: ["M3 5h18v14H3z", "M9 5v14", "M13 10l-2 2 2 2"],
  user: ["M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M4 21a8 8 0 0 1 16 0"],
  users: [
    "M9 4a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z",
    "M2 21a7 7 0 0 1 14 0",
    "M16 5.5a3 3 0 0 1 0 6",
    "M17 14.5a6 6 0 0 1 5 6.5",
  ],
  logout: ["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4", "m16 17 5-5-5-5", "M21 12H9"],
  palette: ["M12 3a9 9 0 0 0 0 18h1.5a2 2 0 0 0 0-4H12", "M7 9h.01", "M9 6h.01", "M15 6h.01", "M17 9h.01"],
  check: ["m5 12 4 4L19 6"],
  book: ["M4 4h6a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z", "M20 4h-6a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h6z"],
  settings: [
    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z",
    "M12 2v3",
    "M12 19v3",
    "M2 12h3",
    "M19 12h3",
    "m4.9 4.9 2.1 2.1",
    "m17 17 2.1 2.1",
    "m19.1 4.9-2.1 2.1",
    "m7 17-2.1 2.1",
  ],
  external: ["M14 3h7v7", "M21 3 10 14", "M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"],
  folder: ["M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"],
  calendar: ["M4 6h16v15H4z", "M8 3v4", "M16 3v4", "M4 10h16"],
  kanban: ["M4 4h4v16H4z", "M10 4h4v10h-4z", "M16 4h4v13h-4z"],
  tree: ["M5 4h6v4H5z", "M5 16h6v4H5z", "M13 16h6v4h-6z", "M8 8v8", "M8 14h8"],
  gantt: ["M4 6h9", "M4 11h14", "M4 16h7", "M2 20h20"],
  report: ["M4 20V10", "M10 20V4", "M16 20v-7", "M2 20h20"],
  file: ["M6 2h8l4 4v16H6z", "M14 2v4h4"],
  globe: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M3 12h18", "M12 3a14 14 0 0 1 0 18", "M12 3a14 14 0 0 0 0 18"],
  sun: ["M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z", "M12 2v2", "M12 20v2", "M2 12h2", "M20 12h2"],
  moon: ["M20 14.5A8.5 8.5 0 0 1 9.5 4a7.5 7.5 0 1 0 10.5 10.5z"],
  layers: ["m12 3 9 5-9 5-9-5z", "m3 13 9 5 9-5", "m3 17 9 5 9-5"],
  refresh: ["M20 12a8 8 0 1 1-2.34-5.66", "M20 4v5h-5"],
  "refresh-cw": ["M20 12a8 8 0 1 1-2.34-5.66", "M20 4v5h-5"],
  maximize: ["M8 3H3v5", "M16 3h5v5", "M21 16v5h-5", "M3 16v5h5"],
  minimize: ["M8 3v5H3", "M16 3v5h5", "M21 16h-5v5", "M3 16h5v5"],
  info: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 11v6", "M12 7h.01"],
  inbox: ["M4 4h16v16H4z", "M4 14h5l2 3h2l2-3h5"],
  star: [
    "M12 3.5l2.6 5.3 5.9.9-4.3 4.2 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.9z",
  ],
  "check-check": ["m3 12 4 4L15 8", "m11 12 4 4 6-8"],
  dot: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
};

const ALIASES: Record<string, string> = {
  house: "home",
  layoutgrid: "grid",
  panelsleft: "panel",
  panelleft: "panel",
  panelleftclose: "panel",
  panelleftopen: "panel",
  log: "logout",
  signout: "logout",
  logout: "logout",
  bookopen: "book",
  book: "book",
  gear: "settings",
  sliders: "settings",
  open: "external",
  externallink: "external",
  folderopen: "folder",
  boxes: "folder",
  briefcase: "folder",
  receipt: "file",
  filetext: "file",
  filechartcolumn: "report",
  chart: "report",
  chartcolumn: "report",
  calendar: "calendar",
  kanban: "kanban",
  tree: "tree",
  gantt: "gantt",
  globe: "globe",
  language: "globe",
  layers: "layers",
  submenu: "layers",
  "refresh-cw": "refresh",
  refreshcw: "refresh",
  maximize2: "maximize",
  minimize2: "minimize",
  "circle-help": "info",
  circlehelp: "info",
  "help-circle": "info",
  helpcircle: "info",
  inbox: "inbox",
  star: "star",
  "check-check": "check-check",
  checkcheck: "check-check",
  "user-round": "user",
  userround: "user",
};

export type IconName = string | null | undefined;

function normalize(name: IconName): string {
  return (name ?? "").toLowerCase().trim();
}

export function iconFor(name: IconName): string {
  const raw = normalize(name);
  if (raw === "") {
    return "dot";
  }
  // Metadata spells icons the Lucide way (`chevron-right`, `panel-left`);
  // the alias table uses the compact form. Try both, and keep the hyphenated
  // shape names intact — stripping `-` before the lookup turned every
  // `chevron-*` into the "unknown" dot.
  const compact = raw.replace(/[\s_-]/g, "");
  const alias = ALIASES[raw] ?? ALIASES[compact];
  if (alias !== undefined) {
    return alias;
  }
  if (raw in SHAPES) {
    return raw;
  }
  return compact in SHAPES ? compact : "dot";
}

export interface IconProps {
  name: IconName;
  class?: string;
  /** Screen-reader text; the glyph is decorative when this is omitted. */
  label?: string;
}

export function Icon(props: IconProps): JSX.Element {
  const key = () => iconFor(props.name);
  return (
    <svg
      class={props.class ?? "size-4"}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={props.label === undefined ? "true" : undefined}
      role={props.label === undefined ? undefined : "img"}
      aria-label={props.label}
    >
      <For each={SHAPES[key()] ?? SHAPES.dot}>
        {(path) => <path d={path} />}
      </For>
    </svg>
  );
}
