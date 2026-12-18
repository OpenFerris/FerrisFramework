/**
 * The shell's global overlays: search palette, notification panel/sheet and
 * theme picker.
 *
 * They are interaction-time code, so each module is lazy: the first paint
 * ships the chrome, not the palettes. The shell owns the open signals and the
 * "seen" latches; this component only wires them to the lazy modules, keeping
 * that plumbing out of `shell.tsx`.
 */

import { createEffect, createSignal, lazy, Loading, Show } from "solid-js";
import { Errored } from "@solidjs/web";

import type { Workspace } from "@/lib/modules";

import type { NotificationsPanelMode } from "./notifications-panel";
import type {
  Notification,
  NotificationFeed,
  NotificationSettings,
} from "./types";

const SearchDialog = lazy(() => import("./search-dialog"));
const NotificationsPanel = lazy(() => import("./notifications-panel"));
const ThemeDialog = lazy(() => import("./theme-dialog"));

export interface GlobalOverlaysProps {
  searchOpen: boolean;
  onCloseSearch: () => void;
  workspaces: Workspace[];

  notificationsOpen: boolean;
  notificationsMode: NotificationsPanelMode;
  onCloseNotifications: () => void;
  feed: NotificationFeed;
  settings: NotificationSettings;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onMarkAllRead: () => void;
  onMarkRead: (item: Notification) => void;
  onDismiss: (item: Notification) => void;
  onOpenNotification: (item: Notification) => void;
  onSaveSettings: (next: NotificationSettings) => Promise<string | null>;
  rail: boolean;
  sidebarExpanded: boolean;

  themeOpen: boolean;
  onCloseTheme: () => void;
}

export function GlobalOverlays(props: GlobalOverlaysProps) {
  // Latches: a module stays mounted after its first open so the notification
  // sheet can play its exit animation instead of vanishing with the chunk.
  const [searchSeen, setSearchSeen] = createSignal(props.searchOpen);
  const [notificationsSeen, setNotificationsSeen] = createSignal(props.notificationsOpen);
  const [themeSeen, setThemeSeen] = createSignal(props.themeOpen);
  createEffect(
    () => props.searchOpen,
    (open) => {
      if (open) {
        setSearchSeen(true);
      }
    },
  );
  createEffect(
    () => props.notificationsOpen,
    (open) => {
      if (open) {
        setNotificationsSeen(true);
      }
    },
  );
  createEffect(
    () => props.themeOpen,
    (open) => {
      if (open) {
        setThemeSeen(true);
      }
    },
  );

  return (
    <Errored
      fallback={(error) => {
        // A stale deploy can leave a lazy overlay chunk missing. Keep the rest
        // of the shell reactive instead of halting every signal behind it; a
        // reload picks up the new index and its hashed chunks.
        console.error("Desk overlay chunk failed", error());
        return null;
      }}
    >
    <Loading fallback={null}>
      <Show when={searchSeen()}>
        <SearchDialog
          open={props.searchOpen}
          onClose={props.onCloseSearch}
          workspaces={props.workspaces}
        />
      </Show>

      <Show when={notificationsSeen()}>
        <NotificationsPanel
          open={props.notificationsOpen}
          mode={props.notificationsMode}
          onClose={props.onCloseNotifications}
          feed={props.feed}
          settings={props.settings}
          loading={props.loading}
          error={props.error}
          onRefresh={props.onRefresh}
          onMarkAllRead={props.onMarkAllRead}
          onMarkRead={props.onMarkRead}
          onDismiss={props.onDismiss}
          onOpen={props.onOpenNotification}
          onSaveSettings={props.onSaveSettings}
          rail={props.rail}
          sidebarExpanded={props.sidebarExpanded}
        />
      </Show>

      <Show when={themeSeen()}>
        <ThemeDialog open={props.themeOpen} onClose={props.onCloseTheme} />
      </Show>
    </Loading>
    </Errored>
  );
}
