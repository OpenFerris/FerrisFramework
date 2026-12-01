/**
 * Settings -> Security: the account self-service reads and writes.
 *
 * The MFA flow and the global sign-out already live in `./api`; this module
 * adds the three screens added with the account endpoints:
 *
 *   GET    /api/auth/sessions                the caller's live sessions
 *   DELETE /api/auth/sessions/{id}           revoke one handle
 *   POST   /api/auth/password                current password + new password
 *   GET    /api/auth/password-policy         the configured score floor (read-only)
 *   GET    /api/auth/api-keys                the caller's usable keys
 *   POST   /api/auth/api-keys                issue one, secret shown once
 *   DELETE /api/auth/api-keys/{id}           revoke one key
 *
 * Everything travels through `lib/effects.ts` (`getJson`/`mutate` in `./api`),
 * so the CSRF token, the 401 observer and the "server's own message" contract
 * are identical to every other settings write. A refusal is returned verbatim;
 * nothing here invents a row when an endpoint fails.
 *
 * `id` on a session is an opaque handle, not a cookie, and is only ever used as
 * a path segment. The API-key secret exists in the `CreatedApiKey` value the
 * one-time dialog owns; the list response never carries it.
 */

import { pathSegment } from "@/app/routing";
import { t } from "@/app/text";
import type { JsonValue } from "@/types/bridge";

import { getJson, mutate, type Outcome } from "./api";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A trimmed string, or `null` for absent/blank fields. */
function optionalText(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/* -------------------------------------------------------------------------- */
/* Sessions                                                                    */
/* -------------------------------------------------------------------------- */

export interface ActiveSession {
  /** Opaque handle for `DELETE`; never the session cookie. */
  id: string;
  created_at: string | null;
  last_seen_at: string | null;
  ip: string | null;
  user_agent: string | null;
  current: boolean;
}

function parseSessions(value: unknown): ActiveSession[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const sessions: ActiveSession[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = text(entry.id).trim();
    if (id === "") {
      continue;
    }
    sessions.push({
      id,
      created_at: optionalText(entry.created_at),
      last_seen_at: optionalText(entry.last_seen_at),
      ip: optionalText(entry.ip),
      user_agent: optionalText(entry.user_agent),
      current: entry.current === true,
    });
  }
  // The current session is the anchor the screen reads first; the server
  // already sends the rest by most-recent activity.
  return sessions.sort((left, right) => Number(right.current) - Number(left.current));
}

/** `GET /api/auth/sessions` — the account's live sessions. */
export async function fetchActiveSessions(): Promise<Outcome<ActiveSession[]>> {
  const result = await getJson(
    "/api/auth/sessions",
    t("views.security.error_sessions"),
  );
  if (!result.ok) {
    return result;
  }
  if (!Array.isArray(result.value)) {
    return {
      ok: false,
      message: t("views.security.error_sessions_invalid"),
    };
  }
  return { ok: true, value: parseSessions(result.value) };
}

/** `DELETE /api/auth/sessions/{id}` — revoke one of the caller's sessions. */
export async function revokeActiveSession(id: string): Promise<Outcome<null>> {
  const result = await mutate(
    "DELETE",
    `/api/auth/sessions/${pathSegment(id)}`,
    null,
    t("views.security.error_revoke_session"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/* -------------------------------------------------------------------------- */
/* Password                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * `POST /api/auth/password`.
 *
 * The server re-stamps the current session and invalidates the others, so a
 * success means the other rows are gone and the list must be read again.
 */
export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<Outcome<null>> {
  const result = await mutate(
    "POST",
    "/api/auth/password",
    {
      current_password: currentPassword,
      new_password: newPassword,
    },
    t("views.security.error_password"),
  );
  return result.ok ? { ok: true, value: null } : result;
}

/* -------------------------------------------------------------------------- */
/* Password policy                                                             */
/* -------------------------------------------------------------------------- */

export interface PasswordPolicy {
  /** The configured `[auth] password_min_score` floor. */
  min_score: number;
  /** The top of the server's score scale (currently 4). */
  max_score: number;
}

function score(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.trunc(value))
    : fallback;
}

/**
 * `GET /api/auth/password-policy` — the active policy, read-only.
 *
 * The value comes from `[auth] password_min_score` in the server's
 * configuration; the screen explains it and deliberately offers no editor.
 */
export async function fetchPasswordPolicy(): Promise<Outcome<PasswordPolicy>> {
  const result = await getJson(
    "/api/auth/password-policy",
    t("views.security.error_password_policy"),
  );
  if (!result.ok) {
    return result;
  }
  if (!isRecord(result.value)) {
    return { ok: false, message: t("views.security.error_password_policy") };
  }
  const maxScore = Math.max(1, score(result.value.max_score, 4));
  return {
    ok: true,
    value: {
      min_score: Math.min(maxScore, score(result.value.min_score, 0)),
      max_score: maxScore,
    },
  };
}

/* -------------------------------------------------------------------------- */
/* API keys                                                                    */
/* -------------------------------------------------------------------------- */

export interface ApiKeySummary {
  id: string;
  /** The public identifier, not the secret. */
  key: string;
  description: string | null;
  created_at: string | null;
  expires_at: string | null;
  last_used_at: string | null;
}

export interface CreatedApiKey {
  id: string;
  key: string;
  /** Returned once by `POST`; the dialog is the only owner of this value. */
  secret: string;
  expires_at: string | null;
}

function parseApiKeys(value: unknown): ApiKeySummary[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const keys: ApiKeySummary[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }
    const id = text(entry.id).trim();
    if (id === "") {
      continue;
    }
    // Revocation flips `enabled`; the list is the account's usable keys, so a
    // disabled row is not shown as if it still worked.
    if (entry.enabled === false) {
      continue;
    }
    keys.push({
      id,
      key: text(entry.key),
      description: optionalText(entry.description),
      created_at: optionalText(entry.created_at),
      expires_at: optionalText(entry.expires_at),
      last_used_at: optionalText(entry.last_used_at),
    });
  }
  return keys;
}

/** `GET /api/auth/api-keys` — the account's usable keys, never the secret. */
export async function fetchApiKeys(): Promise<Outcome<ApiKeySummary[]>> {
  const result = await getJson(
    "/api/auth/api-keys",
    t("views.security.error_api_keys"),
  );
  if (!result.ok) {
    return result;
  }
  if (!Array.isArray(result.value)) {
    return {
      ok: false,
      message: t("views.security.error_api_keys_invalid"),
    };
  }
  return { ok: true, value: parseApiKeys(result.value) };
}

/**
 * `POST /api/auth/api-keys` — issue a key.
 *
 * The backend wants an RFC 3339 `expires_at`; the date control is converted by
 * the caller (`apiKeysCard`), and an empty string means "no expiry".
 */
export async function createApiKey(
  description: string,
  expiresAt: string,
): Promise<Outcome<CreatedApiKey>> {
  const body: { [key: string]: JsonValue } = {};
  const label = description.trim();
  if (label !== "") {
    body.description = label;
  }
  const expiry = expiresAt.trim();
  if (expiry !== "") {
    body.expires_at = expiry;
  }
  const result = await mutate(
    "POST",
    "/api/auth/api-keys",
    body,
    t("views.security.error_create_api_key"),
  );
  if (!result.ok) {
    return result;
  }
  if (!isRecord(result.value)) {
    return { ok: false, message: t("views.security.error_create_api_key") };
  }
  const id = text(result.value.id).trim();
  const secret = text(result.value.secret);
  if (id === "" || secret === "") {
    return { ok: false, message: t("views.security.error_create_api_key") };
  }
  return {
    ok: true,
    value: {
      id,
      key: text(result.value.key),
      secret,
      expires_at: optionalText(result.value.expires_at),
    },
  };
}

/** `DELETE /api/auth/api-keys/{id}` — revoke one of the caller's keys. */
export async function revokeApiKey(id: string): Promise<Outcome<null>> {
  const result = await mutate(
    "DELETE",
    `/api/auth/api-keys/${pathSegment(id)}`,
    null,
    t("views.security.error_revoke_api_key"),
  );
  return result.ok ? { ok: true, value: null } : result;
}
