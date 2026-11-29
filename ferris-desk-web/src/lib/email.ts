/**
 * The Desk's email writes.
 *
 * Every call goes through `effects.ts`, which owns the session cookie and the
 * CSRF token. The UI never opens a mail transport, never sees an account
 * password and never chooses a `From`: the server sends from the configured
 * account and authorises each request with the caller's session.
 *
 * Bodies are plain text by default. `html: true` is an explicit opt-in for an
 * API caller; the compose/reply dialogs never set it, so the Desk cannot turn a
 * pasted message into rendered HTML.
 */

import type { FetchOutcome } from "./effects";
import { apiRequest } from "./effects";
import type { JsonValue } from "@/types/bridge";

/** One person or address list entry, as the caller typed it. */
export interface EmailSendInput {
  to: string[];
  subject: string;
  body: string;
  reply_to?: string;
  in_reply_to?: string;
  references?: string[];
  /** A stored `Email Template` or a built-in (`welcome`, `notification`, …). */
  template?: string;
  template_context?: Record<string, JsonValue>;
  /** Explicit opt-in: send `body` as the HTML part. The Desk leaves it false. */
  html?: boolean;
}

export interface GroupSendInput {
  subject: string;
  body: string;
  template?: string;
  template_context?: Record<string, JsonValue>;
  html?: boolean;
}

export type InboundStatus = "New" | "Replied" | "Archived" | "Spam";

function bodyOf(input: unknown): JsonValue {
  // `EmailSendInput` is structurally JSON; the generated `JsonValue` has no
  // index signature to accept it directly.
  return input as JsonValue;
}

/** `POST /api/email/send` — queue one composed message. */
export async function sendEmail(input: EmailSendInput): Promise<FetchOutcome> {
  return apiRequest({ method: "POST", path: "/api/email/send", body: bodyOf(input) });
}

/**
 * `POST /api/email/inbox/{name}/reply`.
 *
 * The server derives `In-Reply-To`/`References` from the stored message and
 * defaults the recipient to its `from`; `to` only overrides the recipient.
 */
export async function replyToInbound(
  name: string,
  input: { body: string; to?: string[]; html?: boolean },
): Promise<FetchOutcome> {
  return apiRequest({
    method: "POST",
    path: `/api/email/inbox/${encodeURIComponent(name)}/reply`,
    body: bodyOf(input),
  });
}

/** `POST /api/email/inbox/{name}/status` — file an inbound message. */
export async function setInboundStatus(
  name: string,
  status: InboundStatus,
): Promise<FetchOutcome> {
  return apiRequest({
    method: "POST",
    path: `/api/email/inbox/${encodeURIComponent(name)}/status`,
    body: bodyOf({ status }),
  });
}

/** `POST /api/email/groups/{name}/send` — one message per group member. */
export async function sendGroup(name: string, input: GroupSendInput): Promise<FetchOutcome> {
  return apiRequest({
    method: "POST",
    path: `/api/email/groups/${encodeURIComponent(name)}/send`,
    body: bodyOf(input),
  });
}
