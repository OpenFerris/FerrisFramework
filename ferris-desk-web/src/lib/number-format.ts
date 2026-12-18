/**
 * Locale-aware display of numbers and exact decimals.
 *
 * Values travel as JSON numbers or canonical decimal strings (`"1234.50"` for
 * Currency/Percent, never through `Number` on the server). The Desk paints
 * them with the signed-in account's locale: Spanish shows `1.234,50` and
 * English `1,234.50`. Display only — the stored/wire value stays canonical.
 */

import { formatDecimal, isDecimalType } from "./decimal";

/** The locale a widget formats with: account language, else document/browser. */
export function resolveDisplayLocale(preferred?: string | null): string {
  const chosen = (preferred ?? "").trim();
  if (chosen !== "") {
    return chosen;
  }
  if (typeof document !== "undefined") {
    const language = document.documentElement.lang.trim();
    if (language !== "") {
      return language;
    }
  }
  if (typeof navigator !== "undefined" && navigator.language.trim() !== "") {
    return navigator.language.trim();
  }
  return "en";
}

function intlLocale(locale: string): string {
  const clean = locale.trim();
  if (clean === "") {
    return "en";
  }
  try {
    return Intl.getCanonicalLocales(clean)[0] ?? clean;
  } catch {
    return clean.split("-")[0] ?? "en";
  }
}

/** Format a JS number with `Intl.NumberFormat`, falling back to English. */
export function formatLocalizedNumber(
  value: number,
  locale: string,
  options: Intl.NumberFormatOptions = {},
): string {
  try {
    return new Intl.NumberFormat(intlLocale(locale), options).format(value);
  } catch {
    return new Intl.NumberFormat("en", options).format(value);
  }
}

/**
 * Format a canonical decimal string at an optional declared precision using the
 * locale's decimal and grouping separators. Rounding happens on the canonical
 * string first (`formatDecimal`), so display never introduces binary drift.
 */
export function formatDecimalValue(
  raw: string,
  precision: number | null,
  locale: string,
): string {
  const source = raw.trim();
  if (source === "") {
    return "";
  }
  const canonical = formatDecimal(source, precision);
  if (!/^-?\d+(?:\.\d+)?$/.test(canonical)) {
    return source;
  }
  const fraction =
    precision !== null
      ? Math.max(0, Math.trunc(precision))
      : canonical.includes(".")
        ? (canonical.split(".")[1]?.length ?? 0)
        : 0;
  const numeric = Number(canonical);
  if (!Number.isFinite(numeric)) {
    return canonical;
  }
  return formatLocalizedNumber(numeric, locale, {
    minimumFractionDigits: fraction,
    maximumFractionDigits: fraction,
  });
}

const NUMERIC_FIELDTYPES = new Set([
  "Int",
  "Float",
  "Currency",
  "Percent",
  "Duration",
  "Rating",
]);

/**
 * Format one numeric/aggregate value by fieldtype and precision for `locale`.
 *
 * `Currency`/`Percent` keep their declared scale (or the canonical string's
 * digits when no precision is known); integers use grouping without decimals.
 */
export function formatNumericValue(
  value: unknown,
  fieldtype: string,
  precision: number | null,
  locale: string,
): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return String(value);
    }
    const isDecimal = isDecimalType(fieldtype) || fieldtype === "Float";
    const decimals =
      precision !== null
        ? Math.max(0, Math.trunc(precision))
        : isDecimal && !Number.isInteger(value)
          ? Math.min(6, countFractionDigits(String(value)))
          : 0;
    return formatLocalizedNumber(value, locale, {
      minimumFractionDigits: isDecimal && precision !== null ? decimals : 0,
      maximumFractionDigits: decimals,
    });
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      return "";
    }
    if (
      /^-?\d+(?:\.\d+)?$/.test(trimmed) &&
      (NUMERIC_FIELDTYPES.has(fieldtype) || fieldtype === "")
    ) {
      return formatDecimalValue(trimmed, precision, locale);
    }
    return value;
  }
  if (typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

function countFractionDigits(text: string): number {
  const dot = text.indexOf(".");
  if (dot === -1) {
    return 0;
  }
  const fraction = text.slice(dot + 1);
  // Scientific notation (`1e-7`) has no plain fractional part; 6 decimals is
  // already the display cap for such small values.
  return /^\d+$/.test(fraction) ? fraction.length : 6;
}
