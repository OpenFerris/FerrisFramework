/**
 * The System Console's wire contract (ADR 0009, `ferris-server/src/router/console.rs`).
 *
 * The backend already owns the safety rules: only `System Manager` or
 * `Administrator`, one read-only `SELECT`/`WITH`, a 10 000-row cap, a deadline
 * and a 10-queries-per-minute window. This module is only the transport and the
 * defensive projection — it never executes SQL itself and never calls `fetch`:
 * every request goes through `lib/effects.ts`.
 *
 *   GET  /api/console/methods  -> { methods: string[] }
 *   POST /api/console/query    -> { columns, rows, total, truncated }
 *
 * The error shape is not uniform: the role gate, the body check and the rate
 * limiter answer `{ "error": "…" }`, while the shared API error type answers
 * `{ "error": "…", "message": "…" }`. `consoleErrorText` understands both, so
 * the page can always show the server's own explanation.
 */

import { apiGet, apiRequest, type FetchOutcome } from "./effects";
import { prettify } from "./collection-meta";

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/** The roles `ferris-server/src/router/console.rs::ADMIN_ROLES` answers to. */
export function canUseConsole(roles: readonly string[]): boolean {
  return roles.includes("System Manager") || roles.includes("Administrator");
}

/** The answer of every console call: a value or the server's own message. */
export type ConsoleResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string; status: number };

/** One result column, as the report engine serializes it. */
export interface ConsoleColumn {
  fieldname: string;
  label: string;
  fieldtype: string;
}

/**
 * One cell after the defensive projection.
 *
 * The server sends the engine's JSON scalars, but a plugin column may carry a
 * nested object or array. Those become their JSON text so the table always has
 * something to paint; `null` stays `null` (the page renders it as `NULL`).
 */
export type ConsoleCell = string | number | boolean | null;

/** One result set: dynamic columns, bounded rows and the server's counters. */
export interface ConsoleQueryResult {
  columns: ConsoleColumn[];
  rows: ConsoleCell[][];
  total: number;
  truncated: boolean;
}

/* -------------------------------------------------------------------------- */
/* Calls                                                                      */
/* -------------------------------------------------------------------------- */

function isSuccess(outcome: FetchOutcome): outcome is Extract<FetchOutcome, { ok: true }> {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

type RecordValue = Record<string, unknown>;

function asRecord(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * The server's explanation, from either error shape.
 *
 * `message` wins because the shared taxonomy writes it for the caller; the
 * gate and the limiter only write `error`. A non-JSON body is used verbatim,
 * and the status is the last resort so a failure is never blank.
 */
export function consoleErrorText(outcome: FetchOutcome, fallback = "Request failed"): string {
  if (!outcome.ok) {
    return outcome.message;
  }
  const body = outcome.body;
  const record = asRecord(body);
  if (record !== null) {
    const message = text(record.message);
    if (message !== null) {
      return message;
    }
    const error = text(record.error);
    if (error !== null) {
      return error;
    }
  }
  const raw = text(body);
  if (raw !== null) {
    return raw;
  }
  return `${fallback} (HTTP ${outcome.status})`;
}

function fail(outcome: FetchOutcome, fallback: string): ConsoleResult<never> {
  return {
    ok: false,
    message: consoleErrorText(outcome, fallback),
    status: outcome.ok ? outcome.status : 0,
  };
}

/** `GET /api/console/methods` — the Rust handlers under `/api/method/*`. */
export async function fetchConsoleMethods(): Promise<ConsoleResult<string[]>> {
  const outcome = await apiGet("/api/console/methods");
  if (!isSuccess(outcome)) {
    return fail(outcome, "Could not load the console methods");
  }
  return { ok: true, value: parseConsoleMethods(outcome.body) };
}

/**
 * `POST /api/console/query` — one read-only statement.
 *
 * `limit` is optional: the server defaults to its own cap and clamps whatever
 * this sends. A non-positive or non-finite value is omitted instead of being
 * turned into a request the server can only reject.
 */
export async function runConsoleQuery(
  sql: string,
  limit?: number | null,
): Promise<ConsoleResult<ConsoleQueryResult>> {
  const body: { sql: string; limit?: number } = { sql };
  if (typeof limit === "number" && Number.isFinite(limit) && limit > 0) {
    body.limit = Math.trunc(limit);
  }
  const outcome = await apiRequest({
    method: "POST",
    path: "/api/console/query",
    body,
  });
  if (!isSuccess(outcome)) {
    return fail(outcome, "Could not run the query");
  }
  const result = parseConsoleResult(outcome.body);
  if (result === null) {
    return {
      ok: false,
      message: "The console answer is not a result set.",
      status: outcome.status,
    };
  }
  return { ok: true, value: result };
}

/* -------------------------------------------------------------------------- */
/* Parsers (pure)                                                             */
/* -------------------------------------------------------------------------- */

/** The `{ methods }` list, deduplicated and without empty/non-string entries. */
export function parseConsoleMethods(body: unknown): string[] {
  const record = asRecord(body);
  if (record === null) {
    return [];
  }
  const raw = record.methods;
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const methods: string[] = [];
  for (const entry of raw) {
    const name = text(entry);
    if (name === null || seen.has(name)) {
      continue;
    }
    seen.add(name);
    methods.push(name);
  }
  return methods;
}

function parseColumn(value: unknown, index: number): ConsoleColumn {
  const record = asRecord(value);
  const fieldname = text(record?.fieldname) ?? `column_${index + 1}`;
  const label = text(record?.label) ?? prettify(fieldname);
  const fieldtype = text(record?.fieldtype) ?? "";
  return { fieldname, label, fieldtype };
}

function parseCell(value: unknown): ConsoleCell {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "object") {
    try {
      return JSON.stringify(value) ?? "null";
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function parseRow(value: unknown): ConsoleCell[] | null {
  return Array.isArray(value) ? value.map(parseCell) : null;
}

/**
 * A result set, with every field defaulted to a safe value.
 *
 * A body that is not an object is the only `null`: it means the answer is not
 * a result set at all, and the page must surface that as an error. A missing
 * `columns` is tolerated by deriving columns from the widest row, and `total`
 * falls back to the row count rather than claiming zero rows.
 */
export function parseConsoleResult(body: unknown): ConsoleQueryResult | null {
  const record = asRecord(body);
  if (record === null) {
    return null;
  }
  const rawRows = Array.isArray(record.rows) ? record.rows : [];
  const rows: ConsoleCell[][] = [];
  for (const raw of rawRows) {
    const row = parseRow(raw);
    if (row !== null) {
      rows.push(row);
    }
  }

  const declared = Array.isArray(record.columns)
    ? record.columns.map(parseColumn)
    : [];
  const rowWidth = rows.reduce((width, row) => Math.max(width, row.length), 0);
  const width = Math.max(declared.length, rowWidth);
  const columns: ConsoleColumn[] = Array.from({ length: width }, (_, index) => {
    return declared[index] ?? {
      fieldname: `column_${index + 1}`,
      label: prettify(`column_${index + 1}`),
      fieldtype: "",
    };
  });

  const normalized = rows.map((row) =>
    Array.from({ length: width }, (_, index) => row[index] ?? null),
  );

  const declaredTotal = record.total;
  const total =
    typeof declaredTotal === "number" && Number.isFinite(declaredTotal) && declaredTotal >= 0
      ? Math.trunc(declaredTotal)
      : normalized.length;

  return {
    columns,
    rows: normalized,
    total,
    truncated: record.truncated === true,
  };
}

/**
 * Insert a method name into the editor without rewriting what is already there.
 *
 * The console is a text surface: "insert" appends the registered name, which is
 * what a caller then copies into an API request or a note. It never wraps the
 * name in SQL the server does not understand.
 */
export function appendMethod(sql: string, method: string): string {
  const name = method.trim();
  if (name === "") {
    return sql;
  }
  const current = sql.replace(/\s+$/u, "");
  return current === "" ? name : `${current}\n${name}`;
}
