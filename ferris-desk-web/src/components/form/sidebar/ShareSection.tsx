/**
 * The sidebar's Share section: the grants on the open document, plus the
 * permission picker.
 *
 * The read/write level is chosen before the user, exactly like the reference's
 * share dialog; a pick performs the write, so the panel closes on success.
 */

import { For, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { t } from "@/app/text";
import type { Share } from "../api-types";
import { DocPicker } from "../DocPicker";
import { FormIcon } from "../FormIcon";
import { UserName } from "../UserName";
import { SidebarRow } from "./SidebarRow";

export interface ShareSectionProps {
  entries: readonly Share[];
  open: boolean;
  canWrite: boolean;
  user: string;
  level: "read" | "write";
  onUserChange: (user: string) => void;
  onSelect: (user: string) => void;
  onLevelChange: (level: "read" | "write") => void;
  onToggle: () => void;
  onRemove: (user: string) => void;
}

export function ShareSection(props: ShareSectionProps) {
  return (
    <section class="flex flex-col gap-2">
      <SidebarRow
        icon="share-2"
        label={t("components.form.sidebar.share")}
        ariaLabel={t("components.form.sidebar.share_with_user")}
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
                  <UserName id={entry.user} />
                </span>
                <span class="shrink-0 text-xs text-muted-foreground">
                  {entry.write
                    ? t("components.form.sidebar.can_edit")
                    : entry.read
                      ? t("components.form.sidebar.can_view")
                      : "—"}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("components.form.sidebar.remove_share_for", [
                    ["user", entry.user],
                  ])}
                  disabled={!props.canWrite}
                  onClick={() => props.onRemove(entry.user)}
                >
                  <FormIcon name="x" class="size-3.5" />
                </Button>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={props.open}>
        <div class="flex flex-col gap-2">
          <div class="flex items-center gap-2">
            <div class="w-28 shrink-0">
              <Select
                value={props.level}
                disabled={!props.canWrite}
                aria-label={t("components.form.sidebar.share_permission")}
                onChange={(event) =>
                  props.onLevelChange(
                    event.currentTarget.value === "write" ? "write" : "read",
                  )
                }
              >
                <option value="read">{t("components.form.sidebar.can_view")}</option>
                <option value="write">{t("components.form.sidebar.can_edit")}</option>
              </Select>
            </div>
            <DocPicker
              id="sidebar-share"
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
        </div>
      </Show>
    </section>
  );
}
