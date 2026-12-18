/**
 * Reactive-agnostic evaluator and method runner for base visibility conditions.
 * Parsing and grammar live in `visibility-parse.ts`.
 */

import { apiRequest } from "@/lib/effects";
import type { JsonValue } from "@/types/bridge";
import type { ActionQueryContext } from "./action-conditions";
import { applyConditionOperator, resolveConditionPath } from "./condition-compare";
import {
  visibilityMethodKey,
  type VisibilityCondition,
  type VisibilityContext,
  type VisibilityMethodResult,
  type VisibilityMethodSpec,
  type VisibilityTruth,
} from "./visibility-parse";

export {
  VISIBILITY_ERROR_KEYS,
  VISIBILITY_PARAM,
  parseVisibilityCondition,
  visibilityMethodKey,
  type ParsedVisibility,
  type ParseVisibilityResult,
  type VisibilityCondition,
  type VisibilityContext,
  type VisibilityDocLeaf,
  type VisibilityError,
  type VisibilityLeaf,
  type VisibilityMethodLeaf,
  type VisibilityMethodResult,
  type VisibilityMethodSpec,
  type VisibilityQueryLeaf,
  type VisibilityTruth,
} from "./visibility-parse";

function resolveQueryField(context: ActionQueryContext, field: string | undefined): unknown {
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
  return resolveConditionPath(context.latest, path);
}

/** Evaluate a visibility tree; `null` means an async leaf could not be read. */
export function evaluateVisibilityCondition(
  condition: VisibilityCondition,
  context: VisibilityContext,
): VisibilityTruth {
  if (typeof condition === "boolean") {
    return condition;
  }
  if ("all" in condition) {
    let unknown = false;
    for (const entry of condition.all) {
      const value = evaluateVisibilityCondition(entry, context);
      if (value === false) {
        return false;
      }
      if (value === null) {
        unknown = true;
      }
    }
    return unknown ? null : true;
  }
  if ("any" in condition) {
    let unknown = false;
    for (const entry of condition.any) {
      const value = evaluateVisibilityCondition(entry, context);
      if (value === true) {
        return true;
      }
      if (value === null) {
        unknown = true;
      }
    }
    return unknown ? null : false;
  }
  if ("not" in condition) {
    const value = evaluateVisibilityCondition(condition.not, context);
    return value === null ? null : !value;
  }
  if ("doc" in condition) {
    const actual = resolveConditionPath(context.doc, condition.doc);
    return applyConditionOperator(actual, condition.op, condition.value);
  }
  if ("method" in condition) {
    const result = context.methods[visibilityMethodKey(condition.method, condition.args)];
    if (result === undefined || !result.ok) {
      return null;
    }
    const actual =
      condition.field === undefined
        ? result.value
        : resolveConditionPath(result.value, condition.field);
    return applyConditionOperator(actual, condition.op, condition.value);
  }
  const queryContext = context.queries[condition.query];
  if (queryContext === undefined) {
    return null;
  }
  const actual = resolveQueryField(queryContext, condition.field);
  return applyConditionOperator(actual, condition.op, condition.value);
}

/** Invoke one condition method as the signed-in user (`POST /api/method/{name}`). */
export async function executeVisibilityMethod(
  spec: VisibilityMethodSpec,
): Promise<VisibilityMethodResult> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/method/${encodeURIComponent(spec.method)}`,
    body: spec.args as JsonValue,
  });
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return { ok: false };
  }
  return { ok: true, value: outcome.body };
}
