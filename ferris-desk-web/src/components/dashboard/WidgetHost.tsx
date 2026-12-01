/**
 * One dashboard instance → its body.
 *
 * The host owns the heading and the frame (the tile is the card); the body is
 * content only. Three bodies are native (`host.stat`, `host.trend`,
 * `host.table`) and read the list endpoint as the signed-in user. Any other
 * owner is a plugin widget: `CodeWidget` loads the row's module and mounts its
 * custom element; an unresolved definition or missing code gets an explicit
 * placeholder that names the reference, never a silent hole.
 *
 * The native bodies live in `HostBodies`; this module resolves the reference,
 * decides who draws the body and keeps the frame.
 */

import { createMemo, Show } from "solid-js";

import { tOr } from "@/app/text";
import { CodeWidget } from "@/components/ext/CodeWidget";
import { useUiFeed } from "@/lib/ui-feed";
import {
  resolveRefIn,
  type AppUi,
  type WidgetDef,
} from "@/lib/dashboard";
import { HostStat, HostTable, HostTrend } from "./HostBodies";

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
