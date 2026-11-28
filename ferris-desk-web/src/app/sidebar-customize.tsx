/**
 * "Customize sidebar": the per-user order/hide editor for one workspace.
 *
 * Frappe keeps this personal: the dialog edits the local overlay only, never
 * the workspace the server declared. Every action is a plain button, so the
 * order is reachable with Tab/Enter and not drag-only; up/down are disabled at
 * an edge instead of silently doing nothing. `AppDialog` owns focus trapping and
 * Escape.
 */

import { createMemo, For, Show } from "solid-js";

import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { Workspace } from "@/lib/modules";
import {
  moveSidebarItem,
  sidebarRows,
  toggleSidebarItemHidden,
  type SidebarWorkspacePrefs,
} from "@/lib/sidebar-prefs";

import { Icon } from "./icons";
import { st } from "./text";

export interface SidebarCustomizeDialogProps {
  open: boolean;
  workspace: Workspace | null;
  prefs: SidebarWorkspacePrefs;
  onClose: () => void;
  onChange: (prefs: SidebarWorkspacePrefs) => void;
  onReset: () => void;
}

export function SidebarCustomizeDialog(props: SidebarCustomizeDialogProps) {
  const rows = createMemo(() => {
    const workspace = props.workspace;
    return workspace === null ? [] : sidebarRows(workspace.items, props.prefs);
  });

  const move = (id: string, delta: number): void => {
    const workspace = props.workspace;
    if (workspace === null) {
      return;
    }
    props.onChange(moveSidebarItem(workspace.items, props.prefs, id, delta));
  };

  const toggle = (id: string): void => {
    props.onChange(toggleSidebarItemHidden(props.prefs, id));
  };

  return (
    <Dialog
      open={props.open}
      title={st("components.sidebar_customize.title")}
      description={st("components.sidebar_customize.description")}
      onClose={props.onClose}
      class="sm:max-w-lg"
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            class="sm:mr-auto"
            onClick={() => props.onReset()}
          >
            <Icon name="refresh" class="size-4" />
            {st("components.sidebar_customize.reset")}
          </Button>
          <Button variant="outline" size="sm" onClick={() => props.onClose()}>
            {st("common.close")}
          </Button>
        </>
      }
    >
      <Show
        when={rows().length > 0}
        fallback={
          <p class="py-6 text-center text-sm text-muted-foreground">
            {st("components.sidebar_customize.empty")}
          </p>
        }
      >
        <div
          class="flex max-h-[60vh] flex-col gap-1 overflow-y-auto pr-1"
          role="list"
          aria-label={st("components.sidebar_customize.list_label")}
        >
          <For each={rows()}>
            {(row) => (
              <div
                class={[
                  "flex min-w-0 items-center gap-1 rounded-md py-0.5 pr-1 hover:bg-muted/60",
                  row.depth === 0 ? "pl-1" : row.depth === 1 ? "pl-4" : "pl-7",
                  row.hidden ? "opacity-60" : "",
                ]}
                role="listitem"
              >
                <Icon
                  name={row.item.icon || (row.item.kind === "group" ? "folder" : "file")}
                  class="size-4 shrink-0 text-muted-foreground"
                />
                <span class="min-w-0 flex-1 truncate text-sm" title={row.item.label}>
                  {row.item.label}
                </span>
                <Show when={row.hidden}>
                  <span class="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[0.625rem] text-muted-foreground">
                    {st("components.sidebar_customize.hidden")}
                  </span>
                </Show>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={st("components.sidebar_customize.move_up", [
                    ["item", row.item.label],
                  ])}
                  title={st("components.sidebar_customize.move_up", [
                    ["item", row.item.label],
                  ])}
                  disabled={row.index === 0}
                  onClick={() => move(row.id, -1)}
                >
                  <Icon name="chevron-up" class="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={st("components.sidebar_customize.move_down", [
                    ["item", row.item.label],
                  ])}
                  title={st("components.sidebar_customize.move_down", [
                    ["item", row.item.label],
                  ])}
                  disabled={row.index === row.count - 1}
                  onClick={() => move(row.id, 1)}
                >
                  <Icon name="chevron-down" class="size-4" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={
                    row.hidden
                      ? st("components.sidebar_customize.show", [
                          ["item", row.item.label],
                        ])
                      : st("components.sidebar_customize.hide", [
                          ["item", row.item.label],
                        ])
                  }
                  title={
                    row.hidden
                      ? st("components.sidebar_customize.show", [
                          ["item", row.item.label],
                        ])
                      : st("components.sidebar_customize.hide", [
                          ["item", row.item.label],
                        ])
                  }
                  onClick={() => toggle(row.id)}
                >
                  <Icon name={row.hidden ? "eye-off" : "eye"} class="size-4" />
                </Button>
              </div>
            )}
          </For>
        </div>
      </Show>
    </Dialog>
  );
}
