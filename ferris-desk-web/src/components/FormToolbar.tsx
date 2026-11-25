/**
 * The form's action bar.
 *
 * Only the affordances the core projected are rendered: `can_save`,
 * `can_submit`, … come from `FormView.actions`, so the server remains the
 * authority on what a user may do. Delete is the exception that needs a
 * confirmation, which the page owns.
 */

import { Show } from "solid-js";

import { Button } from "@/components/ui/button";
import type { FormActions } from "@/types/bridge";

export type FormToolbarCommand = "Save" | "Submit" | "Cancel" | "Amend" | "Duplicate";

export interface FormToolbarProps {
  actions: FormActions;
  /** The form is loading or writing: every action waits. */
  busy: boolean;
  onCommand: (command: FormToolbarCommand) => void;
  onDelete: () => void;
}

export function FormToolbar(props: FormToolbarProps) {
  return (
    <div class="fd-toolbar">
      <Show when={props.actions.can_save}>
        <Button type="submit" variant="default" disabled={props.busy}>
          Save
        </Button>
      </Show>
      <Show when={props.actions.can_submit}>
        <Button variant="secondary" disabled={props.busy} onClick={() => props.onCommand("Submit")}>
          Submit
        </Button>
      </Show>
      <Show when={props.actions.can_cancel}>
        <Button variant="outline" disabled={props.busy} onClick={() => props.onCommand("Cancel")}>
          Cancel document
        </Button>
      </Show>
      <Show when={props.actions.can_amend}>
        <Button variant="outline" disabled={props.busy} onClick={() => props.onCommand("Amend")}>
          Amend
        </Button>
      </Show>
      <Show when={props.actions.can_duplicate}>
        <Button
          variant="outline"
          disabled={props.busy}
          onClick={() => props.onCommand("Duplicate")}
        >
          Duplicate
        </Button>
      </Show>
      <Show when={props.actions.can_delete}>
        <Button variant="destructive" disabled={props.busy} onClick={props.onDelete}>
          Delete
        </Button>
      </Show>
    </div>
  );
}
