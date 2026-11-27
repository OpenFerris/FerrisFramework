/**
 * The desk grid's tiles: a workspace, a folder and their arrange controls.
 *
 * Kept next to the dashboard components because both are pure presentational
 * grids over the desk's contracts; the page owns the data and the save path.
 *
 * Each tile is a Solid UI `Card` with the same seam as before: the `<li>`
 * carries `data-icon` (the drag/drop seam), the activation button carries
 * `data-workspace`/`data-folder` (the click target) and the seam bar is drawn
 * beside the card. Arrange mode adds a compact row of controls — move earlier,
 * move later and a menu with hide/unhide and filing — so a keyboard user never
 * needs a drag to arrange the desk.
 */

import { For, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import type { DeskIcon } from "@/app/types";
import { boolAttr } from "@/lib/aria";
import { FOLDER_ICONS, folderColorClass } from "@/lib/desktop";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

const FOLDER_ICON_LABELS: Record<string, string> = {
  Folder: "desk.folder.icon.folder",
  Boxes: "desk.folder.icon.boxes",
  Briefcase: "desk.folder.icon.briefcase",
  Building2: "desk.folder.icon.building",
  Truck: "desk.folder.icon.truck",
  Receipt: "desk.folder.icon.receipt",
  Users: "desk.folder.icon.users",
  Wrench: "desk.folder.icon.wrench",
};

const FOLDER_COLOR_LABELS: Record<string, string> = {
  slate: "desk.folder.color.slate",
  blue: "desk.folder.color.blue",
  emerald: "desk.folder.color.emerald",
  amber: "desk.folder.color.amber",
  rose: "desk.folder.color.rose",
  violet: "desk.folder.color.violet",
};

/** The translated name of a folder icon key (the persisted value stays ASCII). */
export function folderIconLabel(value: string): string {
  const key = FOLDER_ICON_LABELS[value];
  return key === undefined ? value : tOr(key, value);
}

/** The translated name of a folder accent key. */
export function folderColorLabel(value: string): string {
  const key = FOLDER_COLOR_LABELS[value];
  return key === undefined ? value : tOr(key, value);
}

/** The glyph for a stored folder icon value (the value is the persisted key). */
function folderGlyph(icon: string | null | undefined): string {
  const value = (icon ?? "").trim() || "Folder";
  return FOLDER_ICONS.find(([stored]) => stored === value)?.[1] ?? "folder";
}

/** The glyph for a workspace icon; the shell's alias table covers the rest. */
function workspaceGlyph(icon: string | null | undefined): string {
  const value = (icon ?? "").trim();
  if (value === "" || value.toLowerCase() === "layout-dashboard") {
    return "grid";
  }
  return value;
}

export interface Seam {
  id: string;
  after: boolean;
}

interface GridProps {
  icons: DeskIcon[];
  editing: () => boolean;
  over: () => Seam | null;
  selectedId: () => string | null;
  folders: DeskIcon[];
  onOpen: (name: string) => void;
  onFile: (id: string, folder: string) => void;
  /** `move-left`, `move-right`, `hide`, `unhide`, `edit-folder`, `delete-folder`. */
  onAction: (action: string, id: string, value: string) => void;
}

export function DesktopIconGrid(props: GridProps) {
  return (
    <ul
      class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4"
      data-name="DesktopIcons"
    >
      <For each={props.icons}>
        {(icon) => (
          <li
            data-icon={icon.id}
            class={cn("group/tile relative min-w-0", { "opacity-60": icon.hidden === true })}
            aria-current={props.selectedId() === icon.id ? "true" : undefined}
          >
            <Show
              when={icon.kind === "folder"}
              fallback={
                <WorkspaceTile
                  icon={icon}
                  editing={props.editing}
                  over={props.over}
                  folders={props.folders}
                  onOpen={props.onOpen}
                  onFile={props.onFile}
                  onAction={props.onAction}
                />
              }
            >
              <FolderTile
                icon={icon}
                editing={props.editing}
                over={props.over}
                onAction={props.onAction}
              />
            </Show>
            <Show when={props.over()?.id === icon.id}>
              <span
                aria-hidden="true"
                class={cn(
                  "pointer-events-none absolute top-3 bottom-3 w-0.5 rounded-full bg-ring",
                  props.over()?.after ? "-right-1.5" : "-left-1.5",
                )}
              />
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

function WorkspaceTile(props: {
  icon: DeskIcon;
  editing: () => boolean;
  over: () => Seam | null;
  folders: DeskIcon[];
  onOpen: (name: string) => void;
  onFile: (id: string, folder: string) => void;
  onAction: (action: string, id: string, value: string) => void;
}) {
  const hidden = () => props.icon.hidden === true;
  const label = () => props.icon.label || props.icon.id;
  const accessible = () => t("desk.desktop.hidden_marker", [["label", label()]]);
  const highlighted = () => props.over()?.id === props.icon.id;
  const selectedFolder = () => {
    for (const folder of props.folders) {
      if ((folder.items ?? []).some((item) => item.id === props.icon.id)) {
        return folder.id;
      }
    }
    return "";
  };

  return (
    <Card
      size="sm"
      draggable={boolAttr(props.editing() && !hidden())}
      data-workspace={props.icon.id}
      class={cn(
        "h-full justify-between gap-2 py-3 transition-shadow",
        props.editing() && !hidden() ? "cursor-grab" : undefined,
        highlighted() ? "ring-2 ring-ring" : undefined,
      )}
    >
      <CardHeader class="px-3">
        <CardTitle class="min-w-0 text-sm font-normal">
          <button
            type="button"
            data-name="WorkspaceIcon"
            title={hidden() ? accessible() : label()}
            aria-label={hidden() ? accessible() : label()}
            class="flex w-full items-center gap-3 rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            onDblClick={() => {
              if (!props.editing()) {
                props.onOpen(props.icon.id);
              }
            }}
            onKeyDown={(event) => {
              if ((event.key === "Enter" || event.key === " ") && !props.editing()) {
                event.preventDefault();
                props.onOpen(props.icon.id);
              }
            }}
          >
            <span class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Icon name={workspaceGlyph(props.icon.icon)} class="size-5" />
            </span>
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="truncate font-medium text-foreground">{label()}</span>
              <Show when={hidden()}>
                <Badge variant="muted" size="sm" aria-hidden="true" class="mt-0.5">
                  {t("desk.desktop.hidden")}
                </Badge>
              </Show>
            </span>
          </button>
        </CardTitle>
      </CardHeader>

      <Show when={props.editing()}>
        <CardContent class="px-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("desk.desktop.move_earlier")}
                title={t("desk.desktop.move_earlier")}
                onClick={() => props.onAction("move-left", props.icon.id, "")}
              >
                <span aria-hidden="true">←</span>
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={t("desk.desktop.move_later")}
                title={t("desk.desktop.move_later")}
                onClick={() => props.onAction("move-right", props.icon.id, "")}
              >
                <span aria-hidden="true">→</span>
              </Button>
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger
                class="size-6 shrink-0 px-0"
                aria-label={t("desk.desktop.arrange_actions")}
                title={t("desk.desktop.arrange_actions")}
              >
                <Icon name="menu" class="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() =>
                    props.onAction(hidden() ? "unhide" : "hide", props.icon.id, "")
                  }
                >
                  {hidden()
                    ? t("desk.desktop.show_workspace")
                    : t("desk.desktop.hide_workspace")}
                </DropdownMenuItem>
                <Show when={!hidden()}>
                  <DropdownMenuSeparator />
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      {t("desk.desktop.move_to_folder")}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                      <DropdownMenuItem onSelect={() => props.onFile(props.icon.id, "")}>
                        <span class="flex flex-1 items-center justify-between gap-2">
                          <span class="truncate">{t("nav.desk")}</span>
                          <Show when={selectedFolder() === ""}>
                            <Icon name="check" class="size-3.5 text-primary" />
                          </Show>
                        </span>
                      </DropdownMenuItem>
                      <For each={props.folders}>
                        {(folder) => (
                          <DropdownMenuItem
                            onSelect={() => props.onFile(props.icon.id, folder.id)}
                          >
                            <span class="flex flex-1 items-center justify-between gap-2">
                              <span class="truncate">{folder.label || folder.id}</span>
                              <Show when={selectedFolder() === folder.id}>
                                <Icon name="check" class="size-3.5 text-primary" />
                              </Show>
                            </span>
                          </DropdownMenuItem>
                        )}
                      </For>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </Show>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </CardContent>
      </Show>
    </Card>
  );
}

function FolderTile(props: {
  icon: DeskIcon;
  editing: () => boolean;
  over: () => Seam | null;
  onAction: (action: string, id: string, value: string) => void;
}) {
  const label = () => props.icon.label || props.icon.id;
  const count = () => (props.icon.items ?? []).length;
  const caption = () =>
    count() === 0
      ? t("desk.folder.empty_caption", [["label", label()]])
      : `${label()} (${count()})`;
  const highlighted = () => props.over()?.id === props.icon.id;

  return (
    <Card
      size="sm"
      draggable={boolAttr(props.editing())}
      class={cn(
        "h-full justify-between gap-2 py-3 transition-shadow",
        props.editing() ? "cursor-grab" : undefined,
        highlighted() ? "ring-2 ring-ring" : undefined,
      )}
    >
      <CardHeader class="px-3">
        <CardTitle class="min-w-0 text-sm font-normal">
          <button
            type="button"
            data-name="FolderIcon"
            data-folder={props.icon.id}
            title={label()}
            aria-label={label()}
            class="flex w-full items-center gap-3 rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <span
              class={cn(
                "flex size-10 shrink-0 items-center justify-center rounded-lg",
                folderColorClass(props.icon.color),
              )}
            >
              <Icon name={folderGlyph(props.icon.icon)} class="size-5" />
            </span>
            <span class="min-w-0 flex-1 truncate font-medium text-foreground">{caption()}</span>
          </button>
        </CardTitle>
      </CardHeader>

      <Show when={props.editing()}>
        <CardContent class="px-3">
          <div class="flex items-center justify-end gap-1">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("desk.folder.rename")}
              title={t("desk.folder.rename")}
              onClick={() => props.onAction("edit-folder", props.icon.id, "")}
            >
              <span aria-hidden="true">✎</span>
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t("desk.folder.delete_title")}
              title={t("desk.folder.delete_title")}
              onClick={() => props.onAction("delete-folder", props.icon.id, "")}
            >
              <Icon name="x" class="size-3.5" />
            </Button>
          </div>
        </CardContent>
      </Show>
    </Card>
  );
}
