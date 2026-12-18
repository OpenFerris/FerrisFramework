/**
 * The collection views' contribution to the global top bar, and the surfaces
 * their declared `DocType Action` rows run against.
 *
 * Every collection route (list, kanban, calendar, tree, gantt, report) is a
 * peer: the same DocType, the same module, one URL per mode. The Leptos Desk
 * publishes one shared bar for all of them — the view switcher, "Reload",
 * when the DocType grants it "New", and its declared `DocType Action` rows
 * (`ferris-web/src/views/views_components/collection.rs`,
 * `use_collection_actions`) — instead of letting each view draw its own
 * toolbar.
 *
 * This is the Solid twin of that function, now over the shared action model:
 * `collection-surface.ts` builds the `ActionSurface` a collection hands the
 * runner (selection, applied filters, the synthetic rule facts), and
 * `collectionActionGroups` turns the declared rows into the bar's "⋯" menu.
 * The page keeps its own metadata signal (the raw `DynMeta` payload), passes
 * the mode it renders and its own refresh callback, and this hook publishes
 * into the shell registry in `components/form/form-bar.tsx`. The shell owns the
 * bar, so a page cannot hand it props: the registry is the seam.
 *
 * The pure half (`collectionActionGroups`, `collectionBarState`) is separate
 * from the hook so the rules can be pinned without a router or a session.
 */

import { useParams } from "@solidjs/router";
import { useViewTransitionNavigate } from "@/app/view-transition";
import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";

import { isIcon } from "@/app/icons";
import { useSession } from "@/app/session";
import { useCustomPermissions } from "@/lib/custom-permissions";
import { tOr } from "@/app/text";
import {
  useFormBar,
  type FormBarButton,
  type FormBarMenuGroup,
  type FormBarMenuItem,
  type FormBarPrimary,
  type FormBarState,
  type FormBarSwitcher,
} from "@/components/form/form-bar";
import type { ListIconName } from "@/components/list/icons";
import { type ActionRunner, type ActionSurface } from "@/lib/action-model";
import { useActionRunner } from "@/lib/action-runner";
import { collectionFacts, collectionSurface } from "@/lib/collection-surface";
import {
  actionLabel,
  visibleActions,
  type DeclaredAction,
} from "@/lib/form-doctype";
import {
  canCreate as metaCanCreate,
  canDelete as metaCanDelete,
  canWrite as metaCanWrite,
  readListMeta,
  type ListMeta,
} from "@/lib/list-meta";
import {
  viewModes,
  type CollectionView,
  type CollectionViewMode,
} from "@/lib/list-views";
import { documentPath } from "@/lib/rows";
import { workspaceDocumentRoute } from "@/lib/modules";
import { useWorkspaceRoute } from "@/app/workspace-route";
import { loadDesk, type RulesArtifact } from "@/lib/wasm";

/** Where a collection's documents live: module, DocType and the create URL. */
interface CollectionTarget {
  module: string;
  doctype: string;
  /** The workspace whose path scopes the links, or `null` on the global routes. */
  workspace: string | null;
  /** `/desk/<module>/<doctype>/new` or the workspace-scoped variant. */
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
  workspace: string | null = null,
): CollectionTarget {
  const doctype = meta.name.trim() !== "" ? meta.name : routeDoctype;
  const declaredModule = meta.module.trim() !== "" ? meta.module : routeModule;
  const module = declaredModule !== "" ? declaredModule : doctype;
  return {
    module,
    doctype,
    workspace,
    newHref:
      workspace === null
        ? documentPath(module, doctype, "new")
        : workspaceDocumentRoute(workspace, doctype, "new"),
  };
}

/* -------------------------------------------------------------------------- */
/* The "⋯" menu                                                                */
/* -------------------------------------------------------------------------- */

/** The runner calls the bar needs; `ActionRunner` satisfies it. */
type CollectionActionRunner = Pick<
  ActionRunner,
  "available" | "run" | "isBusy"
>;

/**
 * Whether the collection bar may offer one declared row.
 *
 * This is the bar's own policy on top of `runner.available`:
 *
 * - `context` must include collections (`collection`/`both`); a document or
 *   global action belongs to another surface;
 * - `placement = button` is reserved for a `Button` field, so the bar declines
 *   it (menu/toolbar/primary all reach the one "⋯" menu);
 * - `target = selection` needs a checked row, `query` always applies, and
 *   `document`/`none` cannot be answered by a collection request.
 */
function collectionActionOffered(
  action: DeclaredAction,
  surface: ActionSurface,
): boolean {
  if (action.hidden || action.placement === "button") {
    return false;
  }
  if (action.context !== "collection" && action.context !== "both") {
    return false;
  }
  const selection = surface.selection?.length ?? surface.facts.selectionCount;
  switch (action.target) {
    case "selection":
      return selection > 0;
    case "query":
      return true;
    default:
      return false;
  }
}

/**
 * The label a selection action shows, with the checked count appended.
 *
 * UI decision: the count is part of the affordance ("Reconocer (3)"), so the
 * operator knows how many documents the click will touch before opening the
 * confirmation. The author keeps control: a label containing `{count}` is
 * interpolated instead of suffixed, so the token can sit anywhere in the text.
 */
export function selectionActionLabel(
  action: DeclaredAction,
  selectionCount: number,
): string {
  const label = actionLabel(action);
  if (action.target !== "selection" || selectionCount <= 0) {
    return label;
  }
  if (label.includes("{count}")) {
    return label.replaceAll("{count}", String(selectionCount));
  }
  return `${label} (${selectionCount})`;
}

/**
 * A declared icon as the bar's narrower name union.
 *
 * The resolver paints a `Circle` for an unknown Lucide name, while the action
 * contract says an unknown icon means *no* icon. Resolve once here and omit
 * the property when the name is not in the curated map. The row menu uses the
 * same rule, so both surfaces drop the same unknown names.
 */
export function declaredActionIcon(
  action: DeclaredAction,
): ListIconName | undefined {
  const declared = action.icon.trim();
  if (declared === "") {
    return undefined;
  }
  // Valid Lucide ids, custom SVGs and image URLs all survive; only a name the
  // renderer would draw as the fallback `Circle` means "no icon".
  if (!isIcon(declared) && declared.toLowerCase() !== "circle") {
    return undefined;
  }
  return declared as ListIconName;
}

/** Server order mirrored locally: group (empty first), order, then label. */
function compareActions(left: DeclaredAction, right: DeclaredAction): number {
  if (left.group !== right.group) {
    return left.group.localeCompare(right.group);
  }
  if (left.order !== right.order) {
    return left.order - right.order;
  }
  return actionLabel(left).localeCompare(actionLabel(right));
}

interface CollectionActionMenuOptions {
  /** The DocType's declared rows (hidden ones included; filtered here). */
  actions: readonly DeclaredAction[];
  surface: ActionSurface;
  runner: CollectionActionRunner;
}

/**
 * Build the bar's menu groups from the declared rows.
 *
 * Each `group` value becomes one menu section (the bar draws a divider between
 * groups), and the rows inside keep the server's `order`/label order. The
 * action's own icon, description and in-flight state travel with the item; a
 * group with no surviving row is omitted instead of opening an empty menu.
 */
/** A false `enabled_if` hides the row unless the metadata opts into disabled. */
function collectionActionEnabled(
  action: DeclaredAction,
  surface: ActionSurface,
): boolean {
  if (action.enabledIf.trim() === "") {
    return true;
  }
  try {
    return surface.evaluate(action.enabledIf) !== false;
  } catch {
    return true;
  }
}

/** The offered rows, in the server's `group`/`order`/label order. */
function offeredCollectionActions(
  options: CollectionActionMenuOptions,
): DeclaredAction[] {
  const { actions, surface, runner } = options;
  return actions
    .filter(
      (action) =>
        collectionActionOffered(action, surface) &&
        runner.available(action, surface),
    )
    .sort(compareActions);
}

/** One `group` value per menu section; rows keep the server's order. */
function collectionMenuGroups(
  actions: readonly DeclaredAction[],
  surface: ActionSurface,
  runner: CollectionActionRunner,
): FormBarMenuGroup[] {
  const selectionCount = surface.selection?.length ?? surface.facts.selectionCount;
  const groups: FormBarMenuGroup[] = [];
  let current: FormBarMenuGroup | null = null;
  let currentGroup: string | null = null;
  for (const action of actions) {
    if (current === null || currentGroup !== action.group) {
      current = { items: [] };
      groups.push(current);
      currentGroup = action.group;
    }
    const item: FormBarMenuItem = {
      label: selectionActionLabel(action, selectionCount),
      icon: declaredActionIcon(action),
      description:
        action.description.trim() !== "" ? action.description : undefined,
      destructive: action.variant === "danger" ? true : undefined,
      busy: runner.isBusy(action.name),
      disabled: !collectionActionEnabled(action, surface),
      run: () => runner.run(action, surface),
    };
    current.items.push(item);
  }
  return groups;
}

/** The menu-only view: every offered row, regardless of placement. */
export function collectionActionGroups(
  options: CollectionActionMenuOptions,
): FormBarMenuGroup[] {
  return collectionMenuGroups(
    offeredCollectionActions(options),
    options.surface,
    options.runner,
  );
}

interface CollectionActionBarOptions extends CollectionActionMenuOptions {
  /** The bar already owns a primary (New, the selection menu). */
  hasPrimary: boolean;
}

interface CollectionActionBar {
  groups: FormBarMenuGroup[];
  buttons: FormBarButton[];
  primary: FormBarPrimary | null;
}

/**
 * Split the offered rows by `placement`.
 *
 * `menu` goes to the "⋯" groups, `toolbar` to labelled buttons, and the first
 * `primary` takes the bar's primary slot **only when the page has not already
 * taken it** (New, the list's selection menu); the rest fall back to buttons.
 * `button` never reaches this surface.
 */
export function collectionActionBar(
  options: CollectionActionBarOptions,
): CollectionActionBar {
  const { surface, runner, hasPrimary } = options;
  const selectionCount = surface.selection?.length ?? surface.facts.selectionCount;
  const menu: DeclaredAction[] = [];
  const buttons: FormBarButton[] = [];
  let primary: FormBarPrimary | null = null;

  for (const action of offeredCollectionActions(options)) {
    const label = selectionActionLabel(action, selectionCount);
    const icon = declaredActionIcon(action);
    const busy = runner.isBusy(action.name);
    const disabled = !collectionActionEnabled(action, surface);
    const run = () => runner.run(action, surface);

    if (action.placement === "primary" && !hasPrimary && primary === null) {
      primary = { label, icon, disabled: disabled || busy, run };
      continue;
    }
    if (action.placement === "menu") {
      menu.push(action);
      continue;
    }
    buttons.push({
      label,
      icon,
      variant: action.variant === "primary" ? "default" : "outline",
      title: action.description.trim() !== "" ? action.description : undefined,
      busy,
      disabled,
      run,
    });
  }

  return {
    groups: collectionMenuGroups(menu, surface, runner),
    buttons,
    primary,
  };
}

/* -------------------------------------------------------------------------- */
/* The bar                                                                     */
/* -------------------------------------------------------------------------- */

/** The state a collection route publishes into the shell bar. */
interface CollectionBarOptions {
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
  actions: readonly DeclaredAction[];
  /** The action surface this page publishes, see `collectionSurface`. */
  surface: ActionSurface;
  /** The page already owns a primary (New or the list's selection menu). */
  hasPrimary?: boolean;
  /** Availability, busy state and execution for the declared rows. */
  runner: CollectionActionRunner;
}

/**
 * Build the bar state for a collection page.
 *
 * The order is the reference's: the view switcher (only when the DocType
 * declares more than one mode), the icon-only reload, and "New" as the primary
 * while the metadata grants creation. Status stays empty: a collection has no
 * document lifecycle. The "⋯" group carries the DocType's declared actions,
 * exactly as on the form, and is absent when none survives the surface's
 * context/target filters.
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
    surface,
    runner,
  } = options;
  const modes: CollectionViewMode[] = viewModes(
    meta,
    target.module,
    target.doctype,
    target.workspace,
  );
  const current = modes.find((mode) => mode.id === view) ?? modes[0];
  const switcher: FormBarSwitcher | null =
    modes.length > 1 && current !== undefined
      ? { label: current.label, options: modes, current }
      : null;

  const parts = collectionActionBar({
    actions,
    surface,
    runner,
    // A board's only primary is New; a page with its own primary passes
    // `hasPrimary: true` so a declared primary falls back to a toolbar button.
    hasPrimary: options.hasPrimary ?? mayCreate,
  });
  const pagePrimary: FormBarPrimary | null = mayCreate
    ? {
        label: tOr("views.common.new", "New"),
        icon: "plus",
        disabled: false,
        run: onNew,
      }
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
    primary: pagePrimary ?? parts.primary,
    buttons: parts.buttons,
    // The same `DocType Action` rows the form renders. A view without a
    // DocType (settings, a plugin page) has no metadata to declare them and
    // publishes none; there is no separate top-bar slot in the WIT contract.
    groups: parts.groups,
  };
}

/** The optional surface inputs a collection page can supply. */
interface CollectionActionOptions {
  /**
   * The runner to use. Omitted in product code: the shell's
   * `ActionRunnerProvider` is mounted once beside the session.
   */
  runner?: ActionRunner;
  /** The checked names, when the view can select rows (the list). */
  selection?: Accessor<readonly string[]>;
  /** The applied advanced + quick filters, forwarded to a `query` action. */
  filters?: Accessor<readonly unknown[]>;
}

/**
 * Publish a collection page's chrome into the shell's single top bar.
 *
 * Call it once during the page's setup with the raw metadata signal the page
 * already fetched. The effect re-publishes when the metadata (or the route's
 * module/DocType, the selection or the filters) changes, publishes nothing
 * while it is absent, and clears the registry on unmount so the next route
 * starts from its own bar.
 *
 * `rawMeta` is `unknown` on purpose: it is the server payload, read through
 * `readListMeta` exactly once per publish. The rule evaluator is the `list`
 * artifact (`loadDesk("list")`, cached with the page's own copy); until it
 * answers, every expression fails open and no action is hidden by a slow
 * module.
 */
export function useCollectionActions(
  rawMeta: Accessor<unknown>,
  view: CollectionView,
  onReload: () => void,
  options: CollectionActionOptions = {},
): void {
  const registry = useFormBar();
  const navigate = useViewTransitionNavigate();
  const params = useParams();
  const session = useSession();
  const workspace = useWorkspaceRoute();
  // The shell provides the runner in product code; a test or an embedded
  // surface can hand its own and avoid mounting the provider.
  const runner = options.runner ?? useActionRunner();
  const customPermissions = useCustomPermissions(() => params.doctype ?? "");
  const [rules, setRules] = createSignal<RulesArtifact | null>(null);

  // One artifact per app: the list page already loaded it, and a board that
  // declares no rule-bearing action never waits on it. A failure is not
  // retried here; `evaluate` fails open until a later mount loads it.
  createEffect(
    () => rules() === null,
    (missing) => {
      if (!missing) {
        return;
      }
      void loadDesk("list").then((loaded) => {
        if (loaded.ok) {
          setRules(loaded.module);
        }
      });
    },
  );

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
        workspace?.name ?? null,
      );
      const roles = session.user()?.roles ?? [];
      const selection = options.selection?.() ?? [];
      const filters = options.filters?.() ?? [];
      const surface = collectionSurface({
        doctype: target.doctype,
        facts: collectionFacts({
          roles,
          customPermissions: customPermissions(),
          canWrite: metaCanWrite(meta, roles),
          canCreate: metaCanCreate(meta, roles),
          canDelete: metaCanDelete(meta, roles),
          selectionCount: selection.length,
        }),
        artifact: rules(),
        selection,
        filters,
        navigate: (href) => void navigate(href),
        onRefreshList: onReload,
      });
      return collectionBarState({
        meta,
        view,
        target,
        canCreate: metaCanCreate(meta, roles),
        onReload,
        onNew: () => {
          void navigate(target.newHref);
        },
        actions: visibleActions(raw),
        surface,
        runner,
      });
    },
    (state) => {
      registry?.publish(state);
    },
  );

  onCleanup(() => registry?.publish(null));
}
