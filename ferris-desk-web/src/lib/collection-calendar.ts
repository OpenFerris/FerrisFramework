/**
 * Calendar arithmetic and the date rules an event row follows.
 *
 * Ports `ferris-web/src/views/calendar_view/model.rs` onto native `Date` math:
 * no date library, no timezone guessing. Every grid day is a `YYYY-MM-DD`
 * string, built and compared in UTC so a daylight-saving shift can never turn
 * a cell into the previous day; only "today" is read from the local clock,
 * which is the day the user is actually looking at.
 *
 * The month grid starts on **Monday** (`week_start` in the Desk model) and is
 * always six whole weeks (42 cells), so paging never reflows the grid.
 */

import type { ListFilter } from "@bindings/ListFilter";

import {
  displayValue,
  fieldByName,
  readMeta,
  readString,
  type MetaView,
} from "./collection-meta";
import type { Row } from "./rows";

/** The two scales the Desk's calendar offers (there is no day scale). */
export type CalendarScale = "month" | "week";

/** Monday-to-Sunday full names, for the `aria-label` of a day cell. */
export const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

/** English month names: the fallback while `/api/i18n` has not answered. */
export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** English month abbreviations, the `views.common.month_short.*` fallbacks. */
export const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export interface DayParts {
  year: number;
  month: number;
  day: number;
}

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** The parts of a valid `YYYY-MM-DD`, or `null`. */
export function dayParts(day: string): DayParts | null {
  const match = DAY_PATTERN.exec(day);
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, date));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== date
  ) {
    return null;
  }
  return { year, month, day: date };
}

function formatUtc(date: Date): string {
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function toUtc(day: string): Date | null {
  const parts = dayParts(day);
  return parts === null ? null : new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

/** The date part of a document value (`2026-11-25 09:30:00` → `2026-11-25`). */
export function parseDay(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const head = value.slice(0, 10);
  return dayParts(head) === null ? null : head;
}

/** Today in the browser's own timezone, as `YYYY-MM-DD`. */
export function todayDay(now: Date = new Date()): string {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function addDays(day: string, offset: number): string {
  const date = toUtc(day);
  if (date === null) {
    return day;
  }
  date.setUTCDate(date.getUTCDate() + offset);
  return formatUtc(date);
}

/** The first day of `day`'s month. */
export function monthStart(day: string): string {
  const parts = dayParts(day);
  return parts === null ? day : `${pad(parts.year, 4)}-${pad(parts.month)}-01`;
}

/** Monday of the week containing `day`. */
export function weekStart(day: string): string {
  const date = toUtc(day);
  if (date === null) {
    return day;
  }
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return formatUtc(date);
}

/** The first cell of the month grid: the Monday of the week the 1st falls in. */
export function gridStart(day: string): string {
  return weekStart(monthStart(day));
}

/** The 42 days (six weeks) the month grid shows, in reading order. */
export function monthCells(anchor: string): string[] {
  const start = gridStart(anchor);
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

/** The seven days of the week `anchor` falls in. */
export function weekCells(anchor: string): string[] {
  const start = weekStart(anchor);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

/** Whether `day` belongs to `anchor`'s month (the grid fades the rest). */
export function insideMonth(day: string, anchor: string): boolean {
  const a = dayParts(day);
  const b = dayParts(anchor);
  return a !== null && b !== null && a.year === b.year && a.month === b.month;
}

/** The Monday-based index of a day (`0` = Monday … `6` = Sunday). */
export function weekdayIndex(day: string): number {
  const date = toUtc(day);
  return date === null ? 0 : (date.getUTCDay() + 6) % 7;
}

/** The neighbouring month (or week) of a period. */
export function shiftPeriod(anchor: string, scale: CalendarScale, forward: boolean): string {
  if (scale === "week") {
    return addDays(anchor, forward ? 7 : -7);
  }
  const parts = dayParts(anchor);
  if (parts === null) {
    return anchor;
  }
  const month = parts.month - 1 + (forward ? 1 : -1);
  const year = parts.year + Math.floor(month / 12);
  const normalised = ((month % 12) + 12) % 12;
  return `${pad(year, 4)}-${pad(normalised + 1)}-01`;
}

/** The days the given scale draws for `anchor`. */
export function periodCells(anchor: string, scale: CalendarScale): string[] {
  return scale === "month" ? monthCells(anchor) : weekCells(anchor);
}

/** The `[from, to]` a list of cells covers, or `null` when empty. */
export function periodWindow(days: string[]): { from: string; to: string } | null {
  const first = days[0];
  const last = days[days.length - 1];
  return first === undefined || last === undefined ? null : { from: first, to: last };
}

/** A stable key for a loaded window, so a page can tell it moved. */
export function windowKey(from: string, to: string, startField: string, endField: string | null): string {
  return `${startField}|${endField ?? ""}|${from}|${to}`;
}

/** One document placed on a calendar. */
export interface CalendarEntry {
  name: string;
  label: string;
  /** `HH:MM` when the date field is a `Datetime`, else "". */
  when: string;
  start: string;
  end: string;
  /** Covers more than one day (the cell marks it as continuing). */
  multiDay: boolean;
}

export interface CalendarQuery {
  startField: string;
  endField: string | null;
  titleField: string;
}

/**
 * The days a document covers, clipped to `[from, to]`.
 *
 * A row without a usable start is skipped (it cannot be placed). An end before
 * the start is read as the start day, never as a negative span; an end with no
 * value is single-day.
 */
export function eventRange(
  row: Row,
  startField: string,
  endField: string | null,
  from: string,
  to: string,
): { start: string; end: string } | null {
  const start = parseDay(row[startField]);
  if (start === null) {
    return null;
  }
  const declaredEnd = endField === null ? null : parseDay(row[endField]);
  const end = declaredEnd !== null && declaredEnd >= start ? declaredEnd : start;
  if (end < from || start > to) {
    return null;
  }
  return { start: start < from ? from : start, end: end > to ? to : end };
}

/** The time a row carries, when its date field is a `Datetime`. */
export function whenLabel(value: unknown): string {
  return typeof value === "string" && value.length > 10 ? value.slice(11, 16) : "";
}

/**
 * Rows grouped by every day they occupy, for the grid and the mobile agenda.
 *
 * A multi-day document appears on each day it covers, exactly as the Desk
 * model renders it.
 */
export function calendarEntries(
  rows: Row[],
  query: CalendarQuery,
  from: string,
  to: string,
): Map<string, CalendarEntry[]> {
  const byDay = new Map<string, CalendarEntry[]>();
  for (const row of rows) {
    const range = eventRange(row, query.startField, query.endField, from, to);
    if (range === null) {
      continue;
    }
    const name = typeof row["name"] === "string" ? row["name"] : "";
    const title = displayValue(row[query.titleField]).trim();
    const entry: CalendarEntry = {
      name,
      label: title === "" ? name : title,
      when: whenLabel(row[query.startField]),
      start: range.start,
      end: range.end,
      multiDay: range.end !== range.start,
    };
    let day = range.start;
    for (;;) {
      const bucket = byDay.get(day);
      if (bucket === undefined) {
        byDay.set(day, [entry]);
      } else {
        bucket.push(entry);
      }
      if (day === range.end) {
        break;
      }
      const next = addDays(day, 1);
      if (next === day) {
        break;
      }
      day = next;
    }
  }
  return byDay;
}

/** The days that carry events, oldest first — what the mobile agenda lists. */
export function agendaDays(
  byDay: Map<string, CalendarEntry[]>,
): Array<{ day: string; entries: CalendarEntry[] }> {
  return [...byDay.entries()]
    .filter(([, entries]) => entries.length > 0)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([day, entries]) => ({ day, entries }));
}

/**
 * The `filters` a list request carries for one calendar window.
 *
 * Ports `range_filters` (`ferris-web/src/views/calendar_view/mod.rs`) exactly,
 * because the server joins groups with OR and the engine compares timestamps
 * at the needle's precision (a day). An event is visible when
 *
 * ```text
 * start <= to  AND  (start >= from  OR  end >= from)
 * ```
 *
 * sent in disjunctive normal form. A row with no end field is single-day, so
 * the second conjunction is not emitted. No field is invented: the caller
 * passes the documented `creation` fallback when the metadata declares none.
 */
export function rangeFilters(
  startField: string,
  endField: string | null,
  from: string,
  to: string,
): ListFilter[] {
  const upper = (or: boolean): ListFilter => ({ field: startField, op: "lte", value: to, or });
  const filters: ListFilter[] = [
    upper(false),
    { field: startField, op: "gte", value: from, or: false },
  ];
  if (endField !== null && endField !== "") {
    filters.push(upper(true));
    filters.push({ field: endField, op: "gte", value: from, or: false });
  }
  return filters;
}

/** The catalogue key of a long month name (`1` = January). */
export function monthKey(month: number): string {
  return `views.common.month_long.${month}`;
}

/** The catalogue key of an abbreviated month name (`1` = January). */
export function monthShortKey(month: number): string {
  return `views.common.month_short.${month}`;
}

/** The catalogue key of a weekday initial (`1` = Monday). */
export function weekdayKey(index: number): string {
  return `views.common.weekday.${index + 1}`;
}

/** `2026-11-25` as `25 November 2026`, with a caller-supplied month name. */
export function longDay(day: string, monthName: (month: number) => string): string {
  const parts = dayParts(day);
  if (parts === null) {
    return day;
  }
  return `${parts.day} ${monthName(parts.month)} ${parts.year}`;
}

/** `2026-11-25` as `25 Nov`, with a caller-supplied month abbreviation. */
export function shortDay(day: string, monthName: (month: number) => string): string {
  const parts = dayParts(day);
  if (parts === null) {
    return day;
  }
  return `${parts.day} ${monthName(parts.month)}`;
}

export interface CalendarMeta extends MetaView {
  /** The start field the grid places an event by (`creation` when none). */
  dateField: string;
  /** The declared end field, when the DocType spans several days. */
  endField: string | null;
  /** `date_field` is not declared: the grid positions by `creation`. */
  fallbackDate: boolean;
  /** The declarations as written, even when they no longer resolve. */
  declaredDateField: string | null;
  declaredEndField: string | null;
  declaredTitleField: string | null;
}

/**
 * The metadata a calendar page needs, read once per DocType.
 *
 * `date_field` is the start and `calendar_end_field` the end; `title_field` is
 * overridden by `calendar_title_field` when the DocType declares one. An
 * explicit `date_field` from the URL wins while it still names a real field —
 * a stale one falls back to the declaration instead of filtering a column the
 * table does not have.
 */
export function readCalendarMeta(value: unknown, override?: string | null): CalendarMeta {
  const base = readMeta(value);
  const named =
    override !== undefined && override !== null && override !== ""
      ? fieldByName(base.fields, override)
      : null;
  const declared = readString(value, "date_field");
  const dateField = named?.fieldname ?? (declared !== "" ? declared : "creation");
  const declaredEnd = readString(value, "calendar_end_field");
  const title = readString(value, "calendar_title_field");
  return {
    ...base,
    dateField,
    endField: declaredEnd !== "" && declaredEnd !== dateField ? declaredEnd : null,
    titleField: title !== "" ? title : base.titleField,
    fallbackDate: dateField === "creation",
    declaredDateField: declared === "" ? null : declared,
    declaredEndField: declaredEnd === "" ? null : declaredEnd,
    declaredTitleField: title === "" ? null : title,
  };
}

/** One configured calendar field the metadata no longer declares. */
export interface StaleCalendarField {
  /** Catalogue key of the setting's label (`views.calendar.date_field`, …). */
  labelKey: string;
  field: string;
}

/**
 * The configured fields this metadata does not declare, in display order.
 *
 * A stale date field would place every event on the fallback `creation`
 * column; saying so is the difference between "the calendar is wrong" and
 * "the calendar is telling you its configuration is wrong".
 */
export function staleCalendarFields(meta: CalendarMeta): StaleCalendarField[] {
  const declared = new Set(meta.fields.map((field) => field.fieldname));
  const configured: Array<[string, string | null]> = [
    ["views.calendar.date_field", meta.declaredDateField],
    ["views.calendar.end_field", meta.declaredEndField],
    ["views.calendar.title_field", meta.declaredTitleField],
  ];
  const out: StaleCalendarField[] = [];
  for (const [labelKey, field] of configured) {
    if (field !== null && !declared.has(field)) {
      out.push({ labelKey, field });
    }
  }
  return out;
}
