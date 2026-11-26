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

import { createEffect, onCleanup } from "solid-js";
import { useNavigate, type Navigator } from "@solidjs/router";

import { useFormBar, type FormBarMenuGroup, type FormBarState } from "./form-bar";
import type { FormNeighbors } from "@/lib/form-projection";
import type { FormCommand, FormView } from "@/types/bridge";

export interface FormTopBarProps {
  view: FormView;
  module: string;
  sidebarOpen: boolean;
  /** A deleted document's restore token, when the route carries one. */
  restoreToken: string | null;
  canPrint: boolean;
  /** `FormView.neighbors`, null until the adapter has loaded the pair. */
  neighbors: FormNeighbors | null;
  onCommand: (command: FormCommand) => void;
  onPrev: () => void;
  onNext: () => void;
  onRename: () => void;
  onDelete: () => void;
  onRestore: () => void;
  onPrint: () => void;
  onExport: () => void;
  onCopyJson: () => void;
  onReload: () => void;
  onToggleSidebar: () => void;
  onShortcuts: () => void;
  onLayout: () => void;
}

/**
 * Publish the form's bar state. The component renders nothing: the shell bar is
 * the only top bar on the route.
 */
export function FormTopBar(props: FormTopBarProps) {
  const registry = useFormBar();
  const navigate = useNavigate();

  // Publish once during the mount pass so the shell bar never paints the
  // global search for a frame on the way into a form; the effect below keeps
  // it in step with the document afterwards.
  registry?.publish(formBarState(props, navigate));

  createEffect(() => {
    registry?.publish(formBarState(props, navigate));
  });

  onCleanup(() => registry?.publish(null));

  return null;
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
    return { label: "Submit", run: () => props.onCommand("Submit") };
  }
  if (view.docstatus === 0) {
    return canSave(view) ? { label: "Save", run: () => props.onCommand("Save") } : null;
  }
  if (view.docstatus === 1 && view.dirty && canSave(view)) {
    return { label: "Update", run: () => props.onCommand("Save") };
  }
  if (view.docstatus === 1 && view.actions.can_cancel) {
    return { label: "Cancel document", run: () => props.onCommand("Cancel") };
  }
  if (view.docstatus === 2 && view.actions.can_amend) {
    return { label: "Amend", run: () => props.onCommand("Amend") };
  }
  return null;
}

function statusOf(view: FormView): FormBarState["status"] {
  // A Single has no lifecycle; only unsaved changes are worth a pill.
  if (view.is_single && !view.dirty) {
    return null;
  }
  if (view.dirty || (view.is_new && view.docstatus === 0)) {
    return { label: "Not saved", variant: "warning" };
  }
  if (view.docstatus === 1) {
    return { label: "Submitted", variant: "success" };
  }
  if (view.docstatus === 2) {
    return { label: "Cancelled", variant: "destructive" };
  }
  return { label: "Draft", variant: "secondary" };
}

function menuGroups(
  view: FormView,
  props: FormTopBarProps,
  navigate: Navigator,
): FormBarMenuGroup[] {
  const listHref = `/desk/${encodeURIComponent(props.module)}/${encodeURIComponent(view.doctype)}`;
  const busy = view.saving || view.loading;

  const lifecycle: FormBarMenuGroup = {
    items: [
      {
        label: "Save",
        disabled: !canSave(view) || busy,
        run: () => props.onCommand("Save"),
      },
      {
        label: "Submit",
        disabled: !canSubmit(view) || busy,
        run: () => props.onCommand("Submit"),
      },
      {
        label: "Cancel document",
        disabled: !view.actions.can_cancel || busy,
        run: () => props.onCommand("Cancel"),
      },
      {
        label: "Amend",
        disabled: !view.actions.can_amend || busy,
        run: () => props.onCommand("Amend"),
      },
      {
        label: "Duplicate",
        disabled:
          !view.actions.can_duplicate || view.docstatus !== 0 || busy,
        run: () => props.onCommand("Duplicate"),
      },
      {
        label: "Rename…",
        disabled: !view.actions.can_rename || busy,
        run: () => props.onRename(),
      },
      ...(props.restoreToken === null
        ? []
        : [{ label: "Restore", disabled: busy, run: () => props.onRestore() }]),
      ...(view.actions.can_delete && view.docstatus === 0
        ? [
            {
              label: "Delete…",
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
      {
        label: "Print",
        disabled: view.is_new || view.name === "" || !props.canPrint,
        run: () => props.onPrint(),
      },
      { label: "Export JSON", run: () => props.onExport() },
      { label: "Copy document JSON", run: () => props.onCopyJson() },
      { label: "Reload", run: () => props.onReload() },
      ...(view.is_single
        ? []
        : [
            {
              label: `New ${view.doctype}`,
              run: () => void navigate(`${listHref}/new`),
            },
          ]),
      {
        label: "Layout editor",
        disabled: view.is_new,
        run: () => props.onLayout(),
      },
    ],
  };

  const chrome: FormBarMenuGroup = {
    items: [
      {
        label: props.sidebarOpen ? "Hide sidebar" : "Show sidebar",
        run: () => props.onToggleSidebar(),
      },
      { label: "Keyboard shortcuts", run: () => props.onShortcuts() },
      { label: "Back to list", run: () => void navigate(listHref) },
    ],
  };

  return [lifecycle, tools, chrome];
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
      label: "Previous document",
      run: () => props.onPrev(),
    });
  }
  if (neighbors.next !== null) {
    out.push({
      icon: "chevron-right" as const,
      label: "Next document",
      run: () => props.onNext(),
    });
  }
  return out;
}

function formBarState(props: FormTopBarProps, navigate: Navigator): FormBarState {
  const view = props.view;
  const primary = primaryAction(view, props);
  const busy = view.saving || view.loading;
  return {
    status: statusOf(view),
    saving: view.saving,
    actions: navActions(view, props),
    primary:
      primary === null
        ? null
        : { label: primary.label, disabled: busy, run: primary.run },
    groups: menuGroups(view, props, navigate),
  };
}

/** The tab strip's own labels are core-derived; this is only the "more" list. */
export const FORM_SHORTCUTS: ReadonlyArray<[string, string]> = [
  ["Ctrl / ⌘ + S", "Save the document"],
  ["Ctrl / ⌘ + Enter", "Submit (or save while it has unsaved changes)"],
  ["Ctrl / ⌘ + Z", "Undo a layout change (layout editor)"],
  ["Ctrl / ⌘ + Shift + Z", "Redo a layout change (layout editor)"],
  ["Tab / Shift + Tab", "Move through the fields in order"],
  ["Arrow keys", "Move between form tabs"],
];
