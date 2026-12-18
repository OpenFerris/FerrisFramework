import { describe, expect, it } from "vitest";

import { formatDuration, parseDuration } from "./form-values";

describe("Duration helpers", () => {
  it("formats the canonical seconds as HH:MM:SS", () => {
    expect(formatDuration(0)).toBe("00:00:00");
    expect(formatDuration(59)).toBe("00:00:59");
    expect(formatDuration(3600)).toBe("01:00:00");
    expect(formatDuration(3661)).toBe("01:01:01");
    expect(formatDuration(90061)).toBe("25:01:01");
  });

  it("rejects a negative or non-finite clock instead of inventing one", () => {
    expect(formatDuration(-1)).toBe("");
    expect(formatDuration(Number.NaN)).toBe("");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("");
  });

  it("parses HH:MM:SS and MM:SS into seconds", () => {
    expect(parseDuration("00:00:00")).toBe(0);
    expect(parseDuration("00:59")).toBe(59);
    expect(parseDuration("1:00:00")).toBe(3600);
    expect(parseDuration("01:01:01")).toBe(3661);
    expect(parseDuration("5:30")).toBe(330);
    expect(parseDuration("90:00")).toBe(5400);
    // The wire value is already seconds; retyping it keeps the same number.
    expect(parseDuration("3661")).toBe(3661);
  });

  it("rejects negative and malformed durations", () => {
    expect(parseDuration("")).toBeNull();
    expect(parseDuration("-1")).toBeNull();
    expect(parseDuration("-1:00")).toBeNull();
    expect(parseDuration("1:60")).toBeNull();
    expect(parseDuration("1:00:60")).toBeNull();
    expect(parseDuration("1:2:3:4")).toBeNull();
    expect(parseDuration("1:2:x")).toBeNull();
    expect(parseDuration("soon")).toBeNull();
  });

  it("round-trips every clock the formatter writes", () => {
    for (const seconds of [0, 59, 60, 3600, 3661, 90061]) {
      expect(parseDuration(formatDuration(seconds))).toBe(seconds);
    }
  });
});
