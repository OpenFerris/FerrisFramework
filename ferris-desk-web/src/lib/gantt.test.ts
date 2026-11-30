import { describe, expect, it } from "vitest";

import type { JsonValue } from "@/types/bridge";

import {
  GANTT_MAX_DAYS,
  barSpan,
  barsAndTimeline,
  dayParts,
  formatDay,
  ganttScale,
  moveRange,
  normalizeRange,
  offsetsIn,
  parseDay,
  progressOf,
  rangeBody,
  resizeRange,
  sameRange,
  type GanttTimeline,
} from "./gantt";

function row(name: string, start: string, end: string): JsonValue {
  return {
    name,
    title: `Task ${name}`,
    start_date: start,
    end_date: end,
    percent: 40,
    depends_on: "",
  };
}

describe("parseDay", () => {
  it("reads a date and a timestamp as the same day", () => {
    expect(parseDay("2026-11-21")).toBe(parseDay("2026-11-21T10:00:00+00:00"));
    expect(formatDay(parseDay("2026-11-21") ?? 0)).toBe("2026-11-21");
  });

  it("rejects text, null and an impossible date", () => {
    expect(parseDay("hello")).toBeNull();
    expect(parseDay(null)).toBeNull();
    expect(parseDay(20261121)).toBeNull();
    expect(parseDay("2026-02-31")).toBeNull();
  });

  it("numbers weekdays Monday-first, as the catalogue keys do", () => {
    // 2026-11-23 is a Monday.
    expect(dayParts(parseDay("2026-11-23") ?? 0).weekday).toBe(1);
    expect(dayParts(parseDay("2026-11-29") ?? 0).weekday).toBe(7);
  });
});

describe("barsAndTimeline", () => {
  it("makes bars relative to the earliest start", () => {
    const rows = [row("A", "2026-11-01", "2026-11-03"), row("B", "2026-11-05", "2026-11-06")];
    const { bars, timeline } = barsAndTimeline(
      rows,
      "start_date",
      "end_date",
      "title",
      "percent",
      null,
    );
    expect(timeline).not.toBeNull();
    expect(timeline?.days).toBe(6);
    expect(timeline?.truncated).toBe(false);
    expect(bars).toHaveLength(2);
    expect(bars[0]?.start).toBe(0);
    expect(bars[0]?.end).toBe(2);
    expect(bars[1]?.start).toBe(4);
    expect(bars[0]?.progress).toBe(40);
    // The server order is the drawing order; nothing re-sorts here.
    expect(bars.map((bar) => bar.name)).toEqual(["A", "B"]);
  });

  it("does not invent a start for a row that has none", () => {
    const rows: JsonValue[] = [
      { name: "A", end_date: "2026-11-03" },
      row("B", "2026-11-01", "2026-11-02"),
    ];
    const { bars, timeline } = barsAndTimeline(rows, "start_date", "end_date", "title", null, null);
    expect(bars.map((bar) => bar.name)).toEqual(["B"]);
    expect(timeline).not.toBeNull();
  });

  it("reads an end before the start as a one-day task", () => {
    const { bars, timeline } = barsAndTimeline(
      [row("A", "2026-11-10", "2026-11-01")],
      "start_date",
      "end_date",
      "title",
      null,
      null,
    );
    expect(timeline?.days).toBe(1);
    expect(bars[0]?.start).toBe(bars[0]?.end);
  });

  it("cuts the window at the declared limit and says so", () => {
    const { timeline } = barsAndTimeline(
      [row("A", "2026-01-01", "2026-06-30")],
      "start_date",
      "end_date",
      "title",
      null,
      null,
    );
    expect(timeline?.days).toBe(GANTT_MAX_DAYS);
    expect(timeline?.truncated).toBe(true);
  });

  it("returns no timeline when no row can be placed", () => {
    expect(barsAndTimeline([{ name: "A" }], "start_date", "end_date", "title", null, null)).toEqual({
      bars: [],
      timeline: null,
    });
  });

  it("resolves a dependency to the predecessor's title", () => {
    const first = row("A", "2026-11-01", "2026-11-03");
    const second = row("B", "2026-11-04", "2026-11-05");
    if (typeof first === "object" && first !== null && !Array.isArray(first)) {
      first.title = "Diseño";
    }
    if (typeof second === "object" && second !== null && !Array.isArray(second)) {
      second.depends_on = "A";
    }
    const { bars } = barsAndTimeline(
      [first, second],
      "start_date",
      "end_date",
      "title",
      null,
      "depends_on",
    );
    expect(bars[1]?.after).toBe("Diseño");
  });
});

describe("progressOf", () => {
  it("clamps and keeps a missing value missing", () => {
    expect(progressOf({ p: 140 }, "p")).toBe(100);
    expect(progressOf({ p: -3 }, "p")).toBe(0);
    expect(progressOf({ p: "55" }, "p")).toBe(55);
    expect(progressOf({}, "p")).toBeNull();
    expect(progressOf({ p: 10 }, null)).toBeNull();
  });
});

describe("ganttScale", () => {
  const timeline: GanttTimeline = {
    origin: parseDay("2026-11-28") ?? 0,
    days: 10,
    truncated: false,
  };

  it("draws one column per day", () => {
    const scale = ganttScale(timeline, "day");
    expect(scale.cells).toHaveLength(10);
    expect(scale.cells[0]).toEqual({ index: 0, startDay: 0, endDay: 0 });
    expect(scale.cells[9]).toEqual({ index: 9, startDay: 9, endDay: 9 });
  });

  it("buckets seven-day weeks from the origin, with a partial last week", () => {
    const scale = ganttScale(timeline, "week");
    expect(scale.cells).toEqual([
      { index: 0, startDay: 0, endDay: 6 },
      { index: 1, startDay: 7, endDay: 9 },
    ]);
  });

  it("splits months on the calendar boundary, not on 30-day blocks", () => {
    const scale = ganttScale(timeline, "month");
    // 2026-11-28 … 2026-12-07: November keeps 28–30, December the rest.
    expect(scale.cells).toEqual([
      { index: 0, startDay: 0, endDay: 2 },
      { index: 1, startDay: 3, endDay: 9 },
    ]);
  });

  it("maps a bar to its first and last column", () => {
    const scale = ganttScale(timeline, "week");
    const bar = {
      name: "A",
      label: "A",
      start: 6,
      end: 8,
      firstDay: 0,
      lastDay: 0,
      progress: null,
      after: null,
    };
    expect(barSpan(bar, scale)).toEqual({ from: 0, to: 1 });
  });

  it("clips a bar to the window and drops one entirely outside it", () => {
    const scale = ganttScale(timeline, "day");
    const clipped = {
      name: "A",
      label: "A",
      start: 8,
      end: 40,
      firstDay: 0,
      lastDay: 0,
      progress: null,
      after: null,
    };
    expect(barSpan(clipped, scale)).toEqual({ from: 8, to: 9 });
    const outside = {
      name: "B",
      label: "B",
      start: 11,
      end: 12,
      firstDay: 0,
      lastDay: 0,
      progress: null,
      after: null,
    };
    expect(barSpan(outside, scale)).toBeNull();
  });
});

describe("editing dates", () => {
  const origin = parseDay("2026-11-01") ?? 0;

  it("keeps the document's own end when the window clips the bar", () => {
    const { bars } = barsAndTimeline(
      [row("A", "2026-01-01", "2026-06-30")],
      "start_date",
      "end_date",
      "title",
      null,
      null,
    );
    expect(bars[0]?.start).toBe(0);
    // The drawn bar stops at the window; the dates it would write do not.
    expect(bars[0]?.end).toBe(GANTT_MAX_DAYS - 1);
    expect(bars[0]?.firstDay).toBe(parseDay("2026-01-01"));
    expect(bars[0]?.lastDay).toBe(parseDay("2026-06-30"));
  });

  it("shifts both ends when the bar is dragged", () => {
    expect(moveRange({ start: origin, end: origin + 4 }, 3)).toEqual({
      start: origin + 3,
      end: origin + 7,
    });
    expect(moveRange({ start: origin, end: origin + 4 }, -2)).toEqual({
      start: origin - 2,
      end: origin + 2,
    });
  });

  it("moves one end when an edge is dragged", () => {
    expect(resizeRange({ start: origin, end: origin + 4 }, "end", origin + 9)).toEqual({
      start: origin,
      end: origin + 9,
    });
    expect(resizeRange({ start: origin, end: origin + 4 }, "start", origin - 3)).toEqual({
      start: origin - 3,
      end: origin + 4,
    });
  });

  it("never stores an inverted range", () => {
    expect(resizeRange({ start: origin, end: origin + 4 }, "end", origin - 6)).toEqual({
      start: origin,
      end: origin,
    });
    expect(resizeRange({ start: origin, end: origin + 4 }, "start", origin + 10)).toEqual({
      start: origin + 4,
      end: origin + 4,
    });
    expect(normalizeRange({ start: origin + 5, end: origin })).toEqual({
      start: origin + 5,
      end: origin + 5,
    });
  });

  it("writes the two date fields as ISO days", () => {
    expect(rangeBody("start_date", "end_date", { start: origin, end: origin + 2 })).toEqual({
      start_date: "2026-11-01",
      end_date: "2026-11-03",
    });
    expect(rangeBody("from", "to", { start: origin, end: origin - 3 })).toEqual({
      from: "2026-11-01",
      to: "2026-11-01",
    });
  });

  it("keeps a datetime field's time part when one was declared", () => {
    expect(
      rangeBody("starts_at", "ends_at", { start: origin + 1, end: origin + 1 }, {
        start: "2026-10-31T09:30:00+00:00",
        end: "2026-10-31 18:00:00Z",
      }),
    ).toEqual({
      starts_at: "2026-11-02T09:30:00+00:00",
      ends_at: "2026-11-02 18:00:00Z",
    });
    expect(
      rangeBody("starts_at", "ends_at", { start: origin, end: origin }, {
        start: "not a date",
        end: null,
      }),
    ).toEqual({ starts_at: "2026-11-01", ends_at: "2026-11-01" });
  });

  it("compares and offsets ranges against the timeline", () => {
    expect(sameRange({ start: origin, end: origin }, { start: origin, end: origin })).toBe(true);
    expect(sameRange({ start: origin, end: origin }, { start: origin, end: origin + 1 })).toBe(false);
    const timeline: GanttTimeline = { origin, days: 10, truncated: false };
    expect(offsetsIn({ start: origin + 2, end: origin + 3 }, timeline)).toEqual({ start: 2, end: 3 });
  });
});
