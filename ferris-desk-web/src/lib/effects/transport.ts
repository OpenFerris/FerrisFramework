/**
 * The Desk's HTTP transport: the only module that performs `fetch`.
 *
 * Two entry points share the session cookie and the CSRF capture: `apiRequest`
 * carries a JSON `ApiRequest` from an `Effect::Request`, and `rawRequest` is
 * the escape hatch for bodies JSON cannot carry (a multipart upload sends a
 * `File`, a print render answers a PDF). `apiGet` is the read outside the
 * reducer contract.
 *
 * The CSRF token is captured from every response (`X-CSRF-Token`, the header
 * `ferris-auth` exposes) and echoed on the next mutating request, mirroring the
 * gate the server enforces. A 401 that is not an expected answer is reported to
 * the one observer the shell installs.
 */

import type { ApiRequest } from "@bindings/ApiRequest";

/** A JSON request that never answers must not leave a skeleton up forever. */
const REQUEST_TIMEOUT_MS = 30_000;
/** Uploads and PDF renders are larger and legitimately slower. */
const RAW_TIMEOUT_MS = 120_000;

const CSRF_HEADER = "x-csrf-token";

let csrfToken: string | null = null;

/**
 * Paths whose 401 is a normal answer rather than an expired session: the
 * session probe when nobody is signed in, a wrong password and a rejected
 * second factor. `desk/relogin.rs` excludes the login endpoint for the same
 * reason — the form must show its own error instead of an expiry dialog.
 *
 * `/api/oauth/providers` is deliberately absent: it is public, the login page
 * reads it before a session exists, and an install without OAuth answers 404
 * (the route is not mounted), not 401. Silencing it would hide nothing.
 */
const UNAUTHORIZED_IS_EXPECTED = new Set([
  "/api/auth/session",
  "/api/auth/login",
  "/api/auth/mfa/verify",
  "/api/auth/logout",
]);

export type UnauthorizedHandler = (path: string) => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

/**
 * Install the one 401 observer (the session provider).
 *
 * The transport has no reactive owner and no router context, so it cannot
 * navigate by itself: it reports the expiry and the shell decides whether to
 * open the relogin dialog or send the browser to `/login`.
 */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

function requestPath(path: string): string {
  return path.split("?")[0] ?? path;
}

export type FetchSuccess = { ok: true; status: number; body: unknown };
export type FetchOutcome = FetchSuccess | { ok: false; code: "network" | "timeout"; message: string };

export function isSuccess(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function isMutating(method: string): boolean {
  return method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
}

/**
 * Perform one request from `Effect::Request`.
 *
 * `bootstrapSession` performs the initial GET that captures the token.
 */
export async function apiRequest(request: ApiRequest): Promise<FetchOutcome> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (request.body !== null && request.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (csrfToken !== null && isMutating(request.method)) {
    headers[CSRF_HEADER] = csrfToken;
  }

  try {
    const response = await fetch(request.path, {
      method: request.method,
      headers,
      credentials: "same-origin",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      body:
        request.body === null || request.body === undefined
          ? undefined
          : JSON.stringify(request.body),
    });
    const token = response.headers.get(CSRF_HEADER);
    if (token !== null && token !== "") {
      csrfToken = token;
    }
    if (response.status === 401 && !UNAUTHORIZED_IS_EXPECTED.has(requestPath(request.path))) {
      unauthorizedHandler?.(request.path);
    }
    const text = await response.text();
    return { ok: true, status: response.status, body: decodeBody(text) };
  } catch (failure) {
    const timedOut =
      failure instanceof DOMException && failure.name === "TimeoutError";
    return {
      ok: false,
      code: timedOut ? "timeout" : "network",
      message: timedOut
        ? "The server did not answer in time."
        : failure instanceof Error
          ? failure.message
          : String(failure),
    };
  }
}

/**
 * Raw transport for bodies `apiRequest` cannot carry: a multipart upload sends
 * a `File`, and a print render answers a PDF. It shares the session cookie and
 * the CSRF capture, so those flows are gated exactly like a JSON write.
 */
export async function rawRequest(
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: BodyInit | null;
    accept?: string;
    signal?: AbortSignal;
  } = {},
): Promise<Response> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = {
    Accept: init.accept ?? "application/json",
    ...(init.headers ?? {}),
  };
  if (csrfToken !== null && isMutating(method)) {
    headers[CSRF_HEADER] = csrfToken;
  }
  const response = await fetch(path, {
    method,
    headers,
    credentials: "same-origin",
    signal: init.signal ?? AbortSignal.timeout(RAW_TIMEOUT_MS),
    body: init.body ?? undefined,
  });
  const token = response.headers.get(CSRF_HEADER);
  if (token !== null && token !== "") {
    csrfToken = token;
  }
  if (response.status === 401 && !UNAUTHORIZED_IS_EXPECTED.has(requestPath(path))) {
    unauthorizedHandler?.(path);
  }
  return response;
}

/** A GET outside the reducer contract (metadata, document, i18n, session). */
export async function apiGet(path: string): Promise<FetchOutcome> {
  return apiRequest({ method: "GET", path, body: null });
}

function decodeBody(text: string): unknown {
  if (text.trim() === "") {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** The server's own message, or a stable fallback with the status. */
export function errorText(outcome: FetchOutcome, fallback = "Request failed"): string {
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
  return `${fallback} (HTTP ${outcome.status})`;
}

/**
 * Capture the session and its CSRF token before the first mutating write.
 *
 * A failure is deliberately silent: an unauthenticated visitor still gets the
 * server's 401 on the page load, which is the meaningful error.
 */
export async function bootstrapSession(): Promise<void> {
  if (typeof window === "undefined") {
    return;
  }
  await apiGet("/api/auth/session");
}
