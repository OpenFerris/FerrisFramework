/**
 * `Workspace Chart` and `Workspace Number Card` blocks.
 *
 * A chart row names a `Dashboard Chart`; a number-card row names a
 * `Number Card`. Each definition is read first, then its own filter is sent to
 * `POST /api/resource/{doctype}/aggregate`, which runs the same engine (and
 * the same permissions) as the list view. The aggregate endpoint has no
 * group-by, so a chart shows one real number — its value field's sum or the
 * matching count — never a series invented in the browser.
 */

import { createSignal, onCleanup, onSettled, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t } from "@/app/text";
import type { DeskModule, WorkspaceBlock } from "@/app/types";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/page";
import { apiGet, errorText } from "@/lib/effects";
import { currentLocale } from "@/lib/translate";
import {
  aggregate,
  asDocument,
  chartAggregate,
  documentHref,
  documentText,
  doctypeHref,
  numberCardOperation,
  workspaceModule,
  type AggregateOperation,
  type AggregateResult,
} from "@/lib/workspaces";

import {
  BlockLoading,
  ConfigureButton,
  Unconfigured,
  type BlockState,
} from "./BlockParts";

/* -------------------------------------------------------------------------- */
/* Charts and number cards                                                    */
/* -------------------------------------------------------------------------- */

function formatNumber(value: number | string | null): string {
  if (value === null) {
    return "—";
  }
  // An exact decimal arrives as its canonical string; render it verbatim
  // instead of feeding it to `Intl.NumberFormat`, which would parse it as an
  // `f64` and could show `99.999…` for a sum the server computed exactly.
  if (typeof value === "string") {
    return value;
  }
  try {
    return new Intl.NumberFormat(currentLocale() || undefined, {
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return String(value);
  }
}

function aggregateCaption(result: AggregateResult): string {
  const field = result.field ?? "";
  switch (result.operation) {
    case "sum":
      return t("desk.workspace.aggregate.sum", [["field", field]]);
    case "avg":
      return t("desk.workspace.aggregate.avg", [["field", field]]);
    case "min":
      return t("desk.workspace.aggregate.min", [["field", field]]);
    case "max":
      return t("desk.workspace.aggregate.max", [["field", field]]);
    default:
      return t("desk.workspace.aggregate.count");
  }
}

interface ChartDefinition {
  name: string;
  chartType: string;
  documentType: string;
  basedOn: string;
  valueField: string;
  filters: string;
}

function readChart(body: unknown): ChartDefinition {
  const doc = asDocument(body);
  return {
    name: documentText(doc, "chart_name"),
    chartType: documentText(doc, "chart_type"),
    documentType: documentText(doc, "document_type"),
    basedOn: documentText(doc, "based_on"),
    valueField: documentText(doc, "value_field"),
    filters: documentText(doc, "filters_json"),
  };
}

export function ChartCard(props: { page: DeskModule; block: WorkspaceBlock }) {
  const moduleName = (): string => workspaceModule(props.page);
  const chartName = (): string => (props.block.chart_name ?? "").trim();
  const [state, setState] = createSignal<BlockState<{ definition: ChartDefinition; result: AggregateResult }>>(
    { kind: "loading" },
  );
  let disposed = false;

  const load = async (): Promise<void> => {
    const name = chartName();
    if (name === "") {
      setState({ kind: "unconfigured", message: t("desk.workspace.chart_unconfigured") });
      return;
    }
    setState({ kind: "loading" });
    const outcome = await apiGet(
      `/api/resource/${encodeURIComponent("Dashboard Chart")}/${encodeURIComponent(name)}`,
    );
    if (disposed) {
      return;
    }
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setState({
        kind: "error",
        missing: outcome.ok && outcome.status === 404,
        message: errorText(outcome, t("desk.workspace.chart_missing", [["name", name]])),
      });
      return;
    }
    const definition = readChart(outcome.body);
    if (definition.documentType === "") {
      setState({ kind: "unconfigured", message: t("desk.workspace.chart_no_doctype") });
      return;
    }
    const plan = chartAggregate(definition);
    const result = await aggregate(
      definition.documentType,
      plan.operation,
      plan.field,
      definition.filters,
    );
    if (disposed) {
      return;
    }
    if (!result.ok) {
      setState({ kind: "error", missing: false, message: result.message });
      return;
    }
    setState({ kind: "ready", value: { definition, result: result.value } });
  };

  onSettled(() => {
    void load();
  });
  onCleanup(() => {
    disposed = true;
  });

  const title = (): string =>
    (props.block.label !== "" ? props.block.label : "") || chartName() || t("desk.workspace.charts");

  return (
    <Card size="sm" data-name="WorkspaceChart">
      <CardHeader>
        <CardTitle class="flex items-center gap-2">
          <Icon name="chart" class="size-4 text-muted-foreground" />
          <span class="min-w-0 truncate">{title()}</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <Show when={state().kind === "loading"}>
          <BlockLoading />
        </Show>
        <Show when={state().kind === "unconfigured"}>
          {(_shown) => (
            <Unconfigured
              message={(state() as { message: string }).message}
              href={doctypeHref(moduleName(), "Dashboard Chart")}
            />
          )}
        </Show>
        <Show when={state().kind === "error"}>
          {(_shown) => {
            const current = state() as { message: string; missing: boolean };
            return (
              <div class="flex flex-col gap-2">
                <Notice tone="error" message={current.message} />
                <ConfigureButton href={doctypeHref(moduleName(), "Dashboard Chart")} />
              </div>
            );
          }}
        </Show>
        <Show when={state().kind === "ready"}>
          {(_shown) => {
            const current = state() as {
              value: { definition: ChartDefinition; result: AggregateResult };
            };
            return (
              <div class="flex flex-col gap-2">
                <p class="text-2xl font-semibold tabular-nums text-foreground">
                  {formatNumber(current.value.result.value)}
                </p>
                <p class="text-xs text-muted-foreground">
                  {aggregateCaption(current.value.result)}
                </p>
                <div class="flex flex-wrap gap-1.5">
                  <Badge variant="outline" size="sm">
                    {current.value.definition.documentType}
                  </Badge>
                  <Show when={current.value.definition.basedOn !== ""}>
                    <Badge variant="muted" size="sm">
                      {t("desk.workspace.based_on")}: {current.value.definition.basedOn}
                    </Badge>
                  </Show>
                  <Show when={current.value.definition.valueField !== ""}>
                    <Badge variant="muted" size="sm">
                      {t("desk.workspace.value_field")}: {current.value.definition.valueField}
                    </Badge>
                  </Show>
                </div>
                <Show when={current.value.result.truncated}>
                  <p class="text-xs text-warning-foreground">
                    {t("desk.workspace.aggregate.truncated", [
                      ["scanned", String(current.value.result.scanned)],
                      ["total", String(current.value.result.total)],
                    ])}
                  </p>
                </Show>
                <ConfigureButton
                  href={documentHref(moduleName(), "Dashboard Chart", chartName())}
                  label={t("desk.workspace.open_chart")}
                />
              </div>
            );
          }}
        </Show>
      </CardContent>
    </Card>
  );
}

interface NumberCardDefinition {
  label: string;
  documentType: string;
  fn: string;
  field: string;
  filters: string;
}

function readNumberCard(body: unknown): NumberCardDefinition {
  const doc = asDocument(body);
  return {
    label: documentText(doc, "label"),
    documentType: documentText(doc, "document_type"),
    fn: documentText(doc, "function"),
    field: documentText(doc, "aggregate_function_based_on"),
    filters: documentText(doc, "filters_json"),
  };
}

export function NumberCard(props: { page: DeskModule; block: WorkspaceBlock }) {
  const moduleName = (): string => workspaceModule(props.page);
  const cardName = (): string => (props.block.number_card_name ?? "").trim();
  const [state, setState] = createSignal<
    BlockState<{ definition: NumberCardDefinition; operation: AggregateOperation; result: AggregateResult }>
  >({ kind: "loading" });
  let disposed = false;

  const load = async (): Promise<void> => {
    const name = cardName();
    if (name === "") {
      setState({ kind: "unconfigured", message: t("desk.workspace.number_card_unconfigured") });
      return;
    }
    setState({ kind: "loading" });
    const outcome = await apiGet(
      `/api/resource/${encodeURIComponent("Number Card")}/${encodeURIComponent(name)}`,
    );
    if (disposed) {
      return;
    }
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setState({
        kind: "error",
        missing: outcome.ok && outcome.status === 404,
        message: errorText(outcome, t("desk.workspace.number_card_missing", [["name", name]])),
      });
      return;
    }
    const definition = readNumberCard(outcome.body);
    if (definition.documentType === "") {
      setState({ kind: "unconfigured", message: t("desk.workspace.number_card_no_doctype") });
      return;
    }
    const operation = numberCardOperation(definition.fn);
    const field = operation === "count" ? null : definition.field === "" ? null : definition.field;
    if (operation !== "count" && field === null) {
      setState({
        kind: "unconfigured",
        message: t("desk.workspace.number_card_no_field"),
      });
      return;
    }
    const result = await aggregate(definition.documentType, operation, field, definition.filters);
    if (disposed) {
      return;
    }
    if (!result.ok) {
      setState({ kind: "error", missing: false, message: result.message });
      return;
    }
    setState({ kind: "ready", value: { definition, operation, result: result.value } });
  };

  onSettled(() => {
    void load();
  });
  onCleanup(() => {
    disposed = true;
  });

  const title = (): string =>
    (props.block.label !== "" ? props.block.label : "") ||
    cardName() ||
    t("desk.workspace.number_cards");

  return (
    <Card size="sm" data-name="WorkspaceNumberCard">
      <CardHeader>
        <CardTitle class="min-w-0 truncate text-muted-foreground">{title()}</CardTitle>
      </CardHeader>
      <CardContent>
        <Show when={state().kind === "loading"}>
          <BlockLoading lines={1} />
        </Show>
        <Show when={state().kind === "unconfigured"}>
          {(_shown) => (
            <Unconfigured
              message={(state() as { message: string }).message}
              href={doctypeHref(moduleName(), "Number Card")}
            />
          )}
        </Show>
        <Show when={state().kind === "error"}>
          {(_shown) => {
            const current = state() as { message: string };
            return (
              <div class="flex flex-col gap-2">
                <Notice tone="error" message={current.message} />
                <ConfigureButton href={doctypeHref(moduleName(), "Number Card")} />
              </div>
            );
          }}
        </Show>
        <Show when={state().kind === "ready"}>
          {(_shown) => {
            const current = state() as {
              value: { definition: NumberCardDefinition; result: AggregateResult };
            };
            return (
              <div class="flex flex-col gap-1">
                <p class="text-2xl font-semibold tabular-nums text-foreground">
                  {formatNumber(current.value.result.value)}
                </p>
                <p class="truncate text-xs text-muted-foreground">
                  {aggregateCaption(current.value.result)}
                </p>
                <Show when={current.value.result.truncated}>
                  <p class="text-xs text-warning-foreground">
                    {t("desk.workspace.aggregate.truncated", [
                      ["scanned", String(current.value.result.scanned)],
                      ["total", String(current.value.result.total)],
                    ])}
                  </p>
                </Show>
              </div>
            );
          }}
        </Show>
      </CardContent>
    </Card>
  );
}
