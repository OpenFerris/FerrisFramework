/**
 * The native dashboard bodies: `host.stat`, `host.trend`, `host.table` and
 * `host.links`.
 *
 * Each one reads the list endpoint as the signed-in user through `./data` and
 * renders content only — the heading and the frame belong to `WidgetHost`.
 * `areaChart` and `statusOf` are pure so the bodies carry no layout reads and a
 * given input always paints the same result.
 */

import { useNavigate } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";

import { Icon } from "@/app/icons";
import { st, t, tOr } from "@/app/text";
import { apiRequest, errorText, pushToast } from "@/lib/effects";
import { readListMeta } from "@/lib/list-meta";
import { loadMeta, peekMeta } from "@/lib/meta-cache";
import { usePreferences } from "@/app/preferences";
import { useSession } from "@/app/session";
import { applySidebarPrefs, workspaceSidebarPrefs } from "@/lib/sidebar-prefs";
import { fetchNavigation, type Workspace } from "@/lib/modules";
import { WorkspaceLinkGrid } from "@/components/workspace/LinkGrid";
import type { JsonValue } from "@/types/bridge";
import { currentLocale } from "@/lib/translate";
import { formatNumericValue, resolveDisplayLocale } from "@/lib/number-format";
import {
  aggregateDocuments,
  aggregateGroupedDocuments,
  listDocuments,
  widgetFilters,
} from "./data";
import {
  actionQueryKey,
  executeActionQuery,
  labelPlaceholders,
  parseActionConditions,
  resolveActionField,
  resolveActionState,
  type ActionQueryContext,
} from "./action-conditions";
import { ariaBool } from "@/lib/aria";

type Async<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; value: T };

/**
 * One read per widget and heartbeat, shared across remounts.
 *
 * Switching the edit stage rebuilds the tiles; without this cache every switch
 * would refetch the same KPI/table/trend. The heartbeat (`refresh`) is part of
 * the entry, so leaving edit mode still refreshes the data, while an edit
 * session (where the heartbeat is paused) reuses the first read.
 */
interface CachedRead<T> {
  refresh: number;
  state: Async<T>;
}

interface StatResult {
  value: unknown;
  fieldtype: string;
  precision: number | null;
}

interface TrendResult {
  points: Array<[string, number]>;
  fieldtype: string;
  precision: number | null;
}

const statCache = new Map<string, CachedRead<StatResult>>();
const trendCache = new Map<string, CachedRead<TrendResult>>();
const actionQueryCache = new Map<string, { refresh: number; context: ActionQueryContext }>();

type AggregateKind = "count" | "sum" | "avg" | "min" | "max";

function aggregateKind(raw: string): AggregateKind {
  const value = raw.trim().toLowerCase();
  return value === "sum" || value === "avg" || value === "min" || value === "max"
    ? value
    : "count";
}

/** The signed-in account's language, reactive through session/currentLocale. */
function useNumberLocale(): () => string {
  const session = useSession();
  return () =>
    resolveDisplayLocale(session.user()?.language || currentLocale());
}

interface FieldInfo {
  fieldtype: string;
  precision: number | null;
}

function metaFieldInfo(metaBody: unknown | null, fieldname: string): FieldInfo | null {
  if (metaBody === null || fieldname.trim() === "") {
    return null;
  }
  const field = readListMeta(metaBody).fields.find(
    (entry) => entry.fieldname === fieldname.trim(),
  );
  return field === undefined
    ? null
    : { fieldtype: field.fieldtype, precision: field.precision ?? null };
}

function chartNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }
  return null;
}

function chartPoints(byDay: Map<string, number>, days: number): Array<[string, number]> {
  if (days <= 0) {
    return [];
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-days);
}

/**
 * The last painted state for a read, even when it belongs to a previous
 * heartbeat. The caller paints it immediately and only fetches when the entry
 * is stale, so a refresh never flashes loading placeholders over the data.
 */
function cachedRead<T>(
  cache: Map<string, CachedRead<T>>,
  key: string,
): CachedRead<T> | undefined {
  return cache.get(key);
}

function remember<T>(
  cache: Map<string, CachedRead<T>>,
  key: string,
  refresh: number,
  state: Async<T>,
): Async<T> {
  cache.set(key, { refresh, state });
  return state;
}

export function HostStat(props: {
  doctype: string;
  docstatus: string;
  filters: string;
  aggregate: string;
  field: string;
  refresh: number;
}) {
  const [state, setState] = createSignal<Async<StatResult>>({ kind: "loading" });
  const locale = useNumberLocale();
  let token = 0;

  createEffect(
    () =>
      [
        props.doctype,
        props.docstatus,
        props.filters,
        props.aggregate,
        props.field,
        props.refresh,
      ] as const,
    () => {
      const doctype = props.doctype.trim();
      const operation = aggregateKind(props.aggregate);
      const field = props.field.trim();
      const merged = widgetFilters(props.filters, props.docstatus);
      const cacheKey = JSON.stringify([
        doctype,
        props.docstatus,
        props.filters,
        operation,
        field,
      ]);
      const cached = cachedRead(statCache, cacheKey);
      const current = ++token;
      if (cached !== undefined) {
        setState(cached.state);
        if (cached.refresh === props.refresh) {
          return;
        }
      } else {
        setState({ kind: "loading" });
      }
      if (!merged.ok) {
        setState({ kind: "error", message: t("views.widget.invalid_filters") });
        return;
      }
      if (doctype === "") {
        setState({ kind: "error", message: t("views.dashboard.no_doctype") });
        return;
      }
      if (operation !== "count" && field === "") {
        setState({
          kind: "error",
          message: t("views.widget.missing_aggregate_field"),
        });
        return;
      }
      if (cached === undefined) {
        setState({ kind: "loading" });
      }
      const metaPromise = field === "" ? Promise.resolve(null) : loadMeta(doctype);
      void Promise.all([
        aggregateDocuments(doctype, {
          operation,
          field: operation === "count" ? undefined : field,
          filters: merged.filters,
        }),
        metaPromise,
      ]).then(([result, metaBody]) => {
        if (current !== token) {
          return;
        }
        if (!result.ok) {
          setState(
            remember(statCache, cacheKey, props.refresh, {
              kind: "error",
              message: result.message,
            } as Async<StatResult>),
          );
          return;
        }
        const info = operation === "count" ? null : metaFieldInfo(metaBody, field);
        const fieldtype = operation === "count" ? "Int" : (info?.fieldtype ?? "Float");
        const precision = operation === "count" ? null : (info?.precision ?? null);
        setState(
          remember(statCache, cacheKey, props.refresh, {
            kind: "ready",
            value: {
              value: result.value.value,
              fieldtype,
              precision,
            },
          }),
        );
      });
    },
  );

  const display = (): string => {
    const current = state();
    if (current.kind !== "ready") {
      return "…";
    }
    return formatNumericValue(
      current.value.value,
      current.value.fieldtype,
      current.value.precision,
      locale(),
    );
  };

  return (
    <div
      class="flex h-full w-full min-h-0 items-center"
      style="container-type: size"
      aria-busy={ariaBool(state().kind === "loading")}
    >
      <Show when={state().kind === "error"}>
        <span class="text-xs text-destructive" role="alert">
          {(state() as { message: string }).message}
        </span>
      </Show>
      <Show when={state().kind !== "error"}>
        <span
          class="min-w-0 truncate font-semibold leading-none tabular-nums text-foreground"
          style={{ "font-size": "clamp(1rem, 80cqh, 4rem)" }}
          aria-live="polite"
        >
          {display()}
        </span>
      </Show>
    </div>
  );
}

const ACTION_VARIANTS: Record<string, string> = {
  default: "bg-primary text-primary-foreground hover:bg-primary/90",
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  outline: "border border-border bg-transparent hover:bg-accent hover:text-accent-foreground",
  secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
  ghost: "hover:bg-accent hover:text-accent-foreground",
  destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
  danger: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
  accent: "bg-accent text-accent-foreground hover:bg-accent/90",
  warning: "bg-warning text-warning-foreground hover:bg-warning/90",
  success: "bg-success text-success-foreground hover:bg-success/90",
  info: "bg-info text-info-foreground hover:bg-info/90",
  muted: "bg-muted text-muted-foreground hover:bg-muted/80",
  bordered: "border border-border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground",
  link: "text-primary underline-offset-4 hover:underline",
};

/**
 * `host.action`: one button that fills its tile.
 *
 * The tile is the target: the button is `h-full w-full` and its label and icon
 * size with the container (`cqh` units) instead of a fixed text size. Three
 * actions are supported — `navigate` (Desk route, SPA), `url` (external) and
 * `method` (`POST /api/method/{name}` with the JSON arguments). The server
 * authorizes every method call; a refusal is a toast and leaves the page.
 */
export function HostAction(props: {
  label: string;
  title: string;
  action: string;
  route: string;
  href: string;
  method: string;
  args: string;
  icon: string;
  variant: string;
  disabled: string;
  conditions: string;
  refresh: number;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = createSignal(false);
  const parsedConditions = createMemo(() => {
    const result = parseActionConditions(props.conditions, tOr(props.label, props.label));
    return result.ok ? result.value : null;
  });
  const [conditionState, setConditionState] = createSignal<{
    kind: "idle" | "loading" | "ready";
    contexts: Record<string, ActionQueryContext>;
  }>({ kind: "idle", contexts: {} });
  let conditionToken = 0;
  let querySignature = "";
  createEffect(
    () => [parsedConditions(), props.refresh] as const,
    ([condition]) => {
      const current = ++conditionToken;
      const nextSignature =
        condition === null
          ? ""
          : JSON.stringify(
              condition.allQueries.map((query) => [query.name, actionQueryKey(query)]),
            );
      const sameQueries = nextSignature === querySignature;
      querySignature = nextSignature;
      if (condition === null || condition.allQueries.length === 0) {
        setConditionState({ kind: "ready", contexts: {} });
        return;
      }
      // On a heartbeat refresh keep painting the last query answer (no pop);
      // when the rule itself changed, drop contexts from the old queries.
      setConditionState((previous) => ({
        kind: "loading",
        contexts: sameQueries ? previous.contexts : {},
      }));
      void Promise.all(
        condition.allQueries.map(async (query) => {
          const key = actionQueryKey(query);
          const cached = actionQueryCache.get(key);
          if (cached !== undefined && cached.refresh === props.refresh) {
            return [query.name, cached.context] as const;
          }
          const result = await executeActionQuery(query);
          if (!result.ok) {
            throw new Error(result.message);
          }
          actionQueryCache.set(key, { refresh: props.refresh, context: result.context });
          return [query.name, result.context] as const;
        }),
      )
        .then((entries) => {
          if (current !== conditionToken) {
            return;
          }
          setConditionState({
            kind: "ready",
            contexts: Object.fromEntries(entries),
          });
        })
        .catch(() => {
          if (current !== conditionToken) {
            return;
          }
          // A refused/failed query fails open: the server still authorizes
          // the action itself, and a transient read must not wedge the tile.
          setConditionState((previous) => ({ kind: "ready", contexts: previous.contexts }));
        });
    },
  );
  const resolved = createMemo(() => {
    const state = conditionState();
    const pending =
      state.kind !== "ready" && Object.keys(state.contexts).length === 0;
    return resolveActionState(parsedConditions(), state.contexts, pending);
  });
  const staticDisabled = (): boolean => {
    const value = props.disabled.trim().toLowerCase();
    return value === "1" || value === "true" || value === "yes" || value === "on";
  };
  const disabled = (): boolean => busy() || staticDisabled() || resolved().disabled;
  const label = (): string => {
    const raw = props.label.trim() || tOr("views.widget.action", "Action");
    const title = props.title.trim();
    // The catalogue is resolved first so the placeholders are read from the
    // translated text (`Repeat last: {last.client_name}`), not from the key.
    const translated = tOr(raw, raw);
    const params: Array<[string, string]> = title === "" ? [] : [["title", title]];
    const contexts = conditionState().contexts;
    for (const placeholder of labelPlaceholders(translated)) {
      const value = resolveActionField(contexts[placeholder.query], placeholder.field);
      params.push([
        placeholder.token,
        value === undefined || value === null ? "" : String(value),
      ]);
    }
    return tOr(translated, translated, params);
  };
  const icon = (): string => props.icon.trim();
  const variantKey = (): string => resolved().variant?.trim() || props.variant.trim() || "default";
  const variant = (): string =>
    ACTION_VARIANTS[variantKey()] ?? ACTION_VARIANTS.default!;

  const fail = (message: string): void => {
    pushToast("error", message);
  };

  const run = async (): Promise<void> => {
    if (disabled()) {
      return;
    }
    const kind = props.action.trim() || "navigate";
    if (kind === "navigate") {
      const route = props.route.trim();
      if (route === "") {
        fail(t("views.widget.action_missing_route"));
        return;
      }
      if (/^https?:\/\//i.test(route)) {
        window.location.assign(route);
        return;
      }
      navigate(route);
      return;
    }
    if (kind === "url") {
      const href = props.href.trim();
      if (href === "") {
        fail(t("views.widget.action_missing_href"));
        return;
      }
      window.location.assign(href);
      return;
    }
    if (kind !== "method") {
      fail(t("views.widget.unknown_renderer", [["widget", `host.action:${kind}`]]));
      return;
    }
    const method = props.method.trim();
    if (method === "") {
      fail(t("views.widget.action_missing_method"));
      return;
    }
    let args: JsonValue = {};
    const raw = props.args.trim();
    if (raw !== "") {
      try {
        args = JSON.parse(raw) as JsonValue;
      } catch {
        fail(t("views.widget.action_invalid_args"));
        return;
      }
    }
    setBusy(true);
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/method/${encodeURIComponent(method)}`,
      body: args,
    });
    setBusy(false);
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      fail(
        t("components.form.action.failed", [
          ["label", label()],
          ["message", errorText(outcome)],
        ]),
      );
      return;
    }
    pushToast("success", t("components.form.action.ran", [["label", label()]]));
  };

  return (
    <Show when={!resolved().hidden}>
      <button
        type="button"
        class={`flex h-full w-full min-h-0 items-center justify-center gap-1.5 overflow-hidden rounded-md px-1.5 text-center font-medium transition-colors disabled:pointer-events-none disabled:opacity-60 ${variant()}`}
        style="container-type: size"
        title={label()}
        aria-label={label()}
        disabled={disabled()}
        aria-busy={ariaBool(busy())}
        onClick={() => void run()}
      >
      <Show when={icon() !== ""}>
        <span
          class="shrink-0"
          aria-hidden="true"
          style={{
            width: "clamp(0.75rem, 18cqh, 1.25rem)",
            height: "clamp(0.75rem, 18cqh, 1.25rem)",
          }}
        >
          <Icon name={icon()} class="size-full" />
        </span>
      </Show>
        <span
          class="ferris-action-label min-w-0 truncate leading-tight"
          style={{ "font-size": "clamp(0.65rem, 18cqh, 1.15rem)" }}
        >
          {label()}
        </span>
      </button>
    </Show>
  );
}

export function HostTrend(props: {
  doctype: string;
  days: number;
  dateField: string;
  filters: string;
  aggregate: string;
  field: string;
  refresh: number;
}) {
  const locale = useNumberLocale();
  const [state, setState] = createSignal<Async<TrendResult>>({ kind: "loading" });
  let token = 0;

  createEffect(
    () =>
      [
        props.doctype,
        props.days,
        props.dateField,
        props.filters,
        props.aggregate,
        props.field,
        props.refresh,
      ] as const,
    () => {
      const doctype = props.doctype.trim();
      const days = Math.max(Math.trunc(props.days), 0);
      const dateField = props.dateField.trim() || "creation";
      const operation = aggregateKind(props.aggregate);
      const field = props.field.trim();
      const merged = widgetFilters(props.filters);
      const cacheKey = JSON.stringify([
        doctype,
        days,
        dateField,
        operation,
        field,
        merged.ok ? (merged.filters ?? "") : "!",
      ]);
      const cached = cachedRead(trendCache, cacheKey);
      const current = ++token;
      if (cached !== undefined) {
        setState(cached.state);
        if (cached.refresh === props.refresh) {
          return;
        }
      } else {
        setState({ kind: "loading" });
      }
      if (!merged.ok) {
        setState({ kind: "error", message: t("views.widget.invalid_filters") });
        return;
      }
      if (doctype === "") {
        setState({ kind: "error", message: t("views.dashboard.no_doctype") });
        return;
      }
      if (operation !== "count" && field === "") {
        setState({
          kind: "error",
          message: t("views.widget.missing_aggregate_field"),
        });
        return;
      }
      if (cached === undefined) {
        setState({ kind: "loading" });
      }

      void (async () => {
        const metaBody = await loadMeta(doctype);
        if (current !== token) {
          return;
        }
        const meta = metaBody === null ? null : readListMeta(metaBody);
        const dateMeta = meta?.fields.find((entry) => entry.fieldname === dateField);
        const valueMeta =
          field === "" ? undefined : meta?.fields.find((entry) => entry.fieldname === field);
        const fieldtype = operation === "count" ? "Int" : (valueMeta?.fieldtype ?? "Float");
        const precision = operation === "count" ? null : (valueMeta?.precision ?? null);
        let byDay = new Map<string, number>();

        if (dateMeta?.fieldtype === "Date") {
          // A Date field groups exactly per day on the server, so the sum and
          // every other aggregate benefit from the server's exact decimals
          // and from its 10 000-row scan instead of a single list page.
          const grouped = await aggregateGroupedDocuments(doctype, {
            groupBy: [dateField],
            aggregates: [
              {
                func: operation,
                ...(operation === "count" ? {} : { field }),
                alias: "value",
              },
            ],
            filters: merged.filters,
            limit: 10000,
          });
          if (current !== token) {
            return;
          }
          if (!grouped.ok) {
            setState(
              remember(trendCache, cacheKey, props.refresh, {
                kind: "error",
                message: grouped.message,
              }),
            );
            return;
          }
          for (const row of grouped.value.rows) {
            const day = String(row[dateField] ?? "").slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
              continue;
            }
            const value = chartNumber(row.value);
            if (value !== null) {
              byDay.set(day, value);
            }
          }
        } else {
          // `creation`/`modified`/Datetime fields carry a time component, so
          // group the rows into days on the Desk side.
          const fields =
            operation === "count" || field === dateField
              ? [dateField]
              : [dateField, field];
          const result = await listDocuments(doctype, {
            limit: 1000,
            orderBy: `${dateField} desc`,
            fields,
            filters: merged.filters,
          });
          if (current !== token) {
            return;
          }
          if (!result.ok) {
            setState(
              remember(trendCache, cacheKey, props.refresh, {
                kind: "error",
                message: result.message,
              }),
            );
            return;
          }
          const values = new Map<string, number[]>();
          for (const row of result.value.rows) {
            const day = String(row[dateField] ?? "").slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
              continue;
            }
            if (operation === "count") {
              const bucket = values.get(day) ?? [];
              bucket.push(1);
              values.set(day, bucket);
              continue;
            }
            const numeric = chartNumber(row[field]);
            if (numeric === null) {
              continue;
            }
            const bucket = values.get(day) ?? [];
            bucket.push(numeric);
            values.set(day, bucket);
          }
          byDay = new Map<string, number>();
          for (const [day, entries] of values) {
            if (entries.length === 0) {
              continue;
            }
            let value = 0;
            switch (operation) {
              case "sum":
                value = entries.reduce((total, entry) => total + entry, 0);
                break;
              case "avg":
                value =
                  entries.reduce((total, entry) => total + entry, 0) / entries.length;
                break;
              case "min":
                value = Math.min(...entries);
                break;
              case "max":
                value = Math.max(...entries);
                break;
              default:
                value = entries.length;
                break;
            }
            byDay.set(day, value);
          }
        }

        setState(
          remember(trendCache, cacheKey, props.refresh, {
            kind: "ready",
            value: {
              points: chartPoints(byDay, days),
              fieldtype,
              precision,
            },
          }),
        );
      })();
    },
  );

  const max = createMemo(() => {
    const current = state();
    return current.kind === "ready"
      ? current.value.points.reduce((highest, [, value]) => Math.max(highest, value), 0)
      : 0;
  });

  const points = createMemo(() => {
    const current = state();
    return current.kind === "ready" ? current.value.points : null;
  });

  const formatValue = (value: number): string => {
    const current = state();
    if (current.kind !== "ready") {
      return String(value);
    }
    return formatNumericValue(
      value,
      current.value.fieldtype,
      current.value.precision,
      locale(),
    );
  };

  return (
    <div class="flex h-full min-h-16 flex-col gap-1" aria-busy={ariaBool(state().kind === "loading")}>
      <Show when={state().kind === "loading"}>
        <div class="flex flex-1 items-end gap-1" aria-hidden="true">
          <For each={[40, 70, 55, 85, 60, 30]}>
            {(height) => <div class="flex-1 rounded-t bg-muted" style={{ height: `${height}%` }} />}
          </For>
        </div>
      </Show>
      <Show when={state().kind === "error"}>
        <p class="text-xs text-destructive" role="alert">
          {(state() as { message: string }).message}
        </p>
      </Show>
      <Show when={points()}>
        {(list) => {
          const current = list();
          if (current.length === 0) {
            return (
              <p class="py-4 text-center text-xs text-muted-foreground">
                {t("views.widget.no_documents")}
              </p>
            );
          }
          const chart = areaChart(current, max());
          return (
            <figure
              class="flex min-h-0 flex-1 flex-col gap-1"
              aria-label={tOr("views.widget.documents", "Documents")}
            >
              <div class="relative min-h-0 flex-1">
                <svg
                  role="img"
                  aria-label={tOr("views.widget.trend_chart", "Documents over time")}
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  class="h-full w-full text-primary"
                >
                  <g class="text-border" stroke="currentColor" stroke-width="0.4">
                    <line x1="0" y1="25" x2="100" y2="25" />
                    <line x1="0" y1="50" x2="100" y2="50" />
                    <line x1="0" y1="75" x2="100" y2="75" />
                  </g>
                  <path d={chart.area} class="fill-primary/10" />
                  <path
                    d={chart.line}
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    vector-effect="non-scaling-stroke"
                  />
                  <For each={chart.coords}>
                    {(point) => (
                      <circle
                        cx={point.x}
                        cy={point.y}
                        r="1.1"
                        class="fill-primary"
                        vector-effect="non-scaling-stroke"
                      />
                    )}
                  </For>
                </svg>
                <span class="absolute inset-y-0 start-0 flex flex-col justify-between py-0.5 text-[0.55rem] text-muted-foreground">
                  <span>{formatValue(max())}</span>
                  <span>{formatValue(0)}</span>
                </span>
              </div>
              <figcaption class="flex justify-between text-[0.6rem] text-muted-foreground">
                <span>{current[0]?.[0] ?? ""}</span>
                <span>{current[current.length - 1]?.[0] ?? ""}</span>
              </figcaption>
              <ul class="sr-only">
                <For each={current}>
                  {([day, value]) => (
                    <li>{`${day}: ${formatValue(value)}`}</li>
                  )}
                </For>
              </ul>
            </figure>
          );
        }}
      </Show>
    </div>
  );
}

interface TrendCoord {
  x: number;
  y: number;
}

/**
 * The polyline and the filled area of the trend, in a 100×100 viewBox. Kept
 * pure so the chart has no layout reads and the same points always draw the
 * same path; the container stretches it (`preserveAspectRatio="none"`) and the
 * stroke opts out of that stretching.
 */
function areaChart(
  points: Array<[string, number]>,
  max: number,
): { line: string; area: string; coords: TrendCoord[] } {
  const top = 4;
  const bottom = 96;
  const highest = Math.max(max, 1);
  const coords = points.map(([, count], index) => ({
    x: points.length <= 1 ? 50 : (index / (points.length - 1)) * 100,
    y: bottom - (Math.max(count, 0) / highest) * (bottom - top),
  }));
  if (coords.length === 0) {
    return { line: "", area: "", coords };
  }
  const line = coords
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
    .join(" ");
  const first = coords[0]!;
  const last = coords[coords.length - 1]!;
  return {
    line,
    area: `${line} L${last.x.toFixed(2)} ${bottom} L${first.x.toFixed(2)} ${bottom} Z`,
    coords,
  };
}

/**
 * `host.links`: the workspace navigation as a card.
 *
 * The widget reads the same `/api/modules` feed the rail uses, so a link's
 * route, its fixed filters and its group structure are the server's one
 * projection. The first item is the workspace's native dashboard.
 */
export function HostLinks(props: { workspace: string; refresh: number }) {
  const [state, setState] = createSignal<Async<Workspace>>({ kind: "loading" });
  const preferences = usePreferences();
  let token = 0;

  const load = async (): Promise<void> => {
    const name = props.workspace.trim();
    if (name === "") {
      setState({ kind: "error", message: st("views.widget.missing_workspace") });
      return;
    }
    const current = ++token;
    setState({ kind: "loading" });
    const navigation = await fetchNavigation();
    if (current !== token) {
      return;
    }
    if (navigation === null) {
      setState({ kind: "error", message: st("views.widget.links_unavailable") });
      return;
    }
    const workspace = navigation.workspaces.find((entry) => entry.name === name);
    setState(
      workspace === undefined
        ? { kind: "error", message: st("views.widget.workspace_missing") }
        : { kind: "ready", value: workspace },
    );
  };

  createEffect(
    () => [props.workspace, props.refresh] as const,
    () => {
      void load();
    },
  );

  return (
    <Show when={state().kind === "ready"} fallback={
      <p class="m-3 text-xs text-muted-foreground" role="status">
        {state().kind === "error"
          ? (state() as { message: string }).message
          : t("common.loading")}
      </p>
    }>
      <WorkspaceLinkGrid
        items={applySidebarPrefs(
          (state() as { value: Workspace }).value.items,
          workspaceSidebarPrefs(
            preferences.preferences().sidebar_preferences,
            (state() as { value: Workspace }).value.name,
          ),
        )}
      />
    </Show>
  );
}
