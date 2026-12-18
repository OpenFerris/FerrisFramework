/**
 * Remember the collection view a page actually opened.
 *
 * Every collection page calls this with its own DocType and view once its
 * metadata is ready; the next visit to the DocType index opens that view again
 * until the user switches to another one, or opens an explicit view URL.
 *
 * The write waits for the account preferences to load so it merges with the
 * server's `view_preferences` envelope instead of replacing it with the local
 * cache on a cold tab.
 */

import { createEffect, type Accessor } from "solid-js";

import { usePreferencesOptional } from "@/app/preferences";
import { useSession } from "@/app/session";
import type { CollectionView } from "@/lib/list-views";
import { rememberView } from "@/lib/view-selection";

export function useRememberCollectionView(
  doctype: Accessor<string>,
  view: CollectionView,
  ready: Accessor<boolean> = () => true,
): void {
  const preferences = usePreferencesOptional();
  const session = useSession();
  const preferencesReady = (): boolean => {
    if (preferences === null) {
      return true;
    }
    // Offline starts keep the local cache; only an authenticated account waits
    // for the server envelope before writing the new remembered view.
    const sessionStatus =
      typeof session.status === "function" ? session.status() : "authenticated";
    if (sessionStatus !== "authenticated") {
      return true;
    }
    const status = preferences.status();
    return status !== "idle" && status !== "loading";
  };
  createEffect(
    () => [doctype(), ready(), preferencesReady()] as const,
    ([name, active, prefsReady]) => {
      if (active && prefsReady) {
        rememberView(name, view);
      }
    },
  );
}
