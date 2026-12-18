/**
 * The layout editor's undo/redo stack.
 *
 * Every accepted write records one `HistoryOp`; undo replays it backwards and
 * redo forwards. The stack lives here so the keyboard shortcut, the toolbar
 * buttons and the write path share one source of truth instead of three copies
 * of the same signal juggling.
 */

import { createSignal, type Accessor } from "solid-js";

import type { CustomFieldSpec } from "./api-types";

export type HistoryOp =
  | {
      kind: "property";
      fieldname: string;
      property: string;
      before: string | null;
      after: string | null;
    }
  | { kind: "field-create"; spec: CustomFieldSpec }
  | { kind: "field-delete"; spec: CustomFieldSpec };

export interface LayoutHistory {
  undoStack: Accessor<HistoryOp[]>;
  redoStack: Accessor<HistoryOp[]>;
  /** Append an accepted operation and drop the redo branch. */
  record: (op: HistoryOp) => void;
  /** The operation a replay would consume, or `undefined` when empty. */
  top: (redo: boolean) => HistoryOp | undefined;
  /** Move a replayed operation onto the opposite stack. */
  commit: (op: HistoryOp, redo: boolean) => void;
}

export function createLayoutHistory(): LayoutHistory {
  const [undoStack, setUndoStack] = createSignal<HistoryOp[]>([]);
  const [redoStack, setRedoStack] = createSignal<HistoryOp[]>([]);

  const record = (op: HistoryOp) => {
    setUndoStack((current) => [...current, op]);
    setRedoStack([]);
  };

  const top = (redo: boolean): HistoryOp | undefined => {
    const stack = redo ? redoStack() : undoStack();
    return stack[stack.length - 1];
  };

  const commit = (op: HistoryOp, redo: boolean) => {
    if (redo) {
      setRedoStack((current) => current.slice(0, -1));
      setUndoStack((current) => [...current, op]);
    } else {
      setUndoStack((current) => current.slice(0, -1));
      setRedoStack((current) => [...current, op]);
    }
  };

  return { undoStack, redoStack, record, top, commit };
}
