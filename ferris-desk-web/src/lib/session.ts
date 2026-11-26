/**
 * Session, login and language endpoints.
 *
 * This module owns the paths and the wire decoding; `src/app/session.tsx` owns
 * the reactive state, the auth guard and the 401 behaviour. Keeping the two
 * apart means the login page and the relogin dialog share exactly one
 * implementation of `POST /api/auth/login` (including the MFA branch).
 *
 * Endpoints (see `FerrisCore/ferris-api/src/session.rs` and
 * `router/routes.rs`):
 *
 *   GET  /api/auth/session        -> WebUser | 401
 *   POST /api/auth/login          -> WebUser | { mfa_required, challenge }
 *   POST /api/auth/mfa/verify     -> WebUser
 *   POST /api/auth/logout         -> 204
 *   PUT  /api/auth/language       -> { language }
 *   GET  /api/oauth/providers     -> { providers: string[] }
 *   GET  /api/site-settings       -> SiteSettings
 *   GET  /api/i18n                -> { default, supported }
 */

import { apiRequest, type FetchOutcome } from "./effects";
import { clearUserCache } from "./users";
import {
  parseOauthProviders,
  parseSiteSettings,
  parseWebUser,
  type SiteSettings,
  type WebUser,
} from "@/app/types";

export type SessionProbe =
  | { kind: "authenticated"; user: WebUser }
  | { kind: "anonymous" }
  | { kind: "offline"; message: string };

export type LoginResult =
  | { kind: "signed_in"; user: WebUser }
  | { kind: "mfa_required"; challenge: string }
  | { kind: "failed"; message: string; status: number };

export interface LocalePolicy {
  default: string;
  supported: string[];
}

function isSuccess(outcome: FetchOutcome): boolean {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

/** The API's human message, falling back to the status and the raw body. */
export function outcomeMessage(outcome: FetchOutcome): string {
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
  return `HTTP ${outcome.status}`;
}

/** `GET /api/auth/session`: who is signed in, or why the probe could not say. */
export async function probeSession(): Promise<SessionProbe> {
  const outcome = await apiRequest({ method: "GET", path: "/api/auth/session", body: null });
  if (!outcome.ok) {
    return { kind: "offline", message: outcome.message };
  }
  if (outcome.status === 401 || outcome.status === 204) {
    return { kind: "anonymous" };
  }
  if (!isSuccess(outcome)) {
    return { kind: "offline", message: outcomeMessage(outcome) };
  }
  const user = parseWebUser(outcome.body);
  if (user === null) {
    return { kind: "offline", message: "The session response is not a user." };
  }
  return { kind: "authenticated", user };
}

/** `POST /api/auth/login`, including the MFA challenge branch. */
export async function login(username: string, password: string): Promise<LoginResult> {
  const outcome = await apiRequest({
    method: "POST",
    path: "/api/auth/login",
    body: { username, password },
  });

  if (!outcome.ok) {
    return { kind: "failed", message: outcome.message, status: 0 };
  }
  if (!isSuccess(outcome)) {
    return { kind: "failed", message: outcomeMessage(outcome), status: outcome.status };
  }

  const body = outcome.body;
  if (body !== null && typeof body === "object") {
    const candidate = body as { mfa_required?: unknown; challenge?: unknown };
    if (candidate.mfa_required === true) {
      return {
        kind: "mfa_required",
        challenge: typeof candidate.challenge === "string" ? candidate.challenge : "",
      };
    }
  }

  const user = parseWebUser(body);
  if (user === null) {
    return {
      kind: "failed",
      message: "The sign-in response is not a user.",
      status: outcome.status,
    };
  }
  return { kind: "signed_in", user };
}

/** `POST /api/auth/mfa/verify`: complete the second factor. */
export async function verifyMfa(
  challenge: string,
  code: string,
): Promise<{ user: WebUser } | { message: string; status: number }> {
  const outcome = await apiRequest({
    method: "POST",
    path: "/api/auth/mfa/verify",
    body: { challenge, code },
  });
  if (!outcome.ok) {
    return { message: outcome.message, status: 0 };
  }
  if (!isSuccess(outcome)) {
    return { message: outcomeMessage(outcome), status: outcome.status };
  }
  const user = parseWebUser(outcome.body);
  if (user === null) {
    return { message: "The sign-in response is not a user.", status: outcome.status };
  }
  return { user };
}

/**
 * `POST /api/auth/logout`.
 *
 * A failure is not fatal: the Desk clears its own identity and lands on
 * `/login` either way, exactly like `desk/user_menu.rs::logout_callback`.
 */
export async function logout(): Promise<void> {
  await apiRequest({ method: "POST", path: "/api/auth/logout", body: {} });
  // Names resolved for this session must not answer the next one.
  clearUserCache();
}

/**
 * `PUT /api/auth/language` — persist the account's locale.
 *
 * The server applies it on the next render, so the caller reloads the page
 * (the same behaviour as `desk/language_picker.rs`).
 */
export async function setLanguage(language: string): Promise<{ ok: true } | { error: string }> {
  const outcome = await apiRequest({
    method: "PUT",
    path: "/api/auth/language",
    body: { language },
  });
  if (!isSuccess(outcome)) {
    return { error: outcomeMessage(outcome) };
  }
  return { ok: true };
}

/** `GET /api/oauth/providers`; empty when the surface is not mounted. */
export async function fetchOauthProviders(): Promise<string[]> {
  const outcome = await apiRequest({ method: "GET", path: "/api/oauth/providers", body: null });
  if (!outcome.ok || !isSuccess(outcome)) {
    return [];
  }
  return parseOauthProviders(outcome.body);
}

/** `GET /api/site-settings`; defaults when the setting was never saved. */
export async function fetchSiteSettings(): Promise<SiteSettings | null> {
  const outcome = await apiRequest({ method: "GET", path: "/api/site-settings", body: null });
  if (!outcome.ok || !isSuccess(outcome)) {
    return null;
  }
  return parseSiteSettings(outcome.body);
}

/** `GET /api/i18n` — the locale policy, which is public (the login page needs it). */
export async function fetchLocalePolicy(): Promise<LocalePolicy | null> {
  const outcome = await apiRequest({ method: "GET", path: "/api/i18n", body: null });
  if (!outcome.ok || !isSuccess(outcome) || outcome.body === null || typeof outcome.body !== "object") {
    return null;
  }
  const candidate = outcome.body as { default?: unknown; supported?: unknown };
  if (typeof candidate.default !== "string" || !Array.isArray(candidate.supported)) {
    return null;
  }
  const supported = candidate.supported.filter(
    (tag): tag is string => typeof tag === "string" && tag.trim() !== "",
  );
  return { default: candidate.default, supported };
}

/** One OAuth provider's sign-in URL, carrying the post-login destination. */
export function oauthLoginUrl(provider: string, next: string): string {
  return `/api/oauth/${encodeURIComponent(provider)}/login?next=${encodeURIComponent(next)}`;
}
