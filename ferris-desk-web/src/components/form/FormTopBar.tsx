
/**
 * The document's contribution to the Desk's single top bar.
 *
 * What a user may do is read from `FormView.actions`; this component only
 * publishes it. The bar itself is the shell's (`src/app/top-bar.tsx`), which is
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
import { useNavigate, type Navigator } from "@solidjs/router";

import {
  useFormBar,
  type FormBarMenuGroup,
  type FormBarMenuItem,
  type FormBarState,
} from "./form-bar";
import { t } from "@/app/text";
import type { DocTypeAction } from "@/lib/form-doctype";
import { actionLabel } from "@/lib/form-doctype";
import type { FormNeighbors } from "@/lib/form-projection";
import type { FormCommand, FormView } from "@/types/bridge";
import type { FormTour } from "@/lib/form-tours";
import { siteRoute } from "@/lib/website";

export interface FormTopBarProps {
  view: FormView;
  module: string;
  /** `DynMeta.title_field`, when the metadata declared one. */
  titleField: string | null;
  sidebarOpen: boolean;
  /** A deleted document's restore token, when the route carries one. */
  restoreToken: string | null;
  canPrint: boolean;
  /** `FormView.neighbors`, null until the adapter has loaded the pair. */
  neighbors: FormNeighbors | null;
  /** The DocType's declared actions, hidden rows already excluded. */
  docActions: readonly DocTypeAction[];
  /** Guided tours declared for this DocType. */
  tours: readonly FormTour[];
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
  onDeclaredAction: (action: DocTypeAction) => void;
}

/**
 * Publish the form's bar state. The component renders nothing: the bar itself
 * is the shell's, and the published items are the only surface.
 */
export function FormTopBar(props: FormTopBarProps) {
  const registry = useFormBar();
  const navigate = useNavigate();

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

/** A save only makes sense on a draft, or on a submitted draft with an edit. */
function canSave(view: FormView): boolean {
  return view.actions.can_save && (view.docstatus === 0 || view.dirty);
}

/** A dirty draft must be saved before it can be submitted. */
function canSubmit(view: FormView): boolean {
  return !view.is_new && view.actions.can_submit && !view.dirty;
}

function primaryAction(view: FormView, props: FormTopBarProps) {
  if (canSubmit(view) && !view.is_new && view.docstatus === 0) {
    return { label: t("components.form.action.submit"), run: () => props.onCommand("Submit") };
  }
  if (view.docstatus === 0) {
    return canSave(view) ? { label: t("common.save"), run: () => props.onCommand("Save") } : null;
  }
  if (view.docstatus === 1 && view.dirty && canSave(view)) {
    return { label: t("components.form.action.update"), run: () => props.onCommand("Save") };
  }
  if (view.docstatus === 1 && view.actions.can_cancel) {
    return { label: t("components.form.action.cancel"), run: () => props.onCommand("Cancel") };
  }
  if (view.docstatus === 2 && view.actions.can_amend) {
    return { label: t("components.form.action.amend"), run: () => props.onCommand("Amend") };
  }
  return null;
}

function statusOf(view: FormView): FormBarState["status"] {
  // A Single has no lifecycle; only unsaved changes are worth a pill.
  if (view.is_single && !view.dirty) {
    return null;
  }
  if (view.dirty || (view.is_new && view.docstatus === 0)) {
    return { label: t("components.form.status.unsaved"), variant: "warning" };
  }
  if (view.docstatus === 1) {
    return { label: t("components.list.status.submitted"), variant: "success" };
  }
  if (view.docstatus === 2) {
    return { label: t("components.list.status.cancelled"), variant: "destructive" };
  }
  return { label: t("components.list.status.draft"), variant: "secondary" };
}

function menuGroups(
  view: FormView,
  props: FormTopBarProps,
  navigate: Navigator,
  site: FormBarMenuItem | null,
): FormBarMenuGroup[] {
  const listHref = `/desk/${encodeURIComponent(props.module)}/${encodeURIComponent(view.doctype)}`;
  const busy = view.saving || view.loading;

  const lifecycle: FormBarMenuGroup = {
    items: [
      {
        label: t("common.save"),
        disabled: !canSave(view) || busy,
        run: () => props.onCommand("Save"),
      },
      {
        label: t("components.form.action.submit"),
        disabled: !canSubmit(view) || busy,
        run: () => props.onCommand("Submit"),
      },
      {
        label: t("components.form.action.cancel"),
        disabled: !view.actions.can_cancel || busy,
        run: () => props.onCommand("Cancel"),
      },
      {
        label: t("components.form.action.amend"),
        disabled: !view.actions.can_amend || busy,
        run: () => props.onCommand("Amend"),
      },
      {
        label: t("components.form.menu.duplicate"),
        disabled:
          !view.actions.can_duplicate || view.docstatus !== 0 || busy,
        run: () => props.onCommand("Duplicate"),
      },
      {
        label: t("components.form.menu.rename"),
        disabled: !view.actions.can_rename || busy,
        run: () => props.onRename(),
      },
      ...(props.restoreToken === null
        ? []
        : [{ label: t("components.form.menu.restore"), disabled: busy, run: () => props.onRestore() }]),
      ...(view.actions.can_delete && view.docstatus === 0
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
      {
        label: t("components.form.sidebar.print"),
        disabled: view.is_new || view.name === "" || !props.canPrint,
        run: () => props.onPrint(),
      },
      {
        label: t("components.form.menu.email"),
        disabled: view.is_new || view.name === "",
        run: () => props.onEmail(),
      },
      { label: t("components.form.menu.export_json"), run: () => props.onExport() },
      {
        label: t("components.form.menu.copy_json"),
        disabled: view.is_new || view.name === "",
        run: () => props.onCopyJson(),
      },
      { label: t("components.form.menu.reload"), run: () => props.onReload() },
      { label: t("components.form.menu.jump_to_field"), run: () => props.onJump() },
      { label: t("components.form.menu.linked_documents"), run: () => props.onLinks() },
      ...(view.is_single
        ? []
        : [
            {
              label: t("components.form.menu.new_doctype", [["doctype", view.doctype]]),
              run: () => void navigate(`${listHref}/new`),
            },
          ]),
      {
        label: t("components.form.menu.layout"),
        disabled: view.is_new,
        run: () => props.onLayout(),
      },
    ],
  };

  const chrome: FormBarMenuGroup = {
    items: [
      {
        label: t("components.form.menu.sidebar"),
        run: () => props.onToggleSidebar(),
      },
      { label: t("components.form.menu.shortcuts"), run: () => props.onShortcuts() },
      { label: t("components.form.menu.back_to_list"), run: () => void navigate(listHref) },
    ],
  };

  // The DocType's own actions come last: they are the most specific group and
  // their number and labels arrive with the metadata. A `Route` navigates, a
  // method runs through the page's one write path.
  const guide: FormBarMenuGroup[] =
    props.tours.length === 0
      ? []
      : [
          {
            items: props.tours.map((tour) => ({
              label: tour.title,
              run: () => props.onStartTour(tour),
            })),
          },
        ];

  const declared: FormBarMenuGroup[] =
    props.docActions.length === 0
      ? []
      : [
          {
            items: props.docActions.map((action) => ({
              label: actionLabel(action),
              disabled: busy,
              run: () => props.onDeclaredAction(action),
            })),
          },
        ];

  return [lifecycle, tools, ...guide, ...declared, chrome];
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

function formBarState(
  props: FormTopBarProps,
  navigate: Navigator,
  site: FormBarMenuItem | null,
): FormBarState {
  const view = props.view;
  const primary = primaryAction(view, props);
  const busy = view.saving || view.loading;
  return {
    status: statusOf(view),
    doctype: view.doctype,
    title: documentLabel(view, props.titleField),
    saving: view.saving,
    actions: navActions(view, props),
    primary:
      primary === null
        ? null
        : { label: primary.label, disabled: busy, run: primary.run },
    groups: menuGroups(view, props, navigate, site),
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
