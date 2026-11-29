/**
 * The sidebar's Assign section: the current assignees and the `+` picker.
 *
 * The section owns no data: the container loads the list and performs the
 * writes, so every panel shares one loading/error state.
 */

import { For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { t } from "@/app/text";
import type { Assignment } from "../api-types";
import { DocPicker } from "../DocPicker";
import { FormIcon } from "../FormIcon";
import { UserName } from "../UserName";
import { SidebarRow } from "./SidebarRow";

export interface AssignSectionProps {
  entries: readonly Assignment[];
  open: boolean;
  canWrite: boolean;
  user: string;
  onUserChange: (user: string) => void;
  onSelect: (user: string) => void;
  onToggle: () => void;
  onRemove: (user: string) => void;
}

export function AssignSection(props: AssignSectionProps) {
  return (
    <section class="flex flex-col gap-2">
      <SidebarRow
        icon="user-plus"
        label={t("components.form.sidebar.assign")}
        ariaLabel={t("components.form.sidebar.assign_user")}
        disabled={!props.canWrite}
        disabledReason={t("components.form.button.save_first")}
        onAdd={() => props.onToggle()}
      />
      <Show when={props.entries.length > 0}>
        <ul class="flex flex-col gap-1.5">
          <For each={props.entries}>
            {(entry) => (
              <li class="flex items-center justify-between gap-2 text-sm">
                <span class="min-w-0 truncate">
                  <UserName id={entry.assigned_to} />
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("components.form.sidebar.remove_assignment_for", [
                    ["user", entry.assigned_to],
                  ])}
                  disabled={!props.canWrite}
                  onClick={() => props.onRemove(entry.assigned_to)}
                >
                  <FormIcon name="x" class="size-3.5" />
                </Button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.open}>
        <div class="flex items-center gap-2">
          <DocPicker
            id="sidebar-assign"
            target="User"
            values={props.user === "" ? [] : [props.user]}
            mode="single"
            displayField="full_name"
            placeholder={t("components.form.sidebar.search_user")}
            readOnly={!props.canWrite}
            autofocus
            onChange={(next) => props.onUserChange(next[0] ?? "")}
            onSelect={(next) => props.onSelect(next[0] ?? "")}
          />
        </div>
      </Show>
    </section>
  );
}
