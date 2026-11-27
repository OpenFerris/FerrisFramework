/**
 * Notifications: the REST feed, the read/dismiss writes and the SSE stream.
 *
 * The panel is fed twice, exactly like the Desk:
 *
 *   - `GET /api/notifications` on sign-in and whenever the panel opens, so a
 *     page load catches the notifications it missed;
 *   - `GET /api/notifications/stream` (Server-Sent Events) while signed in, so
 *     a notification raised anywhere lands in the open tab.
 *
 * The stream parser is a plain callback (`connectNotificationStream`), not a
 * signal, so the shell owns one `NotificationFeed` and can dedupe an arrival
 * that the REST snapshot already carried. The merges themselves are pure and
 * are what `applyNotification`/`dismissFromFeed` expose.
 *
 * The panel's events tab is the third feed here (`GET /api/events`). It has no
 * unread state and no stream: it is a read-only list fetch, refreshed whenever
 * the panel opens.
 */

import {
  parseEventFeed,
  parseNotificationFeed,
  parseNotificationSettings,
  type DeskEvent,
  type NotificationSettings,
  type Notification,
  type NotificationFeed,
} from "@/app/types";
import { apiRequest } from "./effects";

const STREAM_PATH = "/api/notifications/stream";

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/** `GET /api/notifications`; `null` when the request failed. */
export async function fetchNotifications(): Promise<NotificationFeed | null> {
  const outcome = await apiRequest({ method: "GET", path: "/api/notifications", body: null });
  if (!outcome.ok || !isSuccess(outcome.status)) {
    return null;
  }
  return parseNotificationFeed(outcome.body);
}

/** `GET /api/notification-settings`; defaults when never saved. */
export async function fetchNotificationSettings(): Promise<NotificationSettings | null> {
  const outcome = await apiRequest({
    method: "GET",
    path: "/api/notification-settings",
    body: null,
  });
  if (!outcome.ok || !isSuccess(outcome.status)) {
    return null;
  }
  return parseNotificationSettings(outcome.body);
}

/**
 * `GET /api/events`: the upcoming-events tab.
 *
 * `null` when the request failed, so the panel can say so instead of painting
 * an empty calendar that reads as "nothing scheduled".
 */
export async function fetchEvents(): Promise<DeskEvent[] | null> {
  const outcome = await apiRequest({ method: "GET", path: "/api/events", body: null });
  if (!outcome.ok || !isSuccess(outcome.status)) {
    return null;
  }
  return parseEventFeed(outcome.body).items;
}

/**
 * `PUT /api/notification-settings`: persist the desktop/sign-in preferences.
 *
 * The shell re-reads both the settings and the feed after a save because the
 * `desktop` flag is what decides whether the badge is drawn at all; a local
 * copy that did not land would leave the chrome disagreeing with the server.
 */
export async function saveNotificationSettings(
  settings: NotificationSettings,
): Promise<string | null> {
  const outcome = await apiRequest({
    method: "PUT",
    path: "/api/notification-settings",
    body: {
      desktop: settings.desktop,
      notify_on_login: settings.notify_on_login,
    },
  });
  if (!outcome.ok) {
    return outcome.message;
  }
  if (!isSuccess(outcome.status)) {
    return apiMessage(outcome);
  }
  return null;
}

/** The API's own message for a non-2xx answer, or the status. */
function apiMessage(outcome: { status: number; body: unknown }): string {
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

/** `POST /api/notifications/read`. */
export async function markAllRead(): Promise<boolean> {
  const outcome = await apiRequest({
    method: "POST",
    path: "/api/notifications/read",
    body: {},
  });
  return outcome.ok && isSuccess(outcome.status);
}

/** `POST /api/notifications/{name}/read`. */
export async function markOneRead(name: string): Promise<boolean> {
  if (name === "") {
    return false;
  }
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/notifications/${encodeURIComponent(name)}/read`,
    body: {},
  });
  return outcome.ok && isSuccess(outcome.status);
}

/** `POST /api/notifications/{name}/dismiss`. */
export async function dismissNotification(name: string): Promise<boolean> {
  if (name === "") {
    return false;
  }
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/notifications/${encodeURIComponent(name)}/dismiss`,
    body: {},
  });
  return outcome.ok && isSuccess(outcome.status);
}

/**
 * Insert one arrival at the top of the feed, ignoring an id already present.
 *
 * Returns a new feed and whether the item was fresh: the SSE handler uses the
 * flag to decide whether to announce it (a reconnect replays nothing, but a
 * REST snapshot racing the stream can still deliver the same id twice).
 */
export function applyNotification(
  feed: NotificationFeed,
  item: Notification,
): { feed: NotificationFeed; fresh: boolean } {
  if (feed.items.some((existing) => existing.id === item.id)) {
    return { feed, fresh: false };
  }
  return {
    feed: {
      items: [item, ...feed.items],
      unread: item.read ? feed.unread : feed.unread + 1,
    },
    fresh: true,
  };
}

/** Mark one row read locally, adjusting the unread count once. */
export function markReadLocally(feed: NotificationFeed, id: string): NotificationFeed {
  let unread = feed.unread;
  const items = feed.items.map((item) => {
    if (item.id !== id || item.read) {
      return item;
    }
    unread = Math.max(0, unread - 1);
    return { ...item, read: true };
  });
  return { items, unread };
}

/** Mark every row read locally. */
export function markAllReadLocally(feed: NotificationFeed): NotificationFeed {
  return {
    unread: 0,
    items: feed.items.map((item) => (item.read ? item : { ...item, read: true })),
  };
}

/** Remove one row locally, decrementing the badge when it was unread. */
export function dismissFromFeed(feed: NotificationFeed, id: string): NotificationFeed {
  const target = feed.items.find((item) => item.id === id);
  if (target === undefined) {
    return feed;
  }
  return {
    items: feed.items.filter((item) => item.id !== id),
    unread: target.read ? feed.unread : Math.max(0, feed.unread - 1),
  };
}

/** Compact age (`now`, `12m`, `3h`, `4d`) from an RFC 3339 timestamp. */
export function formatAge(rfc3339: string, nowLabel: string): string {
  const parsed = Date.parse(rfc3339);
  if (Number.isNaN(parsed)) {
    return "";
  }
  const seconds = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (seconds < 60) {
    return nowLabel;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m`;
  }
  if (seconds < 86400) {
    return `${Math.floor(seconds / 3600)}h`;
  }
  return `${Math.floor(seconds / 86400)}d`;
}

/**
 * An event's date and time, `dd/mm/yyyy · HH:MM` in UTC.
 *
 * Numeric and locale-neutral on purpose: `Intl` would render a month name in
 * the browser's locale, and `desk/notifications_panel.rs::format_starts` uses
 * the same fixed shape in UTC so both Desks print the same string.
 */
export function formatEventStart(rfc3339: string): string {
  const parsed = Date.parse(rfc3339);
  if (Number.isNaN(parsed)) {
    return "";
  }
  const date = new Date(parsed);
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} · ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

export interface NotificationStreamHandlers {
  onNotification: (item: Notification) => void;
  onStatus: (status: "open" | "error") => void;
}

export interface NotificationStream {
  close: () => void;
}

/**
 * Open the authenticated SSE stream.
 *
 * `EventSource` reconnects on its own after a dropped connection, so the shell
 * only has to close it on sign-out. A 401 closes the source; the 401 handler in
 * `effects.ts` is what opens the relogin dialog, not this module.
 */
export function connectNotificationStream(
  handlers: NotificationStreamHandlers,
): NotificationStream {
  if (typeof EventSource === "undefined") {
    return { close: () => undefined };
  }
  const source = new EventSource(STREAM_PATH);
  source.onopen = () => handlers.onStatus("open");
  source.onerror = () => handlers.onStatus("error");
  source.onmessage = (event: MessageEvent) => {
    if (typeof event.data !== "string" || event.data.trim() === "") {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return;
    }
    const feed = parseNotificationFeed({ items: [parsed], unread: 0 });
    const item = feed.items[0];
    if (item !== undefined) {
      handlers.onNotification(item);
    }
  };
  return { close: () => source.close() };
}
