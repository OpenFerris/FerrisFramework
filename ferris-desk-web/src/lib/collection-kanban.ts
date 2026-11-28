/**
 * The kanban board's grouping rules, as pure functions.
 *
 * Ports `ferris-web/src/views/kanban_view/model.rs`: which field groups the
 * board, which columns it yields and what a move writes. No fetch, no DOM, no
 * clock — the page asks these and paints the answer.
 *
 * Two deliberate departures from the Leptos model, both to keep the board
 * usable rather than to change its contract:
 *
 * 1. `column_key` there reads `Value::as_str`, so an integer `docstatus` never
 *    matches a column and the fallback board collapses into the empty column.
 *    Here the lifecycle column keeps the engine's word (`draft`/`submitted`/
 *    `cancelled`), and the legacy smallints `0`/`1`/`2` are mapped onto those
 *    same columns, exactly like `lib/report.ts`.
 * 2. The empty column is a move target. A `Select`/`Link` field may legitimately
 *    be cleared, and a drop that only lands on the declared options would make
 *    "no value" unreachable from the board.
 */

import {
  fieldByName,
  readMeta,
  readString,
  readStringList,
  selectOptions,
  type MetaField,
  type MetaView,
} from "./collection-meta";
import type { Row } from "./rows";

/** The column of a document whose grouping value is empty. */
export const EMPTY_COLUMN = "—";

/** How the board groups and whether a card may be moved. */
export interface KanbanGroupSpec {
  field: string;
  /** Declared `Select` options, empty for a `Link` (columns come from data). */
  options: string[];
  /** `docstatus` is a lifecycle column: read-only grouping. */
  movable: boolean;
}

export interface KanbanMeta extends MetaView {
  group: KanbanGroupSpec;
  /** Fields shown on each card, in order (empty = the timestamp only). */
  cardFields: MetaField[];
  /** Fields the grouping picker offers. */
  groupFields: MetaField[];
  /** The declared `kanban_group_field`, even when it no longer resolves. */
  declaredGroupField: string | null;
}

/** One column and its loaded cards, in server order. */
export interface KanbanColumn {
  key: string;
  cards: Row[];
}

/**
 * The words the engine stores for the three lifecycle ranks, in rank order.
 *
 * `docstatus` is a word column (`draft`/`submitted`/`cancelled`), so the
 * fallback board labels its columns with them; `lib/report.ts` owns the same
 * tuple for the report's status split.
 */
export const DOCSTATUS_COLUMNS: readonly [string, string, string] = [
  "draft",
  "submitted",
  "cancelled",
];

/** The read-only `docstatus` board a doctype without a group field gets. */
export function defaultGroup(): KanbanGroupSpec {
  return { field: "docstatus", options: [...DOCSTATUS_COLUMNS], movable: false };
}

/** A `Select` with one option cannot produce a board; a `Link` can. */
export function groupCandidate(field: MetaField): boolean {
  if (field.fieldtype === "Link") {
    return true;
  }
  return field.fieldtype === "Select" && selectOptions(field).length >= 2;
}

function specFor(field: MetaField): KanbanGroupSpec {
  return {
    field: field.fieldname,
    options: selectOptions(field),
    movable: field.fieldtype === "Select" || field.fieldtype === "Link",
  };
}

/**
 * The board a doctype's metadata describes: `kanban_group_field` when it names
 * a field, else the first multi-value `Select` (the historical derivation), else
 * the read-only `docstatus` board. An explicit `override` (the `group_by` the
 * URL carries) wins when it still names a field.
 */
export function groupSpec(
  meta: MetaView,
  override?: string | null,
  declaredField?: string | null,
): KanbanGroupSpec {
  for (const name of [override, declaredField]) {
    if (name !== undefined && name !== null && name !== "") {
      const field = fieldByName(meta.fields, name);
      if (field !== null) {
        return specFor(field);
      }
    }
  }
  const declared = meta.fields.find(
    (field) => field.fieldtype === "Select" && selectOptions(field).length >= 2,
  );
  if (declared !== undefined) {
    return specFor(declared);
  }
  return defaultGroup();
}

/** The metadata a kanban page needs, read once per DocType. */
export function readKanbanMeta(value: unknown, override?: string | null): KanbanMeta {
  const base = readMeta(value);
  const declaredGroup = readString(value, "kanban_group_field");
  const group = groupSpec(base, override, declaredGroup);
  // A declared `kanban_card_fields` wins. Without one the Desk only shows the
  // title and the timestamp; the board still reads better with the fields the
  // DocType already marked for its list, so those fill the gap (three at most).
  const declared = readStringList(value, "kanban_card_fields");
  const cardFields =
    declared.length > 0
      ? declared
          .map((name) => fieldByName(base.fields, name))
          .filter((field): field is MetaField => field !== null)
      : base.fields.filter((field) => field.inListView).slice(0, 3);
  return {
    ...base,
    group,
    cardFields,
    groupFields: base.fields.filter(groupCandidate),
    declaredGroupField: declaredGroup === "" ? null : declaredGroup,
  };
}

/**
 * The declared grouping field when the metadata no longer declares it.
 *
 * A stale `kanban_group_field` makes `groupSpec` fall back to another field;
 * without this the board would silently change the grouping the user chose.
 */
export function staleKanbanGroupField(meta: KanbanMeta): string | null {
  const declared = meta.declaredGroupField;
  if (declared === null) {
    return null;
  }
  return meta.fields.some((field) => field.fieldname === declared) ? null : declared;
}

/**
 * The lifecycle column of a `docstatus` value: its stored word.
 *
 * The engine stores `draft`/`submitted`/`cancelled`; older rows and the
 * read-only fallback board also carry the `0`/`1`/`2` smallint, so both
 * spellings land in the same column. `null` means the value is not a rank.
 */
function docstatusColumn(value: unknown): string | null {
  const rank =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^[0-2]$/.test(value.trim())
        ? Number.parseInt(value.trim(), 10)
        : -1;
  return rank >= 0 && rank <= 2 ? (DOCSTATUS_COLUMNS[rank] ?? null) : null;
}

/**
 * The column key of one document: its value, or [`EMPTY_COLUMN`].
 *
 * Another scalar is read as text; `docstatus` uses the engine's word, mapping
 * the legacy `0`/`1`/`2` onto `draft`/`submitted`/`cancelled`. An object or
 * array has no column of its own and is empty.
 */
export function columnKey(row: Row, field: string): string {
  const value = row[field];
  if (field === "docstatus") {
    const word = docstatusColumn(value);
    if (word !== null) {
      return word;
    }
  }
  if (typeof value === "string") {
    return value === "" ? EMPTY_COLUMN : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return EMPTY_COLUMN;
}

/**
 * The columns to draw, in order, and their cards.
 *
 * Declared `Select` options come first, in their declared order — including
 * the ones with no cards, so a drop target never disappears. A value the data
 * carries but the declaration does not list still gets a column (data must
 * never be invisible). A `Link` board derives the order from the values. The
 * empty column goes last. `moved` holds the optimistic positions the page has
 * not yet confirmed with the server.
 */
export function kanbanColumns(
  rows: Row[],
  spec: KanbanGroupSpec,
  moved: Readonly<Record<string, string>> = {},
): KanbanColumn[] {
  const buckets = new Map<string, Row[]>();
  const push = (key: string, row: Row): void => {
    const cards = buckets.get(key);
    if (cards === undefined) {
      buckets.set(key, [row]);
    } else {
      cards.push(row);
    }
  };

  for (const row of rows) {
    const name = typeof row["name"] === "string" ? row["name"] : "";
    const target = name !== "" ? moved[name] : undefined;
    push(target ?? columnKey(row, spec.field), row);
  }

  const ordered: KanbanColumn[] = [];
  const seen = new Set<string>();
  if (spec.options.length > 0) {
    for (const option of spec.options) {
      seen.add(option);
      ordered.push({ key: option, cards: buckets.get(option) ?? [] });
    }
    for (const key of [...buckets.keys()].sort()) {
      if (!seen.has(key) && key !== EMPTY_COLUMN) {
        ordered.push({ key, cards: buckets.get(key) ?? [] });
      }
    }
  } else {
    for (const key of [...buckets.keys()].sort()) {
      if (key !== EMPTY_COLUMN) {
        ordered.push({ key, cards: buckets.get(key) ?? [] });
      }
    }
  }
  const empty = buckets.get(EMPTY_COLUMN);
  if (empty !== undefined) {
    ordered.push({ key: EMPTY_COLUMN, cards: empty });
  }
  return ordered;
}

/** Every column a card can move to, minus the one it is in. */
export function moveTargets(keys: string[], current: string): string[] {
  return keys.filter((key) => key !== current);
}

/**
 * The neighbouring column, in the declared order, that a card can move to.
 *
 * Ports `neighbour` from `kanban_view/model.rs`: the card arrows walk the
 * columns one step at a time, and a value outside the declared order has no
 * neighbour (guessing one would move the card somewhere the user did not ask).
 */
export function neighbour(
  current: string,
  labels: readonly string[],
  forward: boolean,
): string | null {
  const index = labels.indexOf(current);
  if (index === -1) {
    return null;
  }
  return labels[index + (forward ? 1 : -1)] ?? null;
}

/** The patch one move writes: the grouping field, or the empty value. */
export function moveBody(field: string, target: string): Record<string, string> {
  return { [field]: target === EMPTY_COLUMN ? "" : target };
}

/** A column's visible label (`—` is the empty value, the Desk's own mark). */
export function columnLabel(key: string): string {
  return key === EMPTY_COLUMN ? EMPTY_COLUMN : key;
}
