
import { ariaBool } from "@/lib/aria";
/**
 * The list's own glyphs.
 *
 * `src/app/icons.tsx` is the shell's set (M1) and belongs to the frame; the list
 * needs a few more shapes than it carries, so they live here until the two sets
 * are merged. Every glyph is `currentColor`: colour comes from the surrounding
 * token class, never from the path.
 */

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";

const SHAPES = {
  filter: ["M3 5h18", "M6 12h12", "M10 19h4"],
  "filter-x": ["M3 5h18", "M6 12h8", "M10 19h4", "m16 14 5 5", "m21 14-5 5"],
  plus: ["M12 5v14", "M5 12h14"],
  x: ["m6 6 12 12", "m18 6-12 12"],
  columns: ["M4 5h16v14H4z", "M10 5v14", "M16 5v14"],
  "arrow-up": ["M12 19V5", "m6 11 6-6 6 6"],
  "arrow-down": ["M12 5v14", "m6 13 6 6 6-6"],
  heart: [
    "M12 20s-7-4.35-7-9a4 4 0 0 1 7-2.65A4 4 0 0 1 19 11c0 4.65-7 9-7 9z",
  ],
  inbox: [
    "M22 12h-6l-2 3h-4l-2-3H2",
    "M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
  ],
  message: ["M4 5h16v11H9l-5 4z"],
  trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 14h10l1-14", "M10 11v6", "M14 11v6"],
  download: ["M12 4v11", "m7 10 5 5 5-5", "M4 20h16"],
  printer: ["M7 8V3h10v5", "M5 8h14v8H5z", "M8 16h8v5H8z"],
  more: ["M6 12h.01", "M12 12h.01", "M18 12h.01"],
  refresh: ["M20 12a8 8 0 1 1-2.34-5.66", "M20 4v5h-5"],
  "chevron-down": ["m6 9 6 6 6-6"],
  "chevron-up": ["m6 15 6-6 6 6"],
  "chevron-left": ["m15 18-6-6 6-6"],
  "chevron-right": ["m9 18 6-6-6-6"],
  "chevrons-up": ["m7 11 5-5 5 5", "m7 18 5-5 5 5"],
  "chevrons-down": ["m7 6 5 5 5-5", "m7 13 5 5 5-5"],
  equal: ["M5 9h14", "M5 15h14"],
  "case-sensitive": ["M3 18 7 6l4 12", "M4.5 14h5", "M14 9a3 3 0 0 1 6 0v9", "M20 14a3 3 0 0 0-6 0"],
  list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
  check: ["m5 12 4 4L19 6"],
  save: ["M5 4h11l3 3v13H5z", "M8 4v6h8V4", "M8 15h8v5H8z"],
  file: ["M6 3h8l4 4v14H6z", "M14 3v4h4", "M9 12h6", "M9 16h6"],
  external: ["M14 4h6v6", "M20 4 11 13", "M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5"],
  copy: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
  pencil: ["M12 20h9", "M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z"],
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
  rotate: ["M3 12a9 9 0 1 0 3-6.7", "M3 4v5h5"],
  maximize: ["M8 3H3v5", "M16 3h5v5", "M21 16v5h-5", "M3 16v5h5"],
  minimize: ["M8 3v5H3", "M16 3v5h5", "M21 16h-5v5", "M3 16h5v5"],
} as const;

export type ListIconName = keyof typeof SHAPES;

export interface ListIconProps {
  name: ListIconName;
  class?: string;
  /** Screen-reader text; decorative when omitted. */
  label?: string;
}

export function ListIcon(props: ListIconProps): JSX.Element {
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
      <For each={SHAPES[props.name]}>{(path) => <path d={path} />}</For>
    </svg>
  );
}
