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
 *
 * This file is the container: the shell, the effects and the settings dialog.
 * The feed and events lists live in `notifications-events.tsx`, the what's-new
 * list in `notifications-whats-new.tsx` and the settings row in
 * `notifications-settings.tsx`.
 */

import { createEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";

import { ariaBool } from "@/lib/aria";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { Icon } from "./icons";
import { swipeDismiss } from "./swipe-dismiss";
import { Events, NotificationList } from "./notifications-events";
import { SettingsToggle } from "./notifications-settings";
import { WhatsNew } from "./notifications-whats-new";
import { st } from "./text";
import type {
  DeskEvent,
  Notification,
  NotificationFeed,
  NotificationSettings,
} from "./types";
import { fetchEvents } from "@/lib/notifications";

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
  /** Mark one row read without opening it (the visible-rows observer). */
  onMarkRead: (item: Notification) => void;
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
  const [mounted, setMounted] = createSignal(props.open);
  const [closing, setClosing] = createSignal(false);
  // The phone sheet: the handle drags it down to dismiss, like search.
  const [dragY, setDragY] = createSignal(0);
  const [draggingSheet, setDraggingSheet] = createSignal(false);
  let dragPointer: number | null = null;
  let dragOrigin = 0;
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
    setDragY(0);
    props.onClose();
  };

  // Full-screen on the phone: a right swipe goes back to the page underneath.
  const swipe = swipeDismiss(close, {
    ignore: '[data-slot="dialog-content"]',
  });

  const onHandleDown = (event: PointerEvent): void => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    dragPointer = event.pointerId;
    dragOrigin = event.clientY;
    setDraggingSheet(true);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    event.preventDefault();
  };

  const onHandleMove = (event: PointerEvent): void => {
    if (!draggingSheet() || event.pointerId !== dragPointer) {
      return;
    }
    setDragY(Math.max(0, event.clientY - dragOrigin));
  };

  const endDrag = (dismiss: boolean): void => {
    if (!draggingSheet()) {
      return;
    }
    const travelled = dragY();
    dragPointer = null;
    setDraggingSheet(false);
    if (dismiss && travelled > 110) {
      setDragY(0);
      close();
      return;
    }
    setDragY(0);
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
          data-slot="notifications-scrim"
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
          data-dragging={draggingSheet() ? "true" : undefined}
          role="dialog"
          aria-modal={ariaBool(modal())}
          aria-label={st("desk.notifications.title")}
          tabindex="-1"
          {...swipe}
          style={{ "--sheet-drag-y": `${dragY()}px` }}
          class={[
            "fixed z-50 flex w-full flex-col border-l border-border bg-background shadow-2xl",
            sheet()
              ? "ferris-notification-sheet right-0 top-0 h-dvh max-w-md"
              : `ferris-notification-panel bottom-0 right-0 top-12 md:w-96 ${offset()}`,
          ]}
          onKeyDown={trapTab}
        >
          <div
            class="ferris-notification-handle"
            aria-hidden="true"
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={() => endDrag(true)}
            onPointerCancel={() => endDrag(false)}
            onLostPointerCapture={() => endDrag(false)}
          />
          <Tabs
            id="notification-tabs"
            defaultValue="notifications"
            class="flex min-h-0 flex-1 flex-col gap-0!"
          >
            {/* Tabs on the left, panel actions inline on the right. On the
                phone the view is full screen, so it closes with a back
                chevron like every other screen. */}
            <div class="flex shrink-0 items-center gap-1 border-b border-border px-2 py-2 md:px-3">
              <Button
                variant="ghost"
                size="icon-sm"
                class="size-9 shrink-0 md:hidden"
                aria-label={st("common.back")}
                title={st("common.back")}
                onClick={close}
              >
                <Icon name="chevron-left" class="size-5" />
              </Button>
              <TabsList class="h-7! max-md:h-11!">
                <TabsTrigger value="notifications" class="h-6! text-xs! max-md:h-10!">
                  {st("desk.notifications.title")}
                </TabsTrigger>
                <TabsTrigger value="events" class="h-6! text-xs! max-md:h-10!">
                  {st("desk.notifications.tab.events")}
                </TabsTrigger>
                <TabsTrigger value="whats-new" class="h-6! text-xs! max-md:h-10!">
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
                  class="size-7 max-md:hidden"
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
              <NotificationList
                feed={props.feed}
                loading={props.loading}
                error={props.error}
                onRefresh={props.onRefresh}
                onOpen={props.onOpen}
                onDismiss={props.onDismiss}
                onMarkRead={props.onMarkRead}
              />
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

export default NotificationsPanel;
