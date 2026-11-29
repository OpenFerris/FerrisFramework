/**
 * `Workspace Quick List` and `Workspace Custom Block` rows.
 *
 * A quick list is one bounded read of its `document_type` through the same
 * list endpoint the list view uses, with its stored filter; the table links
 * each row to the document form. A custom block is a `Custom HTML Block`
 * document whose `html` is sanitized before it reaches the DOM — scripts,
 * styles, frames and event handlers never render.
 */

import { createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t } from "@/app/text";
import type { DeskModule, WorkspaceBlock } from "@/app/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/page";
import {
  Table,
  TableCell,
  TableHeaderCell,
  TableRow,
} from "@/components/ui/table";
import { apiGet, apiRequest, errorText } from "@/lib/effects";
import { sanitizeHtml } from "@/lib/form-html";
import {
  asDocument,
  documentHref,
  documentText,
  doctypeHref,
  workspaceModule,
} from "@/lib/workspaces";

import {
  BlockLoading,
  ConfigureButton,
  Unconfigured,
  type BlockState,
} from "./BlockParts";

/* -------------------------------------------------------------------------- */
/* Quick lists and custom blocks                                              */
/* -------------------------------------------------------------------------- */

/** Rows a quick list paints before "View all". */
const QUICK_LIST_LIMIT = 5;

interface ListRows {
  rows: Array<Record<string, unknown>>;
  total: number;
}

function readListRows(body: unknown): ListRows | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const record = body as { data?: unknown; total?: unknown };
  if (!Array.isArray(record.data) || typeof record.total !== "number") {
    return null;
  }
  const rows = record.data
    .map(asDocument)
    .filter((row): row is Record<string, unknown> => row !== null);
  return { rows, total: Math.max(0, Math.trunc(record.total)) };
}

export function QuickListCard(props: { page: DeskModule; block: WorkspaceBlock }) {
  const moduleName = (): string => workspaceModule(props.page);
  const doctype = (): string => (props.block.document_type ?? "").trim();
  const [state, setState] = createSignal<BlockState<ListRows>>({ kind: "loading" });
  let disposed = false;

  const load = async (): Promise<void> => {
    const type = doctype();
    if (type === "") {
      setState({ kind: "unconfigured", message: t("desk.workspace.quick_list_unconfigured") });
      return;
    }
    setState({ kind: "loading" });
    const outcome = await apiRequest({
      method: "POST",
      path: `/api/resource/${encodeURIComponent(type)}/list`,
      body: {
        limit_start: 0,
        limit_page_length: QUICK_LIST_LIMIT,
        filters: (props.block.filter ?? "").trim(),
        fields: ["name"],
        order_by: "",
        search: null,
      },
    });
    if (disposed) {
      return;
    }
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setState({
        kind: "error",
        missing: outcome.ok && outcome.status === 404,
        message: errorText(outcome, t("desk.workspace.quick_list_failed", [["doctype", type]])),
      });
      return;
    }
    const rows = readListRows(outcome.body);
    if (rows === null) {
      setState({ kind: "error", missing: false, message: t("views.common.invalid_list_body") });
      return;
    }
    setState({ kind: "ready", value: rows });
  };

  onSettled(() => {
    void load();
  });
  onCleanup(() => {
    disposed = true;
  });

  const title = (): string =>
    props.block.label !== "" ? props.block.label : doctype() || t("desk.workspace.quick_lists");

  return (
    <Card size="sm" data-name="WorkspaceQuickList">
      <CardHeader>
        <CardTitle class="flex items-center justify-between gap-2">
          <span class="flex min-w-0 items-center gap-2">
            <Icon name="list" class="size-4 text-muted-foreground" />
            <span class="min-w-0 truncate">{title()}</span>
          </span>
          <Show when={doctype() !== ""}>
            <Button
              as="a"
              variant="ghost"
              size="xs"
              href={doctypeHref(moduleName(), doctype(), props.block.doc_view)}
            >
              {t("desk.workspace.view_all")}
            </Button>
          </Show>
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
              href={doctypeHref(moduleName(), "Workspace")}
            />
          )}
        </Show>
        <Show when={state().kind === "error"}>
          {(_shown) => (
            <Notice
              tone="error"
              message={(state() as { message: string }).message}
              actionLabel={t("views.common.retry")}
              onAction={() => void load()}
            />
          )}
        </Show>
        <Show when={state().kind === "ready"}>
          {(_shown) => {
            const current = state() as { value: ListRows };
            return (
              <Show
                when={current.value.rows.length > 0}
                fallback={
                  <p class="text-sm text-muted-foreground">
                    {t("desk.workspace.quick_list_empty")}
                  </p>
                }
              >
                <Table class="border-0">
                  <TableRow head columns="minmax(0, 1fr)">
                    <TableHeaderCell>{t("desk.workspace.quick_list_name")}</TableHeaderCell>
                  </TableRow>
                  <For each={current.value.rows}>
                    {(row) => {
                      const name = documentText(row, "name");
                      return (
                        <TableRow columns="minmax(0, 1fr)">
                          <TableCell class="min-w-0">
                            <a
                              href={documentHref(moduleName(), doctype(), name)}
                              class="block truncate text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                            >
                              {name}
                            </a>
                          </TableCell>
                        </TableRow>
                      );
                    }}
                  </For>
                </Table>
                <p class="text-xs text-muted-foreground">
                  {t("desk.workspace.quick_list_total", [
                    ["shown", String(current.value.rows.length)],
                    ["total", String(current.value.total)],
                  ])}
                </p>
              </Show>
            );
          }}
        </Show>
      </CardContent>
    </Card>
  );
}

export function CustomBlockCard(props: { page: DeskModule; block: WorkspaceBlock }) {
  const moduleName = (): string => workspaceModule(props.page);
  const blockName = (): string => (props.block.custom_block_name ?? "").trim();
  const [state, setState] = createSignal<BlockState<string>>({ kind: "loading" });
  let disposed = false;

  const load = async (): Promise<void> => {
    const name = blockName();
    if (name === "") {
      setState({ kind: "unconfigured", message: t("desk.workspace.custom_block_unconfigured") });
      return;
    }
    setState({ kind: "loading" });
    const outcome = await apiGet(
      `/api/resource/${encodeURIComponent("Custom HTML Block")}/${encodeURIComponent(name)}`,
    );
    if (disposed) {
      return;
    }
    if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
      setState({
        kind: "error",
        missing: outcome.ok && outcome.status === 404,
        message: errorText(outcome, t("desk.workspace.custom_block_missing", [["name", name]])),
      });
      return;
    }
    const html = documentText(asDocument(outcome.body), "html");
    if (html === "") {
      setState({ kind: "unconfigured", message: t("desk.workspace.custom_block_empty") });
      return;
    }
    // Stored HTML is data: the sanitizer drops scripts, styles, frames and
    // event handlers before the markup reaches the DOM.
    setState({ kind: "ready", value: sanitizeHtml(html) });
  };

  onSettled(() => {
    void load();
  });
  onCleanup(() => {
    disposed = true;
  });

  const title = (): string =>
    props.block.label !== "" ? props.block.label : blockName() || t("desk.workspace.custom_blocks");

  return (
    <Card size="sm" data-name="WorkspaceCustomBlock">
      <CardHeader>
        <CardTitle class="flex items-center justify-between gap-2">
          <span class="flex min-w-0 items-center gap-2">
            <Icon name="file" class="size-4 text-muted-foreground" />
            <span class="min-w-0 truncate">{title()}</span>
          </span>
          <Show when={blockName() !== ""}>
            <Button
              as="a"
              variant="ghost"
              size="xs"
              href={documentHref(moduleName(), "Custom HTML Block", blockName())}
            >
              {t("desk.workspace.configure")}
            </Button>
          </Show>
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
              href={doctypeHref(moduleName(), "Custom HTML Block")}
            />
          )}
        </Show>
        <Show when={state().kind === "error"}>
          {(_shown) => (
            <Notice
              tone="error"
              message={(state() as { message: string }).message}
              actionLabel={t("views.common.retry")}
              onAction={() => void load()}
            />
          )}
        </Show>
        <Show when={state().kind === "ready"}>
          {(_shown) => (
            <div
              class="min-w-0 text-sm text-foreground [&_a]:underline [&_a]:underline-offset-2 [&_img]:max-w-full [&_table]:w-full"
              innerHTML={state().kind === "ready" ? (state() as { value: string }).value : ""}
            />
          )}
        </Show>
      </CardContent>
    </Card>
  );
}
