/**
 * The module names the schema declares (`GET /api/doctype/modules`).
 *
 * `User.allow_modules` stores a JSON array of these names as a visibility
 * whitelist for the Desk. The picker needs the catalogue, but a failed read
 * must not erase what the document already stores: the pure decoder returns
 * only what the body actually contains, and the caller keeps the selected
 * names visible on its own.
 *
 * The decode is separate from the request so the shape is testable without a
 * browser.
 */

import { apiGet } from "./effects";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Decode `{ modules: string[] }`; malformed parts become empty. */
export function readModuleCatalogue(body: unknown): string[] {
  if (!isRecord(body) || !Array.isArray(body.modules)) {
    return [];
  }
  const names = body.modules
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return [...new Set(names)].sort((left, right) => left.localeCompare(right));
}

/**
 * Fetch the catalogue, or `null` when the read failed.
 *
 * `null` is distinct from an empty list on purpose: the control shows a
 * warning for a refused read but not for an install that declares no modules.
 */
export async function fetchModuleNames(): Promise<string[] | null> {
  const outcome = await apiGet("/api/doctype/modules");
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return null;
  }
  return readModuleCatalogue(outcome.body);
}
