/**
 * Settings -> DocTypes: the destructive panel under the draft.
 *
 * Fully controlled, like the rest of the builder: the container owns whether
 * the panel is armed, what the operator typed and whether documents go too,
 * because loading, saving or deleting resets that state. This component paints
 * the three steps (arm, type the name, force) and asks for the delete; the
 * server still decides, and its refusal is shown verbatim by the container.
 */

import { Show } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { Checkbox, Input } from "@/components/ui/input";

import { SettingsField } from "./Section";

export interface DocTypeDeletePanelProps {
  /** The custom DocType being edited; the typed confirmation must match it. */
  name: string;
  /** The first confirmation: the panel is open. */
  armed: boolean;
  /** The typed name; it must equal `name`. */
  confirm: string;
  /** The operator accepts that the documents go too. */
  force: boolean;
  /** The delete request is in flight. */
  deleting: boolean;
  /** A read, save or delete is in flight. */
  busy: boolean;
  onArm: () => void;
  onCancel: () => void;
  onConfirmChange: (value: string) => void;
  onForceChange: (checked: boolean) => void;
  onDelete: () => void;
}

export function DocTypeDeletePanel(props: DocTypeDeletePanelProps) {
  return (
    <section
      class="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3"
      aria-labelledby="doctype-delete-heading"
    >
      <div>
        <h3 id="doctype-delete-heading" class="text-sm font-semibold text-foreground">
          {tOr("views.doctype_builder.delete_title", "Delete this DocType")}
        </h3>
        <p class="text-xs text-muted-foreground">
          {tOr(
            "views.doctype_builder.delete_consequences",
            "This permanently drops the `{table}` table and every document in it, then removes the DocType row, its fields, custom fields, property setters, permissions, actions, links and form tours. It cannot be undone. A DocType another declaration or workspace still links to is refused.",
            [["table", `tab${props.name.replace(/\s+/g, "")}`]],
          )}
        </p>
      </div>

      <Show
        when={props.armed}
        fallback={
          <div>
            <Button
              variant="destructive"
              size="sm"
              disabled={props.busy}
              onClick={() => props.onArm()}
            >
              {tOr("views.doctype_builder.delete_action", "Delete DocType…")}
            </Button>
          </div>
        }
      >
        <div class="flex flex-col gap-3">
          <SettingsField
            id="doctype-delete-confirm"
            label={tOr(
              "views.doctype_builder.delete_confirm_label",
              "Type the DocType name to confirm",
            )}
            hint={tOr(
              "views.doctype_builder.delete_confirm_hint",
              "The name must match exactly: `{name}`.",
              [["name", props.name]],
            )}
          >
            <Input
              id="doctype-delete-confirm"
              class="h-8"
              value={props.confirm}
              disabled={props.deleting}
              autocomplete="off"
              aria-describedby="doctype-delete-confirm-hint"
              onInput={(event) => props.onConfirmChange(event.currentTarget.value)}
            />
          </SettingsField>

          <div class="flex items-start gap-2">
            <Checkbox
              id="doctype-delete-force"
              class="mt-0.5"
              checked={props.force}
              disabled={props.deleting}
              onCheckedChange={(checked) => props.onForceChange(checked)}
            />
            <div class="min-w-0">
              <label for="doctype-delete-force" class="text-sm text-foreground">
                {tOr(
                  "views.doctype_builder.delete_force",
                  "Delete its documents too (force)",
                )}
              </label>
              <p class="text-xs text-muted-foreground">
                {tOr(
                  "views.doctype_builder.delete_force_hint",
                  "Required when the table is not empty. Every row in it is destroyed.",
                )}
              </p>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <Button
              variant="destructive"
              size="sm"
              disabled={props.deleting || props.confirm.trim() !== props.name}
              onClick={() => props.onDelete()}
            >
              {props.deleting
                ? tOr("views.doctype_builder.deleting", "Deleting…")
                : tOr("views.doctype_builder.delete_confirm", "Delete permanently")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={props.deleting}
              onClick={() => props.onCancel()}
            >
              {tOr("common.cancel", "Cancel")}
            </Button>
          </div>
        </div>
      </Show>
    </section>
  );
}
