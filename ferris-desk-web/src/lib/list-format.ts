/**
 * How the list renders a timestamp and a count.
 *
 * The hosted Desk shows `modified` as a compact age with the exact date in the
 * title (`components.list.row`): `now`, `4m`, `3h`, `2d`, `5mo`. The same
 * catalogue keys and the same thresholds are used here, so the two lists read
 * identically.
 */

import { tOr } from "@/app/text";
import type { JsonValue } from "@/types/bridge";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MONTH = 30 * DAY;

/** Compact age of an RFC 3339 stamp, plus the readable date for a tooltip. */
export interface StampAge {
  /** `now`, `4m`, `3h`, `2d`, `5mo`, or an em dash when the stamp is unusable. */
  age: string;
  /** `dd/mm/yyyy hh:mm` in local time, empty when the stamp is unusable. */
  exact: string;
}

/**
 * Age of a timestamp.
 *
 * A missing or unparseable stamp yields an em dash, so a row without one still
 * lines up with the rest instead of collapsing the column.
 */
export function stampAge(value: JsonValue | undefined, now: number = Date.now()): StampAge {
  if (typeof value !== "string" || value === "") {
    return { age: "—", exact: "" };
  }
  const stamp = new Date(value);
  if (Number.isNaN(stamp.getTime())) {
    return { age: "—", exact: "" };
  }
  const elapsed = Math.max(0, Math.floor((now - stamp.getTime()) / 1000));
  const exact = formatExact(stamp);
  if (elapsed < MINUTE) {
    return { age: tOr("components.time.now", "now"), exact };
  }
  const [step, unitKey, fallback] =
    elapsed < HOUR
      ? ([MINUTE, "components.time.unit.minute", "m"] as const)
      : elapsed < DAY
        ? ([HOUR, "components.time.unit.hour", "h"] as const)
        : elapsed < MONTH
          ? ([DAY, "components.time.unit.day", "d"] as const)
          : ([MONTH, "components.time.unit.month", "mo"] as const);
  return { age: `${Math.floor(elapsed / step)}${tOr(unitKey, fallback)}`, exact };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatExact(stamp: Date): string {
  return `${pad(stamp.getDate())}/${pad(stamp.getMonth() + 1)}/${stamp.getFullYear()} ${pad(
    stamp.getHours(),
  )}:${pad(stamp.getMinutes())}`;
}

/** `docstatus` as the row badge reads it: draft, submitted or cancelled. */
export type DocStatus = "draft" | "submitted" | "cancelled";

/** Normalise the stamped value (the engine stores words; legacy rows used 0/1/2). */
export function docStatus(value: JsonValue | undefined): DocStatus {
  if (value === 1 || value === "1" || value === "submitted") {
    return "submitted";
  }
  if (value === 2 || value === "2" || value === "cancelled") {
    return "cancelled";
  }
  return "draft";
}
