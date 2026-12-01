/**
 * The form's keyboard shortcuts and unsaved-changes guard.
 *
 * Ctrl/Cmd+S saves a dirty draft, Ctrl/Cmd+Enter submits a clean submittable
 * document or saves a dirty one, and the browser/tab close and an in-app route
 * change both ask before dropping edits. A dialog owns the keyboard while it
 * is open, and the layout route (metadata, not a document) never saves through
 * these shortcuts.
 *
 * `bypassGuard` is the one escape hatch: a navigation the core asked for (an
 * effect's `navigate`, the delete flow's route) must step past the guard it
 * just satisfied; otherwise the user would be asked twice.
 */

import { createSignal, onCleanup, onSettled, type Accessor } from "solid-js";
import { useBeforeLeave, type BeforeLeaveEventArgs } from "@solidjs/router";

import type { FormCommand, FormView } from "@/types/bridge";

export interface FormShortcutsDeps {
  view: Accessor<FormView | null>;
  isLayout: Accessor<boolean>;
  send: (command: FormCommand) => void;
}

export function useFormShortcuts(deps: FormShortcutsDeps) {
  let bypassLeave = false;
  let bypassTimer: number | undefined;
  let pendingLeave: BeforeLeaveEventArgs | null = null;
  const [leaveOpen, setLeaveOpen] = createSignal(false);

  const bypassGuard = () => {
    bypassLeave = true;
    if (bypassTimer !== undefined) {
      window.clearTimeout(bypassTimer);
    }
    bypassTimer = window.setTimeout(() => {
      bypassLeave = false;
    }, 0);
  };

  onSettled(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.defaultPrevented) {
        return;
      }
      // A dialog owns the keyboard while it is open: Ctrl+S inside a rename
      // prompt must not save the document behind it.
      if (document.querySelector("dialog[open]") !== null) {
        return;
      }
      // The layout route edits metadata, not a document: a save there would
      // create an empty record with the doctype's name as its payload.
      if (deps.isLayout()) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        const current = deps.view();
        if (
          current !== null &&
          current.actions.can_save &&
          (current.docstatus === 0 || current.dirty)
        ) {
          deps.send("Save");
        }
        return;
      }
      if (key === "enter") {
        const current = deps.view();
        if (current === null) {
          return;
        }
        event.preventDefault();
        if (current.actions.can_submit && !current.dirty && !current.is_new) {
          deps.send("Submit");
        } else if (
          current.actions.can_save &&
          (current.docstatus === 0 || current.dirty)
        ) {
          deps.send("Save");
        }
      }
    };
    const onUnload = (event: BeforeUnloadEvent) => {
      if (deps.view()?.dirty === true) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("beforeunload", onUnload);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("beforeunload", onUnload);
    };
  });

  useBeforeLeave((event) => {
    if (bypassLeave || event.defaultPrevented) {
      return;
    }
    if (deps.view()?.dirty !== true) {
      return;
    }
    event.preventDefault();
    pendingLeave = event;
    setLeaveOpen(true);
  });

  const confirmLeave = () => {
    setLeaveOpen(false);
    const event = pendingLeave;
    pendingLeave = null;
    if (event !== null) {
      event.retry(true);
    }
  };

  const stay = () => {
    pendingLeave = null;
    setLeaveOpen(false);
  };

  onCleanup(() => {
    if (bypassTimer !== undefined) {
      window.clearTimeout(bypassTimer);
    }
  });

  return { bypassGuard, leaveOpen, stay, confirmLeave };
}
