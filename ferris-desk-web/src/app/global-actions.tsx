/**
 * The install-wide `DocType Action` rows the shell paints in every route.
 *
 * A global action (`context = Global`, `target = None`) is not owned by a
 * DocType: `GET /api/actions` returns the rows the caller may see and the shell
 * offers them in the top bar, where every route can reach them. The list is
 * per-user (permissions filter it), so the module caches it per signed-in
 * account and the next identity never reads the previous one's rows.
 *
 * This module owns three things and nothing else:
 *
 * - the one cached read (`useGlobalActions`), parsed by `visibleActions`;
 * - the placement partition (`paintGlobalActions`) between the labelled
 *   primary/toolbar slots and the "⋯" menu;
 * - the `ActionSurface` a global run hands to the runner, with the synthetic
 *   session facts and the core's own rule evaluator (fail-open for paint).
 *
 * It never posts anything: `useActionRunner()` executes the row and the server
 * resolves it (`POST /api/action/global/{action}`).
 */

import { createEffect, createMemo, createSignal, For, Show, type Accessor } from "solid-js";
import { useViewTransitionNavigate } from "./view-transition";

import { useSession } from "@/app/session";
import { Icon } from "@/app/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown";
import { Spinner } from "@/components/ui/spinner";
import { useActionRunner } from "@/lib/action-runner";
import {
  actionFactsFields,
  type ActionFacts,
  type ActionSurface,
  type DeclaredAction,
} from "@/lib/action-model";
import { ariaBool } from "@/lib/aria";
import { apiGet } from "@/lib/effects";
import { actionLabel, visibleActions } from "@/lib/form-doctype";
import { evaluateRule, loadDesk, type RulesArtifact } from "@/lib/wasm";

import type { WebUser } from "./types";

/** The global action list endpoint (`authentication required`). */
export const GLOBAL_ACTIONS_PATH = "/api/actions";

export type GlobalActionsStatus = "idle" | "loading" | "ready" | "error";

/**
 * The last successful answer and the account it belongs to.
 *
 * One tab asks once: the shell is the only consumer, and a remount must not
 * re-fetch rows that a previous paint already received. The owner key is the
 * invalidation rule — a different signed-in account drops the cache.
 */
let cache: DeclaredAction[] | null = null;
let cachedFor: string | null = null;

/** Forget the cached rows (a different account, or an explicit reload). */
export function invalidateGlobalActions(): void {
  cache = null;
  cachedFor = null;
}

/**
 * A `Button` row has no host here.
 *
 * `Button` placement is rendered by a `Button` field, and a global action is
 * not a field of any DocType. The bar menu is its only home, so the parsed row
 * is painted there instead of disappearing: that is the metadata's intent, not
 * a compatibility alias.
 */
function withMenuPlacement(action: DeclaredAction): DeclaredAction {
  return action.placement === "button" ? { ...action, placement: "menu" } : action;
}

async function requestGlobalActions(): Promise<DeclaredAction[] | null> {
  const outcome = await apiGet(GLOBAL_ACTIONS_PATH);
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    return null;
  }
  return visibleActions(outcome.body).map(withMenuPlacement);
}

export interface GlobalActionsValue {
  /** The rows the signed-in account may see, in wire order. */
  actions: Accessor<DeclaredAction[]>;
  /** The `form` rule artifact; `null` until it loads (evaluation fails open). */
  artifact: Accessor<RulesArtifact | null>;
  status: Accessor<GlobalActionsStatus>;
}

/**
 * Load the global rows once per signed-in account.
 *
 * Only an authenticated session asks: `/login` has no chrome and the shell does
 * not paint the menu until the probe reports a user. A failed read keeps the
 * bar empty rather than inventing rows; the next session change or remount
 * retries, because a failure is not cached.
 */
export function useGlobalActions(): GlobalActionsValue {
  const session = useSession();
  const owner = session.user()?.id ?? "";
  const initial = cache !== null && cachedFor === owner ? cache : null;

  const [actions, setActions] = createSignal<DeclaredAction[]>(initial ?? []);
  const [status, setStatus] = createSignal<GlobalActionsStatus>(
    initial === null ? "idle" : "ready",
  );
  const [artifact, setArtifact] = createSignal<RulesArtifact | null>(null);

  let loadedFor: string | null = null;
  let token = 0;

  const load = async (account: string): Promise<void> => {
    if (cache !== null && cachedFor === account) {
      setActions(cache);
      setStatus("ready");
      return;
    }
    const mine = (token += 1);
    setStatus("loading");
    const rows = await requestGlobalActions();
    if (mine !== token) {
      return;
    }
    if (rows === null) {
      setStatus("error");
      return;
    }
    cache = rows;
    cachedFor = account;
    setActions(rows);
    setStatus("ready");
  };

  createEffect(
    () => ({ status: session.status(), id: session.user()?.id ?? "" }),
    (current) => {
      if (current.status !== "authenticated" || current.id === "") {
        // The menu belongs to the signed-in shell; do not keep one account's
        // rows on screen for the next one, and drop an in-flight answer.
        loadedFor = null;
        token += 1;
        invalidateGlobalActions();
        setActions([]);
        setStatus("idle");
        return;
      }
      if (loadedFor === current.id) {
        return;
      }
      loadedFor = current.id;
      if (cachedFor !== null && cachedFor !== current.id) {
        invalidateGlobalActions();
      }
      void load(current.id);
    },
  );

  // One artifact for every global rule. Until it lands `evaluateRule(null, …)`
  // fails open, so a slow module never hides a row the user may need.
  createEffect(
    () => actions().length > 0 && artifact() === null,
    (needs) => {
      if (!needs) {
        return;
      }
      void loadDesk("form").then((loaded) => {
        if (loaded.ok) {
          setArtifact(loaded.module);
        }
      });
    },
  );

  return { actions, artifact, status };
}

/* -------------------------------------------------------------------------- */
/* Placement                                                                   */
/* -------------------------------------------------------------------------- */

/** Where the bar paints one global row. */
export type GlobalActionSlot = "menu" | "toolbar" | "primary";

export interface GlobalActionPaint {
  /** The "⋯" group, sorted by `group`, `order` and label. */
  menu: DeclaredAction[];
  /** Labelled buttons beside the route's own actions. */
  toolbar: DeclaredAction[];
  /** The one action that may take the primary slot, if it is free. */
  primary: DeclaredAction | null;
}

/** Empty groups sort first, then the declared name, like the wire contract. */
function compareActions(left: DeclaredAction, right: DeclaredAction): number {
  const groupLeft = left.group.trim();
  const groupRight = right.group.trim();
  if (groupLeft !== groupRight) {
    if (groupLeft === "") {
      return -1;
    }
    if (groupRight === "") {
      return 1;
    }
    return groupLeft.localeCompare(groupRight);
  }
  if (left.order !== right.order) {
    return left.order - right.order;
  }
  const labelLeft = left.label.trim() === "" ? left.action : left.label;
  const labelRight = right.label.trim() === "" ? right.action : right.label;
  return labelLeft.localeCompare(labelRight) || left.name.localeCompare(right.name);
}

/**
 * Split the available rows into the three bar slots.
 *
 * - `toolbar` is a labelled button and is always honoured;
 * - `primary` only takes the primary slot while it is free — a route's own
 *   primary wins, and a second global primary falls back to the menu;
 * - everything else (`menu`, and a `button` row that was rebased above) is the
 *   "⋯" group.
 */
export function paintGlobalActions(
  actions: readonly DeclaredAction[],
  hasPrimary: boolean,
): GlobalActionPaint {
  const paint: GlobalActionPaint = { menu: [], toolbar: [], primary: null };
  let primaryTaken = hasPrimary;
  for (const action of [...actions].sort(compareActions)) {
    if (action.placement === "toolbar") {
      paint.toolbar.push(action);
      continue;
    }
    if (action.placement === "primary" && !primaryTaken) {
      paint.primary = action;
      primaryTaken = true;
      continue;
    }
    paint.menu.push(action);
  }
  return paint;
}

/* -------------------------------------------------------------------------- */
/* Surface                                                                     */
/* -------------------------------------------------------------------------- */

export interface GlobalSurfaceDeps {
  /** The signed-in identity, or `null` before the probe answers. */
  user: WebUser | null;
  /** The `form` rule artifact; `null` fails open. */
  artifact: Accessor<RulesArtifact | null>;
  navigate: (href: string) => void;
}

/**
 * The surface a global action runs on.
 *
 * There is no document and no selection: `page` is `global`, `doc` is empty and
 * `selection_count` is zero. The `can_*` facts are painted `true` because a
 * global row is not guarded by a DocType permission the Desk can read here;
 * the server still reauthorizes every call (a refusal is a toast). `evaluate`
 * uses the core's own rule language over the synthetic facts.
 */
export function globalActionSurface(deps: GlobalSurfaceDeps): ActionSurface {
  const facts: ActionFacts = {
    roles: deps.user?.roles.join(",") ?? "",
    customPermissions: "",
    canWrite: true,
    canCreate: true,
    canDelete: true,
    canSubmit: true,
    canCancel: true,
    canAmend: true,
    isNew: false,
    isDirty: false,
    selectionCount: 0,
    page: "global",
    user: deps.user?.id ?? "",
    doc: {},
  };
  const fieldsJson = JSON.stringify(actionFactsFields(facts));
  return {
    kind: "global",
    doc: {},
    facts,
    evaluate: (expression) => evaluateRule(deps.artifact(), expression, fieldsJson),
    navigate: deps.navigate,
  };
}

/**
 * Whether a painted row should be enabled.
 *
 * `available()` already drops a false `enabled_if` unless `show_disabled` keeps
 * it; this is the second half, so the row that stays on screen is inert. A rule
 * error fails open, exactly like the rest of the paint.
 */
export function globalActionEnabled(
  action: DeclaredAction,
  surface: ActionSurface,
): boolean {
  const expression = action.enabledIf.trim();
  if (expression === "") {
    return true;
  }
  try {
    return surface.evaluate(expression) !== false;
  } catch {
    return true;
  }
}

/* -------------------------------------------------------------------------- */
/* Bar rows                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * One row of the bar's dropdowns, whatever published it.
 *
 * A route's `FormBarMenuItem` is structurally one of these; the extra width
 * (`icon` is the free Lucide name a `DocType Action` declares) lets a global
 * row paint the same glyph/description/shortcut/busy treatment without a second
 * menu implementation. Unknown icon names resolve to the visible fallback in
 * `Icon`, never to an error.
 */
export interface BarMenuRow {
  label: string;
  icon?: string;
  description?: string;
  shortcut?: string;
  busy?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  href?: string;
  newTab?: boolean;
  run?: () => void;
  /**
   * When non-empty the row is a submenu: its children are painted in a nested
   * menu instead of the row running `run`. The parent's own `label`/`icon`/
   * `description` name the submenu; disabled/busy only disable the trigger,
   * while each child keeps its own flags.
   */
  items?: BarMenuRow[];
}

/** A labelled action in the bar (a route button or a global one). */
export interface BarButtonRow {
  label: string;
  icon?: string;
  variant: "default" | "destructive" | "outline";
  busy: boolean;
  disabled: boolean;
  run: () => void;
}

/**
 * The one menu row every dropdown paints.
 *
 * `icon` sits at the leading edge, `description` under the label, `shortcut` at
 * the trailing edge and `busy` replaces the glyph with a spinner and disables
 * the row while its request is in flight. A `href` row is still a real link.
 */
export function BarMenuRowView(props: { item: BarMenuRow }) {
  const content = () => (
    <>
      <Show
        when={props.item.busy === true}
        fallback={
          <Show when={props.item.icon}>
            {(icon) => <Icon name={icon()} class="size-4 max-md:size-[1.125rem]" />}
          </Show>
        }
      >
        <Spinner class="size-3.5" aria-hidden="true" />
      </Show>
      <span class="flex min-w-0 flex-col">
        <span class="truncate">{props.item.label}</span>
        <Show when={props.item.description}>
          {(description) => (
            <span class="truncate text-xs text-muted-foreground">{description()}</span>
          )}
        </Show>
      </span>
      <Show when={props.item.shortcut}>
        {(shortcut) => <DropdownMenuShortcut>{shortcut()}</DropdownMenuShortcut>}
      </Show>
    </>
  );

  const submenu = (): BarMenuRow[] | null =>
    props.item.items !== undefined && props.item.items.length > 0
      ? props.item.items
      : null;

  return (
    <Show
      when={submenu()}
      fallback={
        <Show
          when={props.item.href}
          fallback={
            <DropdownMenuItem
              disabled={props.item.disabled === true || props.item.busy === true}
              aria-busy={ariaBool(props.item.busy)}
              title={props.item.description}
              class={props.item.destructive === true ? "text-destructive" : undefined}
              onSelect={() => props.item.run?.()}
            >
              {content()}
            </DropdownMenuItem>
          }
        >
          {(href) => (
            <DropdownMenuItem
              disabled={props.item.disabled === true || props.item.busy === true}
              title={props.item.description}
              class={props.item.destructive === true ? "text-destructive" : undefined}
              render={(partProps) => (
                <a
                  {...partProps}
                  href={href()}
                  title={props.item.description}
                  target={props.item.newTab === false ? undefined : "_blank"}
                  rel={props.item.newTab === false ? undefined : "noopener noreferrer"}
                >
                  {content()}
                </a>
              )}
            />
          )}
        </Show>
      }
    >
      {(children) => (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger
            disabled={props.item.disabled === true || props.item.busy === true}
            aria-busy={ariaBool(props.item.busy)}
            title={props.item.description}
          >
            {content()}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <For each={children()}>
              {(child) => <BarMenuRowView item={child} />}
            </For>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </Show>
  );
}

/** A global action in a labelled slot; `primary` keeps the emphasis. */
export function BarActionButton(props: { button: BarButtonRow; primary: boolean }) {
  return (
    <Button
      variant={props.button.variant}
      size="sm"
      class="max-md:h-11"
      disabled={props.button.disabled || props.button.busy}
      aria-busy={ariaBool(props.button.busy)}
      title={props.button.label}
      onClick={() => props.button.run()}
    >
      <Show
        when={props.button.busy}
        fallback={
          <Show when={props.button.icon}>
            {(icon) => <Icon name={icon()} class="size-4 max-md:size-[1.125rem]" />}
          </Show>
        }
      >
        <Spinner class="size-3.5" aria-hidden="true" />
      </Show>
      <span
        class={
          props.primary && props.button.icon !== undefined && !props.button.busy
            ? "max-md:sr-only"
            : undefined
        }
      >
        {props.button.label}
      </span>
    </Button>
  );
}

/* -------------------------------------------------------------------------- */
/* The bar's global slots                                                      */
/* -------------------------------------------------------------------------- */

export interface GlobalActionBar {
  menu: Accessor<BarMenuRow[]>;
  toolbar: Accessor<BarButtonRow[]>;
  primary: Accessor<BarButtonRow | null>;
}

/**
 * Project the available global rows into the three bar slots.
 *
 * The runner decides availability (context, target, `requires`, `visible_if`,
 * `enabled_if`); this hook only partitions the survivors and turns each one into
 * the row the bar paints. `hasPrimary` is the route's own primary, so a global
 * `primary` does not compete with the page's action.
 */
export function useGlobalActionBar(hasPrimary: () => boolean): GlobalActionBar {
  const session = useSession();
  const navigate = useViewTransitionNavigate();
  const runner = useActionRunner();
  const globals = useGlobalActions();

  const surface = createMemo<ActionSurface>(() =>
    globalActionSurface({
      user: session.user(),
      artifact: globals.artifact,
      navigate: (href) => void navigate(href),
    }),
  );

  const available = createMemo<DeclaredAction[]>(() => {
    const current = surface();
    return globals.actions().filter((action) => runner.available(action, current));
  });

  const paint = createMemo(() =>
    paintGlobalActions(available(), hasPrimary()),
  );

  const button = (action: DeclaredAction, primary: boolean): BarButtonRow => {
    const current = surface();
    const enabled = globalActionEnabled(action, current);
    return {
      label: actionLabel(action),
      icon: action.icon.trim() === "" ? undefined : action.icon,
      variant:
        action.variant === "danger"
          ? "destructive"
          : action.variant === "primary" || primary
            ? "default"
            : "outline",
      busy: runner.isBusy(action.name),
      disabled: !enabled,
      run: () => {
        if (enabled) {
          void runner.run(action, current);
        }
      },
    };
  };

  const menu = createMemo<BarMenuRow[]>(() =>
    paint().menu.map((action) => {
      const current = surface();
      const enabled = globalActionEnabled(action, current);
      return {
        label: actionLabel(action),
        icon: action.icon.trim() === "" ? undefined : action.icon,
        description: action.description.trim() === "" ? undefined : action.description,
        // `isBusy` reads the runner's signal, so the memo re-runs when the
        // request starts or settles and the row paints its spinner.
        busy: runner.isBusy(action.name),
        disabled: !enabled,
        destructive: action.variant === "danger",
        run: () => {
          if (enabled) {
            void runner.run(action, current);
          }
        },
      };
    }),
  );

  const toolbar = createMemo<BarButtonRow[]>(() =>
    paint().toolbar.map((action) => button(action, false)),
  );

  const primary = createMemo<BarButtonRow | null>(() => {
    const action = paint().primary;
    return action === null ? null : button(action, true);
  });

  return { menu, toolbar, primary };
}
