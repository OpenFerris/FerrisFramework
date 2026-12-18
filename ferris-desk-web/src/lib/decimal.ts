/**
 * Exact decimal text for `Currency` and `Percent`.
 *
 * Money never enters `Number` in the Desk: the engine sends a canonical
 * decimal **string**, the field keeps that string as its editable text, and
 * these helpers are the small string arithmetic the widgets need — parse,
 * canonicalize, render at the declared scale and compare. The server remains
 * the authority on what may be stored.
 */

/** Whether the field is an exact decimal (`Currency`/`Percent`). */
export function isDecimalType(fieldtype: string): boolean {
  return fieldtype === "Currency" || fieldtype === "Percent";
}

interface DecimalParts {
  negative: boolean;
  integer: string;
  fraction: string;
}

/**
 * Split a plain decimal into normalized parts.
 *
 * The Desk never puts money through `Number`: this stays on strings, so a
 * `Currency` value beyond `Number.MAX_SAFE_INTEGER` (or one with more decimals
 * than a binary float can round-trip) survives an edit.
 */
function parseDecimal(raw: string): DecimalParts | null {
  // The control accepts the locale's comma; both separators mean one decimal
  // point here (the sanitizer keeps a single separator).
  let text = raw.trim().replace(",", ".");
  if (text === "") {
    return null;
  }
  let negative = false;
  if (text.startsWith("-") || text.startsWith("+")) {
    negative = text.startsWith("-");
    text = text.slice(1);
  }
  if (!/^\d*(?:\.\d*)?$/.test(text) || !/\d/.test(text)) {
    return null;
  }
  const [integerRaw = "", fractionRaw = ""] = text.split(".");
  const integer = integerRaw.replace(/^0+/, "") || "0";
  const fraction = fractionRaw.replace(/0+$/, "");
  return { negative, integer, fraction };
}

/**
 * The canonical decimal spelling: plain notation, no insignificant trailing
 * zeros (`100.00` → `100`, `0.10` → `0.1`). This is the wire spelling the core
 * and the engine use; the declared display scale is applied by
 * [`formatDecimal`].
 */
export function canonicalDecimal(raw: string): string | null {
  const parts = parseDecimal(raw);
  if (parts === null) {
    return null;
  }
  if (parts.integer === "0" && parts.fraction === "") {
    return "0";
  }
  const sign = parts.negative ? "-" : "";
  return parts.fraction === ""
    ? `${sign}${parts.integer}`
    : `${sign}${parts.integer}.${parts.fraction}`;
}

/**
 * Render a decimal at the field's declared scale (`precision`), rounding half
 * away from zero for display only. The server still validates the scale and
 * refuses to store an over-precise value.
 */
export function formatDecimal(raw: string, precision: number | null): string {
  const parts = parseDecimal(raw);
  if (parts === null) {
    return raw.trim();
  }
  if (precision === null) {
    return canonicalDecimal(raw) ?? raw.trim();
  }
  const scale = Math.max(0, Math.trunc(precision));
  let fraction = parts.fraction;
  if (fraction.length > scale) {
    const roundUp = (fraction[scale] ?? "0") >= "5";
    fraction = fraction.slice(0, scale);
    let digits = `${parts.integer}${fraction}`;
    if (roundUp) {
      digits = incrementDigits(digits);
    }
    const split = Math.max(0, digits.length - scale);
    return renderDecimal(parts.negative, digits.slice(0, split) || "0", digits.slice(split));
  }
  fraction = fraction.padEnd(scale, "0");
  return renderDecimal(parts.negative, parts.integer, fraction);
}

function incrementDigits(digits: string): string {
  const out = digits.split("");
  for (let index = out.length - 1; index >= 0; index -= 1) {
    if (out[index] === "9") {
      out[index] = "0";
    } else {
      out[index] = String.fromCharCode((out[index]?.charCodeAt(0) ?? 48) + 1);
      return out.join("");
    }
  }
  return `1${out.join("")}`;
}

function renderDecimal(negative: boolean, integer: string, fraction: string): string {
  const zero = integer === "0" && [...fraction].every((digit) => digit === "0");
  const sign = negative && !zero ? "-" : "";
  return fraction === "" ? `${sign}${integer}` : `${sign}${integer}.${fraction}`;
}
