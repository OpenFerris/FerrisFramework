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
 */

import {
  parseNotificationFeed,
  parseNotificationSettings,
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
