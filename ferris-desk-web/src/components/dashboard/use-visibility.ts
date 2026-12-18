/**
 * Reactive runtime for base widget visibility conditions.
 *
 * Pure parsing/evaluation lives in `visibility-conditions.ts`; this hook runs
 * the async leaves (methods and named DocType queries) with the same caches as
 * the other dashboard widgets, stale-while-revalidate on the 15-second
 * heartbeat, and returns whether the tile should be hidden. The tile always
 * keeps its grid box; only `visibility` changes.
 */

import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";

import {
  actionQueryKey,
  executeActionQuery,
  type ActionQueryContext,
} from "./action-conditions";
import {
  evaluateVisibilityCondition,
  executeVisibilityMethod,
  parseVisibilityCondition,
  type VisibilityMethodResult,
} from "./visibility-conditions";

interface AsyncVisibilityState {
  signature: string;
  ready: boolean;
  methods: Record<string, VisibilityMethodResult>;
  queries: Record<string, ActionQueryContext>;
}

const methodCache = new Map<string, { refresh: number; result: VisibilityMethodResult }>();
const queryCache = new Map<string, { refresh: number; context: ActionQueryContext }>();

/**
 * Whether the widget with `conditionText` should be hidden.
 *
 * - No condition / malformed condition: not hidden (fail-open visible).
 * - Async leaves on first load: hidden until the first answer (avoids a flash
 *   of content that the condition later hides); a failed answer resolves to
 *   fail-open visible.
 * - On heartbeat refresh: keeps the previous answer until the new one lands.
 */
export function createVisibilityHidden(
  conditionText: Accessor<string>,
  documentData: Accessor<Record<string, unknown> | null>,
  refresh: Accessor<number>,
): Accessor<boolean> {
  const parsed = createMemo(() => {
    const result = parseVisibilityCondition(conditionText());
    return result.ok ? result.value : null;
  });
  const [state, setState] = createSignal<AsyncVisibilityState>({
    signature: "",
    ready: true,
    methods: {},
    queries: {},
  });
  let token = 0;

  createEffect(
    () => [parsed(), refresh()] as const,
    ([condition]) => {
      const current = ++token;
      if (condition === null) {
        setState({ signature: "", ready: true, methods: {}, queries: {} });
        return;
      }
      const needed = condition.methods.length > 0 || condition.allQueries.length > 0;
      if (!needed) {
        setState((previous) =>
          previous.signature === condition.asyncKey && previous.ready
            ? previous
            : { signature: condition.asyncKey, ready: true, methods: {}, queries: {} },
        );
        return;
      }
      const tick = refresh();
      setState((previous) =>
        previous.signature === condition.asyncKey && previous.ready
          ? previous
          : { signature: condition.asyncKey, ready: false, methods: {}, queries: {} },
      );

      const queries = condition.allQueries.map(
        async (
          query,
        ): Promise<{ kind: "query"; name: string; context: ActionQueryContext | null }> => {
          const key = actionQueryKey(query);
          const cached = queryCache.get(key);
          if (cached !== undefined && cached.refresh === tick) {
            return { kind: "query", name: query.name, context: cached.context };
          }
          let context: ActionQueryContext | null = null;
          try {
            const result = await executeActionQuery(query);
            if (result.ok) {
              context = result.context;
              queryCache.set(key, { refresh: tick, context });
            }
          } catch {
            context = null;
          }
          return { kind: "query", name: query.name, context };
        },
      );

      const methods = condition.methods.map(
        async (
          spec,
        ): Promise<{ kind: "method"; key: string; result: VisibilityMethodResult }> => {
          const cached = methodCache.get(spec.key);
          if (cached !== undefined && cached.refresh === tick) {
            return { kind: "method", key: spec.key, result: cached.result };
          }
          let result: VisibilityMethodResult;
          try {
            result = await executeVisibilityMethod(spec);
          } catch {
            result = { ok: false };
          }
          methodCache.set(spec.key, { refresh: tick, result });
          return { kind: "method", key: spec.key, result };
        },
      );

      void Promise.all([...queries, ...methods])
        .then((entries) => {
          if (current !== token) {
            return;
          }
          const nextMethods: Record<string, VisibilityMethodResult> = {};
          const nextQueries: Record<string, ActionQueryContext> = {};
          for (const entry of entries) {
            if (entry.kind === "method") {
              nextMethods[entry.key] = entry.result;
            } else if (entry.context !== null) {
              nextQueries[entry.name] = entry.context;
            }
          }
          setState({
            signature: condition.asyncKey,
            ready: true,
            methods: nextMethods,
            queries: nextQueries,
          });
        })
        .catch(() => {
          if (current !== token) {
            return;
          }
          setState((previous) => ({
            signature: condition.asyncKey,
            ready: true,
            methods: previous.methods,
            queries: previous.queries,
          }));
        });
    },
  );

  return createMemo(() => {
    const condition = parsed();
    if (condition === null) {
      return false;
    }
    const needed = condition.methods.length > 0 || condition.allQueries.length > 0;
    const current = state();
    if (needed && (current.signature !== condition.asyncKey || !current.ready)) {
      return true;
    }
    const truth = evaluateVisibilityCondition(condition.condition, {
      doc: documentData(),
      methods: current.methods,
      queries: current.queries,
    });
    return truth === false;
  });
}
