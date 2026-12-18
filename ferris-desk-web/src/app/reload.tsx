/**
 * In-app view reload for the pull-down gesture.
 *
 * A browser navigation would drop the pulse logo and paint the launch canvas
 * until the new document boots (a black flash on the installed app). Instead
 * the current route component is remounted in place after dropping every view
 * cache: the shell, the navigation bars and the session stay mounted, while
 * the view reads fresh data.
 */

import { createSignal, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { invalidateDeskIcons } from "@/lib/desktop";
import { invalidateDoc } from "@/lib/doc-cache";
import { invalidateFormCache } from "@/lib/form-cache";
import { invalidateListCache } from "@/lib/list-cache";
import { invalidateMeta } from "@/lib/meta-cache";
import { invalidateWorkspacePage } from "@/lib/workspaces";

const [viewEpoch, setViewEpoch] = createSignal(1);

/** Drop every route-view cache and remount the current route component. */
export function refreshView(): void {
  invalidateMeta();
  invalidateDoc();
  invalidateListCache();
  invalidateFormCache();
  invalidateWorkspacePage();
  invalidateDeskIcons();
  setViewEpoch((current) => current + 1);
}

/** Wrap a route component so a view refresh remounts only its own subtree. */
export function reloadableView(Component: () => JSX.Element): () => JSX.Element {
  return function ReloadableView() {
    return (
      <Show when={viewEpoch()} keyed>
        {(key) => {
          void key;
          return <Component />;
        }}
      </Show>
    );
  };
}
