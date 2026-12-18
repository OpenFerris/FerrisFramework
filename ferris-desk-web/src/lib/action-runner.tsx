/**
 * The one action runner: confirm, params, route/widget, server call, outcome.
 *
 * Every Desk surface (form bar, list/collection bar, row menu, global page,
 * `Button` field) builds an `ActionSurface` and hands a `DeclaredAction` to
 * this provider. The surface owns what it knows (document, selection, filters,
 * rule artifact, refresh callbacks); the runner owns the sequence:
 *
 * 1. `confirm` opens the confirmation dialog;
 * 2. `params` opens the parameter dialog;
 * 3. `Route`/`Widget` navigate and stop;
 * 4. a server action POSTs `/api/action/{doctype}/{action}` (or
 *    `/api/action/global/{action}`), then applies `redirect` → `refresh` →
 *    `resultView` → close.
 *
 * The runner never paints a dialog: B3 renders `dialog()` and calls
 * `submit(action, surface, args)` when the user accepts. Accepting a
 * confirmation calls `submit` with `{}`; the runner sees the open `confirm`
 * state, advances to `params` when the action declares any, and otherwise
 * executes. Cancelling is `closeDialog()`.
 *
 * A server refusal is always a toast: the server reauthorizes every call, so a
 * hidden or disabled control is only an affordance.
 */

import { createContext, createSignal, useContext } from "solid-js";
import type { JSX } from "@solidjs/web";
import { useViewTransitionNavigate } from "@/app/view-transition";

import { t } from "@/app/text";
import { useSession } from "@/app/session";
import { apiRequest, errorText, pushToast, type FetchOutcome } from "@/lib/effects";
import {
  sessionFacts,
  type ActionDialogState,
  type ActionFacts,
  type ActionOutcome,
  type ActionRefresh,
  type ActionRunner,
  type ActionSurface,
} from "@/lib/action-model";
import {
  actionKind,
  actionLabel,
  record,
  type DeclaredAction,
} from "@/lib/form-doctype";
import type { JsonValue } from "@/types/bridge";

export type {
  ActionDialogState,
  ActionFacts,
  ActionOutcome,
  ActionRunner,
  ActionSurface,
} from "@/lib/action-model";

/** The identity the runner uses when a surface did not complete its facts. */
interface ActionSessionUser {
  id: string;
  roles: readonly string[];
}

/** What `createActionRunner` needs from its owner (`ActionRunnerProvider`). */
interface ActionRunnerDeps {
  navigate: (href: string) => void;
  user: () => ActionSessionUser | null;
}

const REFRESHES: readonly ActionRefresh[] = ["auto", "document", "list", "none"];

function oneOfRefresh(value: unknown): ActionRefresh | undefined {
  return typeof value === "string" && (REFRESHES as readonly string[]).includes(value)
    ? (value as ActionRefresh)
    : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A same-desk route stays in the router; an absolute URL leaves the SPA. */
function go(href: string, navigate: (href: string) => void): void {
  if (/^https?:\/\//i.test(href)) {
    if (typeof window !== "undefined") {
      window.location.assign(href);
    }
    return;
  }
  navigate(href);
}

/** The request body the endpoint documents, one shape per context. */
function actionRequestBody(
  action: DeclaredAction,
  surface: ActionSurface,
  args: Record<string, string>,
): JsonValue {
  if (action.context === "global" || surface.kind === "global") {
    return { args };
  }
  if (surface.kind === "collection") {
    return {
      context: "collection",
      selection: surface.selection ?? [],
      filters: (surface.filters ?? []) as JsonValue,
      args,
    };
  }
  return {
    context: "document",
    name: surface.name ?? "",
    args,
    ...(surface.expectedVersion === undefined
      ? {}
      : { expected_version: surface.expectedVersion }),
  };
}

/** The endpoint: the row name is the path segment, never the method. */
function actionPath(action: DeclaredAction, surface: ActionSurface): string {
  const name = encodeURIComponent(action.name);
  if (action.context === "global" || surface.kind === "global") {
    return `/api/action/global/${name}`;
  }
  const doctype = encodeURIComponent(
    surface.doctype !== undefined && surface.doctype.trim() !== ""
      ? surface.doctype
      : action.doctype,
  );
  return `/api/action/${doctype}/${name}`;
}

/** Normalize an HTTP answer into the outcome the surface can paint. */
function readOutcome(response: FetchOutcome): ActionOutcome {
  if (!response.ok) {
    return { ok: false, message: response.message };
  }
  const body = record(response.body);
  if (response.status < 200 || response.status >= 300) {
    return { ok: false, message: errorText(response) };
  }
  if (body === null) {
    return { ok: true, data: response.body };
  }
  const redirect = text(body["redirect"]);
  return {
    ok: body["ok"] !== false,
    message: typeof body["message"] === "string" ? body["message"] : undefined,
    refresh: oneOfRefresh(body["refresh"]),
    redirect: redirect.trim() !== "" ? redirect : null,
    data: body["data"],
    close: body["close"] === true,
  };
}

/** The refresh `auto` resolves to for the surface that asked. */
function automaticRefresh(surface: ActionSurface): ActionRefresh {
  if (surface.kind === "collection") {
    return "list";
  }
  if (surface.kind === "global") {
    return "none";
  }
  return "document";
}

/**
 * Build the runner and its reactive state.
 *
 * Exported apart from the provider so tests (and a future native shell) can
 * drive the machine with a fake router/session. The provider below is the only
 * path product code uses.
 */
export function createActionRunner(deps: ActionRunnerDeps): ActionRunner {
  const [busy, setBusy] = createSignal<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = createSignal<ActionDialogState | null>(null);

  const setRunning = (name: string, running: boolean): void => {
    setBusy((previous) => {
      const next = new Set(previous);
      if (running) {
        next.add(name);
      } else {
        next.delete(name);
      }
      return next;
    });
  };

  /**
   * Evaluate one rule with the surface's own engine.
   *
   * The Desk fails open for paint: a parse failure must not hide a control.
   */
  const evaluate = (surface: ActionSurface, expression: string): boolean => {
    if (expression.trim() === "") {
      return true;
    }
    try {
      return surface.evaluate(expression) !== false;
    } catch {
      return true;
    }
  };

  /**
   * The facts with the session identity filled in.
   *
   * A surface normally copies roles/user itself; this is the safety net for the
   * one that did not, so `requires` is never evaluated against empty identity.
   */
  const factsOf = (surface: ActionSurface): ActionFacts =>
    sessionFacts(surface.facts, deps.user());

  /** The action's context is allowed by the surface that is asking. */
  const allowsContext = (action: DeclaredAction, surface: ActionSurface): boolean => {
    if (surface.kind === "global") {
      return action.context === "global";
    }
    if (action.context === "global") {
      return false;
    }
    if (surface.kind === "collection") {
      return action.context === "collection" || action.context === "both";
    }
    // form | row | button are document surfaces.
    return action.context === "document" || action.context === "both";
  };

  /**
   * The placement is allowed by the slot.
   *
   * A `Button` row is only ever painted by a `Button` field; every other slot
   * declines it. All other placements may appear in the form/collection menu.
   */
  const allowsPlacement = (action: DeclaredAction, surface: ActionSurface): boolean => {
    if (surface.kind === "button") {
      return action.placement === "button";
    }
    return action.placement !== "button";
  };

  /** A row surface only offers rows that opted into per-row menus. */
  const allowsRow = (action: DeclaredAction, surface: ActionSurface): boolean =>
    surface.kind !== "row" || action.rowAction;

  /** The target matches what the surface carries. */
  const allowsTarget = (action: DeclaredAction, surface: ActionSurface): boolean => {
    // `Document + Collection` is one row serving two payloads: the form hands
    // it the document and the collection hands it the selection/filters. The
    // stored `target` only constrains a collection-only action.
    if (action.context === "both") {
      return true;
    }
    const selection = surface.selection?.length ?? surface.facts.selectionCount;
    switch (action.target) {
      case "selection":
        return selection > 0;
      case "query":
        return surface.kind === "collection";
      case "none":
        return surface.kind === "global";
      case "document":
      default:
        return surface.kind !== "global" && (surface.name ?? "").trim() !== "";
    }
  };

  const available = (action: DeclaredAction, surface: ActionSurface): boolean => {
    if (action.hidden) {
      return false;
    }
    // Evaluate against the facts completed with the live identity: a surface
    // that forgot to copy roles/user still answers `requires` correctly.
    const completed: ActionSurface = { ...surface, facts: factsOf(surface) };
    if (!allowsContext(action, completed) || !allowsPlacement(action, completed)) {
      return false;
    }
    if (!allowsRow(action, completed) || !allowsTarget(action, completed)) {
      return false;
    }
    if (
      !evaluate(completed, action.requires) ||
      !evaluate(completed, action.visibleIf)
    ) {
      return false;
    }
    // A false `enabled_if` hides the row unless the metadata asks to paint it
    // disabled; `show_disabled` is the only way to keep it on screen.
    if (!evaluate(completed, action.enabledIf) && !action.showDisabled) {
      return false;
    }
    return true;
  };

  /** The success path: redirect, then refresh, then the result view. */
  const applyOutcome = async (
    action: DeclaredAction,
    surface: ActionSurface,
    outcome: ActionOutcome,
  ): Promise<void> => {
    if (outcome.redirect !== null && outcome.redirect !== undefined) {
      go(outcome.redirect, surface.navigate);
      setDialog(null);
      return;
    }

    const refresh = outcome.refresh ?? action.refresh;
    const scoped = refresh === "auto" ? automaticRefresh(surface) : refresh;
    if (scoped === "document") {
      await surface.onRefreshDocument?.();
    } else if (scoped === "list") {
      await surface.onRefreshList?.();
    }

    const view = action.resultView;
    const message =
      outcome.message !== undefined && outcome.message.trim() !== ""
        ? outcome.message
        : action.successMessage !== ""
          ? action.successMessage
          : actionLabel(action);

    // `close` only suppresses a result dialog; a toast still reports what
    // happened. A result dialog replaces the launch dialog in the same slot.
    if (view === "dialog" && outcome.close !== true) {
      setDialog({ action, surface, mode: "result", outcome });
      return;
    }
    setDialog(null);
    if (view === "toast") {
      pushToast("success", message);
    }
  };

  const post = async (
    action: DeclaredAction,
    surface: ActionSurface,
    args: Record<string, string>,
  ): Promise<void> => {
    if (busy().has(action.name)) {
      return;
    }
    setRunning(action.name, true);
    try {
      const response = await apiRequest({
        method: "POST",
        path: actionPath(action, surface),
        body: actionRequestBody(action, surface, args),
      });
      const outcome = readOutcome(response);
      if (!outcome.ok) {
        pushToast(
          "error",
          t("components.form.action.failed", [
            ["label", actionLabel(action)],
            ["message", outcome.message ?? errorText(response)],
          ]),
        );
        return;
      }
      await applyOutcome(action, surface, outcome);
    } finally {
      setRunning(action.name, false);
    }
  };

  /** Route/Widget are client-only; everything else is a server action. */
  const execute = async (
    action: DeclaredAction,
    surface: ActionSurface,
    args: Record<string, string>,
  ): Promise<void> => {
    const kind = actionKind(action);
    if (kind === null) {
      return;
    }
    if (kind.kind === "route") {
      setDialog(null);
      go(kind.href, surface.navigate);
      return;
    }
    if (kind.kind === "widget") {
      setDialog(null);
      const app = kind.app ?? (action.app !== "" ? action.app : (surface.doctype ?? ""));
      surface.navigate(
        `/plugins/${encodeURIComponent(app)}/widget/${encodeURIComponent(kind.widget)}`,
      );
      return;
    }
    await post(action, surface, args);
  };

  const run = async (action: DeclaredAction, surface: ActionSurface): Promise<void> => {
    if (busy().has(action.name)) {
      return;
    }
    if (action.confirm) {
      setDialog({ action, surface, mode: "confirm" });
      return;
    }
    if (action.params.length > 0) {
      setDialog({ action, surface, mode: "params" });
      return;
    }
    await execute(action, surface, {});
  };

  const submit = async (
    action: DeclaredAction,
    surface: ActionSurface,
    args: Record<string, string>,
  ): Promise<void> => {
    const open = dialog();
    if (open !== null && open.mode === "confirm" && open.action.name === action.name) {
      // Accepting the confirmation advances the same run: params first, then
      // the route/widget/server call.
      setDialog(null);
      if (action.params.length > 0) {
        setDialog({ action, surface, mode: "params" });
        return;
      }
      await execute(action, surface, args);
      return;
    }
    // A params submit keeps its dialog open until the server answers: a refusal
    // leaves the form filled in, and a success closes it through `applyOutcome`.
    await execute(action, surface, args);
  };

  return {
    run,
    submit,
    isBusy: (name) => busy().has(name),
    dialog: () => dialog(),
    closeDialog: () => setDialog(null),
    available,
  };
}

const ActionRunnerContext = createContext<ActionRunner>();

/**
 * Provide the runner to a route tree.
 *
 * Mounted by the shell beside the session and router providers: the runner
 * needs the signed-in identity and the one navigate function.
 */
export function ActionRunnerProvider(props: { children?: JSX.Element }): JSX.Element {
  const navigate = useViewTransitionNavigate();
  const session = useSession();
  const runner = createActionRunner({
    navigate: (href) => void navigate(href),
    user: () => {
      const user = session.user();
      return user === null ? null : { id: user.id, roles: user.roles };
    },
  });
  return <ActionRunnerContext value={runner}>{props.children}</ActionRunnerContext>;
}

/** The runner for the current route, or a clear error outside the shell. */
export function useActionRunner(): ActionRunner {
  const value = useContext(ActionRunnerContext);
  if (value === undefined) {
    throw new Error("useActionRunner must be used inside <ActionRunnerProvider>");
  }
  return value;
}
