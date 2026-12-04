/**
 * Executing a DocType's declared actions from any view.
 *
 * A `DocType Action` belongs to the DocType, not to the form: the same row is
 * offered by the list and every collection view. The parser stays in
 * `form-doctype.ts`; this module is the **pre-runner** path the form and the
 * collection bar still call while B2/B4 migrate them. New surfaces use
 * `useActionRunner()` / `ActionRunner` (`action-runner.tsx`), which resolves
 * the row server-side at `/api/action/…`; this one keeps the old
 * `/api/method/{name}` shape for the unmigrated tree.
 *
 * The server authorizes every call. Hiding a row (`hidden`) is an affordance;
 * a refusal is a toast and leaves the page where it was.
 */

import { t } from "@/app/text";
import { apiRequest, errorText, pushToast } from "@/lib/effects";
import {
  actionKind,
  actionLabel,
  type DocTypeAction,
} from "@/lib/form-doctype";
import type { FormBarMenuGroup } from "@/components/form/form-bar";

export interface DocTypeActionContext {
  /** The module the view belongs to; a bare widget name falls back to it. */
  module: string;
  /** Desk navigation. Routes are already path-encoded by the caller. */
  navigate: (href: string) => void;
  /** Opening a full URL; defaults to `window.location.assign`. */
  openExternal?: (href: string) => void;
}

/**
 * Run one declared action.
 *
 * Returns `true` only when a server method ran successfully, which is the one
 * case a collection reloads for. A route or widget leaves the page, and a
 * failure is already reported by the toast.
 */
export async function runDocTypeAction(
  action: DocTypeAction,
  context: DocTypeActionContext,
): Promise<boolean> {
  const kind = actionKind(action);
  if (kind === null) {
    return false;
  }
  if (kind.kind === "route") {
    if (/^https?:\/\//i.test(kind.href)) {
      if (context.openExternal !== undefined) {
        context.openExternal(kind.href);
      } else {
        window.location.assign(kind.href);
      }
      return false;
    }
    context.navigate(kind.href);
    return false;
  }
  if (kind.kind === "widget") {
    const app =
      kind.app !== null && kind.app !== "" ? kind.app : context.module;
    context.navigate(
      `/plugins/${encodeURIComponent(app)}/widget/${encodeURIComponent(kind.widget)}`,
    );
    return false;
  }
  const outcome = await apiRequest({
    method: "POST",
    path: `/api/method/${encodeURIComponent(kind.name)}`,
    body: {},
  });
  if (!outcome.ok || outcome.status < 200 || outcome.status >= 300) {
    pushToast(
      "error",
      t("components.form.action.failed", [
        ["label", actionLabel(action)],
        ["message", errorText(outcome)],
      ]),
    );
    return false;
  }
  pushToast(
    "success",
    t("components.form.action.ran", [["label", actionLabel(action)]]),
  );
  return true;
}

/**
 * The "⋯" group for a view's declared actions, or `null` when there is none.
 *
 * A group with no items would still open an empty menu, so an empty list is
 * `null`; the shell paints "⋯" only when some group exists.
 */
export function declaredActionGroup(
  actions: readonly DocTypeAction[],
  onAction: (action: DocTypeAction) => void,
  busy = false,
): FormBarMenuGroup | null {
  if (actions.length === 0) {
    return null;
  }
  return {
    items: actions.map((action) => ({
      label: actionLabel(action),
      disabled: busy,
      run: () => onAction(action),
    })),
  };
}

/** `declaredActionGroup` in the array shape `FormBarState.groups` wants. */
export function declaredActionGroups(
  actions: readonly DocTypeAction[],
  onAction: (action: DocTypeAction) => void,
  busy = false,
): FormBarMenuGroup[] {
  const group = declaredActionGroup(actions, onAction, busy);
  return group === null ? [] : [group];
}
