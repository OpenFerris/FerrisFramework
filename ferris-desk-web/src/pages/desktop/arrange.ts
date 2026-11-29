/**
 * Arrange mode on the desk grid: picking a tile up, showing where it lands, and
 * the button moves that mirror a drag for a keyboard user.
 *
 * Resting, a tile opens on double-click and a drag does nothing; only in
 * arrange mode does a press pick one up. A drop is read from the seams the tiles
 * publish (`data-icon` on the row, `data-folder-scope` on the folder dialog) and
 * handed to `moveIcon` as an `IconDrop`; the page saves the resulting tree.
 */

import { createSignal, type Accessor } from "solid-js";

import type { DeskIcon } from "@/app/types";
import type { Seam } from "@/components/dashboard/DesktopTiles";
import { closestAttr, hideIcon, moveIcon, moveRelative, type IconDrop } from "@/lib/desktop";

export interface ArrangeDeps {
  icons: Accessor<DeskIcon[]>;
  editing: Accessor<boolean>;
  save: (next: DeskIcon[]) => void;
  /** Open the rename form for a folder. */
  onEditFolder: (id: string) => void;
  /** Ask before deleting a folder. */
  onDeleteFolder: (id: string) => void;
}

export interface ArrangeController {
  dragging: Accessor<string | null>;
  over: Accessor<Seam | null>;
  onDragStart: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
  onDragEnd: () => void;
  /** Abandon a half-finished drag (leaving arrange mode). */
  reset: () => void;
  /** `move-left`, `move-right`, `hide`, `unhide`, `edit-folder`, `delete-folder`. */
  runAction: (action: string, id: string) => void;
}

/** Whether the pointer is past the middle of `tile` (the drop goes after it). */
function afterTile(tile: Element | null, clientX: number): boolean {
  if (tile === null) {
    return false;
  }
  const rect = tile.getBoundingClientRect();
  return clientX > rect.left + rect.width / 2;
}

export function createArrangeController(deps: ArrangeDeps): ArrangeController {
  const [dragging, setDragging] = createSignal<string | null>(null);
  const [over, setOver] = createSignal<Seam | null>(null);
  const { icons, editing, save, onEditFolder, onDeleteFolder } = deps;

  const onDragStart = (event: DragEvent): void => {
    if (!editing()) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const id = closestAttr(target, "data-icon");
    if (id !== "") {
      setDragging(id);
    }
  };

  const onDragOver = (event: DragEvent): void => {
    if (!editing() || dragging() === null) {
      return;
    }
    event.preventDefault();
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const id = closestAttr(target, "data-icon");
    if (id === "") {
      if (over() !== null) {
        setOver(null);
      }
      return;
    }
    const after = afterTile(target.closest("[data-icon]"), event.clientX);
    const current = over();
    if (current === null || current.id !== id || current.after !== after) {
      setOver({ id, after });
    }
  };

  const onDrop = (event: DragEvent): void => {
    if (!editing()) {
      return;
    }
    event.preventDefault();
    const source = dragging();
    setDragging(null);
    setOver(null);
    if (source === null) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      save(moveIcon(icons(), source, { after: false }));
      return;
    }
    const inside = closestAttr(target, "data-folder-scope");
    const targetId = closestAttr(target, "data-icon");
    const after = afterTile(target.closest("[data-icon]"), event.clientX);
    const drop: IconDrop =
      inside === ""
        ? { target: targetId === "" ? undefined : targetId, after }
        : { inside, target: targetId === "" ? undefined : targetId, after };
    save(moveIcon(icons(), source, drop));
  };

  const onDragEnd = (): void => {
    setDragging(null);
    setOver(null);
  };

  const reset = (): void => {
    setOver(null);
    setDragging(null);
  };

  const runAction = (action: string, id: string): void => {
    switch (action) {
      case "edit-folder":
        onEditFolder(id);
        return;
      case "delete-folder":
        onDeleteFolder(id);
        return;
      case "hide":
        save(hideIcon(icons(), id, true));
        return;
      case "unhide":
        save(hideIcon(icons(), id, false));
        return;
      case "move-left":
        save(moveRelative(icons(), id, -1));
        return;
      case "move-right":
        save(moveRelative(icons(), id, 1));
        return;
      default:
        return;
    }
  };

  return { dragging, over, onDragStart, onDragOver, onDrop, onDragEnd, reset, runAction };
}
