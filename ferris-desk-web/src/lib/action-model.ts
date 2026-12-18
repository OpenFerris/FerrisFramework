/**
 * The `DocType Action` model every Desk surface shares.
 *
 * A declared action is metadata: the DocType row names a label, a context, a
 * placement and one executable thing (a server action, a route or a widget).
 * The parser lives in `form-doctype.ts` (`readActions` / `visibleActions`), the
 * runner in `action-runner.tsx`, and this module keeps the wire-flat types plus
 * the one conversion the rule engine needs.
 *
 * The rule expressions (`requires`, `visible_if`, `enabled_if`) are evaluated by
 * `ferris_schema::rules` on both sides. That engine only answers for
 * `FieldState` rows, so `actionFactsFields` projects the synthetic facts
 * (`roles`, `can_*`, `selection_count`, `page`, …) into the same shape a form
 * already sends. Callers append the document's own fields; nothing here invents
 * a second rule language.
 */

import type { WidgetParam } from "@/components/dashboard/types";
import type { FieldState } from "@/types/bridge";

/** Who an action is for: a document, a collection, both, or the whole install. */
export type ActionContext = "document" | "collection" | "both" | "global";

/** What a collection action receives, once resolved. */
export type ActionTarget = "document" | "selection" | "query" | "none";

/** Where the bar paints the row. `button` is reserved for a `Button` field. */
type ActionPlacement = "menu" | "toolbar" | "primary" | "button";

type ActionVariant = "default" | "primary" | "danger";

/** What the success handler reloads. `auto` means "the surface decides". */
export type ActionRefresh = "auto" | "document" | "list" | "none";

/** How the outcome is painted. */
type ActionResultView = "toast" | "dialog" | "none";

/**
 * The synthetic facts a rule expression may name, plus the document itself.
 *
 * `user` is optional because the session provider can supply it when the
 * surface did not; `actionFactsFields` then emits the `user` identifier the
 * rule grammar documents.
 */
export interface ActionFacts {
  /** Comma-separated roles (`roles.includes('System Manager')`). */
  roles: string;
  /** Comma-separated custom permissions. */
  customPermissions: string;
  canWrite: boolean;
  canCreate: boolean;
  canDelete: boolean;
  canSubmit: boolean;
  canCancel: boolean;
  canAmend: boolean;
  isNew: boolean;
  isDirty: boolean;
  selectionCount: number;
  page: "form" | "list" | "global";
  /** The user id, when the surface knows it. */
  user?: string;
  doc: Record<string, unknown>;
}

/**
 * Everything the runner needs from the surface that mounted the action.
 *
 * The surface owns the router, the loaded document and its rule artifact; the
 * runner never fetches them. `evaluate` is the surface's rule evaluator (the
 * Desk fails open for paint), built from `actionFactsFields` plus the document
 * fields.
 */
export interface ActionSurface {
  kind: "form" | "collection" | "row" | "global" | "button";
  doctype?: string;
  name?: string;
  doc?: Record<string, unknown>;
  selection?: string[];
  filters?: unknown[];
  /**
   * The `modified` value the caller loaded, when it has one. The endpoint
   * compares it with the stored row and answers 409 on a stale document.
   */
  expectedVersion?: string | number;
  facts: ActionFacts;
  /** Evaluate a rule expression with the surface artifact + merged facts. */
  evaluate: (expression: string) => boolean;
  onRefreshDocument?: () => void | Promise<void>;
  onRefreshList?: () => void | Promise<void>;
  navigate: (href: string) => void;
}

/** The normalized answer of `POST /api/action/…`. */
export interface ActionOutcome {
  ok: boolean;
  message?: string;
  refresh?: ActionRefresh;
  redirect?: string | null;
  data?: unknown;
  close?: boolean;
}

/** The one dialog the runner can ask a surface to paint. */
export interface ActionDialogState {
  action: DeclaredAction;
  surface: ActionSurface;
  mode: "confirm" | "params" | "result";
  outcome?: ActionOutcome;
}

/** The runner context B2/B3/B4/B5 consume. */
export interface ActionRunner {
  run(action: DeclaredAction, surface: ActionSurface): Promise<void>;
  submit(
    action: DeclaredAction,
    surface: ActionSurface,
    args: Record<string, string>,
  ): Promise<void>;
  isBusy(name: string): boolean;
  dialog(): ActionDialogState | null;
  closeDialog(): void;
  available(action: DeclaredAction, surface: ActionSurface): boolean;
}

/**
 * The declared action, after `readActions` mapped the wire's snake_case.
 *
 * `params` reuses the dashboard's `Widget Param` wire type: one parameter
 * schema for widgets and actions.
 */
export interface DeclaredAction {
  name: string;
  doctype: string;
  label: string;
  actionType: string;
  action: string;
  context: ActionContext;
  target: ActionTarget;
  placement: ActionPlacement;
  group: string;
  order: number;
  icon: string;
  variant: ActionVariant;
  description: string;
  requires: string;
  visibleIf: string;
  enabledIf: string;
  showDisabled: boolean;
  confirm: boolean;
  confirmMessage: string;
  params: WidgetParam[];
  successMessage: string;
  refresh: ActionRefresh;
  resultView: ActionResultView;
  rowAction: boolean;
  hidden: boolean;
  app: string;
  managed: boolean;
}

/* -------------------------------------------------------------------------- */
/* Rule facts                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * One synthetic fact as a `FieldState`.
 *
 * `eval_rule` reads `fieldname`, `fieldtype` and `value`; every other property
 * is inert for the grammar and keeps the row valid for the generated type.
 */
function factField(
  fieldname: string,
  fieldtype: string,
  text: string,
  checked = false,
): FieldState {
  return {
    fieldname,
    label: fieldname,
    fieldtype,
    options: null,
    link_filters: null,
    reqd: false,
    read_only: false,
    placeholder: null,
    description: null,
    placeholder_key: null,
    description_key: null,
    min_value: null,
    max_value: null,
    bold: false,
    max_length: null,
    precision: null,
    fetch_from: null,
    fetch_if_empty: false,
    is_name: false,
    depends_on: null,
    mandatory_depends_on: null,
    read_only_depends_on: null,
    collapsible_depends_on: null,
    collapsible: false,
    no_copy: false,
    set_only_once: false,
    allow_on_submit: false,
    value: { text, checked },
    error: null,
    defaulted: false,
  };
}

function factCheck(fieldname: string, checked: boolean): FieldState {
  return factField(fieldname, "Check", "", checked);
}

function factData(fieldname: string, value: string): FieldState {
  return factField(fieldname, "Data", value);
}

/**
 * Project the synthetic action facts into the rows `eval_rule` understands.
 *
 * `roles` and `custom_permissions` are comma-joined `Data` rows, so the
 * documented `roles.includes('System Manager')` works; the `can_*`/`is_new`/
 * `is_dirty` flags are `Check`; `selection_count` is an `Int` whose text the
 * grammar parses as a number. `can_read` is always true: a surface that paints
 * the action has already read what it needs, and the server stays the authority.
 *
 * Document fields are deliberately not synthesized here: the caller has the
 * real `FieldState[]` and appends them, so `doc.status` keeps its declared type.
 */
export function actionFactsFields(facts: ActionFacts): FieldState[] {
  return [
    factData("roles", facts.roles),
    factData("custom_permissions", facts.customPermissions),
    factCheck("can_read", true),
    factCheck("can_write", facts.canWrite),
    factCheck("can_create", facts.canCreate),
    factCheck("can_delete", facts.canDelete),
    factCheck("can_submit", facts.canSubmit),
    factCheck("can_cancel", facts.canCancel),
    factCheck("can_amend", facts.canAmend),
    factCheck("is_new", facts.isNew),
    factCheck("is_dirty", facts.isDirty),
    factField("selection_count", "Int", String(facts.selectionCount)),
    factData("page", facts.page),
    factData("user", facts.user ?? ""),
  ];
}

/**
 * Fill the two facts a surface may leave to the session.
 *
 * Roles and the user id are identity, not metadata: a surface that forgot to
 * copy them would evaluate `requires` against empty strings. Existing values
 * win; this only completes what is missing.
 */
/** The optimistic-lock token a raw document carries, when it has one. */
export function documentVersion(
  doc: Record<string, unknown> | null | undefined,
): string | number | undefined {
  const value = doc?.["modified"];
  return typeof value === "string" || typeof value === "number" ? value : undefined;
}

export function sessionFacts(
  facts: ActionFacts,
  user: { id: string; roles: readonly string[] } | null,
): ActionFacts {
  const roles =
    facts.roles.trim() !== ""
      ? facts.roles
      : user === null
        ? ""
        : user.roles.join(",");
  const identifier = facts.user !== undefined && facts.user !== "" ? facts.user : (user?.id ?? "");
  return { ...facts, roles, user: identifier };
}
