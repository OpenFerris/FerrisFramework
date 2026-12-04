/**
 * The collection views' contribution to the global top bar.
 *
 * Every collection route (list, kanban, calendar, tree, gantt, report) is a
 * peer: the same DocType, the same module, one URL per mode. The Leptos Desk
 * publishes one shared bar for all of them — the view switcher, "Reload",
 * when the DocType grants it "New", and its declared `DocType Action` rows
 * (`ferris-web/src/views/views_components/collection.rs`,
 * `use_collection_actions`) — instead of letting each view draw its own
 * toolbar.
 *
 * This is the Solid twin of that function. The page keeps its own metadata
 * signal (the raw `DynMeta` payload), passes the mode it renders and its own
 * refresh callback, and this hook publishes into the shell registry in
 * `components/form/form-bar.tsx`. The shell owns the bar, so a page cannot hand
 * it props: the registry is the seam.
 *
 * The pure half (`resolveCollectionTarget`, `collectionBarState`) is separate
 * from the hook so the rules can be pinned without a router or a session.
 */

import { useNavigate, useParams } from "@solidjs/router";
import { createEffect, onCleanup, type Accessor } from "solid-js";

import { useSession } from "@/app/session";
import { tOr } from "@/app/text";
import {
  useFormBar,
  type FormBarState,
  type FormBarSwitcher,
} from "@/components/form/form-bar";
import {
  declaredActionGroups,
  runDocTypeAction,
} from "@/lib/doctype-actions";
import {
  visibleActions,
  type DocTypeAction,
} from "@/lib/form-doctype";
import { canCreate, readListMeta, type ListMeta } from "@/lib/list-meta";
import {
  viewModes,
  type CollectionView,
  type CollectionViewMode,
} from "@/lib/list-views";
import { documentPath } from "@/lib/rows";

/** Where a collection's documents live: module, DocType and the create URL. */
export interface CollectionTarget {
  module: string;
  doctype: string;
  /** `/desk/<module>/<doctype>/new`, both segments path-encoded. */
  newHref: string;
}

/**
 * Resolve the module and the DocType, metadata first and the route second.
 *
 * A legacy route (`/kanban/:doctype`) has no `:module`; the DocType's metadata
 * names it. When the metadata carries no name either (a malformed payload that
 * still parsed), the route's segments are the last honest source.
 */
export function resolveCollectionTarget(
  meta: ListMeta,
  routeModule: string,
  routeDoctype: string,
): CollectionTarget {
  const doctype = meta.name.trim() !== "" ? meta.name : routeDoctype;
  const declaredModule = meta.module.trim() !== "" ? meta.module : routeModule;
  const module = declaredModule !== "" ? declaredModule : doctype;
  return { module, doctype, newHref: documentPath(module, doctype, "new") };
}

/** The state a collection route publishes into the shell bar. */
export interface CollectionBarOptions {
  meta: ListMeta;
  /** The mode this page renders, so the switcher can name it. */
  view: CollectionView;
  target: CollectionTarget;
  /** `canCreate(meta, roles)`: the DOCTYPE's affordance, resolved by the hook. */
  canCreate: boolean;
  /** The page's own refresh (a query re-run, never a browser reload). */
  onReload: () => void;
  /** Navigate to the create form; the hook builds it from `target.newHref`. */
  onNew: () => void;
  /** The DocType's declared actions, hidden rows already excluded. */
  actions: readonly DocTypeAction[];
  /** Run one action through the shared `runDocTypeAction` path. */
  onAction: (action: DocTypeAction) => void;
}

/**
 * Build the bar state for a collection page.
 *
 * The order is the reference's: the view switcher (only when the DocType
 * declares more than one mode), the icon-only reload, and "New" as the primary
 * while the metadata grants creation. Status stays empty: a collection has no
 * document lifecycle. The "⋯" group carries the DocType's declared actions,
 * exactly as on the form, and is absent when the DocType declares none.
 */
export function collectionBarState(options: CollectionBarOptions): FormBarState {
  const {
    meta,
    view,
    target,
    canCreate: mayCreate,
    onReload,
    onNew,
    actions,
    onAction,
  } = options;
  const modes: CollectionViewMode[] = viewModes(meta, target.module, target.doctype);
  const current = modes.find((mode) => mode.id === view) ?? modes[0];
  const switcher: FormBarSwitcher | null =
    modes.length > 1 && current !== undefined
      ? { label: current.label, options: modes, current }
      : null;

  return {
    status: null,
    doctype: target.doctype,
    saving: false,
    actions: [
      {
        icon: "refresh",
        label: tOr("views.common.reload", "Reload"),
        run: onReload,
      },
    ],
    switcher,
    primary: mayCreate
      ? {
          label: tOr("views.common.new", "New"),
          icon: "plus",
          disabled: false,
          run: onNew,
        }
      : null,
    // The same `DocType Action` rows the form renders. A view without a
    // DocType (settings, a plugin page) has no metadata to declare them and
    // publishes none; there is no separate top-bar slot in the WIT contract.
    groups: declaredActionGroups(actions, onAction),
  };
}

/**
 * Publish a collection page's chrome into the shell's single top bar.
 *
 * Call it once during the page's setup with the raw metadata signal the page
 * already fetched. The effect re-publishes when the metadata (or the route's
 * module/DocType) changes, publishes nothing while it is absent, and clears the
 * registry on unmount so the next route starts from its own bar.
 *
 * `rawMeta` is `unknown` on purpose: it is the server payload, read through
 * `readListMeta` exactly once per publish.
 */
export function useCollectionActions(
  rawMeta: Accessor<unknown>,
  view: CollectionView,
  onReload: () => void,
): void {
  const registry = useFormBar();
  const navigate = useNavigate();
  const params = useParams();
  const session = useSession();

  const runAction = (action: DocTypeAction) => {
    const target = resolveCollectionTarget(
      readListMeta(rawMeta()),
      params.module ?? "",
      params.doctype ?? "",
    );
    void runDocTypeAction(action, {
      module: target.module,
      navigate: (href) => void navigate(href),
    }).then((ran) => {
      // A method may have changed the rows; a route or widget has left the page.
      if (ran) {
        onReload();
      }
    });
  };

  createEffect(
    () => {
      if (registry === null) {
        return null;
      }
      const raw = rawMeta();
      if (raw === null || raw === undefined) {
        return null;
      }
      const meta = readListMeta(raw);
      const target = resolveCollectionTarget(
        meta,
        params.module ?? "",
        params.doctype ?? "",
      );
      const roles = session.user()?.roles ?? [];
      return collectionBarState({
        meta,
        view,
        target,
        canCreate: canCreate(meta, roles),
        onReload,
        onNew: () => {
          void navigate(target.newHref);
        },
        actions: visibleActions(raw),
        onAction: runAction,
      });
    },
    (state) => {
      registry?.publish(state);
    },
  );

  onCleanup(() => registry?.publish(null));
}
