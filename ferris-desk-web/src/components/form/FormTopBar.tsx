
/**
 * The document's contribution to the Desk's single top bar.
 *
 * What a user may do is read from `FormView.actions` for the document's own
 * lifecycle, and from the DocType's declared `DocType Action` rows for
 * metadata-driven commands; this component only publishes them. Declared rows
 * are filtered by the shared runner (`available`/`isBusy`) and split by
 * placement: `menu` into the "⋯" groups, `toolbar` into labelled bar buttons,
 * and `primary` into the bar's primary only when the document has none. The
 * bar itself is the shell's (`src/app/top-bar.tsx`), which is
 * the same arrangement as the Leptos Desk: `FormTopBar` writes the status and
 * the actions into the shared registry and the shell bar renders them, so the
 * form route has one row — breadcrumbs, status, primary action and menu — and no
 * search field or second page card.
 *
 * The primary button follows Frappe's `get_action_status` precedence — Submit on
 * a clean submittable draft, Save while it is dirty, Update on a submitted draft,
 * Cancel on a clean submitted document, Amend on a cancelled one — because a
 * dirty document cannot be submitted without silently dropping the edit.
 *
 * The menu carries everything that is not the primary action, grouped the way
 * the Desk groups its own: document lifecycle first, then the tools, then the
 * chrome (sidebar, shortcuts, back to the list). Print is offered here and in
 * the sidebar header, exactly when a stored document exists.
 */

import {
  createTrackedEffect,
  onCleanup,
} from "solid-js";
import { type Navigator } from "@solidjs/router";
import { useViewTransitionNavigate } from "@/app/view-transition";

import {
  useFormBar,
  type FormBarButton,
  type FormBarMenuGroup,
  type FormBarMenuItem,
  type FormBarPrimary,
  type FormBarState,
  type FormBarStatus,
  type FormBarStatusVariant,
} from "./form-bar";
import { t } from "@/app/text";
import { workspaceCollectionRoute } from "@/lib/modules";
import type { ActionRunner, ActionSurface, DeclaredAction } from "@/lib/action-model";
import { actionLabel } from "@/lib/form-doctype";
import type { ListIconName } from "@/components/list/icons";
import type { FormNeighbors } from "@/lib/form-projection";
import type { FormCommand, FormView } from "@/types/bridge";
import type { WorkflowTransitionView } from "@bindings/WorkflowTransitionView";
import type { FormTour } from "@/lib/form-tours";
import { siteRoute } from "@/lib/website";

export interface FormTopBarProps {
  view: FormView;
  module: string;
  /** The workspace whose path scopes the list/new links, or `null` globally. */
  workspace?: string | null;
  /** `DynMeta.title_field`, when the metadata declared one. */
  titleField: string | null;
  sidebarOpen: boolean;
  /** A deleted document's restore token, when the route carries one. */
  restoreToken: string | null;
  canPrint: boolean;
  /** An app-declared `form.view` owns the body: the field/tab tools do not apply. */
  customView: boolean;
  /** `FormView.neighbors`, null until the adapter has loaded the pair. */
  neighbors: FormNeighbors | null;
  /** The DocType's declared actions, hidden rows already excluded. */
  docActions: readonly DeclaredAction[];
  /** The shared runner every surface publishes through. */
  runner: ActionRunner;
  /** The open document: doctype, name, doc and rule facts. */
  surface: ActionSurface;
  /** Guided tours declared for this DocType. */
  tours: readonly FormTour[];
  /** Whether a workflow transition may run for the current document. */
  canRunTransition?: (transition: WorkflowTransitionView) => boolean;
  onCommand: (command: FormCommand) => void;
  onPrev: () => void;
  onNext: () => void;
  onRename: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onPrint: () => void;
  onEmail: () => void;
  onExport: () => void;
  onCopyJson: () => void;
  onReload: () => void;
  onToggleSidebar: () => void;
  onShortcuts: () => void;
  onLayout: () => void;
  onJump: () => void;
  onLinks: () => void;
  onStartTour: (tour: FormTour) => void;
  onDeclaredAction: (action: DeclaredAction) => void;
}

/**
 * Publish the form's bar state. The component renders nothing: the bar itself
 * is the shell's, and the published items are the only surface.
 */
export function FormTopBar(props: FormTopBarProps) {
  const registry = useFormBar();
  const navigate = useViewTransitionNavigate();

  const siteItem = (): FormBarMenuItem | null => websiteMenuItem(props.view);

  // The effect publishes the bar after render; a write during the render
  // itself is forbidden by Solid 2 (`REACTIVE_WRITE_IN_OWNED_SCOPE`).
  createTrackedEffect(() => {
    registry?.publish(formBarState(props, navigate, siteItem()));
  });

  onCleanup(() => {
    registry?.publish(null);
  });

  return null;
}

/** The two built-in CMS documents whose route the bar can open. */
function isWebsiteDocument(view: FormView): boolean {
  return view.doctype === "Web Page" || view.doctype === "Web Form";
}

/**
 * "View on site" for a published CMS document with a local route. A document
 * with neither a route nor a publication flag gets no item: the menu must not
 * advertise an action the server would refuse.
 */
function websiteMenuItem(view: FormView): FormBarMenuItem | null {
  if (!isWebsiteDocument(view) || view.is_new || view.name === "") {
    return null;
  }
  const published = fieldChecked(view.fields, "published");
  const route = siteRoute(fieldText(view.fields, "route"));
  if (!published || route === null) {
    return null;
  }
  return { label: t("desk.website.view_on_site"), href: route, newTab: true };
}

/** Read a form field as text; `""` when it is missing. */
function fieldText(fields: FormView["fields"], fieldname: string): string {
  const field = fields.find((candidate) => candidate.fieldname === fieldname);
  return field === undefined ? "" : field.value.text;
}

/**
 * Read a check field. The engine stores `Check` as a boolean; a stored row that
 * serialises it as `1` is accepted as true for compatibility.
 */
function fieldChecked(fields: FormView["fields"], fieldname: string): boolean {
  const field = fields.find((candidate) => candidate.fieldname === fieldname);
  if (field === undefined) {
    return false;
  }
  return field.value.checked || field.value.text.trim() === "1";
}

/**
 * Whether the current document could run a lifecycle transition.
 *
 * The core's flags collapse to `false` while a request is in flight, so an
 * action that was available a moment ago would vanish instead of being drawn
 * disabled. `view.saving` restores it for the duration of the save; the
 * structural checks below still exclude a transition that can never apply
 * (a draft cannot be amended, a submitted document cannot be duplicated).
 */
function available(flag: boolean, view: FormView): boolean {
  return flag || view.saving;
}

/**
 * Whether the document's workflow grants a capability.
 *
 * A document without a workflow keeps the historical behaviour (every
 * capability is present), so the native lifecycle flags stay the only gate.
 */
export function hasCapability(view: FormView, cap: string): boolean {
  if (view.workflow === null) {
    return true;
  }
  return view.workflow.capabilities.includes(cap);
}

/** A save only makes sense on a draft, or on a submitted draft with an edit. */
export function canSave(view: FormView): boolean {
  if (view.workflow !== null && !hasCapability(view, "write") && view.docstatus !== 1) {
    return false;
  }
  return (view.docstatus === 0 || view.dirty) && available(view.actions.can_save, view);
}

/**
 * A dirty draft must be saved before it can be submitted.
 *
 * The lifecycle flags are not retrained with `available()`: that helper keeps
 * Save visible while its own request is in flight, but a caller without the
 * `Submit`/`Cancel`/`Amend` DocPerm must not see the button at all, not even
 * for the duration of a save.
 */
export function canSubmit(view: FormView): boolean {
  return (
    view.workflow === null &&
    !view.is_new &&
    !view.is_single &&
    view.docstatus === 0 &&
    !view.dirty &&
    view.actions.can_submit &&
    hasCapability(view, "submit")
  );
}

export function canCancel(view: FormView): boolean {
  return (
    view.workflow === null &&
    !view.is_new &&
    view.docstatus === 1 &&
    view.actions.can_cancel &&
    hasCapability(view, "cancel")
  );
}

export function canAmend(view: FormView): boolean {
  return view.docstatus === 2 && view.actions.can_amend && hasCapability(view, "amend");
}

function canDuplicate(view: FormView): boolean {
  return (
    !view.is_new &&
    !view.is_single &&
    view.docstatus === 0 &&
    available(view.actions.can_duplicate, view)
  );
}

export function canRename(view: FormView): boolean {
  return (
    !view.is_new &&
    !view.is_single &&
    view.docstatus === 0 &&
    available(view.actions.can_rename, view) &&
    hasCapability(view, "rename")
  );
}

export function canDelete(view: FormView): boolean {
  return (
    !view.is_new &&
    !view.is_single &&
    view.docstatus !== 1 &&
    available(view.actions.can_delete, view) &&
    hasCapability(view, "delete")
  );
}

/** Print, email, copy and the website link need a stored document. */
function hasStoredDocument(view: FormView): boolean {
  return !view.is_new && view.name !== "";
}

export function primaryAction(view: FormView, props: FormTopBarProps) {
  if (canSubmit(view)) {
    return { label: t("components.form.action.submit"), run: () => props.onCommand("Submit") };
  }
  // A clean draft with a workflow should offer its first transition (Submit)
  // as the primary action; Save stays in the menu for a dirty draft or a new
  // document. Without this, Save always won and the workflow action was only
  // discoverable in "More actions".
  if (
    view.docstatus === 0 &&
    canSave(view) &&
    (view.dirty || view.is_new || view.workflow === null)
  ) {
    return { label: t("common.save"), run: () => props.onCommand("Save") };
  }
  if (view.docstatus === 1 && view.dirty && canSave(view)) {
    return { label: t("components.form.action.update"), run: () => props.onCommand("Save") };
  }
  if (canCancel(view)) {
    return { label: t("components.form.action.cancel"), run: () => props.onCommand("Cancel") };
  }
  if (canAmend(view)) {
    return { label: t("components.form.action.amend"), run: () => props.onCommand("Amend") };
  }
  // Custom workflow transitions: when no native lifecycle action applies, the
  // first runnable transition becomes the primary action.
  const nativeSubmit = canSubmit(view);
  const nativeCancel = canCancel(view);
  const transitions = view.is_new
    ? []
    : (view.workflow?.transitions ?? []).filter((transition) => {
    const canRun = props.canRunTransition?.(transition) ?? true;
    if (!canRun) {
      return false;
    }
    if (transition.action === "Submit" && nativeSubmit) {
      return false;
    }
    if (transition.action === "Cancel" && nativeCancel) {
      return false;
    }
    return true;
  });
  if (transitions.length > 0) {
    const transition = transitions[0]!;
    return {
      label: transition.label ?? transition.action,
      run: () => props.onCommand({ WorkflowAction: { action: transition.action } }),
    };
  }
  return null;
}

function mapWorkflowStyle(style: string): FormBarStatusVariant {
  switch (style) {
    case "info":
      return "muted";
    case "success":
      return "success";
    case "warning":
      return "warning";
    case "danger":
      return "destructive";
    case "default":
    case "primary":
    case "inverse":
      return "secondary";
    default:
      return "secondary";
  }
}

function statusOf(view: FormView): FormBarState["status"] {
  // A Single has no lifecycle; only unsaved changes are worth a pill.
  if (view.is_single && !view.dirty) {
    return null;
  }
  if (view.dirty || (view.is_new && view.docstatus === 0)) {
    return { label: t("components.form.status.unsaved"), variant: "warning" };
  }
  if (view.workflow !== null) {
    const status: FormBarStatus = {
      label: view.workflow.label !== "" ? view.workflow.label : view.workflow.state,
      variant: mapWorkflowStyle(view.workflow.style),
    };
    if (view.workflow.color !== null) {
      status.color = view.workflow.color;
    }
    return status;
  }
  if (view.docstatus === 1) {
    return { label: t("components.list.status.submitted"), variant: "success" };
  }
  if (view.docstatus === 2) {
    return { label: t("components.list.status.cancelled"), variant: "destructive" };
  }
  // A non-submittable DocType has no lifecycle: its just-saved document is
  // not a "draft" waiting for a Submit that will never exist. A stale artifact
  // that predates the flag keeps the old badge instead of hiding it.
  return view.submittable === false
    ? null
    : { label: t("components.list.status.draft"), variant: "secondary" };
}

/**
 * A declared action's glyph. Metadata names a Lucide icon; the icon resolver
 * paints an unknown name as `Circle`, so an unknown value is not an error.
 */
function actionIcon(action: DeclaredAction): ListIconName | undefined {
  const name = action.icon.trim();
  return name === "" ? undefined : (name as ListIconName);
}

/**
 * Whether a row that asked to stay visible (`show_disabled`) is actually
 * enabled. The runner already filters a false `enabled_if` when
 * `show_disabled` is off; this only decides the painted disabled state.
 */
function actionEnabled(action: DeclaredAction, surface: ActionSurface): boolean {
  if (action.enabledIf.trim() === "") {
    return true;
  }
  try {
    return surface.evaluate(action.enabledIf) !== false;
  } catch {
    return true;
  }
}

/** One row of the "⋯" menu. Busy only disables it; the label stays put. */
function declaredMenuItem(
  action: DeclaredAction,
  props: FormTopBarProps,
): FormBarMenuItem {
  const busy = props.runner.isBusy(action.name);
  const description = action.description.trim();
  return {
    label: actionLabel(action),
    disabled: busy || !actionEnabled(action, props.surface),
    destructive: action.variant === "danger",
    icon: actionIcon(action),
    description: description === "" ? undefined : description,
    busy,
    run: () => props.onDeclaredAction(action),
  };
}

/** The menu groups, one per declared `group`, in the server's order. */
function declaredMenuGroups(
  actions: readonly DeclaredAction[],
  props: FormTopBarProps,
): FormBarMenuGroup[] {
  const groups = new Map<string, FormBarMenuItem[]>();
  for (const action of actions) {
    const items = groups.get(action.group) ?? [];
    items.push(declaredMenuItem(action, props));
    groups.set(action.group, items);
  }
  return [...groups.values()].map((items) => ({ items }));
}

/**
 * One guided tour as a menu row.
 *
 * The tours arrive already sorted (standard first) from `use-form-tours`, so
 * the bar preserves their order. A standard tour carries its marker as the
 * row's description; the others stay unmarked.
 */
function tourMenuItem(tour: FormTour, props: FormTopBarProps): FormBarMenuItem {
  return {
    label: tour.title,
    description:
      tour.isStandard === true ? t("components.form.tour.standard") : undefined,
    run: () => props.onStartTour(tour),
  };
}

/** One labelled toolbar button. */
function declaredButton(action: DeclaredAction, props: FormTopBarProps): FormBarButton {
  const busy = props.runner.isBusy(action.name);
  return {
    label: actionLabel(action),
    icon: actionIcon(action),
    // The shell's labelled buttons have no destructive variant; a danger row
    // keeps the outline surface and the runner still confirms it.
    variant: action.variant === "primary" ? "default" : "outline",
    disabled: busy || !actionEnabled(action, props.surface),
    busy,
    title: action.description.trim() === "" ? undefined : action.description,
    run: () => props.onDeclaredAction(action),
  };
}

function declaredPrimary(action: DeclaredAction, props: FormTopBarProps): FormBarPrimary {
  const busy = props.runner.isBusy(action.name);
  return {
    label: actionLabel(action),
    icon: actionIcon(action),
    disabled: busy || !actionEnabled(action, props.surface),
    run: () => props.onDeclaredAction(action),
  };
}

interface DeclaredBar {
  groups: FormBarMenuGroup[];
  buttons: FormBarButton[];
  primary: FormBarPrimary | null;
}

/**
 * Split the declared rows into the three slots the form bar has.
 *
 * `menu` rows stay in the "⋯" menu, grouped by their declared `group`. A
 * `toolbar` row is a labelled button. A `primary` row is only the bar's primary
 * when the document has no lifecycle action of its own (Submit/Save/Cancel/…);
 * otherwise it falls back to the toolbar, so a DocType can never displace the
 * document's own primary.
 */
function declaredBar(props: FormTopBarProps, hasNativePrimary: boolean): DeclaredBar {
  const runnable = props.docActions.filter(
    (action) =>
      action.placement !== "button" && props.runner.available(action, props.surface),
  );
  const menu = runnable.filter((action) => action.placement === "menu");
  const toolbar = runnable.filter((action) => action.placement === "toolbar");
  const primaries = runnable.filter((action) => action.placement === "primary");
  const candidate = primaries[0];
  const primary =
    !hasNativePrimary && candidate !== undefined ? candidate : null;
  const buttons = [
    ...toolbar,
    ...primaries.filter((action) => action !== primary),
  ].map((action) => declaredButton(action, props));
  return {
    groups: declaredMenuGroups(menu, props),
    buttons,
    primary: primary === null ? null : declaredPrimary(primary, props),
  };
}

function menuGroups(
  view: FormView,
  props: FormTopBarProps,
  navigate: Navigator,
  site: FormBarMenuItem | null,
  declaredGroups: readonly FormBarMenuGroup[],
): FormBarMenuGroup[] {
  const listHref =
    props.workspace === undefined || props.workspace === null
      ? `/desk/${encodeURIComponent(props.module)}/${encodeURIComponent(view.doctype)}`
      : workspaceCollectionRoute(props.workspace, view.doctype);
  const busy = view.saving || view.loading;
  const stored = hasStoredDocument(view);

  // Custom workflow transitions that the current document may run. Submit/Cancel
  // are dropped when the native lifecycle action already covers them.
  const nativeSubmit = canSubmit(view);
  const nativeCancel = canCancel(view);
  const workflowTransitions = view.is_new
    ? []
    : (view.workflow?.transitions ?? []).filter((transition) => {
    const canRun = props.canRunTransition?.(transition) ?? true;
    if (!canRun) {
      return false;
    }
    if (transition.action === "Submit" && nativeSubmit) {
      return false;
    }
    if (transition.action === "Cancel" && nativeCancel) {
      return false;
    }
    return true;
  });
  const workflowGroup: FormBarMenuGroup | null =
    workflowTransitions.length === 0
      ? null
      : {
          items: workflowTransitions.map((transition) => ({
            label: transition.label ?? transition.action,
            disabled: busy,
            run: () => props.onCommand({ WorkflowAction: { action: transition.action } }),
          })),
        };

  // Only the actions the document can actually run are published. A structural
  // "no" is silence, not a grey row: a submitted document offers no Rename, a
  // draft no Cancel, and a new form no Print. Once an action is published,
  // `busy` is the only reason to draw it disabled.
  const lifecycle: FormBarMenuGroup = {
    items: [
      ...(canSave(view)
        ? [
            {
              label: t("common.save"),
              disabled: busy,
              run: () => props.onCommand("Save"),
            },
          ]
        : []),
      ...(canSubmit(view)
        ? [
            {
              label: t("components.form.action.submit"),
              disabled: busy,
              run: () => props.onCommand("Submit"),
            },
          ]
        : []),
      ...(canCancel(view)
        ? [
            {
              label: t("components.form.action.cancel"),
              disabled: busy,
              run: () => props.onCommand("Cancel"),
            },
          ]
        : []),
      ...(canAmend(view)
        ? [
            {
              label: t("components.form.action.amend"),
              disabled: busy,
              run: () => props.onCommand("Amend"),
            },
          ]
        : []),
      ...(canDuplicate(view)
        ? [
            {
              label: t("components.form.menu.duplicate"),
              disabled: busy,
              run: () => props.onCommand("Duplicate"),
            },
          ]
        : []),
      ...(canRename(view)
        ? [
            {
              label: t("components.form.menu.rename"),
              disabled: busy,
              run: () => props.onRename(),
            },
          ]
        : []),
      ...(props.restoreToken === null
        ? []
        : [
            {
              label: t("components.form.menu.restore"),
              disabled: busy,
              run: () => props.onRestore(),
            },
          ]),
      ...(canDelete(view)
        ? [
            {
              label: t("components.form.menu.delete"),
              disabled: busy,
              destructive: true,
              run: () => props.onDelete(),
            },
          ]
        : []),
    ],
  };

  const tools: FormBarMenuGroup = {
    items: [
      // A published CMS document opens on its public route (a real link, in a
      // new tab). The Desk does not preview the site itself.
      ...(site === null ? [] : [site]),
      ...(stored && props.canPrint
        ? [
            {
              label: t("components.form.sidebar.print"),
              disabled: busy,
              run: () => props.onPrint(),
            },
          ]
        : []),
      ...(stored
        ? [
            {
              label: t("components.form.menu.email"),
              disabled: busy,
              run: () => props.onEmail(),
            },
          ]
        : []),
      { label: t("components.form.menu.export_json"), run: () => props.onExport() },
      ...(stored
        ? [
            {
              label: t("components.form.menu.copy_json"),
              disabled: busy,
              run: () => props.onCopyJson(),
            },
          ]
        : []),
      { label: t("components.form.menu.reload"), run: () => props.onReload() },
      // A custom `form.view` owns the body: there are no `FormField` anchors and
      // no metadata tabs to walk, so both field tools are absent rather than
      // inert.
      ...(props.customView
        ? []
        : [
            {
              label: t("components.form.menu.jump_to_field"),
              run: () => props.onJump(),
            },
          ]),
      { label: t("components.form.menu.linked_documents"), run: () => props.onLinks() },
      ...(view.is_single
        ? []
        : [
            {
              label: t("components.form.menu.new_doctype", [["doctype", view.doctype]]),
              run: () => void navigate(`${listHref}/new`),
            },
          ]),
      ...(view.is_new
        ? []
        : [
            {
              label: t("components.form.menu.layout"),
              disabled: busy,
              run: () => props.onLayout(),
            },
          ]),
    ],
  };

  const chrome: FormBarMenuGroup = {
    items: [
      {
        label: t("components.form.menu.sidebar"),
        run: () => props.onToggleSidebar(),
      },
      // The shortcut reference advertises field/tab navigation; a custom view
      // has neither. Save/Submit keep working from the keyboard regardless.
      ...(props.customView
        ? []
        : [
            {
              label: t("components.form.menu.shortcuts"),
              run: () => props.onShortcuts(),
            },
          ]),
      { label: t("components.form.menu.back_to_list"), run: () => void navigate(listHref) },
    ],
  };

  // The DocType's own actions keep their declared groups; they are the most
  // specific rows and their number and labels arrive with the metadata.
  // One tour stays direct; several collapse into a single "Guided tours"
  // submenu so the "⋯" menu does not grow a row per tour.
  const [firstTour] = props.tours;
  const guide: FormBarMenuGroup[] =
    props.tours.length === 0
      ? []
      : [
          {
            items:
              props.tours.length === 1 && firstTour !== undefined
                ? [tourMenuItem(firstTour, props)]
                : [
                    {
                      label: t("components.form.tour.menu"),
                      items: props.tours.map((tour) => tourMenuItem(tour, props)),
                    },
                  ],
          },
        ];

  return [
    lifecycle,
    ...(workflowGroup === null ? [] : [workflowGroup]),
    tools,
    ...guide,
    ...declaredGroups,
    chrome,
  ].filter((group) => group.items.length > 0);
}

function navActions(view: FormView, props: FormTopBarProps) {
  // Frappe hides record navigation for a new document and for a Single: there
  // is no neighbour to walk to.
  if (view.is_new || view.is_single || view.name === "") {
    return [];
  }
  const neighbors = props.neighbors;
  if (neighbors === null) {
    return [];
  }
  const out = [];
  // The shell's icon button carries no disabled state, so a missing neighbour
  // is omitted instead of drawn inert. Both ends present is the common case.
  if (neighbors.prev !== null) {
    out.push({
      icon: "chevron-left" as const,
      label: t("components.form.nav.previous"),
      run: () => props.onPrev(),
    });
  }
  if (neighbors.next !== null) {
    out.push({
      icon: "chevron-right" as const,
      label: t("components.form.nav.next"),
      run: () => props.onNext(),
    });
  }
  return out;
}

/**
 * The human label the bar shows for the open document.
 *
 * The route's last crumb is the stored `name` (often a UUID). The declared
 * `title_field` is the product label; the same heuristic the sidebar already
 * uses covers DocTypes that predate that setting. `null` means "keep the
 * crumb": a form without a readable field must not invent one.
 */
function documentLabel(view: FormView, titleField: string | null): string | null {
  const fieldText = (fieldname: string): string => {
    const field = view.fields.find((candidate) => candidate.fieldname === fieldname);
    return field === undefined ? "" : field.value.text.trim();
  };
  if (titleField !== null && titleField !== "" && titleField !== "name") {
    const declared = fieldText(titleField);
    if (declared !== "") {
      return declared;
    }
  }
  for (const key of [
    "full_name",
    "display_name",
    "email",
    "subject",
    "project_name",
    "title",
    "task",
    "short_text",
    "label",
    "description",
  ]) {
    const value = fieldText(key);
    if (value !== "") {
      return value;
    }
  }
  return null;
}

export function formBarState(
  props: FormTopBarProps,
  navigate: Navigator,
  site: FormBarMenuItem | null,
): FormBarState {
  const view = props.view;
  const nativePrimary = primaryAction(view, props);
  const busy = view.saving || view.loading;
  const declared = declaredBar(props, nativePrimary !== null);
  const primary =
    nativePrimary === null
      ? declared.primary
      : { label: nativePrimary.label, disabled: busy, run: nativePrimary.run };
  return {
    status: statusOf(view),
    doctype: view.doctype,
    title: documentLabel(view, props.titleField),
    saving: view.saving,
    actions: navActions(view, props),
    primary,
    groups: menuGroups(view, props, navigate, site, declared.groups),
    buttons: declared.buttons,
  };
}

/** The tab strip's own labels are core-derived; this is only the "more" list. */
export const FORM_SHORTCUTS: ReadonlyArray<[string, string]> = [
  ["Ctrl / ⌘ + S", "components.form.shortcuts.save"],
  ["Ctrl / ⌘ + Enter", "components.form.shortcuts.submit"],
  // Undo/redo belong to the layout editor only; the document form does not
  // implement them, so listing them here advertised a shortcut that did nothing.
  ["Tab / Shift + Tab", "components.form.shortcuts.tab"],
  ["Arrow keys", "components.form.shortcuts.arrows"],
];
