/**
 * Pointer plumbing for the layout canvas.
 *
 * A field row is dragged onto another row and the drop computes the
 * `insert_after` anchor through `dropAnchor` (`@/lib/form-layout`). This module
 * owns only the state a drag needs between `dragstart` and `drop`, plus the
 * neighbours the arrow buttons move a row onto.
 */

import { createSignal, type Accessor } from "solid-js";

export interface LayoutDrag {
  /** The fieldname picked up by the pointer, if any. */
  dragging: Accessor<string | null>;
  start: (fieldname: string, event: DragEvent) => void;
  end: () => void;
  over: (event: DragEvent, target: string) => void;
  drop: (event: DragEvent, target: string) => void;
}

export function createFieldDrag(
  onMove: (fieldname: string, before: string) => void,
): LayoutDrag {
  const [dragging, setDragging] = createSignal<string | null>(null);

  const start = (fieldname: string, event: DragEvent) => {
    setDragging(fieldname);
    if (event.dataTransfer !== null) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", fieldname);
    }
  };

  const end = () => setDragging(null);

  const over = (event: DragEvent, target: string) => {
    const from = dragging();
    if (from !== null && from !== target) {
      event.preventDefault();
      if (event.dataTransfer !== null) {
        event.dataTransfer.dropEffect = "move";
      }
    }
  };

  const drop = (event: DragEvent, target: string) => {
    event.preventDefault();
    const from = dragging();
    setDragging(null);
    if (from !== null && from !== target) {
      onMove(from, target);
    }
  };

  return { dragging, start, end, over, drop };
}

/** The row the “move up” button swaps with, or `undefined` at the top. */
export function moveUpTarget(
  names: readonly string[],
  fieldname: string,
): string | undefined {
  const index = names.indexOf(fieldname);
  return index > 0 ? names[index - 1] : undefined;
}

/** The row the “move down” button puts the field before, when there is one. */
export function moveDownTarget(
  names: readonly string[],
  fieldname: string,
): string | undefined {
  const index = names.indexOf(fieldname);
  return index >= 0 ? names[index + 2] : undefined;
}

/** The last row of the form, used when “move down” has no next-but-one row. */
export function moveEndTarget(
  names: readonly string[],
  fieldname: string,
): string | undefined {
  const rest = names.filter((name) => name !== fieldname);
  return rest[rest.length - 1];
}
