/** Pure comparison helpers shared by dashboard condition engines. */

import type { ConditionOperator } from "./action-conditions";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function resolveConditionPath(value: unknown, path: string): unknown {
  let current = value;
  for (const part of path.split(".")) {
    if (part === "") {
      continue;
    }
    if (Array.isArray(current)) {
      const index = Number(part);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return undefined;
      }
      current = current[index];
      continue;
    }
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function comparableNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }
  return null;
}

function looseEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) {
    return true;
  }
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  if (typeof actual === "boolean" || typeof expected === "boolean") {
    return String(actual).toLowerCase() === String(expected).toLowerCase();
  }
  const left = comparableNumber(actual);
  const right = comparableNumber(expected);
  if (left !== null && right !== null) {
    return left === right;
  }
  return String(actual) === String(expected);
}

function inList(actual: unknown, expected: unknown): boolean {
  const items = Array.isArray(expected)
    ? expected
    : typeof expected === "string"
      ? expected.split(",").map((entry) => entry.trim())
      : [expected];
  return items.some((entry) => looseEqual(actual, entry));
}

function compareOrdered(
  actual: unknown,
  expected: unknown,
  op: "gt" | "gte" | "lt" | "lte",
): boolean {
  const left = comparableNumber(actual);
  const right = comparableNumber(expected);
  let order: number;
  if (left !== null && right !== null) {
    order = left < right ? -1 : left > right ? 1 : 0;
  } else if (actual !== null && actual !== undefined && expected !== null && expected !== undefined) {
    const a = String(actual);
    const b = String(expected);
    order = a < b ? -1 : a > b ? 1 : 0;
  } else {
    return false;
  }
  return op === "gt"
    ? order > 0
    : op === "gte"
      ? order >= 0
      : op === "lt"
        ? order < 0
        : order <= 0;
}

export function applyConditionOperator(actual: unknown, op: ConditionOperator, expected: unknown): boolean {
  if (op === "exists") {
    return actual !== undefined && actual !== null && actual !== "";
  }
  if (op === "empty") {
    return actual === undefined || actual === null || actual === "";
  }
  if (op === "equals") {
    return looseEqual(actual, expected);
  }
  if (op === "not_equals") {
    return !looseEqual(actual, expected);
  }
  if (op === "gt" || op === "gte" || op === "lt" || op === "lte") {
    return compareOrdered(actual, expected, op);
  }
  if (op === "in") {
    return inList(actual, expected);
  }
  if (op === "not_in") {
    return !inList(actual, expected);
  }
  if (op === "contains" || op === "not_contains") {
    const found =
      typeof actual === "string"
        ? actual.toLowerCase().includes(String(expected ?? "").toLowerCase())
        : Array.isArray(actual)
          ? actual.some((entry) => looseEqual(entry, expected))
          : false;
    return op === "contains" ? found : !found;
  }
  if (op === "matches") {
    if (typeof actual !== "string") {
      return false;
    }
    try {
      return new RegExp(String(expected ?? "")).test(actual);
    } catch {
      return false;
    }
  }
  return false;
}

