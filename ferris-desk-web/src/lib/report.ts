/**
 * The report view's rules: filters, the server-side status split, columns and
 * CSV framing.
 *
 * Ported from `ferris-web/src/views/report_view.rs`, whose doc comment states
 * the contract this module keeps:
 *
 *   * **The counters are the server's.** Drafts/Submitted/Cancelled are three
 *     `list` calls with `limit_page_length=1` over the response's `total`.
 *     Counting the loaded rows described the first page, not the report.
 *   * The split describes the filtered set **without** the operator's status
 *     filter (otherwise all three counters would show that one status); the
 *     period and name filters do apply. The table below honours every filter.
 *   * `docstatus` is stored as a word (`draft`/`submitted`/`cancelled`), never
 *     as the column's smallint: a filter built from the rank matched no row.
 */

import type { ListFilter } from "@bindings/ListFilter";
import type { ListFilterOp } from "@bindings/ListFilterOp";

import type { JsonValue } from "@/types/bridge";

import { prettify, readString } from "./collection-meta";

/** Per-state counts read from the server: `(draft, submitted, cancelled)`. */
export type StatusCounts = [draft: number, submitted: number, cancelled: number];

/** The rank `docstatus` has in the three counters. */
export type StatusRank = 0 | 1 | 2;

/** The word the document stores for each rank, in rank order. */
export const DOCSTATUS_WORDS: readonly [string, string, string] = [
  "draft",
  "submitted",
  "cancelled",
];

export const STATUS_RANKS: readonly StatusRank[] = [0, 1, 2];

/** The word the document's `docstatus` carries for a rank. */
export function docstatusWord(rank: StatusRank): string {
  return DOCSTATUS_WORDS[rank];
}

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

/** One filter as `filter_fields` in the engine expects it: a 4-tuple row. */
export function filterTuple(filter: ListFilter): [string, string, string, boolean] {
  return [filter.field, filter.op, filter.value, filter.or];
}

/**
 * Encode filters as the `[[field, op, value, or?], …]` rows the engine parses.
 *
 * Same grammar as `ferris_schema::contract::list::filters_json`; the server
 * serializes the response's filters with it, so the two stay in step.
 */
export function filtersJson(filters: readonly ListFilter[]): string {
  return JSON.stringify(filters.map(filterTuple));
}

/** The operator's form state, one selector per line in the filter card. */
export interface ReportFilterState {
  /** `"" | "today" | "7d" | "30d" | "90d"`. */
  period: string;
  /** `"" | "draft" | "submitted" | "cancelled"`. */
  status: string;
  /** Matched against `name` with `like %term%`. */
  keyword: string;
}

function equals(field: string, value: string, op: ListFilterOp = "equals"): ListFilter {
  return { field, op, value, or: false };
}

/**
 * The filters the table runs with: period, then status, then name.
 *
 * The period tokens (`today`, `7d`, …) are the ones the engine understands;
 * the view sends them verbatim as a `gte` on `creation`, exactly like
 * `ReportFilters` in the Leptos Desk.
 */
export function reportFilters(state: ReportFilterState): ListFilter[] {
  const filters: ListFilter[] = [];
  if (state.period === "today" || state.period === "7d" || state.period === "30d" || state.period === "90d") {
    filters.push(equals("creation", state.period, "gte"));
  }
  if (state.status === "draft" || state.status === "submitted" || state.status === "cancelled") {
    filters.push(equals("docstatus", state.status));
  }
  const keyword = state.keyword.trim();
  if (keyword !== "") {
    filters.push(equals("name", `%${keyword}%`, "like"));
  }
  return filters;
}

/**
 * `base` without any `docstatus` filter, plus `docstatus = <word for rank>`.
 *
 * The operator's status filter is stripped because the three counters *are*
 * the status split; keeping it would make all three report the same number.
 */
export function withStatus(base: readonly ListFilter[], rank: StatusRank): ListFilter[] {
  const filters = base.filter((filter) => filter.field !== "docstatus").map((filter) => ({ ...filter }));
  filters.push(equals("docstatus", docstatusWord(rank)));
  return filters;
}

/* -------------------------------------------------------------------------- */
/* Counters                                                                   */
/* -------------------------------------------------------------------------- */

/** One counter's answer: the rank it was asked for and the server's `total`. */
export interface StatusCountResult {
  rank: StatusRank;
  total: number;
}

/**
 * Merge the three `limit_page_length=1` answers into the tuple the view draws.
 *
 * The result is indexed by rank, not by arrival order. A missing or duplicated
 * rank is a contract failure: rendering it as zero would claim there are no
 * drafts when the truth is that nobody asked successfully.
 */
export function mergeStatusCounts(results: readonly StatusCountResult[]): StatusCounts {
  const counts: StatusCounts = [0, 0, 0];
  const seen = new Set<number>();
  for (const result of results) {
    if (result.rank !== 0 && result.rank !== 1 && result.rank !== 2) {
      throw new Error(`unknown docstatus rank: ${String(result.rank)}`);
    }
    if (seen.has(result.rank)) {
      throw new Error(`duplicate docstatus counter: ${docstatusWord(result.rank)}`);
    }
    seen.add(result.rank);
    counts[result.rank] = result.total;
  }
  if (!seen.has(0) || !seen.has(1) || !seen.has(2)) {
    throw new Error("the status split needs the three counters");
  }
  return counts;
}

/* -------------------------------------------------------------------------- */
/* Columns                                                                    */
/* -------------------------------------------------------------------------- */

/** A display column derived from doctype metadata. */
export interface ReportColumn {
  fieldname: string;
  label: string;
  fieldtype: string;
  /** Set by grouped aggregate results; absent for a plain list column. */
  kind?: "group" | "aggregate";
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function labelOf(field: Record<string, unknown>): string {
  const label = text(field.label);
  if (label !== null) {
    return label;
  }
  return prettify(text(field.fieldname) ?? "");
}

/**
 * Columns shown in the report, mirroring `ferris_web_shared::meta::list_columns`.
 *
 * A field qualifies when the doctype put it in the list (`in_list_view`), when
 * it is `creation`, or when a declared index covers it. The declared order
 * comes first; `creation`, index-only fields and `name` are appended in that
 * order, which is the contract with the saved views and the column picker.
 */
export function reportColumns(meta: unknown): ReportColumn[] {
  const source = record(meta) ?? {};
  const fields = Array.isArray(source.fields) ? source.fields : [];
  const indexes = Array.isArray(source.indexes) ? source.indexes : [];

  const indexed = new Set<string>();
  for (const entry of indexes) {
    const index = record(entry);
    const names = index !== null && Array.isArray(index.fields) ? index.fields : [];
    for (const name of names) {
      if (typeof name === "string") {
        indexed.add(name);
      }
    }
  }

  const declared = new Set<string>();
  for (const entry of fields) {
    const field = record(entry);
    const name = field === null ? null : text(field.fieldname);
    if (name !== null) {
      declared.add(name);
    }
  }

  const columns: ReportColumn[] = [];
  const seen = new Set<string>();
  const push = (fieldname: string, label: string, fieldtype: string): void => {
    if (seen.has(fieldname)) {
      return;
    }
    seen.add(fieldname);
    columns.push({ fieldname, label, fieldtype });
  };

  for (const entry of fields) {
    const field = record(entry);
    if (field === null) {
      continue;
    }
    const fieldname = text(field.fieldname);
    if (fieldname === null) {
      continue;
    }
    const inListView = field.in_list_view === true;
    if (inListView || fieldname === "creation" || indexed.has(fieldname)) {
      push(fieldname, labelOf(field), text(field.fieldtype) ?? "Data");
    }
  }

  push("creation", "Created", "Datetime");
  for (const name of indexed) {
    if (!declared.has(name)) {
      push(name, name, "Data");
    }
  }

  if (!seen.has("name")) {
    columns.unshift({
      fieldname: "name",
      label: text(source.name) ?? "Name",
      fieldtype: "Data",
    });
  }
  return columns;
}

/* -------------------------------------------------------------------------- */
/* Cells                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Human-readable cell value for a fieldtype.
 *
 * Mirrors `display_value` except that booleans are left as `true`/`false`: the
 * component translates them with the catalogue (`components.list.filter.yes`/
 * `no`), because this module has no i18n handle and must stay pure.
 */
export function displayValue(fieldtype: string, value: JsonValue): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    return String(value);
  }
  if (fieldtype === "JSON" || Array.isArray(value) || typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

/* -------------------------------------------------------------------------- */
/* Export                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * `GET /api/data/export/{doctype}` — the server's CSV of the doctype.
 *
 * The endpoint streams the doctype's declared fields (not the view's current
 * filters), so the dialog says "the doctype's data" rather than implying the
 * on-screen rows. `format=csv` is the documented default; it is passed anyway so
 * a future default cannot change what the button downloads.
 */
export function exportPath(doctype: string): string {
  return `/api/data/export/${encodeURIComponent(doctype)}?format=csv`;
}

/** The DocType's title: the metadata label, or its prettified name. */
export function reportTitle(meta: unknown, fallback: string): string {
  const label = readString(meta, "label");
  if (label !== "") {
    return label;
  }
  return fallback === "" ? "" : prettify(fallback);
}

/** Whether the doctype has a submit/cancel flow (`is_submittable`). */
export function isSubmittable(meta: unknown): boolean {
  const source = record(meta);
  return source !== null && source.is_submittable === true;
}
