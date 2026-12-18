import { describe, expect, it } from "vitest";

import {
  formatDecimalValue,
  formatLocalizedNumber,
  formatNumericValue,
} from "./number-format";

describe("locale number formatting", () => {
  it("uses the locale decimal and grouping separators", () => {
    expect(formatLocalizedNumber(12345.5, "es")).toBe("12.345,5");
    expect(formatLocalizedNumber(12345.5, "en")).toBe("12,345.5");
    expect(formatDecimalValue("12345.50", 2, "es")).toBe("12.345,50");
    expect(formatDecimalValue("12345.50", 2, "en")).toBe("12,345.50");
    expect(formatDecimalValue("12345.50", 2, "de-DE")).toBe("12.345,50");
  });

  it("formats aggregates by fieldtype and precision", () => {
    expect(formatNumericValue("12345.5", "Currency", 2, "es")).toBe("12.345,50");
    expect(formatNumericValue(7.5, "Float", 2, "es")).toBe("7,50");
    expect(formatNumericValue(12345, "Int", null, "es")).toBe("12.345");
    expect(formatNumericValue("12345.5", "Currency", 2, "en")).toBe("12,345.50");
    expect(formatNumericValue(null, "Currency", 2, "es")).toBe("—");
    expect(formatNumericValue("not-a-number", "Data", null, "es")).toBe("not-a-number");
  });
});
