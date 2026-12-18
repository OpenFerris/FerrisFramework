/**
 * Parser and types for base widget visibility conditions.
 *
 * The reserved instance parameter `visible_when` carries a JSON condition. It
 * may be a bare condition tree or a document `{ "queries": {…}, "visible_when":
 * … }`. A condition combines `all` / `any` / `not` with `doc`, `method` and
 * `query` leaves using the shared comparison vocabulary.
 */

import type { JsonValue } from "@/types/bridge";
import { parseFilterRows } from "./data";
import {
  CONDITION_OPERATORS,
  type ActionQueryContext,
  type ActionQuerySpec,
  type ConditionOperator,
} from "./action-conditions";

/** Reserved widget parameter holding the visibility condition JSON. */
export const VISIBILITY_PARAM = "visible_when";

export type VisibilityError =
  | "invalid_json"
  | "invalid_condition"
  | "invalid_operator"
  | "invalid_method"
  | "invalid_query"
  | "unknown_query";

/** Catalogue key for each parser error, shared by the inspector. */
export const VISIBILITY_ERROR_KEYS: Record<VisibilityError, string> = {
  invalid_json: "views.dashboard.visibility.invalid_json",
  invalid_condition: "views.dashboard.visibility.invalid_condition",
  invalid_operator: "views.dashboard.visibility.invalid_operator",
  invalid_method: "views.dashboard.visibility.invalid_method",
  invalid_query: "views.dashboard.visibility.invalid_query",
  unknown_query: "views.dashboard.visibility.unknown_query",
};

export interface VisibilityDocLeaf {
  doc: string;
  op: ConditionOperator;
  value?: unknown;
}

export interface VisibilityMethodLeaf {
  method: string;
  args: Record<string, unknown>;
  field?: string;
  op: ConditionOperator;
  value?: unknown;
}

export interface VisibilityQueryLeaf {
  query: string;
  field?: string;
  op: ConditionOperator;
  value?: unknown;
}

export type VisibilityLeaf =
  | VisibilityDocLeaf
  | VisibilityMethodLeaf
  | VisibilityQueryLeaf;

export type VisibilityCondition =
  | boolean
  | VisibilityLeaf
  | { all: VisibilityCondition[] }
  | { any: VisibilityCondition[] }
  | { not: VisibilityCondition };

export interface VisibilityMethodSpec {
  key: string;
  method: string;
  args: Record<string, unknown>;
}

export interface ParsedVisibility {
  condition: VisibilityCondition;
  queries: Record<string, ActionQuerySpec>;
  allQueries: ActionQuerySpec[];
  methods: VisibilityMethodSpec[];
  /** Stable key of the async (method/query) inputs the condition reads. */
  asyncKey: string;
}

export type ParseVisibilityResult =
  | { ok: true; value: ParsedVisibility | null }
  | { ok: false; error: VisibilityError };

export type VisibilityMethodResult =
  | { ok: true; value: unknown }
  | { ok: false };

export interface VisibilityContext {
  doc: Record<string, unknown> | null;
  methods: Record<string, VisibilityMethodResult>;
  queries: Record<string, ActionQueryContext>;
}

export type VisibilityTruth = boolean | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function parseOperator(
  raw: unknown,
): ConditionOperator | undefined | "invalid" {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw !== "string") {
    return "invalid";
  }
  const clean = raw.trim().toLowerCase();
  return CONDITION_OPERATORS.includes(clean as ConditionOperator)
    ? (clean as ConditionOperator)
    : "invalid";
}

type ParsedNode =
  | { ok: true; value: VisibilityCondition }
  | { ok: false; error: VisibilityError };

function parseNode(
  raw: unknown,
  queries: Record<string, ActionQuerySpec>,
): ParsedNode {
  if (typeof raw === "boolean") {
    return { ok: true, value: raw };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "invalid_condition" };
  }
  if ("all" in raw) {
    if (!Array.isArray(raw.all)) {
      return { ok: false, error: "invalid_condition" };
    }
    const items: VisibilityCondition[] = [];
    for (const entry of raw.all) {
      const parsed = parseNode(entry, queries);
      if (!parsed.ok) {
        return parsed;
      }
      items.push(parsed.value);
    }
    return { ok: true, value: { all: items } };
  }
  if ("any" in raw) {
    if (!Array.isArray(raw.any)) {
      return { ok: false, error: "invalid_condition" };
    }
    const items: VisibilityCondition[] = [];
    for (const entry of raw.any) {
      const parsed = parseNode(entry, queries);
      if (!parsed.ok) {
        return parsed;
      }
      items.push(parsed.value);
    }
    return { ok: true, value: { any: items } };
  }
  if ("not" in raw) {
    const inner = parseNode(raw.not, queries);
    return inner.ok ? { ok: true, value: { not: inner.value } } : inner;
  }

  const hasDoc = "doc" in raw;
  const hasMethod = "method" in raw;
  const hasQuery = "query" in raw;
  if (Number(hasDoc) + Number(hasMethod) + Number(hasQuery) !== 1) {
    return { ok: false, error: "invalid_condition" };
  }

  if (hasDoc) {
    const field = stringValue(raw.doc);
    if (field === undefined) {
      return { ok: false, error: "invalid_condition" };
    }
    const rawOp = parseOperator(raw.op);
    if (rawOp === "invalid") {
      return { ok: false, error: "invalid_operator" };
    }
    const rawValue = raw.value;
    const op = rawOp ?? (rawValue === undefined ? "exists" : "equals");
    return {
      ok: true,
      value: {
        doc: field,
        op,
        ...(op === "exists" || op === "empty" || rawValue === undefined
          ? {}
          : { value: rawValue }),
      },
    };
  }

  if (hasMethod) {
    const method = stringValue(raw.method);
    if (method === undefined) {
      return { ok: false, error: "invalid_method" };
    }
    let args: Record<string, unknown> = {};
    if (raw.args !== undefined) {
      if (!isRecord(raw.args)) {
        return { ok: false, error: "invalid_method" };
      }
      args = raw.args;
    }
    const field = stringValue(raw.field);
    const rawOp = parseOperator(raw.op);
    if (rawOp === "invalid") {
      return { ok: false, error: "invalid_operator" };
    }
    const rawValue = raw.value;
    const op = rawOp ?? "equals";
    const value =
      op === "exists" || op === "empty"
        ? rawValue
        : rawValue === undefined
          ? true
          : rawValue;
    return {
      ok: true,
      value: {
        method,
        args,
        ...(field === undefined ? {} : { field }),
        op,
        ...(value === undefined ? {} : { value }),
      },
    };
  }

  const query = stringValue(raw.query);
  if (query === undefined) {
    return { ok: false, error: "invalid_condition" };
  }
  if (queries[query] === undefined) {
    return { ok: false, error: "unknown_query" };
  }
  const field = stringValue(raw.field);
  const rawOp = parseOperator(raw.op);
  if (rawOp === "invalid") {
    return { ok: false, error: "invalid_operator" };
  }
  const rawValue = raw.value;
  const op = rawOp ?? (rawValue === undefined ? "exists" : "equals");
  return {
    ok: true,
    value: {
      query,
      ...(field === undefined ? {} : { field }),
      op,
      ...(op === "exists" || op === "empty" || rawValue === undefined
        ? {}
        : { value: rawValue }),
    },
  };
}

function aggregateOperation(raw: unknown): "count" | "sum" | "avg" | "min" | "max" | undefined | "invalid" {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw !== "string") {
    return "invalid";
  }
  const clean = raw.trim().toLowerCase();
  return clean === "count" || clean === "sum" || clean === "avg" || clean === "min" || clean === "max"
    ? clean
    : "invalid";
}

function normalizeFilters(raw: unknown): { ok: true; filters?: string } | { ok: false } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true };
  }
  let text: string;
  if (typeof raw === "string") {
    text = raw;
  } else {
    try {
      text = JSON.stringify(raw);
    } catch {
      return { ok: false };
    }
  }
  const parsed = parseFilterRows(text);
  if (!parsed.ok) {
    return { ok: false };
  }
  return {
    ok: true,
    filters: parsed.rows.length > 0 ? JSON.stringify(parsed.rows) : undefined,
  };
}

function parseQueries(raw: unknown): { ok: true; queries: Record<string, ActionQuerySpec>; all: ActionQuerySpec[] } | { ok: false; error: VisibilityError } {
  if (raw === undefined || raw === null) {
    return { ok: true, queries: {}, all: [] };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: "invalid_query" };
  }
  const queries: Record<string, ActionQuerySpec> = {};
  const all: ActionQuerySpec[] = [];
  for (const [name, value] of Object.entries(raw)) {
    if (!isRecord(value)) {
      return { ok: false, error: "invalid_query" };
    }
    const doctype = stringValue(value.doctype);
    if (doctype === undefined) {
      return { ok: false, error: "invalid_query" };
    }
    const normalized = normalizeFilters(value.filters);
    if (!normalized.ok) {
      return { ok: false, error: "invalid_query" };
    }
    const operation = aggregateOperation(value.operation);
    if (operation === "invalid") {
      return { ok: false, error: "invalid_query" };
    }
    const field = stringValue(value.field);
    if (operation !== undefined && operation !== "count" && field === undefined) {
      return { ok: false, error: "invalid_query" };
    }
    const fields = Array.isArray(value.fields)
      ? value.fields
          .filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
          .map((entry) => entry.trim())
      : [];
    const limitRaw =
      typeof value.limit === "number" && Number.isFinite(value.limit)
        ? Math.trunc(value.limit)
        : 1;
    const spec: ActionQuerySpec = {
      name,
      doctype,
      ...(normalized.filters === undefined ? {} : { filters: normalized.filters }),
      orderBy: stringValue(value.order_by) ?? stringValue(value.orderBy) ?? "creation desc",
      limit: Math.min(Math.max(limitRaw, 1), 1000),
      fields,
      ...(operation === undefined ? {} : { operation }),
      ...(field === undefined ? {} : { field }),
    };
    queries[name] = spec;
    all.push(spec);
  }
  return { ok: true, queries, all };
}

function collectQueryFields(
  condition: VisibilityCondition,
  referenced: Map<string, Set<string>>,
): void {
  if (typeof condition === "boolean") {
    return;
  }
  if ("all" in condition) {
    for (const entry of condition.all) {
      collectQueryFields(entry, referenced);
    }
    return;
  }
  if ("any" in condition) {
    for (const entry of condition.any) {
      collectQueryFields(entry, referenced);
    }
    return;
  }
  if ("not" in condition) {
    collectQueryFields(condition.not, referenced);
    return;
  }
  if (!("query" in condition)) {
    return;
  }
  const field = (condition.field ?? "").trim();
  if (field === "" || ["count", "total", "exists", "value", "latest"].includes(field)) {
    return;
  }
  const path = field.startsWith("latest.") ? field.slice("latest.".length) : field;
  const top = path.split(".")[0] ?? path;
  if (top === "") {
    return;
  }
  const fields = referenced.get(condition.query) ?? new Set<string>();
  fields.add(top);
  referenced.set(condition.query, fields);
}

function collectMethods(
  condition: VisibilityCondition,
  methods: Map<string, VisibilityMethodSpec>,
): void {
  if (typeof condition === "boolean") {
    return;
  }
  if ("all" in condition) {
    for (const entry of condition.all) {
      collectMethods(entry, methods);
    }
    return;
  }
  if ("any" in condition) {
    for (const entry of condition.any) {
      collectMethods(entry, methods);
    }
    return;
  }
  if ("not" in condition) {
    collectMethods(condition.not, methods);
    return;
  }
  if (!("method" in condition)) {
    return;
  }
  const key = visibilityMethodKey(condition.method, condition.args);
  if (!methods.has(key)) {
    methods.set(key, { key, method: condition.method, args: condition.args });
  }
}

/** Stable cache key for one method leaf (method + args). */
export function visibilityMethodKey(method: string, args: Record<string, unknown>): string {
  return JSON.stringify([method, args]);
}

/**
 * Parse the reserved `visible_when` parameter. Blank means "always visible".
 * A wrapper `{queries, visible_when}` declares named DocType queries; a bare
 * condition tree is accepted as shorthand.
 */
export function parseVisibilityCondition(raw: string | undefined | null): ParseVisibilityResult {
  const text = (raw ?? "").trim();
  if (text === "") {
    return { ok: true, value: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: "invalid_condition" };
  }
  const wrapper = "visible_when" in parsed || "queries" in parsed;
  const conditionRaw = wrapper ? parsed.visible_when : parsed;
  if (conditionRaw === undefined) {
    return { ok: false, error: "invalid_condition" };
  }
  const parsedQueries = parseQueries(wrapper ? parsed.queries : undefined);
  if (!parsedQueries.ok) {
    return parsedQueries;
  }
  const node = parseNode(conditionRaw, parsedQueries.queries);
  if (!node.ok) {
    return node;
  }
  const referenced = new Map<string, Set<string>>();
  collectQueryFields(node.value, referenced);
  for (const query of parsedQueries.all) {
    if (query.operation !== undefined) {
      continue;
    }
    const fields = new Set(query.fields);
    for (const field of referenced.get(query.name) ?? []) {
      fields.add(field);
    }
    query.fields = [...fields];
  }
  const methods = new Map<string, VisibilityMethodSpec>();
  collectMethods(node.value, methods);
  const methodList = [...methods.values()];
  const asyncKey = JSON.stringify([
    methodList.map((entry) => entry.key),
    parsedQueries.all.map((query) => [
      query.name,
      query.doctype,
      query.filters ?? "",
      query.orderBy,
      query.limit,
      query.fields,
      query.operation ?? "",
      query.field ?? "",
    ]),
  ]);
  return {
    ok: true,
    value: {
      condition: node.value,
      queries: parsedQueries.queries,
      allQueries: parsedQueries.all,
      methods: methodList,
      asyncKey,
    },
  };
}

