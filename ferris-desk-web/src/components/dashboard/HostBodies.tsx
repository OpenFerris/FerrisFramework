/**
 * The three native dashboard bodies: `host.stat`, `host.trend` and `host.table`.
 *
 * Each one reads the list endpoint as the signed-in user through `./data` and
 * renders content only — the heading and the frame belong to `WidgetHost`.
 * `areaChart` and `statusOf` are pure so the bodies carry no layout reads and a
 * given input always paints the same result.
 */

import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";

import { Badge } from "@/components/ui/badge";
import { Icon } from "@/app/icons";
import { st, t, tOr } from "@/app/text";
import { docStatus, stampAge } from "@/lib/list-format";
import { readListMeta } from "@/lib/list-meta";
import { loadMeta, peekMeta } from "@/lib/meta-cache";
import { documentPath } from "@/lib/rows";
import type { JsonValue } from "@/types/bridge";
import { docstatusFilter, listDocuments, type ListResult } from "./data";
import { ariaBool } from "@/lib/aria";

type Async<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; value: T };

export function HostStat(props: { doctype: string; docstatus: string; refresh: number }) {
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

export function HostTrend(props: { doctype: string; days: number; refresh: number }) {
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

export function HostTable(props: { doctype: string; limit: number; order: string; refresh: number }) {
  const [state, setState] = createSignal<Async<ListResult>>({ kind: "loading" });
  // The widget declaration carries the DocType, not its module. Resolve it
  // from the (shared, cached) metadata so a row link opens the real route.
  const [module, setModule] = createSignal("");
  const [submittable, setSubmittable] = createSignal(false);
  let token = 0;

  createEffect(
    () => props.doctype,
    (doctype) => {
    setSubmittable(false);
    const cached = peekMeta(doctype);
    if (cached !== null) {
      const meta = readListMeta(cached);
      setModule(meta.module);
      setSubmittable(meta.isSubmittable);
    }
    let active = true;
    void loadMeta(doctype).then((body) => {
      if (active && body !== null) {
        const meta = readListMeta(body);
        setModule(meta.module);
        setSubmittable(meta.isSubmittable);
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
              <Show when={submittable()}>
                <th scope="col" class="py-1 font-medium">
                  {t("views.widget.status")}
                </th>
              </Show>
            </tr>
          </thead>
          <tbody>
            <Show
              when={state().kind === "ready" && (state() as { value: ListResult }).value.rows.length > 0}
              fallback={
                <tr>
                  <td colspan={submittable() ? 3 : 2} class="py-2 text-muted-foreground">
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
                            onMouseEnter={() => {
                              if (name !== "") {
                                void import("@/lib/prefetch").then((m) =>
                                  m.prefetchDocument(props.doctype, name, false),
                                );
                              }
                            }}
                          >
                            {name}
                          </a>
                        </Show>
                      </td>
                      <td class="py-1 pr-2 text-muted-foreground">{created}</td>
                      <Show when={submittable()}>
                        <td class="py-1">
                          <Badge variant={status.variant} size="sm">
                            {status.label}
                          </Badge>
                        </td>
                      </Show>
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
