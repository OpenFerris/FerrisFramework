/**
 * Low-level table pieces for the virtualized list.
 *
 * The list uses ARIA roles on native `<div>`s instead of a real `<table>`
 * because `@tanstack/solid-virtual` positions rows absolutely; absolutely
 * positioned `<tr>` elements break column alignment in every engine. The roles
 * (`table`, `rowgroup`, `row`, `columnheader`, `cell`) keep the semantics and
 * the keyboard/screen-reader behaviour of a table without pretending the DOM is
 * something it is not.
 *
 * Header cells own the sort affordance: a `<button>` inside a `columnheader`,
 * with `aria-sort` on the header itself.
 */

import clsx from "clsx";
import { Show, splitProps, type JSX } from "solid-js";

export type AriaSort = "ascending" | "descending" | "none";

export interface TableProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function Table(props: TableProps) {
  const [local, rest] = splitProps(props, ["class", "children"]);
  return (
    <div {...rest} role="table" class={clsx("fd-table", local.class)}>
      {local.children}
    </div>
  );
}

export interface TableViewportProps extends JSX.HTMLAttributes<HTMLDivElement> {
  /** The scroll container, for `@tanstack/solid-virtual`. */
  elementRef?: (element: HTMLDivElement) => void;
}

export function TableViewport(props: TableViewportProps) {
  const [local, rest] = splitProps(props, ["class", "children", "elementRef"]);
  return (
    <div {...rest} ref={local.elementRef} class={clsx("fd-table__viewport", local.class)}>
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
      aria-selected={local.selected}
      class={clsx(
        "fd-table__row",
        local.head && "fd-table__row--head",
        local.virtual && "fd-table__row--virtual",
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
      class={clsx("fd-table__cell", local.class)}
    >
      <Show
        when={local.onSort !== undefined}
        fallback={<span>{local.children}</span>}
      >
        <button type="button" class="fd-table__sort" onClick={() => local.onSort?.()}>
          <span>{local.children}</span>
          <span class="fd-table__sort-indicator" aria-hidden="true">
            {local.sort === "ascending" ? "▲" : local.sort === "descending" ? "▼" : "↕"}
          </span>
        </button>
      </Show>
    </div>
  );
}

export interface TableCellProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function TableCell(props: TableCellProps) {
  const [local, rest] = splitProps(props, ["class", "children"]);
  return (
    <div {...rest} role="cell" class={clsx("fd-table__cell", local.class)}>
      {local.children}
    </div>
  );
}

export interface TableBodyProps extends JSX.HTMLAttributes<HTMLDivElement> {
  /** Total virtual height, set by `@tanstack/solid-virtual`. */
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
    <div {...rest} role="rowgroup" class={clsx("fd-table__body", local.class)} style={style()}>
      {local.children}
    </div>
  );
}

export interface TableFooterProps extends JSX.HTMLAttributes<HTMLDivElement> {}

export function TableFooter(props: TableFooterProps) {
  const [local, rest] = splitProps(props, ["class", "children"]);
  return (
    <div {...rest} class={clsx("fd-table__footer", local.class)}>
      {local.children}
    </div>
  );
}
