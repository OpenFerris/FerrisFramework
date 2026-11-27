/**
 * Low-level table pieces for the virtualized list — the Solid twin of the
 * parts in `ferris_web_ui::components::ui::table`.
 *
 * The list uses ARIA roles on native `<div>`s instead of a real `<table>`
 * because `lib/virtual` positions rows absolutely; absolutely
 * positioned `<tr>` elements break column alignment in every engine. The roles
 * (`table`, `rowgroup`, `row`, `columnheader`, `cell`) keep the semantics and
 * the keyboard/screen-reader behaviour of a table without pretending the DOM is
 * something it is not.
 *
 * Colour stays in `components.css` (`.ferris-table`, `__row:hover`,
 * `__head`, `__footer`, …); the geometry grid lives in `app.css` next to the
 * catalog for the same reason: an absolutely positioned row has to share the
 * column template with its header.
 *
 * Header cells own the sort affordance: a `<button>` inside a `columnheader`,
 * with `aria-sort` on the header itself.
 */

import { ariaBool } from "@/lib/aria";
import { splitProps } from "@/lib/solid-compat";

import { cn } from "@/lib/utils";
import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

export type AriaSort = "ascending" | "descending" | "none";

export interface TableProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function Table(props: TableProps) {
  const [local, rest] = splitProps(props, ["class", "children", "role"]);
  return (
    <div
      {...rest}
      role={local.role ?? "table"}
      data-slot="table"
      class={cn("ferris-table", local.class)}
    >
      {local.children}
    </div>
  );
}

export interface TableViewportProps extends JSX.HTMLAttributes<HTMLDivElement> {
  /** The scroll container, for `lib/virtual`. */
  elementRef?: (element: HTMLDivElement) => void;
}

export function TableViewport(props: TableViewportProps) {
  const [local, rest] = splitProps(props, ["class", "children", "elementRef"]);
  return (
    <div
      {...rest}
      ref={local.elementRef}
      data-slot="table-viewport"
      class={cn("ferris-table__viewport", local.class)}
    >
      {local.children}
    </div>
  );
}

export interface TableRowProps extends JSX.HTMLAttributes<HTMLDivElement> {
  head?: boolean;
  virtual?: boolean;
  selected?: boolean;
  columns?: string;
}

export function TableRow(props: TableRowProps) {
  const [local, rest] = splitProps(props, [
    "class",
    "children",
    "head",
    "virtual",
    "selected",
    "columns",
    "style",
  ]);
  const style = () => {
    if (local.columns === undefined) {
      return local.style;
    }
    if (typeof local.style === "string") {
      return `${local.style}; grid-template-columns: ${local.columns}`;
    }
    return { ...local.style, "grid-template-columns": local.columns };
  };
  return (
    <div
      {...rest}
      role="row"
      aria-selected={ariaBool(local.selected)}
      class={cn(
        "ferris-table__row",
        local.head && "ferris-table__row--head",
        local.virtual && "ferris-table__row--virtual",
        local.class,
      )}
      style={style()}
    >
      {local.children}
    </div>
  );
}

export interface TableHeaderCellProps extends JSX.HTMLAttributes<HTMLDivElement> {
  sort?: AriaSort;
  onSort?: () => void;
  children?: JSX.Element;
}

export function TableHeaderCell(props: TableHeaderCellProps) {
  const [local, rest] = splitProps(props, ["class", "children", "sort", "onSort"]);
  return (
    <div
      {...rest}
      role="columnheader"
      aria-sort={local.sort ?? "none"}
      class={cn("ferris-table__cell", local.class)}
    >
      <Show when={local.onSort !== undefined} fallback={local.children}>
        <button type="button" class="ferris-table__sort" onClick={() => local.onSort?.()}>
          <span>{local.children}</span>
          {/* Only the active column carries an arrow, exactly like the Desk:
              an indicator on every sortable header said "sorted" about six
              columns at once. */}
          <Show when={local.sort === "ascending" || local.sort === "descending"}>
            <span class="ferris-table__sort-indicator" aria-hidden="true">
              {local.sort === "ascending" ? "↑" : "↓"}
            </span>
          </Show>
        </button>
      </Show>
    </div>
  );
}

export interface TableCellProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function TableCell(props: TableCellProps) {
  const [local, rest] = splitProps(props, ["class", "children"]);
  return (
    <div {...rest} role="cell" class={cn("ferris-table__cell", local.class)}>
      {local.children}
    </div>
  );
}

export interface TableBodyProps extends JSX.HTMLAttributes<HTMLDivElement> {
  /** Total virtual height, set by `lib/virtual`. */
  height?: number;
}

export function TableBody(props: TableBodyProps) {
  const [local, rest] = splitProps(props, ["class", "children", "height", "style"]);
  const style = () => {
    const height = `${local.height ?? 0}px`;
    if (typeof local.style === "string") {
      return `${local.style}; height: ${height}`;
    }
    return { ...local.style, height };
  };
  return (
    <div
      {...rest}
      role="rowgroup"
      class={cn("ferris-table__body", local.class)}
      style={style()}
    >
      {local.children}
    </div>
  );
}

export interface TableFooterProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function TableFooter(props: TableFooterProps) {
  const [local, rest] = splitProps(props, ["class", "children"]);
  return (
    <div {...rest} class={cn("ferris-table__footer", local.class)}>
      {local.children}
    </div>
  );
}
