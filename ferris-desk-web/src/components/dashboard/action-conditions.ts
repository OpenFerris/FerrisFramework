/**
 * Data-driven conditions for `host.action`.
 *
 * The `conditions` parameter is JSON with two parts:
 *
 * - `queries`: named reads over any DocType (filters, ordering, projection or
 *   a numeric aggregate). A list query exposes `count`, `exists`, its latest
 *   row through `field: "workflow_state"` / `latest.<field>`, and `field:
 *   "latest"` for the row itself. An `operation` (`count`/`sum`/`avg`/`min`/
 *   `max`) query exposes `value` (default field), `count`, `total` and
 *   `exists`.
 * - `disabled_when`, `hidden_when` and `variant_when`: boolean condition trees
 *   over those queries. Nodes are `{all:[…]}`, `{any:[…]}`, `{not: …}` and
 *   comparison leaves `{query, field?, op?, value?}` with
 *   `equals|not_equals|contains|not_contains|in|not_in|gt|gte|lt|lte|exists|empty|matches`.
 *
 * Parsing and evaluation are pure so the grammar is testable without a DOM;
 * the async runner at the bottom uses the same session-authorized list and
 * aggregate helpers as the other host widgets. A malformed condition or a
 * failed query fails open, keeping the button usable and letting the server
 * remain the authority on the action itself.
 */

import { aggregateDocuments, listDocuments, parseFilterRows } from "./data";

export type ActionAggregateOperation = "count" | "sum" | "avg" | "min" | "max";

export const CONDITION_OPERATORS = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "in",
  "not_in",
  "gt",
  "gte",
  "lt",
  "lte",
  "exists",
  "empty",
  "matches",
] as const;

export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export interface ActionConditionLeaf {
  query: string;
  field?: string;
  op?: ConditionOperator;
  value?: unknown;
}

export type ActionCondition =
  | boolean
  | ActionConditionLeaf
  | { all: ActionCondition[] }
  | { any: ActionCondition[] }
  | { not: ActionCondition };

export interface ActionQuerySpec {
  name: string;
  doctype: string;
  filters?: string;
  orderBy: string;
  limit: number;
  fields: string[];
  operation?: ActionAggregateOperation;
  field?: string;
}

export interface ActionVariantRule {
  when: ActionCondition;
  variant: string;
}

export interface ParsedActionConditions {
  queries: Record<string, ActionQuerySpec>;
  allQueries: ActionQuerySpec[];
  disabledWhen?: ActionCondition;
  hiddenWhen?: ActionCondition;
  variantWhen: ActionVariantRule[];
}

export type ParseConditionsResult =
  | { ok: true; value: ParsedActionConditions | null }
  | { ok: false; error: string };

export type ActionQueryContext =
  | {
      kind: "list";
      count: number;
      exists: boolean;
      latest: Record<string, unknown> | null;
    }
  | {
      kind: "aggregate";
      value: unknown;
      count: number;
      total: number;
      exists: boolean;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function aggregateOperation(raw: unknown): ActionAggregateOperation | undefined | "invalid" {
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  if (typeof raw !== "string") {
    return "invalid";
  }
  const clean = raw.trim().toLowerCase();
  if (clean === "count" || clean === "sum" || clean === "avg" || clean === "min" || clean === "max") {
    return clean;
  }
  return "invalid";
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

function parseCondition(value: unknown): ActionCondition | null {
  if (typeof value === "boolean") {
    return value;
  }
  if (!isRecord(value)) {
    return null;
  }
  if ("all" in value) {
    if (!Array.isArray(value.all)) {
      return null;
    }
    const items: ActionCondition[] = [];
    for (const entry of value.all) {
      const parsed = parseCondition(entry);
      if (parsed === null) {
        return null;
      }
      items.push(parsed);
    }
    return { all: items };
  }
  if ("any" in value) {
    if (!Array.isArray(value.any)) {
      return null;
    }
    const items: ActionCondition[] = [];
    for (const entry of value.any) {
      const parsed = parseCondition(entry);
      if (parsed === null) {
        return null;
      }
      items.push(parsed);
    }
    return { any: items };
  }
  if ("not" in value) {
    const inner = parseCondition(value.not);
    return inner === null ? null : { not: inner };
  }
  const query = stringValue(value.query);
  if (query === undefined) {
    return null;
  }
  const field = stringValue(value.field);
  let op: ConditionOperator | undefined;
  if (value.op !== undefined && value.op !== null && value.op !== "") {
    if (typeof value.op !== "string") {
      return null;
    }
    const clean = value.op.trim().toLowerCase();
    if (!CONDITION_OPERATORS.includes(clean as ConditionOperator)) {
      return null;
    }
    op = clean as ConditionOperator;
  }
  return {
    query,
    ...(field === undefined ? {} : { field }),
    ...(op === undefined ? {} : { op }),
    ...(value.value === undefined ? {} : { value: value.value }),
  };
}

function conditionFields(condition: ActionCondition | undefined, query: string): string[] {
  if (condition === undefined || typeof condition === "boolean") {
    return [];
  }
  if ("all" in condition) {
    return condition.all.flatMap((entry) => conditionFields(entry, query));
  }
  if ("any" in condition) {
    return condition.any.flatMap((entry) => conditionFields(entry, query));
  }
  if ("not" in condition) {
    return conditionFields(condition.not, query);
  }
  if (condition.query !== query) {
    return [];
  }
  const field = (condition.field ?? "").trim();
  if (field === "" || ["count", "total", "exists", "value", "latest"].includes(field)) {
    return [];
  }
  return [field.startsWith("latest.") ? field.slice("latest.".length) : field];
}

/** One `{query.path}` placeholder found in an action label. */
export interface ActionLabelPlaceholder {
  /** The literal token, without braces, used as the interpolation parameter. */
  token: string;
  /** The declared query the placeholder reads from. */
  query: string;
  /** The dot-separated path inside the query context (numeric indices allowed). */
  field: string;
}

const LABEL_PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z0-9_.]+)\}/g;

/**
 * The `{query.field}` placeholders of an action label, in order and without
 * duplicates. The label is either a catalogue key or literal text; only the
 * `dot.notation` inside braces is a placeholder, so a translated `{title}`
 * (the plain `title` parameter) is left alone.
 */
export function labelPlaceholders(raw: string | undefined | null): ActionLabelPlaceholder[] {
  const out: ActionLabelPlaceholder[] = [];
  const seen = new Set<string>();
  const text = raw ?? "";
  for (const match of text.matchAll(LABEL_PLACEHOLDER)) {
    const query = match[1] ?? "";
    const field = match[2] ?? "";
    const token = `${query}.${field}`;
    if (query === "" || field === "" || seen.has(token)) {
      continue;
    }
    seen.add(token);
    out.push({ token, query, field });
  }
  return out;
}

/** The query fields a label's placeholders need projected: the top-level field
 * of each path (`lines.0.project` needs `lines`). */
function labelFields(field: string): string[] {
  const head = field.split(".")[0] ?? "";
  return head === "" ? [] : [head];
}

/**
 * Parse the `conditions` parameter. `null` is returned for a blank parameter;
 * a malformed document is an error so the Desk can fail open instead of hiding
 * or disabling a button from half-read rules.
 */
export function parseActionConditions(
  raw: string | undefined | null,
  label: string | undefined | null = "",
): ParseConditionsResult {
  const text = (raw ?? "").trim();
  if (text === "") {
    return { ok: true, value: null };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "conditions is not valid JSON" };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: "conditions must be a JSON object" };
  }
  const disabledWhen = parsed.disabled_when === undefined ? undefined : parseCondition(parsed.disabled_when);
  if (parsed.disabled_when !== undefined && disabledWhen === null) {
    return { ok: false, error: "disabled_when is not a valid condition" };
  }
  const hiddenWhen = parsed.hidden_when === undefined ? undefined : parseCondition(parsed.hidden_when);
  if (parsed.hidden_when !== undefined && hiddenWhen === null) {
    return { ok: false, error: "hidden_when is not a valid condition" };
  }
  const variantWhen: ActionVariantRule[] = [];
  if (parsed.variant_when !== undefined) {
    if (!Array.isArray(parsed.variant_when)) {
      return { ok: false, error: "variant_when must be a list" };
    }
    for (const entry of parsed.variant_when) {
      if (!isRecord(entry)) {
        return { ok: false, error: "variant_when entries must be objects" };
      }
      const variant = stringValue(entry.variant);
      const when = parseCondition(entry.when);
      if (variant === undefined || when === null) {
        return { ok: false, error: "variant_when needs `when` and `variant`" };
      }
      variantWhen.push({ when, variant });
    }
  }
  const queriesRaw = parsed.queries;
  if (queriesRaw !== undefined && !isRecord(queriesRaw)) {
    return { ok: false, error: "queries must be an object" };
  }
  const queries: Record<string, ActionQuerySpec> = {};
  const allQueries: ActionQuerySpec[] = [];
  for (const [name, value] of Object.entries(queriesRaw ?? {})) {
    if (!isRecord(value)) {
      return { ok: false, error: `query ${name} must be an object` };
    }
    const doctype = stringValue(value.doctype);
    if (doctype === undefined) {
      return { ok: false, error: `query ${name} needs a doctype` };
    }
    const normalized = normalizeFilters(value.filters);
    if (!normalized.ok) {
      return { ok: false, error: `query ${name} has invalid filters` };
    }
    const operation = aggregateOperation(value.operation);
    if (operation === "invalid") {
      return { ok: false, error: `query ${name} has an invalid operation` };
    }
    const field = stringValue(value.field);
    if (operation !== undefined && operation !== "count" && field === undefined) {
      return { ok: false, error: `query ${name} needs a field for ${operation}` };
    }
    const explicitFields = Array.isArray(value.fields)
      ? value.fields.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
          .map((entry) => entry.trim())
      : [];
    const limitRaw = typeof value.limit === "number" && Number.isFinite(value.limit)
      ? Math.trunc(value.limit)
      : 1;
    const spec: ActionQuerySpec = {
      name,
      doctype,
      ...(normalized.filters === undefined ? {} : { filters: normalized.filters }),
      orderBy: stringValue(value.order_by) ?? stringValue(value.orderBy) ?? "creation desc",
      limit: Math.min(Math.max(limitRaw, 1), 1000),
      fields: explicitFields,
      ...(operation === undefined ? {} : { operation }),
      ...(field === undefined ? {} : { field }),
    };
    queries[name] = spec;
    allQueries.push(spec);
  }
  // Validate that every condition names a declared query, and let the query
  // projection carry every field the conditions read from its latest row.
  const referenced = new Map<string, Set<string>>();
  const collect = (condition: ActionCondition | undefined): string | null => {
    if (condition === undefined || typeof condition === "boolean") {
      return null;
    }
    if ("all" in condition) {
      for (const entry of condition.all) {
        const error = collect(entry);
        if (error !== null) {
          return error;
        }
      }
      return null;
    }
    if ("any" in condition) {
      for (const entry of condition.any) {
        const error = collect(entry);
        if (error !== null) {
          return error;
        }
      }
      return null;
    }
    if ("not" in condition) {
      return collect(condition.not);
    }
    if (queries[condition.query] === undefined) {
      return `condition names unknown query ${condition.query}`;
    }
    const fields = referenced.get(condition.query) ?? new Set<string>();
    for (const field of conditionFields(condition, condition.query)) {
      fields.add(field);
    }
    referenced.set(condition.query, fields);
    return null;
  };
  for (const condition of [disabledWhen ?? undefined, hiddenWhen ?? undefined]) {
    const error = collect(condition);
    if (error !== null) {
      return { ok: false, error };
    }
  }
  for (const rule of variantWhen) {
    const error = collect(rule.when);
    if (error !== null) {
      return { ok: false, error };
    }
  }
  // A dynamic label reads the same query contexts the conditions do, so its
  // placeholders project the fields they interpolate. An unknown query is not
  // an error: the label simply resolves to nothing until the query exists.
  for (const placeholder of labelPlaceholders(label)) {
    if (queries[placeholder.query] === undefined) {
      continue;
    }
    const fields = referenced.get(placeholder.query) ?? new Set<string>();
    for (const field of labelFields(placeholder.field)) {
      fields.add(field);
    }
    referenced.set(placeholder.query, fields);
  }
  for (const query of allQueries) {
    if (query.operation !== undefined) {
      continue;
    }
    const fields = new Set(query.fields);
    for (const field of referenced.get(query.name) ?? []) {
      fields.add(field);
    }
    query.fields = [...fields];
  }
  return {
    ok: true,
    value: {
      queries,
      allQueries,
      ...(disabledWhen === null || disabledWhen === undefined ? {} : { disabledWhen }),
      ...(hiddenWhen === null || hiddenWhen === undefined ? {} : { hiddenWhen }),
      variantWhen,
    },
  };
}

function resolveField(context: ActionQueryContext, field: string | undefined): unknown {
  const name = (field ?? "").trim();
  if (context.kind === "aggregate") {
    if (name === "" || name === "value") {
      return context.value;
    }
    if (name === "count") {
      return context.count;
    }
    if (name === "total") {
      return context.total;
    }
    if (name === "exists") {
      return context.exists;
    }
    return undefined;
  }
  if (name === "" || name === "value") {
    return context.count;
  }
  if (name === "count" || name === "total") {
    return context.count;
  }
  if (name === "exists") {
    return context.exists;
  }
  if (name === "latest") {
    return context.latest;
  }
  const path = name.startsWith("latest.") ? name.slice("latest.".length) : name;
  let current: unknown = context.latest;
  for (const part of path.split(".")) {
    if (Array.isArray(current)) {
      // A numeric segment indexes a child table (`lines.0.project`); a
      // non-numeric one cannot address an array and resolves to nothing.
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

/**
 * Resolve one `field` path against a fetched query context. Exposed for
 * `host.action`'s dynamic label, which interpolates the very same paths the
 * conditions compare.
 */
export function resolveActionField(
  context: ActionQueryContext | undefined,
  field: string,
): unknown {
  return context === undefined ? undefined : resolveField(context, field);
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

function compareOrdered(actual: unknown, expected: unknown, op: "gt" | "gte" | "lt" | "lte"): boolean {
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

function evaluateLeaf(
  leaf: ActionConditionLeaf,
  contexts: Record<string, ActionQueryContext>,
): boolean {
  const context = contexts[leaf.query];
  if (context === undefined) {
    return false;
  }
  const actual = resolveField(context, leaf.field);
  const op = (leaf.op ?? "equals") as ConditionOperator;
  const expected = leaf.value;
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

/** Evaluate one condition tree against fetched query contexts. */
export function evaluateActionCondition(
  condition: ActionCondition,
  contexts: Record<string, ActionQueryContext>,
): boolean {
  if (typeof condition === "boolean") {
    return condition;
  }
  if ("all" in condition) {
    return condition.all.every((entry) => evaluateActionCondition(entry, contexts));
  }
  if ("any" in condition) {
    return condition.any.some((entry) => evaluateActionCondition(entry, contexts));
  }
  if ("not" in condition) {
    return !evaluateActionCondition(condition.not, contexts);
  }
  return evaluateLeaf(condition, contexts);
}

export interface ResolvedActionState {
  disabled: boolean;
  hidden: boolean;
  variant?: string;
}

/** Evaluate the action's three condition slots; no conditions means defaults. */
export function resolveActionState(
  conditions: ParsedActionConditions | null,
  contexts: Record<string, ActionQueryContext>,
  pending: boolean,
): ResolvedActionState {
  if (conditions === null) {
    return { disabled: false, hidden: false };
  }
  if (pending && Object.keys(contexts).length === 0 && conditions.allQueries.length > 0) {
    // Wait for the first query answer before hiding or re-styling the button;
    // a disabled_when rule stays conservatively disabled while it loads.
    return { disabled: conditions.disabledWhen !== undefined, hidden: false };
  }
  const disabled = conditions.disabledWhen === undefined
    ? false
    : evaluateActionCondition(conditions.disabledWhen, contexts);
  const hidden = conditions.hiddenWhen === undefined
    ? false
    : evaluateActionCondition(conditions.hiddenWhen, contexts);
  const variant = conditions.variantWhen.find((rule) =>
    evaluateActionCondition(rule.when, contexts),
  )?.variant;
  return { disabled, hidden, ...(variant === undefined ? {} : { variant }) };
}

/** The cache key of one query: every field that can change its answer. */
export function actionQueryKey(query: ActionQuerySpec): string {
  return JSON.stringify([
    query.doctype,
    query.filters ?? "",
    query.orderBy,
    query.limit,
    query.fields,
    query.operation ?? "",
    query.field ?? "",
  ]);
}

export async function executeActionQuery(
  query: ActionQuerySpec,
): Promise<{ ok: true; context: ActionQueryContext } | { ok: false; message: string }> {
  if (query.operation !== undefined) {
    const result = await aggregateDocuments(query.doctype, {
      operation: query.operation,
      field: query.operation === "count" ? undefined : query.field,
      filters: query.filters,
    });
    if (!result.ok) {
      return result;
    }
    const answer = result.value;
    return {
      ok: true,
      context: {
        kind: "aggregate",
        value: answer.value,
        count: answer.count,
        total: answer.total,
        exists: answer.total > 0 || answer.value !== null,
      },
    };
  }
  const result = await listDocuments(query.doctype, {
    limit: query.limit,
    orderBy: query.orderBy,
    fields: query.fields.length > 0 ? query.fields : undefined,
    filters: query.filters,
  });
  if (!result.ok) {
    return result;
  }
  const latest = result.value.rows[0] ?? null;
  return {
    ok: true,
    context: {
      kind: "list",
      count: result.value.total,
      exists: result.value.total > 0,
      latest,
    },
  };
}
