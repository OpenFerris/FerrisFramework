/**
 * Dashboard I/O: the endpoints the board, the palette and the native widgets
 * read. Every request goes through `lib/effects.ts` — this module never calls
 * `fetch` directly, and it never invents a response.
 *
 * The shapes and paths are `ferris-api`'s:
 *   GET|PUT|DELETE /api/dashboard-layout/{owner}/{dashboard}
 *   GET|PUT         /api/dashboard-layout/doc/{doctype}/{name}
 *   GET|PUT         /api/dashboard-settings
 *   GET             /api/ui-extensions
 *   POST            /api/resource/{doctype}/list
 *
 * There is no `/api/dashboards` route in the server: the dashboard catalogue
 * is the `dashboards` half of `/api/ui-extensions` (see `ferris-api/src/ui.rs`).
 */

import type { JsonValue } from "@bindings/serde_json/JsonValue";
import { pathSegment } from "@/app/routing";
import { t } from "@/app/text";
import { apiGet, apiRequest, errorText, type FetchOutcome, type FetchSuccess } from "@/lib/effects";
import {
  parseDashboardLayout,
  parseDashboardSettings,
  parseUiFeed,
  type DashboardConfig,
  type DashboardLayout,
  type DashboardSettings,
  type DashboardStyle,
  type UiFeed,
  type WidgetInstance,
} from "@/lib/dashboard";

export type LoadResult<T> = { ok: true; value: T } | { ok: false; message: string };

export type LayoutTarget =
  | { kind: "app"; owner: string; id: string }
  | { kind: "document"; doctype: string; name: string };

/** The endpoint one target is read from and written to. */
export function layoutPath(target: LayoutTarget): string {
  if (target.kind === "app") {
    return `/api/dashboard-layout/${pathSegment(target.owner)}/${pathSegment(target.id)}`;
  }
  return `/api/dashboard-layout/doc/${pathSegment(target.doctype)}/${pathSegment(target.name)}`;
}

function failure(outcome: FetchOutcome, fallback: string): LoadResult<never> {
  return { ok: false, message: errorText(outcome, fallback) };
}

function succeeded(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

/** The effective layout: the saved override, else the app's declared seed. */
export async function fetchLayout(target: LayoutTarget): Promise<LoadResult<DashboardLayout>> {
  const outcome = await apiGet(layoutPath(target));
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.dashboard.load_layout_failed"));
  }
  const layout = parseDashboardLayout(outcome.body);
  return layout === null
    ? { ok: false, message: t("views.dashboard.invalid_layout") }
    : { ok: true, value: layout };
}

/** Save the whole board (widgets + configuration); answer what the server stored. */
export async function saveLayout(
  target: LayoutTarget,
  widgets: WidgetInstance[],
  config: DashboardConfig,
): Promise<LoadResult<DashboardLayout>> {
  const body = { widgets, config } as unknown as JsonValue;
  const outcome = await apiRequest({ method: "PUT", path: layoutPath(target), body });
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.dashboard.save_layout_failed"));
  }
  const layout = parseDashboardLayout(outcome.body);
  return layout === null
    ? { ok: false, message: t("views.dashboard.invalid_saved_layout") }
    : { ok: true, value: layout };
}

/** Drop the saved override; only an app dashboard has one. */
export async function restoreLayout(target: LayoutTarget): Promise<LoadResult<DashboardLayout>> {
  const outcome = await apiRequest({ method: "DELETE", path: layoutPath(target), body: null });
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.dashboard.restore_failed"));
  }
  const layout = parseDashboardLayout(outcome.body);
  return layout === null
    ? { ok: false, message: t("views.dashboard.invalid_restored_layout") }
    : { ok: true, value: layout };
}

/** The Desk's global board style and whether the caller may edit it. */
export async function fetchSettings(): Promise<LoadResult<DashboardSettings>> {
  const outcome = await apiGet("/api/dashboard-settings");
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.dashboard.load_settings_failed"));
  }
  return { ok: true, value: parseDashboardSettings(outcome.body) };
}

export async function saveSettings(style: DashboardStyle): Promise<LoadResult<DashboardSettings>> {
  const body = { style } as unknown as JsonValue;
  const outcome = await apiRequest({ method: "PUT", path: "/api/dashboard-settings", body });
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.dashboard.save_settings_failed"));
  }
  return { ok: true, value: parseDashboardSettings(outcome.body) };
}

/** `GET /api/ui-extensions`: dashboards, widget definitions and slots. */
export async function fetchFeed(): Promise<LoadResult<UiFeed>> {
  const outcome = await apiGet("/api/ui-extensions");
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.dashboard.load_extensions_failed"));
  }
  const feed = parseUiFeed(outcome.body);
  return feed === null
    ? { ok: false, message: t("views.dashboard.invalid_feed") }
    : { ok: true, value: feed };
}

export interface ListOptions {
  limitStart?: number;
  limit?: number;
  orderBy?: string;
  fields?: string[];
  filters?: string;
  search?: string;
}

export interface ListResult {
  rows: Record<string, unknown>[];
  total: number;
}

/**
 * The `docstatus` structural filter the list engine parses; `"all"`/empty
 * means no filter. Same tuple shape `ListQuery::to_list_params` emits.
 */
export function docstatusFilter(docstatus: string | undefined): string | undefined {
  if (docstatus === undefined || docstatus === "" || docstatus === "all") {
    return undefined;
  }
  return JSON.stringify([["docstatus", "equals", docstatus, false]]);
}

/** One list page, as the `host.*` widgets read it. */
export async function listDocuments(
  doctype: string,
  options: ListOptions = {},
): Promise<LoadResult<ListResult>> {
  const clean = doctype.trim();
  if (clean === "") {
    return { ok: false, message: t("views.dashboard.no_doctype") };
  }
  const body = {
    limit_start: options.limitStart ?? 0,
    limit_page_length: options.limit ?? 1,
    filters: options.filters ?? null,
    order_by: options.orderBy ?? null,
    fields: options.fields ?? null,
    search: options.search ?? null,
  } as unknown as JsonValue;
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${pathSegment(clean)}/list`,
    body,
  });
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.common.load_failed", [["name", clean]]));
  }
  const value = outcome.body;
  if (value === null || typeof value !== "object" || !Array.isArray((value as { data?: unknown }).data)) {
    return { ok: false, message: t("views.dashboard.unexpected_list_body", [["doctype", clean]]) };
  }
  const candidate = value as { data: unknown[]; total?: unknown };
  return {
    ok: true,
    value: {
      rows: candidate.data.filter(
        (row): row is Record<string, unknown> =>
          row !== null && typeof row === "object" && !Array.isArray(row),
      ),
      total: typeof candidate.total === "number" ? candidate.total : candidate.data.length,
    },
  };
}
