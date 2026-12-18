/**
 * The document version history: typed client and diff helpers.
 *
 * The server already records one `tab_version` snapshot per write and exposes
 * it as
 *
 *   GET  /api/resource/{doctype}/{name}/versions
 *   POST /api/resource/{doctype}/{name}/versions/{version}/restore
 *
 * (`FerrisCore/ferris-api/src/router/versions.rs`). This module owns the wire
 * shapes, the defensive parsing and the pure diff used by `VersionHistory`:
 * the server already computes each version's readable changes, but the Desk
 * also needs to compare two snapshots itself (and to test that comparison),
 * so the rule for "which fields are a user edit" lives here as well as in the
 * response.
 *
 * A restore is a write on the document, so it goes through `apiRequest` like
 * every other mutation (CSRF header included). Nothing here applies a snapshot
 * on the client: the server's `DocStore::update` is the only write path.
 */

import type { JsonValue } from "@bindings/serde_json/JsonValue";

import { apiGet, apiRequest, type FetchOutcome } from "./effects";

/**
 * The engine-owned columns that always move on a save and are never a user
 * edit. Mirrors `ferris_document::SYSTEM_FIELDS` plus `name`/`docstatus`, the
 * same set the server filters before diffing or restoring.
 */
export const SYSTEM_FIELDS: ReadonlySet<string> = new Set([
  "name",
  "owner",
  "docstatus",
  "creation",
  "modified",
  "modified_by",
  "amended_from",
  "workflow_state",
  "idx",
  "parent",
  "parenttype",
  "parentfield",
]);

/** The stored `tab_version.change_type` spelling (serde's variant name). */
export type VersionChangeType =
  | "Create"
  | "Update"
  | "Submit"
  | "Cancel"
  | "Amend"
  | "Delete"
  | "Restore";

interface VersionFieldDiff {
  field: string;
  old: JsonValue;
  new: JsonValue;
}

export interface VersionEntry {
  version: number;
  changedBy: string;
  /** The server's display label; the id remains the fallback/tooltip. */
  changedByLabel?: string;
  /** RFC 3339, as stored. */
  changedAt: string;
  changeType: VersionChangeType;
  comment: string | null;
  changedFields: string[];
  changes: VersionFieldDiff[];
}

export interface VersionHistory {
  doctype: string;
  name: string;
  /** Newest first, as the endpoint answers. */
  versions: VersionEntry[];
  canWrite: boolean;
  /** A stable reason code (`permission_denied`) when `canWrite` is false. */
  writeBlocked: string | null;
}

interface RestoreResult {
  restoredVersion: number;
  /** The new tip the restore itself recorded. */
  version: number;
}

/* -------------------------------------------------------------------------- */
/* Parsing                                                                    */
/* -------------------------------------------------------------------------- */

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function flag(value: unknown): boolean {
  return value === true;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Coerce an unknown JSON node into the binding's `JsonValue` union. */
function jsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(jsonValue);
  }
  if (typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = jsonValue(item);
    }
    return out;
  }
  return null;
}

const CHANGE_TYPES: ReadonlySet<string> = new Set([
  "Create",
  "Update",
  "Submit",
  "Cancel",
  "Amend",
  "Delete",
  "Restore",
]);

function parseChange(value: unknown): VersionFieldDiff | null {
  const item = record(value);
  if (item === null) {
    return null;
  }
  const field = text(item["field"]);
  if (field === "") {
    return null;
  }
  return { field, old: jsonValue(item["old"]), new: jsonValue(item["new"]) };
}

function parseEntry(value: unknown): VersionEntry | null {
  const item = record(value);
  if (item === null) {
    return null;
  }
  const version = item["version"];
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return null;
  }
  const rawType = text(item["change_type"]);
  return {
    version,
    changedBy: text(item["changed_by"]),
    changedByLabel: text(item["changed_by_label"]),
    changedAt: text(item["changed_at"]),
    changeType: (CHANGE_TYPES.has(rawType) ? rawType : "Update") as VersionChangeType,
    comment: typeof item["comment"] === "string" ? item["comment"] : null,
    changedFields: list(item["changed_fields"]).filter(
      (field): field is string => typeof field === "string",
    ),
    changes: list(item["changes"]).flatMap((change) => {
      const parsed = parseChange(change);
      return parsed === null ? [] : [parsed];
    }),
  };
}

/** Parse `GET …/versions`; `null` when the envelope is not a history. */
export function parseVersionHistory(body: unknown): VersionHistory | null {
  const envelope = record(body);
  if (envelope === null || !Array.isArray(envelope["versions"])) {
    return null;
  }
  return {
    doctype: text(envelope["doctype"]),
    name: text(envelope["name"]),
    versions: list(envelope["versions"]).flatMap((entry) => {
      const parsed = parseEntry(entry);
      return parsed === null ? [] : [parsed];
    }),
    canWrite: flag(envelope["can_write"]),
    writeBlocked:
      typeof envelope["write_blocked"] === "string" ? envelope["write_blocked"] : null,
  };
}

/** Parse `POST …/versions/{version}/restore`; `null` on an unexpected body. */
export function parseRestoreResult(body: unknown): RestoreResult | null {
  const envelope = record(body);
  if (envelope === null) {
    return null;
  }
  const restored = envelope["restored_version"];
  const version = envelope["version"];
  if (typeof restored !== "number" || typeof version !== "number") {
    return null;
  }
  return { restoredVersion: restored, version };
}

/* -------------------------------------------------------------------------- */
/* Diff                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The per-field before/after of two document snapshots.
 *
 * System fields are ignored on **both** sides (they change on every save and
 * would otherwise make every version look like it touched everything), and the
 * result is sorted by field name so the table is stable between renders.
 */
export function diffSnapshots(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): VersionFieldDiff[] {
  const previous = before ?? {};
  const fields = new Set([...Object.keys(previous), ...Object.keys(after)]);
  const names = [...fields].filter((field) => !SYSTEM_FIELDS.has(field)).sort();
  return names.flatMap((field) => {
    const old = jsonValue(previous[field]);
    const next = jsonValue(after[field]);
    return sameJson(old, next) ? [] : [{ field, old, new: next }];
  });
}

/**
 * Structural equality for two parsed JSON values.
 *
 * `JSON.stringify` is not a comparison: two snapshots of the same object can
 * list their keys in a different order, and the diff would then report a change
 * that never happened.
 */
export function sameJson(left: JsonValue, right: JsonValue): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => {
        const other = right[index];
        return other !== undefined && sameJson(value, other);
      })
    );
  }
  if (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object" &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key) => {
        const other = right[key];
        const value = left[key];
        return value !== undefined && other !== undefined && sameJson(value, other);
      })
    );
  }
  return false;
}


/**
 * One value as the diff table prints it.
 *
 * `null`/missing reads as an empty cell (the caller supplies its own "empty"
 * wording), a string is shown verbatim, and a structured value is compact JSON.
 * Long values are truncated on a character boundary; the full value stays
 * available to the caller through the entry itself.
 */
export function formatDiffValue(value: JsonValue, maxLength = 160): string {
  const rendered =
    value === null
      ? ""
      : typeof value === "string"
        ? value
        : typeof value === "boolean" || typeof value === "number"
          ? String(value)
          : JSON.stringify(value);
  if (maxLength <= 0 || rendered.length <= maxLength) {
    return rendered;
  }
  return `${rendered.slice(0, maxLength)}…`;
}

/**
 * The readable one-line form of a change, used by tests and by the expanded
 * "copy the diff" affordance: `title: old → new`.
 */
export function formatFieldDiff(diff: VersionFieldDiff): string {
  return `${diff.field}: ${formatDiffValue(diff.old)} → ${formatDiffValue(diff.new)}`;
}

/** The whole change set as lines, one per field. */
export function formatDiff(changes: VersionFieldDiff[]): string[] {
  return changes.map(formatFieldDiff);
}

/* -------------------------------------------------------------------------- */
/* HTTP                                                                       */
/* -------------------------------------------------------------------------- */

function serverMessage(outcome: FetchOutcome): string | null {
  if (!outcome.ok) {
    return outcome.message;
  }
  const body = outcome.body;
  if (body !== null && typeof body === "object" && "message" in body) {
    const message = (body as { message?: unknown }).message;
    if (typeof message === "string" && message.trim() !== "") {
      return message;
    }
  }
  if (typeof body === "string" && body.trim() !== "") {
    return body;
  }
  return null;
}

type VersionsLoad =
  | { kind: "loaded"; history: VersionHistory }
  | { kind: "missing" }
  | { kind: "failed"; status: number; message: string | null };

/**
 * Read the version history of one document.
 *
 * `missing` is a normal outcome (the document was deleted while the form was
 * open); every other failure keeps the server's own message so the dialog can
 * explain it. A malformed body is a failure, never an empty history that would
 * read as "this document was never edited".
 */
export async function fetchVersions(doctype: string, name: string): Promise<VersionsLoad> {
  const cleanDoctype = doctype.trim();
  const cleanName = name.trim();
  if (cleanDoctype === "" || cleanName === "") {
    return { kind: "failed", status: 0, message: null };
  }
  const outcome = await apiGet(
    `/api/resource/${encodeURIComponent(cleanDoctype)}/${encodeURIComponent(cleanName)}/versions`,
  );
  if (!outcome.ok) {
    return { kind: "failed", status: 0, message: outcome.message };
  }
  if (outcome.status === 404) {
    return { kind: "missing" };
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    return { kind: "failed", status: outcome.status, message: serverMessage(outcome) };
  }
  const history = parseVersionHistory(outcome.body);
  if (history === null) {
    return { kind: "failed", status: outcome.status, message: null };
  }
  return { kind: "loaded", history };
}

type RestoreOutcome =
  | { kind: "restored"; result: RestoreResult }
  | { kind: "failed"; status: number; message: string | null };

/**
 * Ask the server to restore `version`.
 *
 * The request carries no body: the snapshot lives in `tab_version` and the
 * server filters and writes it. A client that sent the old values back would be
 * a second write path with no validation, hooks or version row.
 */
export async function restoreVersion(
  doctype: string,
  name: string,
  version: number,
): Promise<RestoreOutcome> {
  const cleanDoctype = doctype.trim();
  const cleanName = name.trim();
  if (cleanDoctype === "" || cleanName === "" || !Number.isInteger(version) || version < 1) {
    return { kind: "failed", status: 0, message: null };
  }
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/resource/${encodeURIComponent(cleanDoctype)}/${encodeURIComponent(cleanName)}/versions/${version}/restore`,
    body: null,
  });
  if (!outcome.ok) {
    return { kind: "failed", status: 0, message: outcome.message };
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    return { kind: "failed", status: outcome.status, message: serverMessage(outcome) };
  }
  const result = parseRestoreResult(outcome.body);
  if (result === null) {
    return { kind: "failed", status: outcome.status, message: null };
  }
  return { kind: "restored", result };
}
