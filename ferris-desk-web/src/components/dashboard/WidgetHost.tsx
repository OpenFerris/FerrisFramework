
import { ariaBool } from "@/lib/aria";
/**
 * One dashboard instance → its body.
 *
 * The host owns the heading and the frame (the tile is the card); the body is
 * content only. Three bodies are native (`host.stat`, `host.trend`,
 * `host.table`) and read the list endpoint as the signed-in user. Any other
 * owner is a plugin widget: `CodeWidget` loads the row's module and mounts its
 * custom element; an unresolved definition or missing code gets an explicit
 * placeholder that names the reference, never a silent hole.
 */

import {
  createTrackedEffect,
  createMemo,
  createSignal,
  createEffect,
  For,
  onCleanup,
  Show,
} from "solid-js";

import { Badge } from "@/components/ui/badge";
import { Icon } from "@/app/icons";
import { st, t, tOr } from "@/app/text";
import { CodeWidget } from "@/components/ext/CodeWidget";
import { docStatus, stampAge } from "@/lib/list-format";
import { readListMeta } from "@/lib/list-meta";
import { loadMeta, peekMeta } from "@/lib/meta-cache";
import { documentPath } from "@/lib/rows";
import type { JsonValue } from "@/types/bridge";
import { useUiFeed } from "@/lib/ui-feed";
import {
  resolveRefIn,
  type AppUi,
  type WidgetDef,
} from "@/lib/dashboard";
import { docstatusFilter, listDocuments, type ListResult } from "./data";

export interface WidgetHostProps {
  apps: AppUi[];
  defaultOwner: string;
  reference: string;
  /** Instance id, unique within the dashboard (`data-instance`). */
  instanceId?: string;
  label?: string;
  showTitle?: boolean;
  subtitle?: string;
  showSubtitle?: boolean;
  params: Array<[string, string]>;
  refresh: number;
}

type Async<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; value: T };

function paramOr(def: WidgetDef, params: Array<[string, string]>, name: string): string {
  const stored = params.find(([key]) => key === name);
  if (stored !== undefined) {
    return stored[1];
  }
  return def.params.find((param) => param.name === name)?.default ?? "";
}

function numberParam(def: WidgetDef, params: Array<[string, string]>, name: string, fallback: number): number {
  const value = Number.parseInt(paramOr(def, params, name), 10);
  return Number.isFinite(value) ? value : fallback;
}

function WidgetHeader(props: {
  title: string;
  subtitle: string;
  showTitle: boolean;
  showSubtitle: boolean;
}) {
  return (
    <Show when={props.showTitle || props.showSubtitle}>
      <header class="flex shrink-0 flex-col gap-0.5 pb-2">
        <Show when={props.showTitle}>
          <h2
            class="truncate text-sm leading-tight font-semibold text-foreground"
            title={props.title}
          >
            {props.title}
          </h2>
        </Show>
        <Show when={props.showSubtitle && props.subtitle !== ""}>
          <p class="truncate text-xs leading-tight text-muted-foreground" title={props.subtitle}>
            {props.subtitle}
          </p>
        </Show>
      </header>
    </Show>
  );
}

function Placeholder(props: { reference: string; element?: string }) {
  return (
    <div
      class="m-3 rounded-md border border-dashed p-3 text-xs text-muted-foreground"
      data-name="WidgetPlaceholder"
      data-widget-mount={props.element}
    >
      <p>
        {tOr("views.widget.pending", "Pending widget: {reference}", [
          ["reference", props.reference],
        ])}
      </p>
      <Show when={props.element !== undefined}>
        <p class="mt-1">
          {tOr("views.dashboard.extensions_pending", "Plugin element: {element} (M7)", [
            ["element", props.element ?? ""],
          ])}
        </p>
      </Show>
    </div>
  );
}

export function WidgetHost(props: WidgetHostProps) {
  const feed = useUiFeed();
  const resolved = createMemo(() => resolveRefIn(props.apps, props.defaultOwner, props.reference));

  const header = createMemo(() => {
    const def = resolved()?.def;
    const hostTitle =
      def !== undefined && resolved()?.owner === "host" ? paramOr(def, props.params, "title") : "";
    const clean = (value: string | undefined): string => (value ?? "").trim();
    const title =
      [clean(props.label), clean(hostTitle), clean(def?.label), clean(props.reference)].find(
        (value) => value !== "",
      ) ?? props.reference;
    const subtitle = clean(props.subtitle) || clean(def?.description);
    return {
      title,
      subtitle,
      showTitle: props.showTitle ?? true,
      showSubtitle: (props.showSubtitle ?? false) && subtitle !== "",
    };
  });

  return (
    <div
      class="flex h-full min-w-0 flex-col"
      data-widget={props.reference}
      data-instance={props.instanceId}
    >
      <WidgetHeader
        title={header().title}
        subtitle={header().subtitle}
        showTitle={header().showTitle}
        showSubtitle={header().showSubtitle}
      />
      <div class="min-h-0 min-w-0 flex-1 overflow-auto">
        <Show
          when={resolved()}
          fallback={<Placeholder reference={props.reference} />}
        >
          {(entry) => {
            const def = () => entry().def;
            return (
              <Show
                when={entry().owner === "host"}
                fallback={
                  <Show
                    when={feed.visible(def().requires)}
                    fallback={null}
                  >
                    <CodeWidget
                      owner={entry().owner}
                      reference={props.reference}
                      component={
                        def().component === "" ? def().name : def().component
                      }
                      label={header().title}
                      params={props.params}
                      codeUrl={def().code_url}
                      styleUrl={def().style_url}
                      instanceId={props.instanceId}
                      kind={def().type}
                    />
                  </Show>
                }
              >
                <HostBody def={def()} params={props.params} refresh={props.refresh} />
              </Show>
            );
          }}
        </Show>
      </div>
    </div>
  );
}

function HostBody(props: { def: WidgetDef; params: Array<[string, string]>; refresh: number }) {
  const doctype = () => paramOr(props.def, props.params, "doctype").trim();
  const available = () => doctype() !== "";

  return (
    <Show
      when={available()}
      fallback={
        <div class="m-3 rounded-md border border-dashed p-3 text-xs text-muted-foreground">
          {tOr("views.widget.missing_param", "Missing parameter {param} of {widget}", [
            ["param", "doctype"],
            ["widget", `host.${props.def.name}`],
          ])}
        </div>
      }
    >
      <Show when={props.def.name === "stat"}>
        <HostStat
          doctype={doctype()}
          docstatus={paramOr(props.def, props.params, "docstatus") || "all"}
          refresh={props.refresh}
        />
      </Show>
      <Show when={props.def.name === "trend"}>
        <HostTrend
          doctype={doctype()}
          days={numberParam(props.def, props.params, "days", 30)}
          refresh={props.refresh}
        />
      </Show>
      <Show when={props.def.name === "table"}>
        <HostTable
          doctype={doctype()}
          limit={numberParam(props.def, props.params, "limit", 10)}
          order={paramOr(props.def, props.params, "order") || "desc"}
          refresh={props.refresh}
        />
      </Show>
      <Show when={!["stat", "trend", "table"].includes(props.def.name)}>
        <div class="m-3 rounded-md border border-dashed p-3 text-xs text-muted-foreground">
          {tOr("views.widget.unknown_renderer", "Unknown native renderer for {widget}", [
            ["widget", `host.${props.def.name}`],
          ])}
        </div>
      </Show>
    </Show>
  );
}

function HostStat(props: { doctype: string; docstatus: string; refresh: number }) {
  const [state, setState] = createSignal<Async<number>>({ kind: "loading" });
  let token = 0;

  createEffect(
    () => [props.doctype, props.docstatus, props.refresh] as const,
    () => {
      const doctype = props.doctype;
      const filters = docstatusFilter(props.docstatus);
    const current = ++token;
    setState({ kind: "loading" });
    void listDocuments(doctype, { limit: 1, filters }).then((result) => {
      if (current !== token) {
        return;
      }
      setState(
        result.ok
          ? { kind: "ready", value: result.value.total }
          : { kind: "error", message: result.message },
      );
      });
    },
  );

  return (
    <div
      class="flex h-full items-center justify-between gap-3"
      aria-busy={ariaBool(state().kind === "loading")}
    >
      <Show when={state().kind === "error"}>
        <span class="text-xs text-destructive" role="alert">
          {(state() as { message: string }).message}
        </span>
      </Show>
      <Show when={state().kind !== "error"}>
        <span class="text-2xl font-semibold text-foreground" aria-live="polite">
          {state().kind === "ready" ? String((state() as { value: number }).value) : "…"}
        </span>
        <span class="text-muted-foreground" aria-hidden="true">
          <Icon name="report" class="size-6" />
        </span>
      </Show>
    </div>
  );
}

function HostTrend(props: { doctype: string; days: number; refresh: number }) {
  const [state, setState] = createSignal<Async<Array<[string, number]>>>({ kind: "loading" });
  let token = 0;

  createEffect(
    () => [props.doctype, props.days, props.refresh] as const,
    () => {
      const doctype = props.doctype;
      const days = Math.max(props.days, 0);
    const current = ++token;
    setState({ kind: "loading" });
    void listDocuments(doctype, {
      limit: 500,
      orderBy: "creation desc",
      fields: ["creation"],
    }).then((result) => {
      if (current !== token) {
        return;
      }
      if (!result.ok) {
        setState({ kind: "error", message: result.message });
        return;
      }
      const byDay = new Map<string, number>();
      for (const row of result.value.rows) {
        const created = row.creation;
        if (typeof created === "string" && created.length >= 10) {
          const day = created.slice(0, 10);
          byDay.set(day, (byDay.get(day) ?? 0) + 1);
        }
      }
      const sorted = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
      const points = days === 0 ? [] : sorted.slice(-days);
      setState({ kind: "ready", value: points });
    });
  });

  const max = createMemo(() => {
    const current = state();
    return current.kind === "ready"
      ? current.value.reduce((highest, [, count]) => Math.max(highest, count), 0)
      : 0;
  });

  const points = createMemo(() => {
    const current = state();
    return current.kind === "ready" ? current.value : null;
  });

  return (
    <div class="flex h-full min-h-24 flex-col gap-1" aria-busy={ariaBool(state().kind === "loading")}>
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
                  <span>{max()}</span>
                  <span>0</span>
                </span>
              </div>
              <figcaption class="flex justify-between text-[0.6rem] text-muted-foreground">
                <span>{current[0]?.[0] ?? ""}</span>
                <span>{current[current.length - 1]?.[0] ?? ""}</span>
              </figcaption>
              <ul class="sr-only">
                <For each={current}>
                  {([day, count]) => (
                    <li>{`${day}: ${count}`}</li>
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

function statusOf(row: Record<string, unknown>): { label: string; variant: "success" | "destructive" | "secondary" } {
  // The engine writes `draft`/`submitted`/`cancelled`, not 0/1/2; `Number()`
  // turned every submitted row into a Draft badge in the table widget.
  const status = docStatus(row.docstatus as JsonValue);
  if (status === "submitted") {
    return { label: t("views.widget.status_submitted"), variant: "success" };
  }
  if (status === "cancelled") {
    return { label: t("views.widget.status_cancelled"), variant: "destructive" };
  }
  return { label: t("views.widget.status_draft"), variant: "secondary" };
}

function HostTable(props: { doctype: string; limit: number; order: string; refresh: number }) {
  const [state, setState] = createSignal<Async<ListResult>>({ kind: "loading" });
  // The widget declaration carries the DocType, not its module. Resolve it
  // from the (shared, cached) metadata so a row link opens the real route.
  const [module, setModule] = createSignal("");
  let token = 0;

  createEffect(
    () => props.doctype,
    (doctype) => {
    const cached = peekMeta(doctype);
    if (cached !== null) {
      setModule(readListMeta(cached).module);
    }
    let active = true;
    void loadMeta(doctype).then((body) => {
      if (active && body !== null) {
        setModule(readListMeta(body).module);
      }
    });
    onCleanup(() => {
      active = false;
    });
    },
  );

  createEffect(
    () => [props.doctype, props.limit, props.order, props.refresh] as const,
    () => {
      const doctype = props.doctype;
      const limit = Math.max(props.limit, 1);
    const order = props.order === "asc" ? "asc" : "desc";
    props.refresh;
    const current = ++token;
    setState({ kind: "loading" });
    void listDocuments(doctype, { limit, orderBy: `creation ${order}` }).then((result) => {
      if (current !== token) {
        return;
      }
      setState(
        result.ok
          ? { kind: "ready", value: result.value }
          : { kind: "error", message: result.message },
      );
      });
    },
  );

  return (
    <div class="h-full overflow-auto" aria-busy={ariaBool(state().kind === "loading")}>
      <Show when={state().kind === "error"}>
        <p class="text-xs text-destructive" role="alert">
          {(state() as { message: string }).message}
        </p>
      </Show>
      <Show when={state().kind !== "error"}>
        <table class="w-full min-w-[280px] border-collapse text-left text-xs">
          <thead>
            <tr class="border-b border-border bg-muted/40 text-muted-foreground">
              <th scope="col" class="py-1 pr-2 font-medium">
                {t("views.widget.name")}
              </th>
              <th scope="col" class="py-1 pr-2 font-medium">
                {t("views.widget.created")}
              </th>
              <th scope="col" class="py-1 font-medium">
                {t("views.widget.status")}
              </th>
            </tr>
          </thead>
          <tbody>
            <Show
              when={state().kind === "ready" && (state() as { value: ListResult }).value.rows.length > 0}
              fallback={
                <tr>
                  <td colspan={3} class="py-2 text-muted-foreground">
                    {state().kind === "loading"
                      ? st("common.loading")
                      : t("views.widget.no_documents")}
                  </td>
                </tr>
              }
            >
              <For each={(state() as { value: ListResult }).value.rows}>
                {(row) => {
                  const name = typeof row.name === "string" ? row.name : "";
                  const created =
                    typeof row.creation === "string"
                      ? stampAge(row.creation).exact || row.creation.slice(0, 10)
                      : "";
                  const status = statusOf(row);
                  return (
                    <tr class="border-b border-border/60 last:border-0">
                      <td class="py-1 pr-2 font-medium">
                        <Show when={name !== ""} fallback={<span>—</span>}>
                          <a
                            class="text-primary underline-offset-2 hover:underline"
                            href={documentPath(module() || props.doctype, props.doctype, name)}
                          >
                            {name}
                          </a>
                        </Show>
                      </td>
                      <td class="py-1 pr-2 text-muted-foreground">{created}</td>
                      <td class="py-1">
                        <Badge variant={status.variant} size="sm">
                          {status.label}
                        </Badge>
                      </td>
                    </tr>
                  );
                }}
              </For>
            </Show>
          </tbody>
        </table>
      </Show>
    </div>
  );
}
