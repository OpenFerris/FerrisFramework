/**
 * Resolve which collection view a DocType index (`/desk/:module/:doctype` and
 * `/desk/workspace/:workspace/:doctype`) should open.
 *
 * The choice waits for the effective metadata and the account preferences: the
 * remembered view lives in `User.view_preferences`, so resolving from the
 * pre-hydration cache would ignore a last view saved on another device. The
 * fallback order is the enabled remembered view, the DocType's declared
 * `default_view` (list when unset), and the list.
 */

import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";

import { usePreferences } from "@/app/preferences";
import { useSession } from "@/app/session";
import { readListMeta, type ListMeta } from "@/lib/list-meta";
import { effectiveCollectionView, type CollectionView } from "@/lib/list-views";
import { loadMeta } from "@/lib/meta-cache";
import { rememberedView } from "@/lib/view-selection";

export interface CollectionIndex {
  /** True while metadata or account preferences are still unresolved. */
  loading: Accessor<boolean>;
  /** The resolved view, or `null` while loading. */
  view: Accessor<CollectionView | null>;
}

export function useCollectionIndex(doctype: Accessor<string>): CollectionIndex {
  const preferences = usePreferences();
  const session = useSession();
  const [meta, setMeta] = createSignal<ListMeta | null>(null);
  const [loadedFor, setLoadedFor] = createSignal<string | null>(null);
  let loadToken = 0;

  createEffect(
    () => doctype().trim(),
    (type) => {
      const token = ++loadToken;
      setMeta(null);
      setLoadedFor(null);
      if (type === "") {
        setLoadedFor("");
        return;
      }
      void loadMeta(type).then((raw) => {
        if (token !== loadToken) {
          return;
        }
        setMeta(raw === null ? null : readListMeta(raw));
        setLoadedFor(type);
      });
    },
  );

  const preferencesReady = (): boolean => {
    // An offline start never fetches preferences: resolve from the local cache.
    if (session.status() !== "authenticated") {
      return true;
    }
    const status = preferences.status();
    return status !== "idle" && status !== "loading";
  };

  // Metadata reads and the preferences GET run together; the route resolves
  // only when both answered (or the preferences read failed and left the cache).
  const loading = createMemo(
    () => loadedFor() !== doctype().trim() || !preferencesReady(),
  );

  const view = createMemo<CollectionView | null>(() => {
    if (loading()) {
      return null;
    }
    const type = doctype().trim();
    if (type === "") {
      return "list";
    }
    const current = meta();
    if (current === null) {
      // A metadata failure belongs to the page that renders the error state.
      return "list";
    }
    const remembered = rememberedView(
      preferences.preferences().view_preferences,
      type,
    );
    return effectiveCollectionView(current, remembered);
  });

  return { loading, view };
}
