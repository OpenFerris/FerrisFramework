/**
 * The form's small modal dialogs: rename, delete, leave-with-unsaved-changes
 * and the shortcut reference.
 *
 * Each one is a native `<dialog>` through the shared `Dialog` component, so the
 * focus trap, Escape and the page's own open/closed state are the same model
 * the rest of the Desk uses. The page owns the outcome; these only collect the
 * confirmation.
 */

import { createEffect, createSignal, For } from "solid-js";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

import { FORM_SHORTCUTS } from "./FormTopBar";

export interface RenameDialogProps {
  open: boolean;
  current: string;
  onClose: () => void;
  onSubmit: (name: string) => void;
}

export function RenameDialog(props: RenameDialogProps) {
  const [value, setValue] = createSignal("");

  createEffect(() => {
    if (props.open) {
      setValue(props.current);
    }
  });

  const submit = () => {
    const next = value().trim();
    if (next === "" || next === props.current) {
      props.onClose();
      return;
    }
    props.onSubmit(next);
    props.onClose();
  };

  return (
    <Dialog
      open={props.open}
      title="Rename this document"
      description="The new id must be unique and is checked by the server."
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="default" onClick={submit}>
            Rename
          </Button>
        </>
      }
    >
      <label class="flex flex-col gap-1 text-sm font-medium">
        New name
        <Input
          type="text"
          value={value()}
          autocomplete="off"
          spellcheck={false}
          onInput={(event) => setValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            }
          }}
        />
      </label>
    </Dialog>
  );
}

export interface DeleteDialogProps {
  open: boolean;
  name: string;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteDialog(props: DeleteDialogProps) {
  return (
    <Dialog
      open={props.open}
      title="Delete this document?"
      description="The server decides whether this document can be deleted."
      onClose={props.onClose}
      footer={
        <>
          <Button variant="outline" onClick={props.onClose}>
            Keep it
          </Button>
          <Button
            variant="destructive"
            onClick={() => {
              props.onClose();
              props.onConfirm();
            }}
          >
            Delete
          </Button>
        </>
      }
    >
      <p class="text-sm">
        <span class="font-medium">{props.name}</span> is removed from the server. A
        submitted document is cancelled through its own lifecycle, not deleted here.
      </p>
    </Dialog>
  );
}

export interface LeaveDialogProps {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
}

export function LeaveDialog(props: LeaveDialogProps) {
  return (
    <Dialog
      open={props.open}
      title="Leave with unsaved changes?"
      description="The edits on this form have not been saved."
      onClose={props.onStay}
      footer={
        <>
          <Button variant="outline" onClick={props.onStay}>
            Keep editing
          </Button>
          <Button variant="destructive" onClick={props.onLeave}>
            Discard and leave
          </Button>
        </>
      }
    >
      <p class="text-sm">
        Leaving now discards everything typed since the last save. The document on the
        server is unchanged.
      </p>
    </Dialog>
  );
}

export interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsDialog(props: ShortcutsDialogProps) {
  return (
    <Dialog
      open={props.open}
      title="Keyboard shortcuts"
      onClose={props.onClose}
      footer={
        <Button variant="outline" onClick={props.onClose}>
          Close
        </Button>
      }
    >
      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <For each={FORM_SHORTCUTS}>
          {([keys, description]) => (
            <>
              <dt class="font-mono text-xs text-foreground">{keys}</dt>
              <dd class="text-muted-foreground">{description}</dd>
            </>
          )}
        </For>
      </dl>
      <p class="text-xs text-muted-foreground">
        Shortcuts do not fire while a dialog is open, and browser-reserved combinations
        are left to the browser.
      </p>
    </Dialog>
  );
}
