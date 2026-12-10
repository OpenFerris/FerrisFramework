/**
 * The desk's folder dialogs: create/rename (name, icon, accent) and delete.
 *
 * They are presentational: the page owns the signals and the save path and
 * receives every edit through the callbacks. Kept out of `DesktopPage` so the
 * page stays about the grid and its arrangement.
 */

import { For, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import { ariaBool } from "@/lib/aria";
import { FOLDER_COLORS, FOLDER_ICONS } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { folderColorLabel, folderIconLabel } from "@/components/dashboard/DesktopTiles";

interface FolderFormProps {
  open: boolean;
  label: string;
  icon: string;
  color: string;
  onLabel: (value: string) => void;
  onIcon: (value: string) => void;
  onColor: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
}

export function FolderFormDialog(props: FolderFormProps) {
  return (
    <Dialog
      open={props.open}
      title={t("desk.folder.title")}
      onClose={props.onClose}
      footer={
        <div class="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="default"
            size="sm"
            disabled={props.label.trim() === ""}
            onClick={props.onSave}
          >
            {t("common.save")}
          </Button>
        </div>
      }
    >
      <div data-folder-form class="flex flex-col gap-4">
        <Field>
          <FieldLabel for="desk-folder-label">{t("desk.folder.name")}</FieldLabel>
          <Input
            id="desk-folder-label"
            value={props.label}
            placeholder={t("desk.folder.name_placeholder")}
            onInput={(event) => props.onLabel(event.currentTarget.value)}
          />
        </Field>

        <Field>
          <FieldTitle id="desk-folder-icon-label">{t("desk.folder.icon")}</FieldTitle>
          <div role="group" aria-labelledby="desk-folder-icon-label" class="flex flex-wrap gap-1">
            <For each={FOLDER_ICONS}>
              {([value, glyph]) => (
                <Button
                  variant={props.icon === value ? "secondary" : "outline"}
                  size="icon-sm"
                  aria-label={folderIconLabel(value)}
                  aria-pressed={ariaBool(props.icon === value)}
                  class={props.icon === value ? "ring-2 ring-ring" : undefined}
                  onClick={() => props.onIcon(value)}
                >
                  <Icon name={glyph} class="size-4" />
                </Button>
              )}
            </For>
          </div>
        </Field>

        <Field>
          <FieldLabel for="desk-folder-custom-icon">{tOr("desk.folder.custom_icon", "Custom icon")}</FieldLabel>
          <Input
            id="desk-folder-custom-icon"
            value={props.icon}
            placeholder="thermometer / <svg>…</svg> / https://…"
            onInput={(event) => props.onIcon(event.currentTarget.value)}
          />
          <span class="text-[0.65rem] text-muted-foreground">
            {tOr("desk.folder.custom_icon_hint", "A Lucide id, an inline <svg>…</svg>, or an image URL.")}
          </span>
        </Field>

        <Field>
          <FieldTitle id="desk-folder-color-label">{t("desk.folder.color")}</FieldTitle>
          <div role="group" aria-labelledby="desk-folder-color-label" class="flex flex-wrap gap-1">
            <For each={FOLDER_COLORS}>
              {([value, classes]) => (
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={folderColorLabel(value)}
                  aria-pressed={ariaBool(props.color === value)}
                  class={cn("border-2", classes, props.color === value ? "ring-2 ring-ring" : undefined)}
                  onClick={() => props.onColor(value)}
                >
                  <Show when={props.color === value}>
                    <Icon name="check" class="size-4" />
                  </Show>
                </Button>
              )}
            </For>
          </div>
        </Field>
      </div>
    </Dialog>
  );
}

interface DeleteFolderProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function DeleteFolderDialog(props: DeleteFolderProps) {
  return (
    <Dialog
      open={props.open}
      title={t("desk.folder.delete_title")}
      description={t("desk.folder.delete_body")}
      onClose={props.onClose}
      footer={
        <div class="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={props.onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="destructive" size="sm" onClick={props.onConfirm}>
            {t("desk.folder.delete")}
          </Button>
        </div>
      }
    />
  );
}
