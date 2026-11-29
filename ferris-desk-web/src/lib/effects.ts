/**
 * The effect executor: the only module that performs network I/O.
 *
 * The core decides; this adapter stores. Every reducer returns an ordered list
 * of `Effect`s, and this module performs them one by one, feeding each result
 * back as the command the reducer expects:
 *
 *   request  (intent = write)             -> WriteSucceeded / WriteFailed
 *   request  (intent = load_document)     -> Loaded
 *   request  (intent = load_single)       -> Loaded
 *   request  (intent = load_meta)         -> MetaLoaded / LoadFailed
 *   request  (intent = list_page)         -> Loaded / Failed with `generation`
 *   request  (intent = write, in a list)  -> BulkProgressed … BulkFinished
 *   persist / forget                      -> localStorage
 *   navigate                              -> the router
 *   notify                                -> toast, translated by the caller
 *   report                                -> the client log
 *   reload                                -> hooks.reload()
 *   neighbours / engagement               -> GET /neighbors and POST /engagement
 *                                           -> NeighboursLoaded / EngagementLoaded
 *
 * Two rules keep it honest:
 *
 * 1. The form reducer never asks for a load: `form_open` receives the metadata
 *    and document already fetched by the page. A `Loaded` branch still exists
 *    because `Effect::Reload` (a restore) needs it, and the core is free to add
 *    load intents later.
 * 2. The list's generation is echoed from the envelope that produced the
 *    effects, not re-read from the view: that is the token the reducer claimed
 *    when it issued the request, and a slow page must be dropped rather than
 *    overwrite a newer one.
 */

import { createSignal } from "solid-js";

import type { ApiRequest } from "@bindings/ApiRequest";
import type { Intent } from "@bindings/Intent";
import type { Level } from "@bindings/Level";
import { toast } from "@/components/ui/toast";
import type { MessageKey } from "@bindings/MessageKey";
import type { JsonValue } from "@bindings/serde_json/JsonValue";

import type {
  FormCommand,
  FormEnvelope,
  ListCommand,
  ListEnvelope,
  Envelope,
} from "../types/bridge";
import { dispatchForm, dispatchList } from "./wasm";
import type { FormArtifact, ListArtifact } from "./wasm";
import { parseNeighbors, readEngagementPage } from "./form-projection";

/* -------------------------------------------------------------------------- */
/* HTTP                                                                       */
/* -------------------------------------------------------------------------- */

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

function isSuccess(outcome: FetchOutcome): outcome is FetchSuccess {
  return outcome.ok && outcome.status >= 200 && outcome.status < 300;
}

function isMutating(method: string): boolean {
  return method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
}

/**
 * Perform one request from `Effect::Request`.
 *
 * The CSRF token is captured from every response (`X-CSRF-Token`, the header
 * `ferris-auth` exposes) and echoed on the next mutating request, mirroring the
 * gate the server enforces. `bootstrapSession` performs the initial GET.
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
 * a `File`, and a print render answers a PDF. This is the only other `fetch` in
 * the app, and it shares the session cookie and the CSRF capture, so those
 * flows are gated exactly like a JSON write.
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

/* -------------------------------------------------------------------------- */
/* Local store                                                                */
/* -------------------------------------------------------------------------- */

/** `view_key` in `ferris-desk-core/src/list.rs`, kept byte-compatible. */
export function viewKey(module: string, doctype: string, viewId: string): string {
  return `ferris.view.${module}.${doctype}.${viewId}`;
}

/**
 * One observer for the preference bridge. `writePersisted`/`removePersisted`
 * are also the storage primitives of the list and tree views, so the
 * PreferencesProvider subscribes here instead of duplicating every key.
 */
export type PersistObserver = (key: string, value: string | null) => void;
let persistObserver: PersistObserver | null = null;

export function setPersistObserver(observer: PersistObserver | null): void {
  persistObserver = observer;
}

export function readPersisted(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePersisted(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
    persistObserver?.(key, value);
  } catch {
    // Storage may be full or disabled. Persistence is a preference, never a
    // reason to lose the edit on screen.
  }
}

export function removePersisted(key: string): void {
  try {
    window.localStorage.removeItem(key);
    persistObserver?.(key, null);
  } catch {
    // See above.
  }
}

/* -------------------------------------------------------------------------- */
/* Toasts                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Queue a toast in the Solid UI toaster.
 *
 * `App` renders the Solid UI `Toaster`; the shared store means every surface
 * (form, list, dashboard, shell) shows the same toast with the same lifecycle.
 * Errors stay until the user closes them, as the Desk's did.
 */
export function pushToast(level: Level, text: string): void {
  const duration = level === "error" ? Infinity : 6000;
  if (level === "error") {
    toast.error(text, { duration });
  } else if (level === "success") {
    toast.success(text, { duration });
  } else if (level === "warning") {
    toast.warning(text, { duration });
  } else {
    toast.info(text, { duration });
  }
}

/* -------------------------------------------------------------------------- */
/* Hooks                                                                      */
/* -------------------------------------------------------------------------- */

export interface DeskHooks {
  /** MessageKey -> prose. The core never returns translated text. */
  translate: (message: MessageKey) => string;
  navigate: (to: string, replace: boolean) => void;
  notify: (level: Level, text: string) => void;
  /** Re-read whatever the open view shows; `Effect::Reload` calls it. */
  reload: () => void | Promise<void>;
  /** Metadata already fetched by the page, for `Loaded` after a reload. */
  meta?: () => unknown;
  isNew?: () => boolean;
}

export interface FormHooks extends DeskHooks {
  onEnvelope: (envelope: FormEnvelope) => void;
}

export interface ListHooks extends DeskHooks {
  onEnvelope: (envelope: ListEnvelope) => void;
}

/* -------------------------------------------------------------------------- */
/* Form                                                                       */
/* -------------------------------------------------------------------------- */

/** Dispatch one command, project the new view, then perform its effects. */
export async function formCommand(
  module: FormArtifact,
  handle: number,
  command: FormCommand,
  hooks: FormHooks,
): Promise<void> {
  const envelope = safeDispatch(() => dispatchForm(module, handle, command), hooks);
  if (envelope === null) {
    return;
  }
  if (!envelope.ok) {
    hooks.notify("error", `Desk command failed (${envelope.error.code}): ${envelope.error.message}`);
    return;
  }
  hooks.onEnvelope(envelope.value);
  await runFormEffects(module, handle, envelope.value.effects, hooks);
}

export async function runFormEffects(
  module: FormArtifact,
  handle: number,
  effects: FormEnvelope["effects"],
  hooks: FormHooks,
): Promise<void> {
  for (const effect of effects) {
    switch (effect.type) {
      case "request":
        await answerFormRequest(module, handle, effect.request, effect.intent, hooks);
        break;
      case "persist":
        writePersisted(effect.key, effect.value);
        break;
      case "forget":
        removePersisted(effect.key);
        break;
      case "navigate":
        hooks.navigate(effect.to, effect.replace);
        break;
      case "notify":
        hooks.notify(effect.level, hooks.translate(effect.message));
        break;
      case "report":
        report(effect.level, effect.message);
        break;
      case "reload":
        await hooks.reload();
        break;
      case "neighbours":
        await answerNeighbours(module, handle, effect.doctype, effect.name, hooks);
        break;
      case "engagement":
        await answerEngagement(module, handle, effect.doctype, effect.name, hooks);
        break;
    }
  }
}

/**
 * `Effect::Neighbours`: one read for a stored, non-Single document, fed back as
 * `NeighboursLoaded`. The core asks for both facets right after a load and
 * again after a save that changed the document's name.
 */
async function answerNeighbours(
  module: FormArtifact,
  handle: number,
  doctype: string,
  name: string,
  hooks: FormHooks,
): Promise<void> {
  const outcome = await apiGet(
    `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}/neighbors`,
  );
  if (!isSuccess(outcome)) {
    // Navigation is a convenience: a failed read leaves the arrows out and
    // must not turn a successful load into an error banner.
    report("warning", `Could not load the neighbours: ${errorText(outcome)}`);
    return;
  }
  const pair = parseNeighbors(outcome.body);
  await formCommand(
    module,
    handle,
    { NeighboursLoaded: { prev: pair.prev, next: pair.next } },
    hooks,
  );
}

/** `Effect::Engagement`: the open document's like state and count. */
async function answerEngagement(
  module: FormArtifact,
  handle: number,
  doctype: string,
  name: string,
  hooks: FormHooks,
): Promise<void> {
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/engagement/${encodeURIComponent(doctype)}`,
    body: { names: [name] },
  });
  if (!isSuccess(outcome)) {
    report("warning", `Could not load the engagement: ${errorText(outcome)}`);
    return;
  }
  const state = readEngagementPage(outcome.body, name);
  await formCommand(
    module,
    handle,
    { EngagementLoaded: { liked: state.liked, like_count: state.likeCount } },
    hooks,
  );
}

async function answerFormRequest(
  module: FormArtifact,
  handle: number,
  request: ApiRequest,
  intent: Intent,
  hooks: FormHooks,
): Promise<void> {
  const outcome = await apiRequest(request);

  if (intent.kind === "write") {
    const command: FormCommand = isSuccess(outcome)
      ? { WriteSucceeded: { verb: intent.verb, doc: outcome.body as JsonValue } }
      : { WriteFailed: { verb: intent.verb, message: errorText(outcome) } };
    await formCommand(module, handle, command, hooks);
    return;
  }

  if (intent.kind === "load_meta") {
    const command: FormCommand = isSuccess(outcome)
      ? { MetaLoaded: { meta: outcome.body } }
      : { LoadFailed: { message: errorText(outcome, `Could not load ${intent.doctype}`) } };
    await formCommand(module, handle, command, hooks);
    return;
  }

  if (intent.kind === "load_document" || intent.kind === "load_single") {
    if (!isSuccess(outcome)) {
      await formCommand(
        module,
        handle,
        { LoadFailed: { message: errorText(outcome, "Could not load the document") } },
        hooks,
      );
      return;
    }
    const meta = hooks.meta?.();
    if (meta === undefined || meta === null) {
      hooks.notify(
        "error",
        "The form asked for a reload before its metadata was available.",
      );
      return;
    }
    await formCommand(
      module,
      handle,
      { Loaded: { meta, doc: outcome.body as JsonValue, is_new: hooks.isNew?.() ?? false } },
      hooks,
    );
    return;
  }

  // The two read-only facets are dedicated effects (`neighbours` and
  // `engagement`), handled above, because their answers are not documents.
  // `method` has no form command; logging keeps the gap visible.
  report("warning", `Unhandled form request intent: ${intent.kind}`);
}

/* -------------------------------------------------------------------------- */
/* List                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Dispatch one list command and run its effects with the envelope's
 * generation. Every nested dispatch goes through here too, so a reload keeps
 * claiming fresh generations.
 */
export async function listCommand(
  module: ListArtifact,
  handle: number,
  command: ListCommand,
  hooks: ListHooks,
): Promise<void> {
  const envelope = safeDispatch(() => dispatchList(module, handle, command), hooks);
  if (envelope === null) {
    return;
  }
  if (!envelope.ok) {
    hooks.notify("error", `Desk command failed (${envelope.error.code}): ${envelope.error.message}`);
    return;
  }
  hooks.onEnvelope(envelope.value);
  await runListEffects(module, handle, envelope.value.effects, envelope.value.generation, hooks);
}

export async function runListEffects(
  module: ListArtifact,
  handle: number,
  effects: ListEnvelope["effects"],
  generation: number,
  hooks: ListHooks,
): Promise<void> {
  let index = 0;
  while (index < effects.length) {
    const effect = effects[index];
    index += 1;
    if (effect === undefined) {
      break;
    }

    switch (effect.type) {
      case "request": {
        if (effect.intent.kind === "list_page") {
          await answerListPage(module, handle, effect.request, effect.intent.reset, generation, hooks);
          continue;
        }
        if (effect.intent.kind === "write") {
          // `ConfirmBulk` answers with one `DELETE` per selected document, in
          // sorted order. They are consecutive by construction; gather them so
          // the loop can report progress once per document and close the batch
          // with `BulkFinished`.
          const batch: ApiRequest[] = [effect.request];
          while (index < effects.length) {
            const next = effects[index];
            if (next?.type === "request" && next.intent.kind === "write") {
              batch.push(next.request);
              index += 1;
            } else {
              break;
            }
          }
          await runBulkDelete(module, handle, batch, hooks);
          continue;
        }
        report("warning", `Unhandled list request intent: ${effect.intent.kind}`);
        break;
      }
      case "persist":
        writePersisted(effect.key, effect.value);
        break;
      case "forget":
        removePersisted(effect.key);
        break;
      case "navigate":
        hooks.navigate(effect.to, effect.replace);
        break;
      case "notify":
        hooks.notify(effect.level, hooks.translate(effect.message));
        break;
      case "report":
        report(effect.level, effect.message);
        break;
      case "reload":
        await hooks.reload();
        break;
    }
  }
}

async function answerListPage(
  module: ListArtifact,
  handle: number,
  request: ApiRequest,
  reset: boolean,
  generation: number,
  hooks: ListHooks,
): Promise<void> {
  const outcome = await apiRequest(request);
  if (isSuccess(outcome) && isListBody(outcome.body)) {
    await listCommand(
      module,
      handle,
      { Loaded: { rows: outcome.body.data, total: outcome.body.total, reset, generation } },
      hooks,
    );
    return;
  }
  await listCommand(
    module,
    handle,
    { Failed: { message: errorText(outcome, "Could not load the list"), generation } },
    hooks,
  );
}

interface ListBody {
  data: JsonValue[];
  total: number;
}

function isListBody(body: unknown): body is ListBody {
  if (body === null || typeof body !== "object") {
    return false;
  }
  const candidate = body as { data?: unknown; total?: unknown };
  return Array.isArray(candidate.data) && typeof candidate.total === "number";
}

/**
 * Run one bulk-delete batch.
 *
 * The core's contract: report each answer with `BulkProgressed { done }`, then
 * close the loop with `BulkFinished { failed }`. `BulkFailed` is reserved for
 * "there was no runtime to delete against", which cannot happen in a browser
 * where this code is running at all.
 */
async function runBulkDelete(
  module: ListArtifact,
  handle: number,
  requests: ApiRequest[],
  hooks: ListHooks,
): Promise<void> {
  const failed: [string, string][] = [];
  let done = 0;
  for (const request of requests) {
    const outcome = await apiRequest(request);
    done += 1;
    if (!isSuccess(outcome)) {
      failed.push([documentName(request.path), errorText(outcome, "Could not delete")]);
    }
    await listCommand(module, handle, { BulkProgressed: { done } }, hooks);
  }
  await listCommand(module, handle, { BulkFinished: { failed } }, hooks);
}

function documentName(path: string): string {
  const clean = path.split("?")[0] ?? "";
  const segments = clean.split("/");
  const last = segments[segments.length - 1] ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/* -------------------------------------------------------------------------- */
/* Internals                                                                  */
/* -------------------------------------------------------------------------- */

function safeDispatch<T>(
  run: () => Envelope<T>,
  hooks: DeskHooks,
): Envelope<T> | null {
  try {
    return run();
  } catch (failure) {
    hooks.notify("error", failure instanceof Error ? failure.message : String(failure));
    return null;
  }
}

function report(level: Level, message: string): void {
  if (level === "error") {
    console.error("[desk]", message);
  } else if (level === "warning") {
    console.warn("[desk]", message);
  } else {
    console.info("[desk]", message);
  }
}
