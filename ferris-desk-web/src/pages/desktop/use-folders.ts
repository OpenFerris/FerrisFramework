/**
 * The folder dialog's state: which folder is open, its caption and the visible
 * workspaces it lists.
 *
 * Folders hold workspaces only (one level deep), so a folder's members are the
 * non-hidden entries of its `items`; opening a member is the page's job.
 */

import { createMemo, createSignal, type Accessor } from "solid-js";

import type { DeskIcon } from "@/app/types";
import { folderOf } from "@/lib/desktop";

export interface FolderController {
  open: Accessor<boolean>;
  id: Accessor<string | null>;
  label: Accessor<string>;
  members: Accessor<DeskIcon[]>;
  /** Open the folder `id`; the dialog reads its label and members. */
  openFolder: (id: string) => void;
  close: () => void;
}

export function createFolderController(icons: Accessor<DeskIcon[]>): FolderController {
  const [open, setOpen] = createSignal(false);
  const [id, setId] = createSignal<string | null>(null);

  const label = createMemo(() => {
    const current = id();
    return current === null ? "" : (folderOf(icons(), current)?.label ?? "");
  });
  const members = createMemo(() => {
    const current = id();
    if (current === null) {
      return [];
    }
    return (folderOf(icons(), current)?.items ?? []).filter((item) => !item.hidden);
  });

  return {
    open,
    id,
    label,
    members,
    openFolder: (folderId) => {
      setId(folderId);
      setOpen(true);
    },
    close: () => setOpen(false),
  };
}
