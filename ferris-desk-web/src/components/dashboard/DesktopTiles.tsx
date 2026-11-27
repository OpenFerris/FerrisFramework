/**
 * The desk grid's tiles: a workspace, a folder and their arrange controls.
 *
 * Kept next to the dashboard components because both are pure presentational
 * grids over the desk's contracts; the page owns the data and the save path.
 */

import { For, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import type { DeskIcon } from "@/app/types";
import { FOLDER_ICONS, folderColorClass } from "@/lib/desktop";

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
}

export function DesktopIconGrid(props: GridProps) {
  return (
    <ul class="grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-6" data-name="DesktopIcons">
      <For each={props.icons}>
        {(icon) => (
          <li
            data-icon={icon.id}
            class="group/tile relative flex w-20 flex-col items-center pb-1"
            classList={{ "opacity-40": icon.hidden === true }}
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
                />
              }
            >
              <FolderTile icon={icon} editing={props.editing} over={props.over} />
            </Show>
            <Show when={props.over()?.id === icon.id}>
              <span
                aria-hidden="true"
                class="pointer-events-none absolute top-2 h-16 w-0.5 rounded-full bg-ring"
                classList={{ "left-1": !props.over()?.after, "right-1": props.over()?.after }}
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
}) {
  const hidden = () => props.icon.hidden === true;
  const label = () => props.icon.label || props.icon.id;
  const accessible = () => t("desk.desktop.hidden_marker", [["label", label()]]);
  const selectedFolder = () => {
    for (const folder of props.folders) {
      if ((folder.items ?? []).some((item) => item.id === props.icon.id)) {
        return folder.id;
      }
    }
    return "";
  };

  return (
    <>
      <button
        type="button"
        data-workspace={props.icon.id}
        draggable={props.editing() && !hidden()}
        title={hidden() ? accessible() : label()}
        aria-label={hidden() ? accessible() : label()}
        class="flex size-16 touch-manipulation items-center justify-center rounded-2xl bg-primary/10 text-primary transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        classList={{
          "cursor-grab": props.editing() && !hidden(),
          "ring-2 ring-ring": props.over()?.id === props.icon.id,
        }}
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
        <Icon name={workspaceGlyph(props.icon.icon)} class="size-9" />
      </button>
      <span class="line-clamp-2 mt-2 min-h-8 w-full text-center text-xs leading-4 text-foreground">
        {label()}
      </span>
      <Show when={props.editing()}>
        <div class="mt-1 flex w-full flex-col items-center gap-1">
          <div class="flex items-center gap-0.5">
            <TileButton action="move-left" icon={props.icon.id} glyph="←" label={t("desk.desktop.move_earlier")} />
            <TileButton action="move-right" icon={props.icon.id} glyph="→" label={t("desk.desktop.move_later")} />
            <TileButton
              action={hidden() ? "unhide" : "hide"}
              icon={props.icon.id}
              glyph={hidden() ? "◉" : "◌"}
              label={hidden() ? t("desk.desktop.show_workspace") : t("desk.desktop.hide_workspace")}
            />
          </div>
          <Show when={!hidden()}>
            <select
              class="h-7 w-20 rounded border border-input bg-transparent px-1 text-[0.65rem]"
              aria-label={t("desk.folder.title")}
              value={selectedFolder()}
              onChange={(event) => {
                props.onFile(props.icon.id, event.currentTarget.value);
              }}
            >
              <option value="">{t("nav.desk")}</option>
              <For each={props.folders}>
                {(folder) => <option value={folder.id}>{folder.label}</option>}
              </For>
            </select>
          </Show>
        </div>
      </Show>
    </>
  );
}

function FolderTile(props: {
  icon: DeskIcon;
  editing: () => boolean;
  over: () => Seam | null;
}) {
  const label = () => props.icon.label || props.icon.id;
  const count = () => (props.icon.items ?? []).length;

  return (
    <>
      <button
        type="button"
        data-folder={props.icon.id}
        draggable={props.editing()}
        title={label()}
        aria-label={label()}
        class={`flex size-16 touch-manipulation items-center justify-center rounded-2xl transition-transform hover:scale-105 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${folderColorClass(props.icon.color)}`}
        classList={{
          "cursor-grab": props.editing(),
          "ring-2 ring-ring": props.over()?.id === props.icon.id,
        }}
      >
        <Icon name={folderGlyph(props.icon.icon)} class="size-9" />
      </button>
      <span class="line-clamp-2 mt-2 min-h-8 w-full text-center text-xs leading-4 text-foreground">
        {count() === 0
          ? t("desk.folder.empty_caption", [["label", label()]])
          : `${label()} (${count()})`}
      </span>
      <Show when={props.editing()}>
        <div class="mt-1 flex items-center gap-0.5">
          <TileButton action="edit-folder" icon={props.icon.id} glyph="✎" label={t("desk.folder.rename")} />
          <TileButton
            action="delete-folder"
            icon={props.icon.id}
            glyph="✕"
            label={t("desk.folder.delete_title")}
          />
        </div>
      </Show>
    </>
  );
}

function TileButton(props: {
  action: string;
  icon: string;
  glyph: string;
  label: string;
}) {
  return (
    <button
      type="button"
      data-action={props.action}
      data-icon={props.icon}
      title={props.label}
      aria-label={props.label}
      class="flex size-8 items-center justify-center rounded-full border bg-background text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span aria-hidden="true">{props.glyph}</span>
    </button>
  );
}
