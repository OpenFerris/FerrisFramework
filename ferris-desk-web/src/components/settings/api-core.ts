/**
 * Settings HTTP primitives: the plumbing `./api` (the facade) and its modules
 * share.
 *
 * Everything here goes through `lib/effects.ts` (`apiGet`/`apiRequest`), so the
 * session's CSRF token, the 401 observer and the "server's own message"
 * contract are shared with the rest of the Desk. Nothing in this module
 * invents a default when the server refuses: failures carry the response's
 * message verbatim, ready for a `role="alert"`.
 *
 * The screens keep importing `Outcome`, `getJson` and `mutate` from `./api`,
 * which re-exports them; `isRecord`/`text` stay internal to the Settings split.
 */

import type { JsonValue } from "@/types/bridge";

import { apiGet, apiRequest, errorText, type FetchOutcome, type FetchSuccess } from "@/lib/effects";

/** A settings read/write: the parsed value, or the server's refusal verbatim. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; message: string };

function isSuccess(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

/** The only body shape the Settings parsers accept. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A field that must be a string: anything else reads as absent. */
export function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function requestFailed<T>(outcome: FetchOutcome, fallback: string): Outcome<T> {
  return { ok: false, message: errorText(outcome, fallback) };
}

/** Shared by the security endpoints in `security-api.ts`. */
export async function getJson(path: string, fallback: string): Promise<Outcome<unknown>> {
  const outcome = await apiGet(path);
  if (!isSuccess(outcome)) {
    return requestFailed(outcome, fallback);
  }
  return { ok: true, value: outcome.body };
}

/** Shared by the security endpoints in `security-api.ts`. */
export async function mutate(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: JsonValue | null,
  fallback: string,
): Promise<Outcome<unknown>> {
  const outcome = await apiRequest({ method, path, body });
  if (!isSuccess(outcome)) {
    return requestFailed(outcome, fallback);
  }
  return { ok: true, value: outcome.body };
}
