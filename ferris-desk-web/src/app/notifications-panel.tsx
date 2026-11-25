/**
 * The notifications panel, anchored to the right edge under the top bar.
 *
 * It is a view of the feed the shell owns: opening it refreshes from the REST
 * endpoint (catching anything raised before the tab connected), while the SSE
 * stream keeps it live. The badge, the panel and the tab title all read the
 * same `unread` count, so they cannot disagree.
 *
 * Three states are explicit — loading, error, empty — because a failed fetch
 * rendered as "you're all caught up" is a lie the user cannot act on.
 */

import { For, Show } from "solid-js";

import { Icon } from "./icons";
import { st } from "./text";
import type { Notification, NotificationFeed } from "./types";
import { formatAge } from "@/lib/notifications";

export interface NotificationsPanelProps {
  open: boolean;
  onClose: () => void;
  feed: NotificationFeed;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onMarkAllRead: () => void;
  onDismiss: (item: Notification) => void;
  onOpen: (item: Notification) => void;
}

export function NotificationsPanel(props: NotificationsPanelProps) {
  return (
    <Show when={props.open}>
      <div
        class="fixed inset-0 z-40 bg-overlay md:hidden"
        aria-hidden="true"
        onClick={props.onClose}
      />
      <aside
        role="dialog"
        aria-modal="false"
        aria-label={st("desk.notifications.title")}
        class="fixed inset-y-0 right-0 z-50 flex w-full max-w-96 flex-col border-l border-border bg-background shadow-2xl md:top-12"
      >
        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <h2 class="text-sm font-semibold">{st("desk.notifications.title")}</h2>
          <div class="flex items-center gap-1">
            <button
              type="button"
              class="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              onClick={props.onMarkAllRead}
            >
              <Icon name="check" class="size-3.5" />
              {st("desk.notifications.mark_all_read")}
            </button>
            <button
              type="button"
              class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              aria-label={st("common.close")}
              onClick={props.onClose}
            >
              <Icon name="x" class="size-4" />
            </button>
          </div>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto p-1">
          <Show when={props.loading}>
            <p class="px-3 py-6 text-sm text-muted-foreground">{st("common.loading")}</p>
          </Show>

          <Show when={!props.loading && props.error !== null}>
            <div class="px-3 py-6" role="alert">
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

          <Show when={!props.loading && props.error === null && props.feed.items.length === 0}>
            <div class="px-3 py-10 text-center">
              <p class="text-sm font-medium">{st("desk.notifications.empty_title")}</p>
              <p class="mt-1 text-xs text-muted-foreground">
                {st("desk.notifications.empty_body")}
              </p>
            </div>
          </Show>

          <For each={props.feed.items}>
            {(item) => (
              <div class="flex items-stretch gap-1 rounded-md hover:bg-muted">
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-start gap-2 px-2 py-2 text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  onClick={() => props.onOpen(item)}
                >
                  <span
                    class="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary"
                    classList={{ "opacity-0": item.read }}
                    aria-hidden="true"
                  />
                  <span class="min-w-0 flex-1">
                    <span class="block truncate text-sm font-medium">{item.title}</span>
                    <Show when={item.description !== ""}>
                      <span class="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
                        {item.description}
                      </span>
                    </Show>
                    <span class="mt-1 block text-[11px] text-muted-foreground">
                      {formatAge(item.created_at, st("desk.notifications.now"))}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  class="shrink-0 px-2 text-muted-foreground transition-colors hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                  aria-label={st("desk.notifications.dismiss_label")}
                  title={st("desk.notifications.dismiss")}
                  onClick={() => props.onDismiss(item)}
                >
                  <Icon name="x" class="size-3.5" />
                </button>
              </div>
            )}
          </For>
        </div>
      </aside>
    </Show>
  );
}
