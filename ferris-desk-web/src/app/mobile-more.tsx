/**
 * The workspace's full-screen "More" view: every link of the active workspace,
 * grouped exactly like the rail and the `host.links` widget. It opens from the
 * final tab and closes back to the page that was underneath.
 */

import type { JSX } from "@solidjs/web";

import { WorkspaceLinkGrid } from "@/components/workspace/LinkGrid";
import type { Workspace, WorkspaceItem } from "@/lib/modules";

import { MobileScreen } from "./mobile-screen";

export function MobileMore(props: {
  open: boolean;
  workspace: Workspace;
  /** The workspace links after the user's sidebar overlay (hidden entries gone). */
  items: WorkspaceItem[];
  onClose: () => void;
}): JSX.Element {
  return (
    <MobileScreen open={props.open} title={props.workspace.label} onClose={props.onClose}>
      <div class="p-4">
        <WorkspaceLinkGrid items={props.items} />
      </div>
    </MobileScreen>
  );
}
