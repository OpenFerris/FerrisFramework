/**
 * The tree's two write dialogs: reparent and delete.
 *
 * Both are presentational. The page owns the signals, the `PATCH`/`DELETE`
 * request and the local update; these components only collect the decision.
 * A move is destructive to the hierarchy, so it asks which parent before the
 * write instead of relying on a drag the tree cannot express accessibly.
 *
 * The target picker never offers the node itself or one of its descendants:
 * `reparentOptions` has already removed them, and the page re-checks the choice
 * with `reparentRefusal` before it writes (the server still authorizes it).
 */

import { on } from "@/lib/solid-compat";

import { createSignal, createTrackedEffect, For } from "solid-js";

import { tOr } from "@/app/text";
import { Button } from "@/components/ui/button";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import type { ReparentOption, TreeNode } from "@/lib/tree";

/** The indentation of a nested target, in non-breaking spaces. */
function indent(level: number): string {
  return "\u00a0\u00a0".repeat(Math.max(0, level - 1));
}

export interface TreeMoveDialogProps {
  open: boolean;
  node: TreeNode | null;
  label: string;
  options: readonly ReparentOption[];
  busy: boolean;
  onClose: () => void;
  onConfirm: (target: string) => void;
}

export function TreeMoveDialog(props: TreeMoveDialogProps) {
  const [target, setTarget] = createSignal("");

  // Each opening starts from the node's current parent, so confirming an
  // untouched picker cannot move a document by accident.
  createTrackedEffect(
    on(
      () => props.node,
      (node) => setTarget(node?.parent ?? ""),
    ),
  );

  return (
    <Dialog
      open={props.open}
      title={tOr("views.tree.move_title", "Move “{label}”", [["label", props.label]])}
      description={tOr(
        "views.tree.move_description",
        "Choose the new parent. A document cannot be moved inside itself or one of its descendants.",
      )}
      onClose={props.onClose}
      footer={
        <div class="flex justify-end gap-2">
          <Button variant="outline" onClick={props.onClose}>
            {tOr("common.cancel", "Cancel")}
          </Button>
          <Button disabled={props.busy} onClick={() => props.onConfirm(target())}>
            {tOr("views.tree.move_confirm", "Move")}
          </Button>
        </div>
      }
    >
      <Field>
        <FieldLabel>{tOr("views.tree.move_target", "New parent")}</FieldLabel>
        <Select
          class="w-full"
          aria-label={tOr("views.tree.move_target", "New parent")}
          value={target()}
          disabled={props.busy}
          onChange={(event) => setTarget(event.currentTarget.value)}
        >
          <option value="">{tOr("views.tree.move_root", "Top level (no parent)")}</option>
          <For each={props.options}>
            {(option) => (
              <option value={option.name}>
                {`${indent(option.level)}${option.label}`}
              </option>
            )}
          </For>
        </Select>
      </Field>
    </Dialog>
  );
}

export interface TreeDeleteDialogProps {
  open: boolean;
  label: string;
  /** Direct children that survive the delete as top-level documents. */
  children: number;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function TreeDeleteDialog(props: TreeDeleteDialogProps) {
  return (
    <Dialog
      open={props.open}
      title={tOr("views.tree.delete_title", "Delete “{label}”", [["label", props.label]])}
      description={tOr(
        "views.tree.delete_description",
        "This action cannot be undone. Only this document is deleted.",
      )}
      onClose={props.onClose}
      footer={
        <div class="flex justify-end gap-2">
          <Button variant="outline" onClick={props.onClose}>
            {tOr("common.cancel", "Cancel")}
          </Button>
          <Button variant="destructive" disabled={props.busy} onClick={props.onConfirm}>
            {tOr("views.common.delete", "Delete")}
          </Button>
        </div>
      }
    >
      <p class="text-sm text-muted-foreground">
        {props.children === 0
          ? tOr(
              "views.tree.delete_leaf",
              "The document has no children in the tree.",
            )
          : tOr(
              "views.tree.delete_children",
              "Its {count} direct children stay in the tree as top-level documents.",
              [["count", String(props.children)]],
            )}
      </p>
    </Dialog>
  );
}
