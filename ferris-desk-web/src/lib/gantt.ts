/**
 * Gantt geometry: documents as bars between the doctype's start and end date
 * fields (`DynMeta::gantt_start_field` / `gantt_end_field`).
 *
 * Ported from `ferris-web/src/views/gantt_view.rs`. The rules are the Rust
 * ones, because they are the view's contract, not presentation taste:
 *
 *   * A row with no usable start is skipped: inventing today as its start would
 *     claim a date nobody set.
 *   * An end before the start is a one-day task, never a negative bar.
 *   * The window covers the earliest start to the latest end, cut at
 *     [`GANTT_MAX_DAYS`]; the view says when it was cut.
 *   * Progress is clamped to 0–100 and missing stays missing, so a doctype
 *     without a progress field draws solid bars instead of empty ones.
 *   * The dependency is reported as the predecessor's title ("after X"). The
 *     Desk does not draw arrows: a drag would be a date write and an arrow
 *     between documents would imply ordering the model does not enforce.
 *
 * Native `Date`/`Date.UTC` only: the date math is day arithmetic on integers,
 * which avoids a dependency and the local-time drift a `Date` difference has.
 */

import type { JsonValue } from "@/types/bridge";

import { prettify, readMeta, readString } from "./collection-meta";
import { asRow, rowName, type Row } from "./rows";

/** Rows read for the board. A Gantt over more documents is a report. */
export const GANTT_PAGE = 500;
/** Days drawn at most: a year does not fit a screen at one column per day. */
export const GANTT_MAX_DAYS = 120;

const DAY_MS = 86_400_000;

/* -------------------------------------------------------------------------- */
/* Metadata                                                                   */
/* -------------------------------------------------------------------------- */

/** The metadata-derived configuration of the view. */
export interface GanttConfig {
  /** The DocType's module, used to build `/desk/{module}/{doctype}/{name}`. */
  module: string;
  /** Human title: the doctype label, or its prettified name. */
  title: string;
  startField: string | null;
  endField: string | null;
  progressField: string | null;
  dependencyField: string | null;
  /** Field whose text labels a bar (`title_field`, else the first search field). */
  titleField: string;
  /** Every declared field name, to detect stale view settings. */
  fields: string[];
}

/** One configured field the metadata no longer declares. */
export interface StaleGanttField {
  /** Catalogue key of the setting's label (`views.gantt.start_field`, …). */
  labelKey: string;
  field: string;
}

function optional(value: string): string | null {
  return value === "" ? null : value;
}

/**
 * Read the Gantt settings out of the raw `/api/doctype/meta/{doctype}` body.
 *
 * The shared readers in `collection-meta` own the defensive parsing; this
 * function only names the flags the Gantt view uses. Nothing here defaults a
 * field: an unset start or end is `null` and the view explains the missing
 * configuration instead of guessing a date field.
 */
export function readGanttConfig(meta: unknown): GanttConfig {
  const base = readMeta(meta);
  const name = readString(meta, "name");
  const label = readString(meta, "label");

  return {
    module: base.module,
    title: label !== "" ? label : name === "" ? "" : prettify(name),
    startField: optional(readString(meta, "gantt_start_field")),
    endField: optional(readString(meta, "gantt_end_field")),
    progressField: optional(readString(meta, "gantt_progress_field")),
    dependencyField: optional(readString(meta, "gantt_dependency_field")),
    titleField: base.titleField,
    fields: base.fields.map((field) => field.fieldname),
  };
}

/** The configured fields this metadata does not declare, in display order. */
export function staleGanttFields(config: GanttConfig): StaleGanttField[] {
  const declared = new Set(config.fields);
  const configured: Array<[string, string | null]> = [
    ["views.gantt.start_field", config.startField],
    ["views.gantt.end_field", config.endField],
    ["views.gantt.dependency_field", config.dependencyField],
    ["views.gantt.progress_field", config.progressField],
  ];
  const out: StaleGanttField[] = [];
  for (const [labelKey, field] of configured) {
    if (field !== null && !declared.has(field)) {
      out.push({ labelKey, field });
    }
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Days                                                                       */
/* -------------------------------------------------------------------------- */

/** A calendar day as an integer: days since 1970-01-01 (UTC). */
export type DayNumber = number;

/**
 * Parse the date part of a metadata value.
 *
 * A `Date` field arrives as `2026-11-21`; a `Datetime` as an RFC3339
 * timestamp. Both name the same day in the first ten characters, which is what
 * the Rust view reads. An impossible date (`2026-02-31`) is not silently
 * rolled over: the round-trip check rejects it.
 */
export function parseDay(value: unknown): DayNumber | null {
  if (typeof value !== "string") {
    return null;
  }
  const head = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(head)) {
    return null;
  }
  const year = Number(head.slice(0, 4));
  const month = Number(head.slice(5, 7));
  const day = Number(head.slice(8, 10));
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(date.getTime() / DAY_MS);
}

/** The parts of a day, in UTC, for labels. `weekday` is 1 (Mon) … 7 (Sun). */
export interface DayParts {
  year: number;
  month: number;
  day: number;
  weekday: number;
}

export function dayParts(day: DayNumber): DayParts {
  const date = new Date(day * DAY_MS);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: ((date.getUTCDay() + 6) % 7) + 1,
  };
}

/** `YYYY-MM-DD`, the same text the document stores. */
export function formatDay(day: DayNumber): string {
  const parts = dayParts(day);
  const year = String(parts.year).padStart(4, "0");
  const month = String(parts.month).padStart(2, "0");
  const date = String(parts.day).padStart(2, "0");
  return `${year}-${month}-${date}`;
}

export function addDays(day: DayNumber, amount: number): DayNumber {
  return day + amount;
}

/* -------------------------------------------------------------------------- */
/* Bars and the timeline                                                      */
/* -------------------------------------------------------------------------- */

/** One document as a bar. */
export interface GanttBar {
  name: string;
  label: string;
  /** Day offsets from the timeline origin, inclusive. `end` is clipped. */
  start: number;
  end: number;
  /**
   * The document's own dates as absolute days, before the window clip.
   *
   * Editing reads these, never `start`/`end`: a bar cut at
   * [`GANTT_MAX_DAYS`] would otherwise write the clip as its end date.
   */
  firstDay: DayNumber;
  lastDay: DayNumber;
  /** 0–100, or `null` when the doctype declares no progress field. */
  progress: number | null;
  /** The predecessor's title, when the dependency points at a loaded row. */
  after: string | null;
}

/** The window the bars are drawn on. */
export interface GanttTimeline {
  origin: DayNumber;
  days: number;
  /** The range covered more than [`GANTT_MAX_DAYS`] and was cut. */
  truncated: boolean;
}

/**
 * The progress a row declares, clamped to 0–100.
 *
 * A `Float` progress arrives as a JSON number; rounding it to a whole percent
 * is the only meaningful rendering. `null` means "not declared", never zero.
 */
export function progressOf(row: Row, field: string | null): number | null {
  if (field === null) {
    return null;
  }
  const value = row[field];
  let number: number | null = null;
  if (typeof value === "number" && Number.isFinite(value)) {
    number = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      number = parsed;
    }
  }
  if (number === null) {
    return null;
  }
  return Math.min(100, Math.max(0, Math.round(number)));
}

/**
 * Build the bars and the window they need.
 *
 * The input keeps the server order (`creation asc`, the order the view asks
 * for); this function never re-sorts, so two loads of the same rows draw the
 * same rows in the same place.
 */
export function barsAndTimeline(
  rows: readonly JsonValue[],
  startField: string,
  endField: string,
  titleField: string,
  progressField: string | null,
  dependencyField: string | null,
): { bars: GanttBar[]; timeline: GanttTimeline | null } {
  const titleOf = (row: Row): string => {
    const name = rowName(row);
    const label = row[titleField];
    return typeof label === "string" && label !== "" ? label : name;
  };

  const dated: Array<{ start: DayNumber; end: DayNumber; row: Row }> = [];
  for (const value of rows) {
    const row = asRow(value);
    const start = parseDay(row[startField]);
    if (start === null) {
      continue;
    }
    const parsedEnd = parseDay(row[endField]);
    const end = parsedEnd !== null && parsedEnd >= start ? parsedEnd : start;
    dated.push({ start, end, row });
  }
  if (dated.length === 0) {
    return { bars: [], timeline: null };
  }

  let min = dated[0]?.start ?? 0;
  let max = dated[0]?.end ?? 0;
  for (const entry of dated) {
    if (entry.start < min) {
      min = entry.start;
    }
    if (entry.end > max) {
      max = entry.end;
    }
  }
  const span = Math.max(1, max - min + 1);
  const days = Math.min(GANTT_MAX_DAYS, span);

  const titles = new Map<string, string>();
  for (const entry of dated) {
    titles.set(rowName(entry.row), titleOf(entry.row));
  }

  const bars: GanttBar[] = dated.map((entry) => {
    const target = dependencyField === null ? null : entry.row[dependencyField];
    const dependency =
      typeof target === "string" && target !== ""
        ? (titles.get(target) ?? target)
        : null;
    return {
      name: rowName(entry.row),
      label: titleOf(entry.row),
      start: entry.start - min,
      end: Math.min(entry.end - min, days - 1),
      firstDay: entry.start,
      lastDay: entry.end,
      progress: progressOf(entry.row, progressField),
      after: dependency,
    };
  });

  return { bars, timeline: { origin: min, days, truncated: span > GANTT_MAX_DAYS } };
}

/** The day range a bar covers, clipped to the window; `null` when outside. */
export function coveredDays(
  bar: Pick<GanttBar, "start" | "end">,
  days: number,
): { start: number; end: number } | null {
  const start = Math.max(0, bar.start);
  const end = Math.min(days - 1, bar.end);
  return end < start ? null : { start, end };
}

/* -------------------------------------------------------------------------- */
/* Editing dates                                                              */
/* -------------------------------------------------------------------------- */

/** A document's dates, as absolute days. */
export interface GanttRange {
  start: DayNumber;
  end: DayNumber;
}

/**
 * A range that never runs backwards.
 *
 * An end before the start collapses to a one-day task, the same rule
 * `barsAndTimeline` applies when it reads a document: a negative bar is not a
 * thing to draw, and a write must not store one either.
 */
export function normalizeRange(range: GanttRange): GanttRange {
  return range.end < range.start ? { start: range.start, end: range.start } : { ...range };
}

/** Both ends shifted by `days`: the "move the whole bar" drag. */
export function moveRange(range: GanttRange, days: number): GanttRange {
  return normalizeRange({ start: range.start + days, end: range.end + days });
}

/**
 * One end moved to `day`: the resize drags.
 *
 * The opposite end wins when the pointer crosses it: the moving edge stops on
 * it, so the range clamps to a single day instead of inverting.
 */
export function resizeRange(
  range: GanttRange,
  edge: "start" | "end",
  day: DayNumber,
): GanttRange {
  if (edge === "start") {
    return normalizeRange({ start: Math.min(day, range.end), end: range.end });
  }
  return normalizeRange({ start: range.start, end: Math.max(day, range.start) });
}

/** True when both ranges name the same days. */
export function sameRange(left: GanttRange, right: GanttRange): boolean {
  return left.start === right.start && left.end === right.end;
}

/**
 * The value to store in a date-ish field for `day`.
 *
 * A `Date` column takes `YYYY-MM-DD`; a `Datetime` column keeps its time and
 * offset, because replacing the whole value with a day would silently discard
 * them. Anything that does not look like an ISO day keeps the plain date.
 */
export function dateValueFor(previous: unknown, day: DayNumber): string {
  const iso = formatDay(day);
  if (typeof previous !== "string" || previous.length <= 10) {
    return iso;
  }
  const tail = previous.slice(10);
  return /^[T ]\d{2}:\d{2}/.test(tail) ? `${iso}${tail}` : iso;
}

/**
 * The `PATCH` body that writes the two date fields.
 *
 * `previous` keeps each field's declared shape (a `Datetime`'s time part); the
 * body is the partial update the resource endpoint expects.
 */
export function rangeBody(
  startField: string,
  endField: string,
  range: GanttRange,
  previous: { start?: unknown; end?: unknown } = {},
): Record<string, string> {
  const dates = normalizeRange(range);
  return {
    [startField]: dateValueFor(previous.start, dates.start),
    [endField]: dateValueFor(previous.end, dates.end),
  };
}

/** The window offsets of a range, for drawing a drag preview. */
export function offsetsIn(
  range: GanttRange,
  timeline: GanttTimeline,
): { start: number; end: number } {
  return { start: range.start - timeline.origin, end: range.end - timeline.origin };
}

/* -------------------------------------------------------------------------- */
/* Zoom                                                                       */
/* -------------------------------------------------------------------------- */

export type GanttZoom = "day" | "week" | "month";

export const GANTT_ZOOMS: readonly GanttZoom[] = ["day", "week", "month"];

/** One column of the timeline; `startDay`/`endDay` are window offsets. */
export interface GanttScaleCell {
  index: number;
  startDay: number;
  endDay: number;
}

export interface GanttScale {
  zoom: GanttZoom;
  cells: GanttScaleCell[];
}

function monthKey(day: DayNumber): number {
  const parts = dayParts(day);
  return parts.year * 12 + (parts.month - 1);
}

/**
 * Bucket the window into the zoom's columns.
 *
 * * `day`: one column per day.
 * * `week`: seven-day buckets counted from the origin, the last one partial.
 * * `month`: calendar months from the origin, so the header reads like a
 *   calendar instead of 30-day blocks that drift across months.
 */
export function ganttScale(timeline: GanttTimeline, zoom: GanttZoom): GanttScale {
  const cells: GanttScaleCell[] = [];
  const last = Math.max(0, timeline.days - 1);
  if (timeline.days <= 0) {
    return { zoom, cells };
  }

  if (zoom === "day") {
    for (let day = 0; day <= last; day += 1) {
      cells.push({ index: day, startDay: day, endDay: day });
    }
    return { zoom, cells };
  }

  if (zoom === "week") {
    let day = 0;
    while (day <= last) {
      const end = Math.min(last, day + 6);
      cells.push({ index: cells.length, startDay: day, endDay: end });
      day = end + 1;
    }
    return { zoom, cells };
  }

  let start = 0;
  let key = monthKey(timeline.origin);
  for (let day = 1; day <= last; day += 1) {
    const next = monthKey(timeline.origin + day);
    if (next !== key) {
      cells.push({ index: cells.length, startDay: start, endDay: day - 1 });
      start = day;
      key = next;
    }
  }
  cells.push({ index: cells.length, startDay: start, endDay: last });
  return { zoom, cells };
}

/** The index of the column holding `day`, or `null` outside the window. */
export function cellAt(scale: GanttScale, day: number): number | null {
  for (const cell of scale.cells) {
    if (day >= cell.startDay && day <= cell.endDay) {
      return cell.index;
    }
  }
  return null;
}

/** The first and last column a bar touches, clipped to the window. */
export function barSpan(
  bar: Pick<GanttBar, "start" | "end">,
  scale: GanttScale,
): { from: number; to: number } | null {
  const lastCell = scale.cells[scale.cells.length - 1];
  if (lastCell === undefined) {
    return null;
  }
  const start = Math.max(0, bar.start);
  const end = Math.min(lastCell.endDay, bar.end);
  if (end < start) {
    return null;
  }
  const from = cellAt(scale, start);
  const to = cellAt(scale, end);
  return from === null || to === null ? null : { from, to };
}


