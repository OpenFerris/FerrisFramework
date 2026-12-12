/**
 * The list filters, as pure data: drafts the builder edits, the wire rows the
 * core's `SetFilters` / `SetQuickFilters` commands carry, and the persisted
 * `SavedViewState` the list restores from.
 *
 * Why a draft exists: the advanced panel stages several rows and applies them
 * at once ("Apply filters"), so a half-typed row must never reach the core. The
 * wire shape is `ListFilter` (`ferris-desk-core`'s mirror of the engine's
 * `[field, op, value, or]` row) and the JSON is the contract's byte for byte.
 *
 * The `or` flag means "this row starts a new OR group", exactly as
 * `ferris_schema::contract::list::or_groups` reads it. The first kept row never
 * starts a group (there is nothing to end), and the flag of a dropped empty row
 * moves to the next one so the grouping the user drew survives the gap.
 */

import type { SavedViewState } from "@/types/bridge";
import type { ListFilter, ListFilterOp } from "@/types/bridge";

/** One row of the filter editor. The value is the user's raw text. */
export interface FilterDraft {
  /** `DynMeta` fieldname the row targets. */
  field: string;
  op: ListFilterOp;
  /** Raw input; `in` is comma-separated. Empty means "this row is off". */
  value: string;
  /** `true` when this row starts a new OR group. */
  or: boolean;
}

/** The seven operators the Desk offers, in the contract's order. */
export const FILTER_OPERATORS: readonly ListFilterOp[] = [
  "equals",
  "like",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
];

/** Catalogue keys and offline labels for the operator menu. */
export const OPERATOR_LABELS: Record<ListFilterOp, { key: string; label: string }> = {
  equals: { key: "components.list.filter.operator.equals", label: "Equals" },
  like: { key: "components.list.filter.operator.contains", label: "Contains" },
  in: { key: "components.list.filter.operator.in", label: "Is one of" },
  gt: { key: "components.list.filter.operator.gt", label: "Greater than" },
  gte: { key: "components.list.filter.operator.gte", label: "Greater than or equal" },
  lt: { key: "components.list.filter.operator.lt", label: "Less than" },
  lte: { key: "components.list.filter.operator.lte", label: "Less than or equal" },
};

/**
 * The operators that make sense for a fieldtype.
 *
 * Verbatim mirror of `operators_for` in
 * `ferris-web/src/components/views/list/filter_ops.rs`: the advanced panel and
 * the quick rows must offer the same choices, or the same view would express
 * different things depending on where a filter was typed.
 */
export function operatorsFor(fieldtype: string): ListFilterOp[] {
  switch (fieldtype) {
    case "Select":
    case "Link":
      return ["equals", "in"];
    case "Date":
    case "Datetime":
    case "Int":
    case "Float":
    case "Currency":
    case "Percent":
      return ["equals", "gt", "gte", "lt", "lte"];
    case "Check":
      return ["equals"];
    default:
      return ["like", "equals"];
  }
}

/** The operator a new row starts on: the field's first supported one. */
export function defaultOperator(fieldtype: string): ListFilterOp {
  return operatorsFor(fieldtype)[0] ?? "like";
}

/**
 * The wire value of a row, or `null` when the row is empty.
 *
 * `in` is the only operator whose value is not the raw text: the Desk splits it
 * on commas, drops the blanks and stores the JSON array the engine parses.
 */
export function filterValue(op: ListFilterOp, raw: string): string | null {
  if (op === "in") {
    const values = raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    if (values.length === 0) {
      return null;
    }
    return JSON.stringify(values);
  }
  if (raw.trim() === "") {
    return null;
  }
  return raw;
}

/** One draft as the wire row, or `null` when it carries no value. */
export function toFilter(draft: FilterDraft): ListFilter | null {
  const value = filterValue(draft.op, draft.value);
  if (value === null) {
    return null;
  }
  return { field: draft.field, op: draft.op, value, or: draft.or };
}

/**
 * The text a row shows for a stored value.
 *
 * Every operator stores its raw text except `in`, which stores the JSON array
 * the engine parses. A restored row would otherwise show `["Open","Closed"]` in
 * the box; the user typed a comma-separated list and should see one again.
 */
export function filterText(op: ListFilterOp, value: string): string {
  if (op !== "in") {
    return value;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((entry): entry is string => typeof entry === "string")
        .join(", ");
    }
  } catch {
    // Not JSON: a hand-edited entry. Show it as it is rather than lose it.
  }
  return value;
}

/**
 * The applied filters, dropping the incomplete rows.
 *
 * This is `FilterRow::to_filter` in `filter_group.rs` plus the contract's
 * "the first kept row never starts a group" rule. A dropped row's own `or`
 * flag is dropped with it: the Desk does not move a boundary onto the next row,
 * and doing so here would send tuples the reference builder never produces.
 */
export function toFilters(drafts: readonly FilterDraft[]): ListFilter[] {
  const filters: ListFilter[] = [];
  for (const draft of drafts) {
    const filter = toFilter(draft);
    if (filter === null) {
      continue;
    }
    filters.push({ ...filter, or: filters.length === 0 ? false : filter.or });
  }
  return filters;
}

/** Saved rows back into editable drafts. */
export function toDrafts(filters: readonly ListFilter[]): FilterDraft[] {
  return filters.map((filter) => ({
    field: filter.field,
    op: filter.op,
    value: filter.value,
    or: filter.or,
  }));
}

interface SavedViewInput {
  filters: readonly ListFilter[];
  quickFilters: readonly ListFilter[];
  search: string;
  orderBy: string | null;
  /**
   * The visible fieldnames, or `null`/`[]` for "every declared column".
   * The core stores an empty set for "all"; a materialised set is sorted.
   */
  visibleColumns: readonly string[] | null;
}

/**
 * The current view as the entry the core persists.
 *
 * Same shape as `SavedViewState` in `ferris-desk-core/src/list.rs`, with the
 * list-specific slice under `extra` (`order_by`, `visible_columns`,
 * `quick_filters`) — byte-compatible with `ListExtra` in `list_service.rs`, so
 * the hosted Desk and the Solid list read each other's entry.
 */
export function buildSavedView(input: SavedViewInput): SavedViewState {
  const visible = input.visibleColumns === null ? [] : [...input.visibleColumns];
  visible.sort();
  return {
    filters: input.filters.map((filter) => ({ ...filter })),
    search: input.search,
    extra: {
      order_by: input.orderBy,
      visible_columns: visible.length === 0 ? null : visible,
      quick_filters: input.quickFilters.map((filter) => ({ ...filter })),
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readFilter(value: unknown): ListFilter | null {
  const record = asRecord(value);
  if (record === null) {
    return null;
  }
  const field = record.field;
  const op = record.op;
  const raw = record.value;
  if (typeof field !== "string" || field === "" || typeof raw !== "string") {
    return null;
  }
  if (!FILTER_OPERATORS.includes(op as ListFilterOp)) {
    return null;
  }
  return {
    field,
    op: op as ListFilterOp,
    value: raw,
    or: record.or === true,
  };
}

function readFilters(value: unknown): ListFilter[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const filters: ListFilter[] = [];
  for (const raw of value) {
    const filter = readFilter(raw);
    if (filter !== null) {
      filters.push(filter);
    }
  }
  return filters;
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

/**
 * Parse a persisted entry before using it for anything.
 *
 * `localStorage` is user-editable and may hold an entry written by an older
 * Desk. Returning `null` for a payload that is not an object lets the caller
 * drop it; unknown keys are ignored and invalid filter rows are skipped one by
 * one, the same leniency the engine applies to a filter list.
 */
export function parseSavedView(text: string | null | undefined): SavedViewState | null {
  if (text === null || text === undefined || text.trim() === "") {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  const record = asRecord(raw);
  if (record === null) {
    return null;
  }
  const extra = asRecord(record.extra);
  const orderBy = extra !== null && typeof extra.order_by === "string" ? extra.order_by : null;
  const quickFilters = extra === null ? null : readFilters(extra.quick_filters);
  return {
    filters: readFilters(record.filters),
    search: typeof record.search === "string" ? record.search : "",
    extra: {
      order_by: orderBy,
      visible_columns: extra === null ? null : readStringArray(extra.visible_columns),
      quick_filters: quickFilters === null ? null : quickFilters,
    },
  };
}

/**
 * Drop a persisted search term before the core restores the view.
 *
 * The list no longer renders a search box, so a term saved by an older shell
 * would narrow the table with no visible control to clear it. The rest of the
 * entry (filters, quick rows, columns, order) is preserved verbatim.
 */
export function withoutSavedSearch(text: string): string {
  if (text.trim() === "") {
    return text;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    const record = asRecord(parsed);
    if (record === null || typeof record.search !== "string" || record.search === "") {
      return text;
    }
    return JSON.stringify({ ...record, search: "" });
  } catch {
    // The core treats malformed JSON as a stale entry and the caller drops it;
    // rewriting an unparsable string would hide that.
    return text;
  }
}

/**
 * Replace one field's quick filter, keeping the others in place.
 *
 * Quick rows are one-per-field: editing a row replaces only its own filter, so
 * two rows never fight over the same `field`.
 */
export function withQuickFilter(
  filters: readonly ListFilter[],
  fieldname: string,
  next: ListFilter | null,
): ListFilter[] {
  const out = filters.filter((filter) => filter.field !== fieldname);
  if (next !== null) {
    out.push(next);
  }
  return out;
}
