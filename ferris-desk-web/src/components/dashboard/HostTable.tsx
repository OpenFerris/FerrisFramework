/**
 * `host.table`: the most recent documents of a DocType as a compact table.
 *
 * The `columns` parameter declares the visible columns and their order as a
 * JSON array of field names or `{field, label}` objects; empty keeps the
 * default Name/Created/Status columns. The same declaration drives the field
 * projection of `POST /api/resource/{doctype}/list`, and each cell is formatted
 * with the target field's metadata/locale. The widget paints content only — the
 * heading and frame belong to `WidgetHost`.
 */

import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import { Badge } from "@/components/ui/badge";
import { ariaBool } from "@/lib/aria";
import { st, t, tOr } from "@/app/text";
import { useSession } from "@/app/session";
import { useWorkspaceRoute } from "@/app/workspace-route";
import { docStatus, stampAge } from "@/lib/list-format";
import { readListMeta, type ListMetaField } from "@/lib/list-meta";
import { loadMeta, peekMeta } from "@/lib/meta-cache";
import { workspaceDocumentRoute } from "@/lib/modules";
import { formatNumericValue, resolveDisplayLocale } from "@/lib/number-format";
import { documentPath } from "@/lib/rows";
import { currentLocale } from "@/lib/translate";
import type { JsonValue } from "@/types/bridge";
import { listDocuments, widgetFilters, type ListResult } from "./data";
import {
  parseTableColumns,
  tableRequestedFields,
  type TableColumn,
} from "./table-columns";

type Async<T> =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; value: T };

interface CachedRead<T> {
  refresh: number;
  state: Async<T>;
}

const tableCache = new Map<string, CachedRead<ListResult>>();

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

function statusOf(row: Record<string, unknown>): {
  label: string;
  variant: "success" | "destructive" | "secondary";
} {
  // The engine writes `draft`/`submitted`/`cancelled`, not 0/1/2.
  const status = docStatus(row.docstatus as JsonValue);
  if (status === "submitted") {
    return { label: t("views.widget.status_submitted"), variant: "success" };
  }
  if (status === "cancelled") {
    return { label: t("views.widget.status_cancelled"), variant: "destructive" };
  }
  return { label: t("views.widget.status_draft"), variant: "secondary" };
}

export function HostTable(props: {
  doctype: string;
  limit: number;
  order: string;
  filters: string;
  columns: string;
  refresh: number;
}) {
  const [state, setState] = createSignal<Async<ListResult>>({ kind: "loading" });
  const workspace = useWorkspaceRoute();
  const session = useSession();
  const locale = (): string =>
    resolveDisplayLocale(session.user()?.language || currentLocale());
  const documentHref = (name: string): string =>
    workspace === null
      ? documentPath(module() || props.doctype, props.doctype, name)
      : workspaceDocumentRoute(workspace.name, props.doctype, name);
  // The widget declaration carries the DocType, not its module. Resolve it
  // from the (shared, cached) metadata so a row link opens the real route and
  // custom columns can read their labels and field types.
  const [module, setModule] = createSignal("");
  const [submittable, setSubmittable] = createSignal(false);
  const [metaFields, setMetaFields] = createSignal<ListMetaField[]>([]);
  let token = 0;

  createEffect(
    () => props.doctype,
    (doctype) => {
      setModule("");
      setSubmittable(false);
      setMetaFields([]);
      const applyMeta = (body: unknown | null): void => {
        if (body === null) {
          return;
        }
        const meta = readListMeta(body);
        setModule(meta.module);
        setSubmittable(meta.isSubmittable);
        setMetaFields(meta.fields);
      };
      const cached = peekMeta(doctype);
      if (cached !== null) {
        applyMeta(cached);
      }
      let active = true;
      void loadMeta(doctype).then((body) => {
        if (active) {
          applyMeta(body);
        }
      });
      onCleanup(() => {
        active = false;
      });
    },
  );

  const parsedColumns = createMemo(() => parseTableColumns(props.columns));
  const projectionKey = createMemo(() => {
    const parsed = parsedColumns();
    return parsed.ok ? tableRequestedFields(parsed.columns).join("\u0000") : "!";
  });
  const columns = createMemo<TableColumn[]>(() => {
    const parsed = parsedColumns();
    if (!parsed.ok) {
      return [];
    }
    if (parsed.columns.length > 0) {
      return parsed.columns;
    }
    const defaults: TableColumn[] = [{ field: "name" }, { field: "creation" }];
    if (submittable()) {
      defaults.push({ field: "status" });
    }
    return defaults;
  });

  const metaFor = (field: string): ListMetaField | undefined =>
    metaFields().find((entry) => entry.fieldname === field);

  const columnLabel = (column: TableColumn): string => {
    if (column.label !== undefined && column.label !== "") {
      return tOr(column.label, column.label);
    }
    const metaLabel = metaFor(column.field)?.label?.trim();
    if (metaLabel !== undefined && metaLabel !== "") {
      return tOr(metaLabel, metaLabel);
    }
    if (column.field === "name") {
      return t("views.widget.name");
    }
    if (column.field === "creation") {
      return t("views.widget.created");
    }
    if (column.field === "status") {
      return t("views.widget.status");
    }
    return column.field;
  };

  const cellText = (row: Record<string, unknown>, column: TableColumn): string => {
    const value = row[column.field] as JsonValue | undefined;
    if (value === null || value === undefined || value === "") {
      return "—";
    }
    if (typeof value === "boolean") {
      return value ? "✓" : "—";
    }
    if (typeof value === "object") {
      const text = JSON.stringify(value);
      return text.length > 80 ? `${text.slice(0, 77)}…` : text;
    }
    const field = metaFor(column.field);
    return formatNumericValue(
      value,
      field?.fieldtype ?? "",
      field?.precision ?? null,
      locale(),
    );
  };

  createEffect(
    () =>
      [
        props.doctype,
        props.limit,
        props.order,
        props.filters,
        projectionKey(),
        props.refresh,
      ] as const,
    () => {
      const doctype = props.doctype;
      const limit = Math.max(props.limit, 1);
      const order = props.order === "asc" ? "asc" : "desc";
      const merged = widgetFilters(props.filters);
      const parsed = parsedColumns();
      if (!parsed.ok) {
        setState({ kind: "error", message: t("views.widget.invalid_columns") });
        return;
      }
      const fields = tableRequestedFields(parsed.columns);
      const cacheKey = JSON.stringify([
        doctype,
        limit,
        order,
        merged.ok ? (merged.filters ?? "") : "!",
        fields,
      ]);
      const cached = cachedRead(tableCache, cacheKey);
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
      if (cached === undefined) {
        setState({ kind: "loading" });
      }
      void listDocuments(doctype, {
        limit,
        orderBy: `creation ${order}`,
        filters: merged.filters,
        fields,
      }).then((result) => {
        if (current !== token) {
          return;
        }
        setState(
          remember(
            tableCache,
            cacheKey,
            props.refresh,
            result.ok
              ? { kind: "ready", value: result.value }
              : { kind: "error", message: result.message },
          ),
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
        <table class="w-full min-w-[240px] border-collapse text-left text-[0.7rem]">
          <thead>
            <tr class="border-b border-border/60 text-muted-foreground">
              <For each={columns()}>
                {(column) => (
                  <th scope="col" class="py-0.5 pr-2 font-medium" title={columnLabel(column)}>
                    {columnLabel(column)}
                  </th>
                )}
              </For>
            </tr>
          </thead>
          <tbody>
            <Show
              when={state().kind === "ready" && (state() as { value: ListResult }).value.rows.length > 0}
              fallback={
                <tr>
                  <td colspan={Math.max(columns().length, 1)} class="py-1 text-muted-foreground">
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
                  return (
                    <tr class="border-b border-border/60 last:border-0">
                      <For each={columns()}>
                        {(column) => {
                          if (column.field === "name") {
                            return (
                              <td class="py-0.5 pr-2 font-medium">
                                <Show when={name !== ""} fallback={<span>—</span>}>
                                  <a
                                    class="text-primary underline-offset-2 hover:underline"
                                    href={documentHref(name)}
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
                            );
                          }
                          if (column.field === "status" || column.field === "docstatus") {
                            const status = statusOf(row);
                            return (
                              <td class="py-0.5 pr-2">
                                <Badge variant={status.variant} size="sm">
                                  {status.label}
                                </Badge>
                              </td>
                            );
                          }
                          if (column.field === "creation") {
                            const created =
                              typeof row.creation === "string"
                                ? stampAge(row.creation).exact || row.creation.slice(0, 10)
                                : "—";
                            return (
                              <td class="py-0.5 pr-2 text-muted-foreground" title={created}>
                                {created}
                              </td>
                            );
                          }
                          const text = cellText(row, column);
                          return (
                            <td class="max-w-[16rem] truncate py-0.5 pr-2" title={text}>
                              {text}
                            </td>
                          );
                        }}
                      </For>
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
