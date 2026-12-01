import { describe, expect, it } from "vitest";

import { parseEventFeed } from "@/app/types";
import { formatAge, formatEventStart } from "./notifications";

describe("formatEventStart", () => {
  it("prints dd/mm/yyyy · HH:MM in UTC, like the Leptos panel", () => {
    expect(formatEventStart("2026-03-09T07:05:00+01:00")).toBe("09/03/2026 · 06:05");
  });

  it("leaves an unparsable timestamp empty instead of printing NaN", () => {
    expect(formatEventStart("not-a-date")).toBe("");
    expect(formatEventStart("")).toBe("");
  });
});

describe("formatAge", () => {
  const now = Date.now();

  it("collapses the first minute to the catalogue's 'now'", () => {
    expect(formatAge(new Date(now - 5_000).toISOString(), "now")).toBe("now");
  });

  it("steps through minutes, hours and days", () => {
    expect(formatAge(new Date(now - 12 * 60_000).toISOString(), "now")).toBe("12m");
    expect(formatAge(new Date(now - 3 * 3_600_000).toISOString(), "now")).toBe("3h");
    expect(formatAge(new Date(now - 4 * 86_400_000).toISOString(), "now")).toBe("4d");
  });
});

describe("parseEventFeed", () => {
  it("keeps every field of a well-formed event", () => {
    const feed = parseEventFeed({
      items: [
        {
          id: "EV-1",
          title: "Standup",
          starts_on: "2026-03-09T07:05:00+00:00",
          ends_on: "2026-03-09T07:30:00+00:00",
          location: "Room 2",
          description: "Daily",
        },
      ],
    });
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]?.starts_on).toBe("2026-03-09T07:05:00+00:00");
    expect(feed.items[0]?.location).toBe("Room 2");
  });

  it("drops a malformed row and survives a body that is not a feed", () => {
    expect(parseEventFeed({ items: [{ title: "no id" }] }).items).toEqual([]);
    expect(parseEventFeed(null).items).toEqual([]);
    expect(parseEventFeed([1, 2, 3]).items).toEqual([]);
  });
});
