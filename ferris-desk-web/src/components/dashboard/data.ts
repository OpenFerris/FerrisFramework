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
  mobileWidgets: WidgetInstance[],
  config: DashboardConfig,
): Promise<LoadResult<DashboardLayout>> {
  const body = { widgets, mobile_widgets: mobileWidgets, config } as unknown as JsonValue;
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

/** One structural filter row: `[field, operator, value, or]`. */
export type FilterTuple = [string, string, string, boolean];

function filterText(value: unknown): string | null {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry)).join(",");
  }
  if (value === null || value === undefined) {
    return null;
  }
  return JSON.stringify(value);
}

/**
 * Parse the `filters` parameter of a host widget.
 *
 * Three shapes are accepted so a dashboard can use the same value a list view
 * or a workspace link stores: the structural `[[field, op, value, or?], …]`
 * string, a list of `{field, op, value, or}` objects, or a simple
 * `{field: value}` map (equality). Blank/`null` means no filter.
 */
export function parseFilterRows(
  raw: string | undefined | null,
): { ok: true; rows: FilterTuple[] } | { ok: false } {
  const text = (raw ?? "").trim();
  if (text === "" || text === "null") {
    return { ok: true, rows: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (parsed === null) {
    return { ok: true, rows: [] };
  }
  if (Array.isArray(parsed)) {
    const rows: FilterTuple[] = [];
    for (const entry of parsed) {
      let field = "";
      let op = "equals";
      let value: string | null = null;
      let or = false;
      if (Array.isArray(entry)) {
        if (typeof entry[0] === "string") {
          field = entry[0].trim();
        }
        if (typeof entry[1] === "string" && entry[1].trim() !== "") {
          op = entry[1].trim().toLowerCase();
        }
        value = filterText(entry[2]);
        or = entry[3] === true;
      } else if (entry !== null && typeof entry === "object") {
        const record = entry as Record<string, unknown>;
        if (typeof record.field === "string") {
          field = record.field.trim();
        }
        if (typeof record.op === "string" && record.op.trim() !== "") {
          op = record.op.trim().toLowerCase();
        }
        value = filterText(record.value);
        or = record.or === true;
      }
      if (field === "" || value === null) {
        continue;
      }
      rows.push([field, op, value, or]);
    }
    return { ok: true, rows };
  }
  if (typeof parsed === "object") {
    const rows: FilterTuple[] = [];
    for (const [field, value] of Object.entries(parsed as Record<string, unknown>)) {
      const key = field.trim();
      const textValue = filterText(value);
      if (key !== "" && textValue !== null) {
        rows.push([key, "equals", textValue, false]);
      }
    }
    return { ok: true, rows };
  }
  return { ok: false };
}

/**
 * The wire value of one DocType lifecycle state.
 *
 * `docstatus` is stored as a word (`draft`/`submitted`/`cancelled`) by the
 * engine, never as the smallint column: sending `"0"`/`"1"` matched no row.
 * Legacy saved widgets may still carry those ranks, so both spellings map to
 * the word the engine compares.
 */
export function docstatusWord(raw: string | undefined | null): string | undefined {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "0":
    case "draft":
      return "draft";
    case "1":
    case "submitted":
      return "submitted";
    case "2":
    case "cancelled":
    case "canceled":
      return "cancelled";
    default:
      return undefined;
  }
}

/** The `docstatus` structural filter in the engine's word vocabulary. */
export function docstatusFilter(docstatus: string | undefined): string | undefined {
  const word = docstatusWord(docstatus);
  return word === undefined
    ? undefined
    : JSON.stringify([["docstatus", "equals", word, false]]);
}

/**
 * Merge a widget's `filters` JSON with its `docstatus` parameter into one
 * canonical structural filter string.
 */
export function widgetFilters(
  filtersRaw: string | undefined | null,
  docstatus?: string | undefined | null,
): { ok: true; filters: string | undefined } | { ok: false } {
  const parsed = parseFilterRows(filtersRaw);
  if (!parsed.ok) {
    return { ok: false };
  }
  const rows = parsed.rows.slice();
  const status = docstatusWord(docstatus);
  if (status !== undefined) {
    rows.push(["docstatus", "equals", status, false]);
  }
  return { ok: true, filters: rows.length > 0 ? JSON.stringify(rows) : undefined };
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

/** One legacy (ungrouped) aggregate answer. */
export interface AggregateValueResult {
  value: JsonValue | null;
  count: number;
  total: number;
  truncated: boolean;
}

export interface AggregateOptions {
  operation: "count" | "sum" | "avg" | "min" | "max";
  field?: string;
  filters?: string;
  search?: string;
  limit?: number;
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `POST /api/resource/{doctype}/aggregate` — one count/sum/avg/min/max. */
export async function aggregateDocuments(
  doctype: string,
  options: AggregateOptions,
): Promise<LoadResult<AggregateValueResult>> {
  const clean = doctype.trim();
  if (clean === "") {
    return { ok: false, message: t("views.dashboard.no_doctype") };
  }
  const body = {
    operation: options.operation,
    field: options.field ?? null,
    filters: options.filters ?? null,
    search: options.search ?? null,
    limit: options.limit ?? null,
  } as unknown as JsonValue;
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${pathSegment(clean)}/aggregate`,
    body,
  });
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.common.load_failed", [["name", clean]]));
  }
  if (!isRecordValue(outcome.body)) {
    return {
      ok: false,
      message: t("views.dashboard.unexpected_list_body", [["doctype", clean]]),
    };
  }
  const bodyValue = outcome.body as Record<string, unknown>;
  return {
    ok: true,
    value: {
      value: (bodyValue.value ?? null) as JsonValue | null,
      count: typeof bodyValue.count === "number" ? bodyValue.count : 0,
      total: typeof bodyValue.total === "number" ? bodyValue.total : 0,
      truncated: bodyValue.truncated === true,
    },
  };
}

export interface AggregateGroupSpec {
  func: "count" | "sum" | "avg" | "min" | "max";
  field?: string;
  alias: string;
}

export interface AggregateGroupOptions {
  groupBy: string[];
  aggregates: AggregateGroupSpec[];
  filters?: string;
  limit?: number;
}

export interface AggregateGroupResult {
  rows: Array<Record<string, unknown>>;
  total: number;
  truncated: boolean;
}

/** `POST /api/resource/{doctype}/aggregate` — grouped by one or more fields. */
export async function aggregateGroupedDocuments(
  doctype: string,
  options: AggregateGroupOptions,
): Promise<LoadResult<AggregateGroupResult>> {
  const clean = doctype.trim();
  if (clean === "") {
    return { ok: false, message: t("views.dashboard.no_doctype") };
  }
  const body = {
    group_by: options.groupBy,
    aggregates: options.aggregates.map((aggregate) => ({
      func: aggregate.func,
      field: aggregate.field ?? null,
      alias: aggregate.alias,
    })),
    filters: options.filters ?? null,
    limit: options.limit ?? null,
  } as unknown as JsonValue;
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${pathSegment(clean)}/aggregate`,
    body,
  });
  if (!succeeded(outcome)) {
    return failure(outcome, t("views.common.load_failed", [["name", clean]]));
  }
  if (!isRecordValue(outcome.body) || !Array.isArray(outcome.body.rows)) {
    return {
      ok: false,
      message: t("views.dashboard.unexpected_list_body", [["doctype", clean]]),
    };
  }
  const rows = outcome.body.rows.filter(isRecordValue);
  return {
    ok: true,
    value: {
      rows,
      total: typeof outcome.body.total === "number" ? outcome.body.total : rows.length,
      truncated: outcome.body.truncated === true,
    },
  };
}
