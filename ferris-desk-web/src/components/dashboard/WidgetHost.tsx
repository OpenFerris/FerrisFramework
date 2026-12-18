/**
 * One dashboard instance → its body.
 *
 * The host owns the heading and the body wrapper; the tile itself declares no
 * surface (a host widget paints only its padding). The body is content only.
 * Three bodies are native (`host.stat`, `host.trend`, `host.table`) and read
 * the list endpoint as the signed-in user. Any other
 * owner is a plugin widget: `CodeWidget` loads the row's module and mounts its
 * custom element; an unresolved definition or missing code gets an explicit
 * placeholder that names the reference, never a silent hole.
 *
 * The native bodies live in `HostBodies`; this module resolves the reference,
 * decides who draws the body and keeps the heading.
 */

import { createMemo, For, Show } from "solid-js";

import { tOr } from "@/app/text";
import { CodeWidget } from "@/components/ext/CodeWidget";
import { useUiFeed } from "@/lib/ui-feed";
import {
  DESKTOP_STAGE,
  innerStage,
  nestedTileStyle,
  placementOf,
  resolveRefIn,
  sizingFor,
  tileVars,
  widgetStyle,
  type AppUi,
  type Stage,
  type WidgetDef,
  type WidgetInstance,
} from "@/lib/dashboard";
import { HostAction, HostLinks, HostStat, HostTrend } from "./HostBodies";
import { HostTable } from "./HostTable";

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
  /**
   * Edit mode: the body is view-only, so a click/drag reaches the tile and a
   * widget's own buttons and links do not run while arranging the board.
   */
  editing?: boolean;
  /** Static preview path: children of a `host.container` instance. */
  containerChildren?: WidgetInstance[];
  /** Static preview path: inner grid stage a container's children occupy. */
  containerStage?: Stage;
}

/**
 * A widget instance title: plain text, or a catalogue key translated in the
 * current locale. The instance's `title` parameter supplies `{title}` when the
 * key is a template (`views.widget.action.new`, app dashboard labels, …).
 */
export function localizedWidgetLabel(
  label: string | undefined,
  params: Array<[string, string]>,
): string {
  const raw = (label ?? "").trim();
  if (raw === "") {
    return "";
  }
  const title = (params.find(([key]) => key === "title")?.[1] ?? "").trim();
  return title === "" ? tOr(raw, raw) : tOr(raw, raw, [["title", title]]);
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

export interface WidgetHeaderInfo {
  title: string;
  subtitle: string;
  showTitle: boolean;
  showSubtitle: boolean;
}

/** Resolve the heading a widget instance paints, from its reference/catalog. */
export function widgetHeaderInfo(
  resolved: { owner: string; def: WidgetDef } | null,
  props: {
    reference: string;
    label?: string;
    showTitle?: boolean;
    subtitle?: string;
    showSubtitle?: boolean;
    params: Array<[string, string]>;
  },
): WidgetHeaderInfo {
  const def = resolved?.def;
  const hostTitle =
    def !== undefined && resolved?.owner === "host" ? paramOr(def, props.params, "title") : "";
  const clean = (value: string | undefined): string => (value ?? "").trim();
  const rawTitle =
    [clean(props.label), clean(hostTitle), clean(def?.label), clean(props.reference)].find(
      (value) => value !== "",
    ) ?? props.reference;
  const title = localizedWidgetLabel(rawTitle, props.params) || rawTitle;
  const subtitle = clean(props.subtitle) || clean(def?.description);
  return {
    title,
    subtitle,
    // An action button carries its own label and a container only groups its
    // children; a heading would duplicate or label the layout primitive.
    showTitle:
      props.showTitle ??
      !(
        resolved?.owner === "host" &&
        (def?.name === "action" || def?.name === "container")
      ),
    showSubtitle: (props.showSubtitle ?? false) && subtitle !== "",
  };
}

export function WidgetHeader(props: {
  title: string;
  subtitle: string;
  showTitle: boolean;
  showSubtitle: boolean;
}) {
  return (
    <Show when={props.showTitle || props.showSubtitle}>
      <header class="flex shrink-0 flex-col pb-1">
        <Show when={props.showTitle}>
          <h2
            class="truncate text-[0.7rem] leading-tight font-semibold text-foreground"
            title={props.title}
          >
            {props.title}
          </h2>
        </Show>
        <Show when={props.showSubtitle && props.subtitle !== ""}>
          <p class="truncate text-[0.7rem] leading-tight text-muted-foreground" title={props.subtitle}>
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
      class="m-3 rounded-md p-3 text-xs text-muted-foreground"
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

  const header = createMemo(() =>
    widgetHeaderInfo(resolved(), {
      reference: props.reference,
      label: props.label,
      showTitle: props.showTitle,
      subtitle: props.subtitle,
      showSubtitle: props.showSubtitle,
      params: props.params,
    }),
  );
  const isContainer = createMemo(() => {
    const entry = resolved();
    return entry?.owner === "host" && entry.def.name === "container";
  });

  return (
    <div
      class={`flex h-full min-w-0 flex-col ${props.editing === true ? "pointer-events-none select-none" : ""}`}
      data-widget={props.reference}
      data-instance={props.instanceId}
      inert={props.editing === true ? "" : undefined}
    >
      <WidgetHeader
        title={header().title}
        subtitle={header().subtitle}
        showTitle={header().showTitle}
        showSubtitle={header().showSubtitle}
      />
      <div
        class={
          isContainer()
            ? "relative min-h-0 min-w-0 flex-1 overflow-hidden"
            : "min-h-0 min-w-0 flex-1 overflow-auto"
        }
      >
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
                <Show
                  when={isContainer()}
                  fallback={<HostBody def={def()} params={props.params} refresh={props.refresh} />}
                >
                  <StaticContainer
                    apps={props.apps}
                    defaultOwner={props.defaultOwner}
                    stage={props.containerStage ?? DESKTOP_STAGE}
                    children={props.containerChildren ?? []}
                    refresh={props.refresh}
                  />
                </Show>
              </Show>
            );
          }}
        </Show>
      </div>
    </div>
  );
}

/**
 * Static recursive renderer of a container's children, used by the inspector
 * and board previews. The interactive board uses `DashboardTile` so children
 * can be dragged/resized; previews stay decorative and use the same percentage
 * inner-grid geometry.
 */
function StaticContainer(props: {
  apps: AppUi[];
  defaultOwner: string;
  stage: Stage;
  children: WidgetInstance[];
  refresh: number;
}) {
  return (
    <div class="relative h-full w-full overflow-hidden">
      <For each={props.children}>
        {(child) => {
          const sizing = createMemo(() =>
            sizingFor(props.apps, props.defaultOwner, child.widget, props.stage),
          );
          const placement = createMemo(() => placementOf(child, sizing(), props.stage));
          const inner = createMemo(() =>
            innerStage(props.stage, placement().span, placement().rows),
          );
          const style = createMemo(
            () =>
              `${nestedTileStyle(placement(), props.stage.columns, props.stage.rows, props.stage.gapPx)} ${tileVars(widgetStyle(props.apps, props.defaultOwner, child))}`,
          );
          return (
            <div
              class="ferris-dashboard-tile absolute flex flex-col overflow-hidden"
              style={style()}
            >
              <div class="min-h-0 min-w-0 flex-1 overflow-hidden">
                <WidgetHost
                  apps={props.apps}
                  defaultOwner={props.defaultOwner}
                  reference={child.widget}
                  instanceId={child.id}
                  label={child.label}
                  showTitle={child.show_title}
                  subtitle={child.subtitle}
                  showSubtitle={child.show_subtitle}
                  params={child.params}
                  refresh={props.refresh}
                  containerChildren={child.children ?? []}
                  containerStage={inner()}
                />
              </div>
            </div>
          );
        }}
      </For>
    </div>
  );
}

function HostBody(props: { def: WidgetDef; params: Array<[string, string]>; refresh: number }) {
  const doctype = () => paramOr(props.def, props.params, "doctype").trim();
  const links = () => props.def.name === "links";
  const action = () => props.def.name === "action";
  const available = () => links() || action() || doctype() !== "";

  return (
    <Show
      when={available()}
      fallback={
        <div class="m-3 rounded-md p-3 text-xs text-muted-foreground">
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
          filters={paramOr(props.def, props.params, "filters") || "[]"}
          aggregate={paramOr(props.def, props.params, "aggregate") || "count"}
          field={paramOr(props.def, props.params, "field")}
          refresh={props.refresh}
        />
      </Show>
      <Show when={props.def.name === "trend"}>
        <HostTrend
          doctype={doctype()}
          days={numberParam(props.def, props.params, "days", 30)}
          dateField={paramOr(props.def, props.params, "date_field") || "creation"}
          filters={paramOr(props.def, props.params, "filters") || "[]"}
          aggregate={paramOr(props.def, props.params, "aggregate") || "count"}
          field={paramOr(props.def, props.params, "field")}
          refresh={props.refresh}
        />
      </Show>
      <Show when={props.def.name === "table"}>
        <HostTable
          doctype={doctype()}
          limit={numberParam(props.def, props.params, "limit", 10)}
          order={paramOr(props.def, props.params, "order") || "desc"}
          filters={paramOr(props.def, props.params, "filters") || "[]"}
          columns={paramOr(props.def, props.params, "columns") || "[]"}
          refresh={props.refresh}
        />
      </Show>
      <Show when={links()}>
        <HostLinks
          workspace={paramOr(props.def, props.params, "workspace")}
          refresh={props.refresh}
        />
      </Show>
      <Show when={action()}>
        <HostAction
          label={paramOr(props.def, props.params, "label") || props.def.label}
          title={paramOr(props.def, props.params, "title")}
          action={paramOr(props.def, props.params, "action")}
          route={paramOr(props.def, props.params, "route")}
          href={paramOr(props.def, props.params, "href")}
          method={paramOr(props.def, props.params, "method")}
          args={paramOr(props.def, props.params, "args")}
          icon={paramOr(props.def, props.params, "icon")}
          variant={paramOr(props.def, props.params, "variant")}
          disabled={paramOr(props.def, props.params, "disabled")}
          conditions={paramOr(props.def, props.params, "conditions")}
          refresh={props.refresh}
        />
      </Show>
      <Show when={!["stat", "trend", "table", "links", "action"].includes(props.def.name)}>
        <div class="m-3 rounded-md p-3 text-xs text-muted-foreground">
          {tOr("views.widget.unknown_renderer", "Unknown native renderer for {widget}", [
            ["widget", `host.${props.def.name}`],
          ])}
        </div>
      </Show>
    </Show>
  );
}
