/**
 * The document's top bar, in Frappe's page-head order.
 *
 * What a user may do is read from `FormView.actions`; this component only
 * paints it. The primary button follows Frappe's `get_action_status`
 * precedence — Submit on a clean draft, Save while it is dirty, Update on a
 * submitted draft, Cancel on a clean submitted document, Amend on a cancelled
 * one — because a dirty document cannot be submitted without silently dropping
 * the edit.
 *
 * The menu carries everything that is not the primary action, and the two
 * icon-only controls (print, export) that deserve a direct click.
 */

import { useNavigate } from "@solidjs/router";
import { Show } from "solid-js";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown";
import type { FormCommand, FormView } from "@/types/bridge";

export interface FormTopBarProps {
  view: FormView;
  module: string;
  sidebarOpen: boolean;
  /** A deleted document's restore token, when the route carries one. */
  restoreToken: string | null;
  canPrint: boolean;
  onCommand: (command: FormCommand) => void;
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

interface PrimaryAction {
  label: string;
  run: () => void;
}

export function FormTopBar(props: FormTopBarProps) {
  const navigate = useNavigate();

  const listHref = () =>
    `/desk/${encodeURIComponent(props.module)}/${encodeURIComponent(props.view.doctype)}`;

  /** A save only makes sense on a draft, or on a submitted draft with an edit. */
  const canSave = () =>
    props.view.actions.can_save && (props.view.docstatus === 0 || props.view.dirty);

  /** A dirty draft must be saved before it can be submitted. */
  const canSubmit = () => props.view.actions.can_submit && !props.view.dirty;

  const primary = (): PrimaryAction | null => {
    const view = props.view;
    if (canSubmit() && !view.is_new && view.docstatus === 0) {
      return { label: "Submit", run: () => props.onCommand("Submit") };
    }
    if (view.docstatus === 0) {
      return canSave() ? { label: "Save", run: () => props.onCommand("Save") } : null;
    }
    if (view.docstatus === 1 && view.dirty && canSave()) {
      return { label: "Update", run: () => props.onCommand("Save") };
    }
    if (view.docstatus === 1 && view.actions.can_cancel) {
      return { label: "Cancel document", run: () => props.onCommand("Cancel") };
    }
    if (view.docstatus === 2 && view.actions.can_amend) {
      return { label: "Amend", run: () => props.onCommand("Amend") };
    }
    return null;
  };

  const status = () => {
    const view = props.view;
    if (view.dirty || (view.is_new && view.docstatus === 0)) {
      return { label: "Not saved", variant: "warning" as const };
    }
    if (view.docstatus === 1) {
      return { label: "Submitted", variant: "success" as const };
    }
    if (view.docstatus === 2) {
      return { label: "Cancelled", variant: "destructive" as const };
    }
    return { label: "Draft", variant: "secondary" as const };
  };

  const busy = () => props.view.saving || props.view.loading;
  const label = () => props.view.title || props.view.doctype;

  return (
    <header class="flex min-w-0 flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 text-card-foreground">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Back to list"
        onClick={() => void navigate(listHref())}
      >
        <span aria-hidden="true">←</span>
      </Button>

      <div class="flex min-w-0 flex-1 flex-col">
        <h1 id="form-title" class="truncate text-base leading-tight font-semibold">
          {label()}
        </h1>
        <p class="truncate text-xs text-muted-foreground">
          {props.view.doctype}
          <Show when={props.view.name !== ""}>
            <span> · {props.view.name}</span>
          </Show>
          <Show when={props.view.is_single}>
            <span> · single</span>
          </Show>
        </p>
      </div>

      <div class="flex items-center gap-2" aria-live="polite">
        <Badge variant={status().variant} size="sm">
          {status().label}
        </Badge>
        <Show when={props.view.saving}>
          <Badge variant="secondary" size="sm">
            Saving…
          </Badge>
        </Show>
      </div>

      <div class="flex items-center gap-1">
        <Show when={primary()}>
          {(action) => (
            <Button
              variant="default"
              size="sm"
              disabled={busy()}
              onClick={() => action().run()}
            >
              {action().label}
            </Button>
          )}
        </Show>

        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Print"
          title="Print"
          disabled={props.view.is_new || props.view.name === "" || !props.canPrint}
          onClick={() => props.onPrint()}
        >
          <span aria-hidden="true" class="text-xs font-semibold">
            PDF
          </span>
        </Button>

        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Export JSON"
          title="Export JSON"
          onClick={() => props.onExport()}
        >
          <span aria-hidden="true">↓</span>
        </Button>

        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={props.sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          title={props.sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          onClick={() => props.onToggleSidebar()}
        >
          <span aria-hidden="true">▤</span>
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger
            class="h-8 px-2 text-sm"
            aria-label="More actions"
            title="More actions"
          >
            <span aria-hidden="true">⋯</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={!canSave()} onSelect={() => props.onCommand("Save")}>
              Save
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canSubmit()} onSelect={() => props.onCommand("Submit")}>
              Submit
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!props.view.actions.can_cancel}
              onSelect={() => props.onCommand("Cancel")}
            >
              Cancel document
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!props.view.actions.can_amend}
              onSelect={() => props.onCommand("Amend")}
            >
              Amend
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!props.view.actions.can_duplicate}
              onSelect={() => props.onCommand("Duplicate")}
            >
              Duplicate
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!props.view.actions.can_rename}
              onSelect={() => props.onRename()}
            >
              Rename…
            </DropdownMenuItem>
            <Show when={props.restoreToken !== null}>
              <DropdownMenuItem onSelect={() => props.onRestore()}>Restore</DropdownMenuItem>
            </Show>
            <Show when={props.view.actions.can_delete && props.view.docstatus === 0}>
              <DropdownMenuItem class="text-destructive" onSelect={() => props.onDelete()}>
                Delete…
              </DropdownMenuItem>
            </Show>

            <DropdownMenuSeparator />

            <DropdownMenuItem
              disabled={props.view.is_new || props.view.name === "" || !props.canPrint}
              onSelect={() => props.onPrint()}
            >
              Print
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onExport()}>Export JSON</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onCopyJson()}>Copy document JSON</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onReload()}>Reload</DropdownMenuItem>
            <Show when={!props.view.is_single}>
              <DropdownMenuItem onSelect={() => void navigate(`${listHref()}/new`)}>
                New {props.view.doctype}
              </DropdownMenuItem>
            </Show>
            <DropdownMenuItem disabled={props.view.is_new} onSelect={() => props.onLayout()}>
              Layout editor
            </DropdownMenuItem>

            <DropdownMenuSeparator />

            <DropdownMenuItem onSelect={() => props.onToggleSidebar()}>
              {props.sidebarOpen ? "Hide sidebar" : "Show sidebar"}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onShortcuts()}>Keyboard shortcuts</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void navigate(listHref())}>Back to list</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}

/** The tab strip's own labels are core-derived; this is only the "more" list. */
export const FORM_SHORTCUTS: ReadonlyArray<[string, string]> = [
  ["Ctrl / ⌘ + S", "Save the document"],
  ["Ctrl / ⌘ + Enter", "Submit (or save while it has unsaved changes)"],
  ["Tab / Shift + Tab", "Move through the fields in order"],
  ["Arrow keys", "Move between form tabs"],
];
