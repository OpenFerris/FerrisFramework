
/**
 * The handful of glyphs the form surfaces need that the shell's icon set does
 * not carry (`src/app/icons.tsx` only covers the chrome).
 *
 * Paths are Lucide's, stroked with `currentColor` so colour still comes from the
 * surrounding token classes; the module keeps no palette of its own. Names match
 * the Leptos sidebar/top bar (`user-plus`, `paperclip`, `tag`, `share-2`,
 * `printer`, `pencil`, `user-round`, `message-square`, `history`, …) so the two
 * implementations read the same.
 */

import { For } from "solid-js";
import type { JSX } from "@solidjs/web";

const SHAPES: Record<string, string[]> = {
  plus: ["M5 12h14", "M12 5v14"],
  x: ["m6 6 12 12", "m18 6-12 12"],
  "user-plus": [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
    "M19 8v6",
    "M22 11h-6",
  ],
  paperclip: [
    "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48",
  ],
  tag: [
    "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z",
    "M7 7h.01",
  ],
  "share-2": [
    "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
    "M8.59 13.51l6.83 3.98",
    "M15.41 6.51l-6.82 3.98",
  ],
  printer: [
    "M6 9V2h12v7",
    "M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2",
    "M6 14h12v8H6z",
  ],
  pencil: ["M12 20h9", "M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z"],
  "user-round": ["M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10z", "M4 21a8 8 0 0 1 16 0"],
  "message-square": ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],
  history: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5", "M12 7v5l4 2"],
  "corner-down-right": ["m15 10 5 5-5 5", "M4 4v7a4 4 0 0 0 4 4h12"],
  "chevron-left": ["m15 18-6-6 6-6"],
  "chevron-right": ["m9 18 6-6-6-6"],
  ellipsis: ["M5 12h.01", "M12 12h.01", "M19 12h.01"],
  check: ["m5 12 4 4L19 6"],
  heart: [
    "M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z",
  ],
  dot: ["M12 12h.01"],
  search: ["M11 3a8 8 0 1 0 0 16 8 8 0 0 0 0-16z", "m21 21-4.3-4.3"],
};

export interface FormIconProps {
  name: keyof typeof SHAPES | string;
  class?: string;
}

export function FormIcon(props: FormIconProps): JSX.Element {
  const paths = (): string[] => SHAPES[props.name] ?? SHAPES.dot ?? [];
  return (
    <svg
      class={props.class ?? "size-4"}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <For each={paths()}>{(path) => <path d={path} />}</For>
    </svg>
  );
}
