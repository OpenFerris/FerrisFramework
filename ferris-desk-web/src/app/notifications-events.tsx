/**
 * The notifications panel's feed and events tabs.
 *
 * Both are pure views: the panel owns the shell's feed and the events fetch
 * (panel-only), and hands down loading, error and the callbacks. Keeping them
 * beside `notifications-panel.tsx` leaves that file as the container without
 * changing what either tab renders.
 *
 * Every feed has explicit loading, error and empty states: a failed fetch
 * rendered as "you're all caught up" is a lie the user cannot act on.
 */

import { createEffect, For, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Icon } from "./icons";
import { st } from "./text";
import type { DeskEvent, Notification, NotificationFeed } from "./types";
import { formatAge, formatEventStart } from "@/lib/notifications";

/** The notification feed tab: unread badge, age, open and dismiss per row. */
export function NotificationList(props: {
  feed: NotificationFeed;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onDismiss: (item: Notification) => void;
  onOpen: (item: Notification) => void;
  /** Mark a row read when it is actually on screen (no navigation). */
  onMarkRead: (item: Notification) => void;
}): JSX.Element {
  let listEl: HTMLUListElement | undefined;
  let observer: IntersectionObserver | undefined;
  // One mark per item while this list is mounted; a failed write re-fetching
  // the feed must not make the observer retry forever.
  const marked = new Set<string>();

  const observeRows = (): void => {
    if (listEl === undefined || observer === undefined) {
      return;
    }
    for (const row of listEl.querySelectorAll<HTMLElement>("li[data-notification-id]")) {
      observer.observe(row);
    }
  };

  // Visible means visible: the observer only reports rows inside the scroll
  // viewport (ancestor clipping included), so a row below the fold stays
  // unread until the user scrolls to it. Threshold 0 fires the moment a row
  // enters the viewport, so a fling cannot skip one that was briefly on screen.
  onSettled(() => {
    if (typeof IntersectionObserver === "undefined") {
      return;
    }
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const row = entry.target as HTMLElement;
          const id = row.dataset.notificationId;
          if (id === undefined || row.dataset.unread !== "true" || marked.has(id)) {
            continue;
          }
          const item = props.feed.items.find((candidate) => candidate.id === id);
          if (item === undefined) {
            continue;
          }
          marked.add(id);
          props.onMarkRead(item);
        }
      },
      { threshold: 0 },
    );
    observeRows();
    return () => observer?.disconnect();
  });

  // A read update replaces the row node and a new notification appends one:
  // observe whatever the list holds after each feed change.
  createEffect(
    () => props.feed.items,
    () => {
      queueMicrotask(observeRows);
    },
  );

  return (
    <>
      <Show when={props.loading && props.feed.items.length === 0}>
        <p class="px-3 py-6 text-sm text-muted-foreground">{st("common.loading")}</p>
      </Show>

      <Show when={!props.loading && props.error !== null}>
        <div class="px-1 py-6" role="alert">
          <p class="text-sm font-medium text-destructive">
            {st("components.form.field.server_unavailable")}
          </p>
          <p class="mt-1 break-words text-xs text-muted-foreground">{props.error}</p>
          <button
            type="button"
            class="mt-3 inline-flex h-8 items-center rounded-md border border-input px-2.5 text-xs font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            onClick={props.onRefresh}
          >
            {st("views.common.reload")}
          </button>
        </div>
      </Show>

      <Show
        when={!props.loading && props.error === null && props.feed.items.length === 0}
      >
        <div class="flex flex-col items-center gap-2 px-4 py-12 text-center">
          <Icon name="inbox" class="size-8 text-muted-foreground/60" />
          <p class="text-sm font-medium">{st("desk.notifications.empty_title")}</p>
          <p class="text-xs text-muted-foreground">
            {st("desk.notifications.empty_body")}
          </p>
        </div>
      </Show>

      <ul
        ref={(el) => {
          listEl = el;
        }}
        class="flex flex-col divide-y divide-border/60"
      >
        <For each={props.feed.items}>
          {(item) => (
            <li
              data-notification-id={item.id}
              data-unread={item.read ? undefined : "true"}
              class="flex items-start gap-1"
            >
              <button
                type="button"
                class="flex w-full items-start gap-3 px-1 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                aria-label={
                  item.read
                    ? item.title
                    : st("desk.notifications.unread_item", [
                        ["title", item.title],
                      ])
                }
                onClick={() => props.onOpen(item)}
              >
                <span class="relative mt-0.5 shrink-0">
                  <Icon name="bell" class="size-4 text-muted-foreground" />
                  <Show when={!item.read}>
                    <span
                      class="absolute -right-1 -top-1 size-2 rounded-full bg-primary"
                      aria-hidden="true"
                    />
                  </Show>
                </span>
                <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="truncate text-sm font-medium">{item.title}</span>
                  <Show when={item.description.trim() !== ""}>
                    <span class="line-clamp-2 text-xs text-muted-foreground">
                      {item.description}
                    </span>
                  </Show>
                </span>
                <span class="shrink-0 text-[10px] text-muted-foreground">
                  {formatAge(item.created_at, st("desk.notifications.now"))}
                </span>
              </button>
              <button
                type="button"
                class="mt-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-md:size-10"
                aria-label={st("desk.notifications.dismiss_label")}
                title={st("desk.notifications.dismiss")}
                onClick={() => props.onDismiss(item)}
              >
                <Icon name="x" class="size-3.5" />
              </button>
            </li>
          )}
        </For>
      </ul>
    </>
  );
}

/**
 * The events tab: the user's upcoming events, soonest first (the server sorts
 * by `starts_on`). One row is a calendar glyph, the title, the start, and the
 * optional place and description — the same rows as
 * `desk/notifications_panel.rs::Events`.
 */
export function Events(props: {
  events: DeskEvent[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}): JSX.Element {
  return (
    <Show
      when={!props.loading && props.error === null}
      fallback={
        <Show
          when={props.loading}
          fallback={
            <div class="px-1 py-6" role="alert">
              <p class="text-sm font-medium text-destructive">
                {st("components.form.field.server_unavailable")}
              </p>
              <p class="mt-1 break-words text-xs text-muted-foreground">{props.error}</p>
              <button
                type="button"
                class="mt-3 inline-flex h-8 items-center rounded-md border border-input px-2.5 text-xs font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                onClick={props.onRetry}
              >
                {st("views.common.reload")}
              </button>
            </div>
          }
        >
          <p class="px-3 py-6 text-sm text-muted-foreground">{st("common.loading")}</p>
        </Show>
      }
    >
      <Show
        when={props.events.length > 0}
        fallback={
          <div class="flex flex-col items-center gap-2 px-4 py-12 text-center">
            <Icon name="calendar" class="size-8 text-muted-foreground/60" />
            <p class="text-sm font-medium">{st("desk.notifications.events_empty_title")}</p>
            <p class="text-xs text-muted-foreground">
              {st("desk.notifications.events_empty_body")}
            </p>
          </div>
        }
      >
        <ul class="flex flex-col divide-y divide-border/60">
          <For each={props.events}>
            {(event) => (
              <li class="flex items-start gap-3 px-1 py-2.5">
                <Icon name="calendar" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span class="truncate text-sm font-medium">{event.title}</span>
                  <span class="text-xs text-muted-foreground">
                    {formatEventStart(event.starts_on)}
                  </span>
                  <Show when={event.location.trim() !== ""}>
                    <span class="truncate text-xs text-muted-foreground">{event.location}</span>
                  </Show>
                  <Show when={event.description.trim() !== ""}>
                    <span class="line-clamp-2 text-xs text-muted-foreground">
                      {event.description}
                    </span>
                  </Show>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </Show>
  );
}
