import { describe, expect, it } from "vitest";

import {
  addDays,
  agendaDays,
  calendarEntries,
  eventRange,
  gridStart,
  insideMonth,
  monthCells,
  parseDay,
  rangeFilters,
  readCalendarMeta,
  shiftPeriod,
  staleCalendarFields,
  todayDay,
  weekCells,
  weekStart,
  whenLabel,
  windowKey,
} from "./collection-calendar";

describe("month grid", () => {
  it("starts on the Monday of the week the 1st falls in", () => {
    // 2026-11-01 is a Sunday, so the grid opens on Monday 2026-10-26.
    expect(gridStart("2026-11-18")).toBe("2026-10-26");
    expect(gridStart("2026-11-01")).toBe("2026-10-26");
  });

  it("draws six whole Monday-to-Sunday weeks", () => {
    const cells = monthCells("2026-11-18");
    expect(cells).toHaveLength(42);
    expect(cells[0]).toBe("2026-10-26");
    expect(cells[41]).toBe("2026-12-06");
    expect(weekStart(cells[0] ?? "")).toBe(cells[0]);
    expect(addDays(cells[41] ?? "", 1)).toBe("2026-12-07");
  });

  it("folds across a year boundary", () => {
    expect(gridStart("2026-01-01")).toBe("2025-12-29");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftPeriod("2026-01-15", "month", false)).toBe("2025-12-01");
    expect(shiftPeriod("2026-12-15", "month", true)).toBe("2027-01-01");
  });

  it("keeps the week scale to the Monday of the anchor's week", () => {
    expect(weekCells("2026-11-25")).toEqual([
      "2026-11-23",
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
      "2026-11-29",
    ]);
    expect(shiftPeriod("2026-11-25", "week", true)).toBe("2026-12-02");
    expect(shiftPeriod("2026-11-25", "week", false)).toBe("2026-11-18");
  });

  it("knows which cells belong to the anchor's month", () => {
    expect(insideMonth("2026-11-01", "2026-11-18")).toBe(true);
    expect(insideMonth("2026-10-31", "2026-11-18")).toBe(false);
  });

  it("reads today from the local clock without drifting a day", () => {
    expect(todayDay(new Date(2026, 10, 25, 23, 30))).toBe("2026-11-25");
    expect(todayDay(new Date(2026, 0, 1, 0, 15))).toBe("2026-01-01");
  });

  it("keys a window by its fields and its bounds", () => {
    expect(windowKey("2026-11-01", "2026-11-30", "starts_on", "ends_on")).toBe(
      "starts_on|ends_on|2026-11-01|2026-11-30",
    );
    expect(windowKey("2026-11-01", "2026-11-30", "starts_on", null)).toBe(
      "starts_on||2026-11-01|2026-11-30",
    );
  });
});

describe("event placement", () => {
  it("reads the date part of a Datetime and rejects junk", () => {
    expect(parseDay("2026-11-25 09:30:00")).toBe("2026-11-25");
    expect(parseDay("2026-11-25T09:30:00Z")).toBe("2026-11-25");
    expect(parseDay("2026-02-31")).toBeNull();
    expect(parseDay("")).toBeNull();
    expect(parseDay(20261125)).toBeNull();
    expect(whenLabel("2026-11-25 09:30:00")).toBe("09:30");
    expect(whenLabel("2026-11-25")).toBe("");
  });

  it("clips a multi-day span to the window", () => {
    const row = { name: "E1", starts_on: "2026-10-30", ends_on: "2026-11-02" };
    expect(eventRange(row, "starts_on", "ends_on", "2026-11-01", "2026-11-30")).toEqual({
      start: "2026-11-01",
      end: "2026-11-02",
    });
    expect(eventRange(row, "starts_on", "ends_on", "2026-11-03", "2026-11-30")).toBeNull();
  });

  it("reads an end before the start as a single day", () => {
    const row = { name: "E1", starts_on: "2026-11-05", ends_on: "2026-11-02" };
    expect(eventRange(row, "starts_on", "ends_on", "2026-11-01", "2026-11-30")).toEqual({
      start: "2026-11-05",
      end: "2026-11-05",
    });
    expect(eventRange({ name: "E2" }, "starts_on", null, "2026-11-01", "2026-11-30")).toBeNull();
  });

  it("places a document on every day it covers, for the grid and the agenda", () => {
    const byDay = calendarEntries(
      [
        { name: "E1", subject: "Sprint", starts_on: "2026-11-24", ends_on: "2026-11-26" },
        { name: "E2", subject: "", starts_on: "2026-11-25" },
      ],
      { startField: "starts_on", endField: "ends_on", titleField: "subject" },
      "2026-11-01",
      "2026-11-30",
    );
    expect([...byDay.keys()].sort()).toEqual(["2026-11-24", "2026-11-25", "2026-11-26"]);
    expect(byDay.get("2026-11-25")?.map((entry) => entry.label)).toEqual(["Sprint", "E2"]);
    const agenda = agendaDays(byDay);
    expect(agenda.map((group) => group.day)).toEqual([
      "2026-11-24",
      "2026-11-25",
      "2026-11-26",
    ]);
    expect(agenda[0]?.entries[0]?.multiDay).toBe(true);
    expect(agenda[0]?.entries[0]?.end).toBe("2026-11-26");
  });
});

describe("rangeFilters", () => {
  it("narrows a single-day DocType with one AND range", () => {
    expect(rangeFilters("event_date", null, "2026-11-01", "2026-11-30")).toEqual([
      { field: "event_date", op: "lte", value: "2026-11-30", or: false },
      { field: "event_date", op: "gte", value: "2026-11-01", or: false },
    ]);
  });

  it("adds the end field as a second OR group with the same upper bound", () => {
    expect(rangeFilters("starts_on", "ends_on", "2026-11-01", "2026-11-30")).toEqual([
      { field: "starts_on", op: "lte", value: "2026-11-30", or: false },
      { field: "starts_on", op: "gte", value: "2026-11-01", or: false },
      { field: "starts_on", op: "lte", value: "2026-11-30", or: true },
      { field: "ends_on", op: "gte", value: "2026-11-01", or: false },
    ]);
  });

  it("never filters on an empty end field", () => {
    expect(rangeFilters("event_date", "", "2026-11-01", "2026-11-30")).toHaveLength(2);
  });
});

describe("readCalendarMeta", () => {
  const meta = {
    name: "Event",
    module: "CRM",
    label: "Event",
    title_field: "subject",
    date_field: "starts_on",
    calendar_end_field: "ends_on",
    calendar_title_field: "subject",
    fields: [
      { fieldname: "starts_on", fieldtype: "Date" },
      { fieldname: "ends_on", fieldtype: "Date" },
      { fieldname: "subject", fieldtype: "Data" },
      { fieldname: "venue", fieldtype: "Data" },
    ],
  };

  it("reads the declared start, end and title fields", () => {
    const read = readCalendarMeta(meta);
    expect(read.dateField).toBe("starts_on");
    expect(read.endField).toBe("ends_on");
    expect(read.titleField).toBe("subject");
    expect(read.fallbackDate).toBe(false);
  });

  it("falls back to creation when the DocType declares no date field", () => {
    const { date_field: _date, calendar_end_field: _end, ...bare } = meta;
    const read = readCalendarMeta(bare);
    expect(read.dateField).toBe("creation");
    expect(read.endField).toBeNull();
    expect(read.fallbackDate).toBe(true);
  });

  it("honours a real date_field override and ignores a stale one", () => {
    expect(readCalendarMeta(meta, "subject").dateField).toBe("subject");
    expect(readCalendarMeta(meta, "gone").dateField).toBe("starts_on");
  });

  it("names the declared fields the metadata dropped", () => {
    expect(staleCalendarFields(readCalendarMeta(meta))).toEqual([]);
    const stale = { ...meta, date_field: "gone", calendar_end_field: "also_gone" };
    expect(staleCalendarFields(readCalendarMeta(stale))).toEqual([
      { labelKey: "views.calendar.date_field", field: "gone" },
      { labelKey: "views.calendar.end_field", field: "also_gone" },
    ]);
  });
});
