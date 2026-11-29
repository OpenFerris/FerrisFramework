/**
 * The notifications panel, anchored under the top bar beside the rail.
 *
 * It is a view of the feed the shell owns: opening it refreshes from the REST
 * endpoint (catching anything raised before the tab connected), while the SSE
 * stream keeps it live. The badge, the panel and the tab title all read the
 * same `unread` count, so they cannot disagree.
 *
 * The panel carries the Desk's three tabs (`desk/notifications_panel.rs`):
 * the notification feed, the upcoming events and what's new in this build, with
 * settings, mark all read and close inline to the right. The notification feed
 * and its preferences belong to the shell (`NotificationFeed`); events are
 * panel-only and fetched on every open, exactly like the reference.
 *
 * Every feed has explicit loading, error and empty states: a failed fetch
 * rendered as "you're all caught up" is a lie the user cannot act on.
 *
 * Focus is managed like a disclosure/dialog: opening the panel remembers the
 * element that opened it and moves focus to the first tab; closing it puts
 * focus back. The rail's anchored `panel` is non-modal on desktop (no Tab trap,
 * `aria-modal` false) and a modal below `md`; the Desk-only right `sheet` is
 * always modal. Tab is trapped whenever the viewport is modal and Escape
 * closes it.
 */

import { on } from "@/lib/solid-compat";

import { createEffect, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import { ariaBool } from "@/lib/aria";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { Icon } from "./icons";
import { st } from "./text";
import type {
  DeskEvent,
  Notification,
  NotificationFeed,
  NotificationSettings,
} from "./types";
import { fetchEvents, formatAge, formatEventStart } from "@/lib/notifications";

export type NotificationsPanelMode = "panel" | "sheet";

export interface NotificationsPanelProps {
  open: boolean;
  /** `panel` is the rail's anchored panel; `sheet` is the Desk-only right sheet. */
  mode?: NotificationsPanelMode;
  onClose: () => void;
  feed: NotificationFeed;
  settings: NotificationSettings;
  loading: boolean;
  error: string | null;
  /** Whether the persistent rail is on screen; on `/desk` it is not. */
  rail?: boolean;
  sidebarExpanded?: boolean;
  onRefresh: () => void;
  onMarkAllRead: () => void;
  onDismiss: (item: Notification) => void;
  onOpen: (item: Notification) => void;
  /** Persist the preferences; resolves to the server's error, or `null`. */
  onSaveSettings: (settings: NotificationSettings) => Promise<string | null>;
}

export function NotificationsPanel(props: NotificationsPanelProps) {
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [mobile, setMobile] = createSignal(false);
  // The shell flips `open` immediately; the overlay stays mounted long enough
  // to play the exit animation instead of vanishing. `mounted` gates the DOM,
  // `closing` selects the out animation.
  const [mounted, setMounted] = createSignal(false);
  const [closing, setClosing] = createSignal(false);
  let closeTimer: number | undefined;
  const [draft, setDraft] = createSignal<NotificationSettings>(props.settings);
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal<string | null>(null);

  // The events tab: panel-only state, refreshed on every open.
  const [events, setEvents] = createSignal<DeskEvent[]>([]);
  const [eventsLoading, setEventsLoading] = createSignal(false);
  const [eventsError, setEventsError] = createSignal<string | null>(null);

  // Focus bookkeeping: the panel root, the element that opened it, and whether
  // the viewport is narrow enough for the panel to be a modal dialog.
  let panelEl: HTMLElement | undefined;
  let returnFocus: HTMLElement | null = null;

  const loadEvents = async (): Promise<void> => {
    setEventsLoading(true);
    setEventsError(null);
    const items = await fetchEvents();
    if (items === null) {
      setEventsError(st("components.form.field.server_unavailable"));
    } else {
      setEvents(items);
    }
    setEventsLoading(false);
  };

  // Opening moves focus into the panel; closing returns it to whatever had it,
  // which is the bell in the shell. Capture happens before the panel focuses so
  // a keyboard user never lands back on `<body>`.
  createEffect(
    () => props.open,
    (open) => {
      if (open) {
        const active = document.activeElement;
        returnFocus = active instanceof HTMLElement ? active : null;
        queueMicrotask(() => {
          if (!props.open) {
            return;
          }
          const firstTab = panelEl?.querySelector<HTMLElement>('[role="tab"]');
          (firstTab ?? panelEl)?.focus({ preventScroll: true });
        });
        return;
      }
      const previous = returnFocus;
      returnFocus = null;
      if (previous === null || !previous.isConnected) {
        return;
      }
      // Do not steal focus from a control the user moved to while closing.
      const active = document.activeElement;
      if (panelEl?.contains(active) === true || active === null || active === document.body) {
        previous.focus();
      }
    },
  );

  // The panel is a modal dialog below `md` (the overlay is shown) and a
  // non-modal disclosure above it, where Tab must stay free to leave.
  const focusableInPanel = (): HTMLElement[] => {
    if (panelEl === undefined) {
      return [];
    }
    return Array.from(
      panelEl.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.getClientRects().length > 0);
  };

  const modal = (): boolean => props.mode === "sheet" || mobile();

  const trapTab = (event: KeyboardEvent): void => {
    if (!modal() || event.key !== "Tab") {
      return;
    }
    const focusable = focusableInPanel();
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === panelEl) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  // Fetched when the panel opens, like the feed: a notification raised (or an
  // event created) elsewhere shows up without a page reload.
  createEffect(
    () => props.open,
    (open) => {
      if (open) {
        void loadEvents();
      }
    },
  );

  // The panel's open flag is the shell's; closing it from the bell or the
  // bottom bar must take the settings dialog with it instead of leaving it
  // stranded over a closed panel.
  createEffect(
    () => props.open,
    (open) => {
      if (!open) {
        setSettingsOpen(false);
      }
    },
  );

  // Entry/exit bookkeeping. Opening cancels a pending unmount (reopening
  // mid-animation must not leave a dead timer behind); closing starts the exit
  // animation and unmounts when it is done.
  createEffect(
    () => props.open,
    (open) => {
      if (open) {
        if (closeTimer !== undefined) {
          window.clearTimeout(closeTimer);
          closeTimer = undefined;
        }
        setMounted(true);
        setClosing(false);
        return;
      }
      if (!mounted()) {
        return;
      }
      setClosing(true);
      closeTimer = window.setTimeout(() => {
        setMounted(false);
        setClosing(false);
        closeTimer = undefined;
      }, 320);
    },
  );

  onCleanup(() => {
    if (closeTimer !== undefined) {
      window.clearTimeout(closeTimer);
    }
  });

  // Escape closes the panel like every other Desk overlay. The settings dialog
  // is a native `<dialog>` and handles its own Escape; the panel must stay open
  // underneath it, so this listener is inert while the dialog is up.
  onSettled(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (props.open && !settingsOpen() && event.key === "Escape") {
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey);

    const query = window.matchMedia("(max-width: 767px)");
    const syncMobile = (): void => {
      setMobile(query.matches);
    };
    syncMobile();
    query.addEventListener("change", syncMobile);

    return () => {
      window.removeEventListener("keydown", onKey);
      query.removeEventListener("change", syncMobile);
    };
  });

  const close = (): void => {
    setSettingsOpen(false);
    props.onClose();
  };

  const openSettings = (): void => {
    setDraft({ ...props.settings });
    setSaveError(null);
    setSettingsOpen(true);
  };

  const saveSettings = async (): Promise<void> => {
    if (saving()) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    const message = await props.onSaveSettings({ ...draft() });
    setSaving(false);
    if (message !== null) {
      // Keep the dialog open with the user's toggles so a failed write can be
      // retried instead of closing as if it had stored the choice.
      setSaveError(
        st("desk.notifications.save_error", [["message", message]]),
      );
      return;
    }
    setSettingsOpen(false);
  };

  const offset = (): string => {
    if (props.rail === false) {
      return "max-md:left-0 md:left-0";
    }
    return props.sidebarExpanded === false
      ? "max-md:left-0 md:left-[var(--sidebar-width-icon)]"
      : "max-md:left-0 md:left-[var(--sidebar-width)]";
  };
  const sheet = (): boolean => props.mode === "sheet";

  return (
    <>
      <Show when={mounted()}>
        <div
          data-state={closing() ? "closed" : "open"}
          class={[
            "fixed inset-0 z-40 bg-overlay",
            sheet() ? "ferris-sheet-scrim" : "md:hidden",
          ]}
          aria-hidden="true"
          onClick={close}
        />
        <aside
          ref={(el) => {
            panelEl = el;
          }}
          data-slot="notifications-panel"
          data-state={closing() ? "closed" : "open"}
          role="dialog"
          aria-modal={ariaBool(modal())}
          aria-label={st("desk.notifications.title")}
          tabindex="-1"
          class={[
            "fixed z-50 flex w-full flex-col border-l border-border bg-background shadow-2xl",
            sheet()
              ? "ferris-notification-sheet right-0 top-0 h-dvh max-w-md"
              : `ferris-notification-panel bottom-0 right-0 top-12 md:w-96 ${offset()}`,
          ]}
          onKeyDown={trapTab}
        >
          <Tabs
            id="notification-tabs"
            defaultValue="notifications"
            class="flex min-h-0 flex-1 flex-col gap-0!"
          >
            {/* Tabs on the left, panel actions inline on the right. */}
            <div class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
              <TabsList class="h-7! max-md:h-11!">
                <TabsTrigger value="notifications" class="h-6! text-xs!">
                  {st("desk.notifications.title")}
                </TabsTrigger>
                <TabsTrigger value="events" class="h-6! text-xs!">
                  {st("desk.notifications.tab.events")}
                </TabsTrigger>
                <TabsTrigger value="whats-new" class="h-6! text-xs!">
                  {st("desk.notifications.tab.whats_new")}
                </TabsTrigger>
              </TabsList>

              <div class="ml-auto flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="size-7"
                  aria-label={st("desk.notifications.settings")}
                  title={st("desk.notifications.settings")}
                  onClick={openSettings}
                >
                  <Icon name="settings" class="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="size-7"
                  aria-label={st("desk.notifications.mark_all_read")}
                  title={st("desk.notifications.mark_all_read")}
                  onClick={props.onMarkAllRead}
                >
                  <Icon name="check-check" class="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  class="size-7"
                  aria-label={st("common.close")}
                  title={st("common.close")}
                  onClick={close}
                >
                  <Icon name="x" class="size-4" />
                </Button>
              </div>
            </div>

            <TabsContent
              value="notifications"
              class="mt-0! min-h-0 flex-1 overflow-y-auto p-3 max-md:pb-16"
            >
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

              <ul class="flex flex-col divide-y divide-border/60">
                <For each={props.feed.items}>
                  {(item) => (
                    <li class="flex items-start gap-1">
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
            </TabsContent>

            <TabsContent
              value="events"
              class="mt-0! min-h-0 flex-1 overflow-y-auto p-3 max-md:pb-16"
            >
              <Events
                events={events()}
                loading={eventsLoading()}
                error={eventsError()}
                onRetry={() => void loadEvents()}
              />
            </TabsContent>

            <TabsContent
              value="whats-new"
              class="mt-0! min-h-0 flex-1 overflow-y-auto p-3 max-md:pb-16"
            >
              <WhatsNew />
            </TabsContent>
          </Tabs>
        </aside>
      </Show>

      <Dialog
        open={settingsOpen()}
        title={st("desk.notifications.settings")}
        description={st("desk.notifications.settings_description")}
        onClose={() => setSettingsOpen(false)}
        class="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setSettingsOpen(false)}>
              {st("common.cancel")}
            </Button>
            <Button disabled={saving()} onClick={() => void saveSettings()}>
              {saving() ? st("desk.notifications.saving") : st("common.save")}
            </Button>
          </>
        }
      >
        <div class="flex flex-col gap-1">
          <SettingsToggle
            label={st("desk.notifications.setting.badge_label")}
            help={st("desk.notifications.setting.badge_help")}
            checked={draft().desktop}
            onCheckedChange={(checked) =>
              setDraft((current) => ({ ...current, desktop: checked }))
            }
          />
          <SettingsToggle
            label={st("desk.notifications.setting.welcome_label")}
            help={st("desk.notifications.setting.welcome_help")}
            checked={draft().notify_on_login}
            onCheckedChange={(checked) =>
              setDraft((current) => ({ ...current, notify_on_login: checked }))
            }
          />
        </div>

        <Show when={saveError() !== null}>
          <p
            role="alert"
            class="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {saveError()}
          </p>
        </Show>
      </Dialog>
    </>
  );
}

/**
 * The events tab: the user's upcoming events, soonest first (the server sorts
 * by `starts_on`). One row is a calendar glyph, the title, the start, and the
 * optional place and description — the same rows as
 * `desk/notifications_panel.rs::Events`.
 */
function Events(props: {
  events: DeskEvent[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}): import("@solidjs/web").JSX.Element {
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

/**
 * The what's-new tab: what changed in this build, no backend needed.
 *
 * Catalogue keys, not text, so the same list renders in the negotiated locale.
 */
function WhatsNew(): import("@solidjs/web").JSX.Element {
  const notes: Array<[string, string]> = [
    ["desk.notifications.whats_new.panel_title", "desk.notifications.whats_new.panel_body"],
    ["desk.notifications.whats_new.doctypes_title", "desk.notifications.whats_new.doctypes_body"],
    ["desk.notifications.whats_new.settings_title", "desk.notifications.whats_new.settings_body"],
  ];

  return (
    <ul class="flex flex-col gap-3">
      <For each={notes}>
        {([title, body]) => (
          <li class="flex items-start gap-3 rounded-lg border border-border/60 p-3">
            <Icon name="star" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="text-sm font-medium">{st(title)}</span>
              <span class="text-xs text-muted-foreground">{st(body)}</span>
            </div>
            <Badge variant="secondary" size="sm">
              {st("desk.notifications.whats_new.badge")}
            </Badge>
          </li>
        )}
      </For>
    </ul>
  );
}

/** One row of the settings dialog: a label, its help text and the toggle. */
function SettingsToggle(props: {
  label: string;
  help: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}): import("@solidjs/web").JSX.Element {
  return (
    <div class="flex items-center justify-between gap-4 rounded-lg border border-border/60 p-3">
      <div class="flex min-w-0 flex-col gap-0.5">
        <span class="text-sm font-medium">{props.label}</span>
        <span class="text-xs text-muted-foreground">{props.help}</span>
      </div>
      <Switch
        aria-label={props.label}
        checked={props.checked}
        onCheckedChange={props.onCheckedChange}
      />
    </div>
  );
}
