/**
 * The desk grid's tiles: a workspace, a folder and their arrange controls.
 *
 * A tile is Frappe's, not a card: a square icon block with the name written in
 * the flow underneath, so the next row starts below the caption instead of over
 * it. Nothing is bordered at rest — the tile paints a quiet `bg-accent` surface
 * only while hovered or focused — and the drop seam is a bar beside the square,
 * not a frame around it.
 *
 * Every seam the page drives stays where it was: the `<li>` carries `data-icon`
 * (the drag/drop key) and `draggable` while arranging, the activation button
 * carries `data-workspace` / `data-folder` (the click target) and `aria-current`
 * marks the selected tile. Arrange mode overlays the move/menu/hide controls
 * (and rename/delete for folders) in the tile's top-right corner, so the tile
 * body stays an icon and a caption. They exist only in arrange mode because
 * each one saves an arrangement: outside it there is nothing to save.
 */

import { For, Show } from "solid-js";

import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import type { DeskIcon } from "@/app/types";
import { boolAttr } from "@/lib/aria";
import { FOLDER_ICONS, folderColorClass } from "@/lib/desktop";
import { isIconUrl, isSvgMarkup, svgHasPlate, svgSurfaceColor } from "@/lib/svg";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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

/**
 * The dense six-column grid Frappe's desk uses, falling back to four columns on
 * tablets and three on phones. The horizontal gap is tighter than the vertical
 * one because the caption already owns the row below each square.
 */
const GRID =
  "grid grid-cols-3 gap-x-3 gap-y-4 sm:grid-cols-4 sm:gap-x-4 sm:gap-y-6 lg:grid-cols-6";

/**
 * The same grid for a modal's narrower box (the folder contents): two columns on
 * a phone and four above it. Six columns would leave a tile narrower than its
 * own arrange-mode controls.
 */
const GRID_COMPACT = "grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-4 sm:gap-x-3 sm:gap-y-4";

/**
 * The icon square: 56 px on a phone, 64 px when there is room, and never wider
 * than its column (`w-full` + `max-w`) so the same grid survives the narrower
 * folder dialog without overflowing it.
 */
const SQUARE =
  "ferris-tile flex aspect-square w-full max-w-16 items-center justify-center rounded-2xl ring-1 ring-border/50 outline-none transition-[transform,box-shadow] duration-150 hover:-translate-y-0.5 hover:ring-border focus-visible:ring-3 focus-visible:ring-ring/50 sm:max-w-20";

/** The caption: always visible, two lines at most, and two lines tall even when short. */
const CAPTION =
  "mt-2 line-clamp-2 min-h-9 w-full text-center text-xs leading-4 font-medium break-words text-foreground";

/** The arrange-mode controls, a small pill in the tile's top-right corner. */
const OVERLAY =
  "absolute top-0 right-0 z-10 flex items-center gap-0.5 rounded-full border border-border bg-background/95 p-0.5 ";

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

/** Whether an icon value is custom artwork rather than a catalogue glyph. */
function isCustomGlyph(value: string): boolean {
  const clean = value.trim();
  return isSvgMarkup(clean) || isIconUrl(clean);
}

/**
 * The class an icon wears inside a tile.
 *
 * - A Lucide glyph is a mark inside the square (`size-7`).
 * - Line-art SVG or an image URL fills the square, clipped to its radius.
 * - Artwork that paints its own plate (a gradient-filled brand mark) is bled
 *   past the plate's own inset so the tile is covered edge to edge with no
 *   padding; the overflow is clipped by the rounded wrapper.
 */
function tileIconClass(value: string): string {
  if (!isCustomGlyph(value)) {
    return "size-7 sm:size-8";
  }
  const bleed = isSvgMarkup(value) && svgHasPlate(value) ? " [&>svg]:scale-[1.28]" : "";
  return `size-full shrink-0 overflow-hidden rounded-2xl [&>svg]:rounded-tl-none ${bleed}`;
}

/** The glyph for a stored folder icon value (the value is the persisted key). */
function folderGlyph(icon: string | null | undefined): string {
  const value = (icon ?? "").trim();
  if (value === "") {
    return "folder";
  }
  // A preset keeps its translated glyph; anything else (a Lucide id, an inline
  // SVG or an asset URL) is the icon the operator chose and passes through.
  return FOLDER_ICONS.find(([stored]) => stored === value)?.[1] ?? value;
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
  /** Fewer columns: the grid is inside a modal (folder contents). */
  compact?: boolean;
  onOpen: (name: string) => void;
  onFile: (id: string, folder: string) => void;
  /** `move-left`, `move-right`, `hide`, `unhide`, `edit-folder`, `delete-folder`. */
  onAction: (action: string, id: string, value: string) => void;
}

export function DesktopIconGrid(props: GridProps) {
  return (
    <ul class={props.compact === true ? GRID_COMPACT : GRID} data-name="DesktopIcons">
      <For each={props.icons}>
        {(icon) => (
          <li
            data-icon={icon.id}
            class={cn(
              "group/tile relative flex w-full max-w-28 flex-col items-center justify-self-center rounded-xl p-1 transition-colors hover:bg-accent/50 focus-within:bg-accent/50 aria-[current=true]:bg-accent/60",
              {
                "opacity-60": icon.hidden === true,
                "cursor-grab": props.editing() && icon.hidden !== true,
              },
            )}
            draggable={boolAttr(props.editing() && icon.hidden !== true)}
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
                  "pointer-events-none absolute top-1 h-14 w-0.5 rounded-full bg-ring sm:h-16",
                  props.over()?.after ? "-right-0.5" : "-left-0.5",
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
    <>
      <button
        type="button"
        data-name="WorkspaceIcon"
        data-workspace={props.icon.id}
        title={hidden() ? accessible() : label()}
        aria-label={hidden() ? accessible() : label()}
        class="group flex w-full min-w-0 flex-col items-center rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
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
        <span
          class={cn(
            SQUARE,
            "bg-primary/10 text-primary",
            highlighted() ? "ring-2 ring-ring" : undefined,
          )}
        >
          <Icon name={workspaceGlyph(props.icon.icon)} class={tileIconClass(workspaceGlyph(props.icon.icon))} />
        </span>
        <span class={CAPTION}>{label()}</span>
        <Show when={hidden()}>
          <Badge variant="muted" size="sm" aria-hidden="true" class="mt-0.5">
            {t("desk.desktop.hidden")}
          </Badge>
        </Show>
      </button>

      <Show when={props.editing()}>
        <div class={OVERLAY}>
          <Button
            variant="ghost"
            size="icon-xs"
            class="rounded-full text-muted-foreground hover:text-foreground"
            aria-label={t("desk.desktop.move_earlier")}
            title={t("desk.desktop.move_earlier")}
            onClick={() => props.onAction("move-left", props.icon.id, "")}
          >
            <Icon name="chevron-left" class="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            class="rounded-full text-muted-foreground hover:text-foreground"
            aria-label={t("desk.desktop.move_later")}
            title={t("desk.desktop.move_later")}
            onClick={() => props.onAction("move-right", props.icon.id, "")}
          >
            <Icon name="chevron-right" class="size-3.5" />
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger
              class="size-6 shrink-0 rounded-full border-0 bg-transparent px-0 py-0 text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={t("desk.desktop.arrange_actions")}
              title={t("desk.desktop.arrange_actions")}
            >
              <Icon name="menu" class="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onSelect={() => props.onAction(hidden() ? "unhide" : "hide", props.icon.id, "")}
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
                        <DropdownMenuItem onSelect={() => props.onFile(props.icon.id, folder.id)}>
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
      </Show>
    </>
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
  const glyph = () => folderGlyph(props.icon.icon);
  const custom = () => isCustomGlyph(glyph());

  const surface = () => {
    const value = glyph();
    return isCustomGlyph(value) && isSvgMarkup(value) ? svgSurfaceColor(value) : undefined;
  };

  const surfaceVars = (): string | undefined =>
    surface() === undefined ? undefined : `--ferris-folder-accent: ${surface()};`;

  return (
    <>
      <button
        type="button"
        data-name="FolderIcon"
        data-folder={props.icon.id}
        title={label()}
        aria-label={label()}
        class="group flex w-full min-w-0 flex-col items-center rounded-xl outline-none"
      >
        <span
          class={cn(
            "ferris-desk-folder-wrap mt-2 flex w-full justify-center",
            highlighted() && "is-highlighted",
          )}
          style={surfaceVars()}
        >
          <span
            class={cn(
              SQUARE,
              "ferris-desk-folder-shape rounded-tl-none ring-0 hover:translate-y-0 hover:ring-0 focus-visible:ring-0",
              custom()
                ? "bg-[var(--ferris-folder-accent)]"
                : folderColorClass(props.icon.color),
            )}
          >
            <Icon name={glyph()} class={tileIconClass(glyph())} />
          </span>
        </span>
        <span class={CAPTION}>{caption()}</span>
      </button>

      <Show when={props.editing()}>
        <div class={OVERLAY}>
          <Button
            variant="ghost"
            size="icon-xs"
            class="rounded-full text-muted-foreground hover:text-foreground"
            aria-label={t("desk.folder.rename")}
            title={t("desk.folder.rename")}
            onClick={() => props.onAction("edit-folder", props.icon.id, "")}
          >
            <Icon name="pencil" class="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            class="rounded-full text-destructive hover:bg-destructive/10 hover:text-destructive"
            aria-label={t("desk.folder.delete_title")}
            title={t("desk.folder.delete_title")}
            onClick={() => props.onAction("delete-folder", props.icon.id, "")}
          >
            <Icon name="trash-2" class="size-3.5" />
          </Button>
        </div>
      </Show>
    </>
  );
}
