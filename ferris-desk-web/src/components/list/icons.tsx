/**
 * The list's icon vocabulary.
 *
 * The glyphs themselves come from the shared Lucide resolver in
 * `src/app/icons.tsx`; this module only keeps the list's narrower name union
 * and its props contract. Every glyph is `currentColor`: colour comes from the
 * surrounding token class, never from the icon.
 */

import type { JSX } from "@solidjs/web";

import { Icon } from "@/app/icons";

export type ListIconName =
  | "filter"
  | "filter-x"
  | "search"
  | "plus"
  | "x"
  | "columns"
  | "arrow-up"
  | "arrow-down"
  | "heart"
  | "inbox"
  | "message"
  | "trash"
  | "download"
  | "upload"
  | "printer"
  | "more"
  | "refresh"
  | "chevron-down"
  | "chevron-up"
  | "chevron-left"
  | "chevron-right"
  | "chevrons-up"
  | "chevrons-down"
  | "equal"
  | "case-sensitive"
  | "list"
  | "check"
  | "save"
  | "file"
  | "external"
  | "copy"
  | "pencil"
  | "settings"
  | "rotate"
  | "maximize"
  | "minimize"
  // An app may declare any Lucide id, a custom SVG or an image URL; the shared
  // resolver in `@/app/icons` draws them all.
  | (string & {});

export interface ListIconProps {
  name: ListIconName;
  class?: string;
  /** Screen-reader text; decorative when omitted. */
  label?: string;
}

export function ListIcon(props: ListIconProps): JSX.Element {
  return <Icon name={props.name} class={props.class} label={props.label} />;
}
