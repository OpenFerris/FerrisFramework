/**
 * `/desk`: the signed-in user's icon grid.
 *
 * Workspaces come from `/api/modules`; the arrangement comes from
 * `/api/desk-layout` (order, folders, hidden icons) and every edit is saved
 * there. Folders hold workspaces only, so opening one ends in a dialog.
 *
 * Arrange mode is a real mode, not a hover state: a workspace opens on
 * double-click (or Enter) while resting, and only in arrange mode does dragging
 * pick it up. The same moves are available as buttons — ← / →, a folder picker
 * and hide/unhide — so a keyboard user never needs a drag to arrange the desk.
 */

import { ariaBool } from "@/lib/aria";

import { useNavigate } from "@solidjs/router";
import { createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { Empty, EmptyDescription, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Icon } from "@/app/icons";
import { st, t, tOr } from "@/app/text";
import type { DeskIcon } from "@/app/types";
import { firstRoute, fetchNavigation, type Workspace } from "@/lib/modules";
import { pushToast } from "@/lib/effects";
import { DesktopIconGrid, folderColorLabel, folderIconLabel, type Seam } from "@/components/dashboard/DesktopTiles";
import {
  FOLDER_COLORS,
  FOLDER_ICONS,
  addFolder,
  closestAttr,
  deleteFolder,
  editFolder,
  fetchDeskIcons,
  folderOf,
  hideIcon,
  moveIcon,
  moveRelative,
  moveToFolder,
  saveDeskIcons,
  seededIcons,
  type IconDrop,
} from "@/lib/desktop";

type State = "loading" | "ready" | "error";

export default function DesktopPage() {
  const navigate = useNavigate();

  const [state, setState] = createSignal<State>("loading");
  const [failure, setFailure] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [workspaces, setWorkspaces] = createSignal<Workspace[]>([]);
  const [icons, setIcons] = createSignal<DeskIcon[]>([]);
  const [canArrange, setCanArrange] = createSignal(false);
  const [editing, setEditing] = createSignal(false);
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [dragging, setDragging] = createSignal<string | null>(null);
  const [over, setOver] = createSignal<Seam | null>(null);

  const [folderOpen, setFolderOpen] = createSignal(false);
  const [folderId, setFolderId] = createSignal<string | null>(null);
  const [formOpen, setFormOpen] = createSignal(false);
  const [formId, setFormId] = createSignal<string | null>(null);
  const [formLabel, setFormLabel] = createSignal("");
  const [formIcon, setFormIcon] = createSignal("Folder");
  const [formColor, setFormColor] = createSignal("");
  const [deleteOpen, setDeleteOpen] = createSignal(false);
  const [deleteId, setDeleteId] = createSignal<string | null>(null);

  let disposed = false;
  let confirmed: DeskIcon[] = [];
  let loadToken = 0;

  const load = async (): Promise<void> => {
    const token = ++loadToken;
    const stale = (): boolean => disposed || token !== loadToken;
    setState("loading");
    setFailure(null);
    const [navigation, layout] = await Promise.all([fetchNavigation(), fetchDeskIcons()]);
    if (stale()) {
      return;
    }
    if (navigation === null) {
      setFailure(st("components.form.field.server_unavailable"));
      setState("error");
      return;
    }
    setWorkspaces(navigation.workspaces);
    if (layout.ok) {
      setIcons(layout.value);
      confirmed = layout.value;
      setCanArrange(true);
    } else {
      setIcons(seededIcons(navigation.workspaces));
      confirmed = seededIcons(navigation.workspaces);
      setCanArrange(false);
      setNotice(layout.message);
    }
    setState("ready");
  };

  onSettled(() => {
    void load();
  });
  onCleanup(() => {
    disposed = true;
  });

  const save = (next: DeskIcon[]): void => {
    if (!canArrange()) {
      return;
    }
    const previous = icons();
    setIcons(next);
    void saveDeskIcons(next).then((result) => {
      if (disposed) {
        return;
      }
      if (result.ok) {
        setIcons(result.value);
        confirmed = result.value;
        setNotice(null);
      } else {
        setIcons(confirmed.length > 0 ? confirmed : previous);
        setNotice(result.message);
      }
    });
  };

  const folderLabel = createMemo(() => {
    const id = folderId();
    return id === null ? "" : (folderOf(icons(), id)?.label ?? "");
  });
  const folderMembers = createMemo(() => {
    const id = folderId();
    if (id === null) {
      return [];
    }
    return (folderOf(icons(), id)?.items ?? []).filter((item) => !item.hidden);
  });

  const openWorkspace = (name: string): void => {
    const workspace = workspaces().find((entry) => entry.name === name);
    const route = workspace === undefined ? null : firstRoute(workspace);
    setFolderOpen(false);
    if (route === null) {
      pushToast("info", tOr("desk.desktop.no_route", "This workspace has no page yet."));
      return;
    }
    navigate(route);
  };

  const startNewFolder = (): void => {
    const created = addFolder(icons(), t("desk.desktop.new_folder"));
    save(created.icons);
    const folder = folderOf(created.icons, created.id);
    setFormId(created.id);
    setFormLabel(folder?.label ?? t("desk.desktop.new_folder"));
    setFormIcon(folder?.icon ?? "Folder");
    setFormColor(folder?.color ?? "");
    setFormOpen(true);
  };

  const startEditFolder = (id: string): void => {
    const folder = folderOf(icons(), id);
    if (folder === undefined) {
      return;
    }
    setFormId(id);
    setFormLabel(folder.label ?? "");
    setFormIcon(folder.icon ?? "Folder");
    setFormColor(folder.color ?? "");
    setFormOpen(true);
  };

  const commitFolder = (): void => {
    const id = formId();
    if (id === null) {
      return;
    }
    save(editFolder(icons(), id, formLabel(), formIcon(), formColor()));
    setFormOpen(false);
  };

  const runAction = (action: string, id: string, value: string): void => {
    switch (action) {
      case "new-folder":
        startNewFolder();
        return;
      case "edit-folder":
        startEditFolder(id);
        return;
      case "delete-folder":
        setDeleteId(id);
        setDeleteOpen(true);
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
      case "file":
        save(moveToFolder(icons(), id, value === "" ? null : value));
        return;
      default:
        return;
    }
  };

  const onClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    if (target.closest("[data-folder-form]") !== null) {
      return;
    }
    const actionElement = target.closest("[data-action]");
    if (actionElement !== null) {
      runAction(
        actionElement.getAttribute("data-action") ?? "",
        actionElement.getAttribute("data-icon") ?? "",
        actionElement.getAttribute("data-value") ?? "",
      );
      return;
    }
    const folderButton = target.closest("[data-folder]");
    if (folderButton !== null) {
      setFolderId(folderButton.getAttribute("data-folder") ?? "");
      setFolderOpen(true);
      return;
    }
    const workspace = target.closest("[data-workspace]");
    if (workspace !== null) {
      setSelectedId(workspace.getAttribute("data-workspace"));
      return;
    }
    if (editing()) {
      setSelectedId(null);
    }
  };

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
    const tile = target.closest("[data-icon]");
    const after =
      tile === null
        ? false
        : (() => {
            const rect = tile.getBoundingClientRect();
            return event.clientX > rect.left + rect.width / 2;
          })();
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
    const tile = target.closest("[data-icon]");
    const after =
      tile === null
        ? false
        : event.clientX > tile.getBoundingClientRect().left + tile.getBoundingClientRect().width / 2;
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

  const shown = createMemo(() => icons().filter((icon) => !icon.hidden));
  const hidden = createMemo(() => icons().filter((icon) => icon.hidden));
  const folders = createMemo(() => icons().filter((icon) => icon.kind === "folder"));

  return (
    <div
      class="flex h-full flex-col"
      data-name="Desktop"
      onClick={onClick}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <div class="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-4 p-4">
        <header class="flex items-center justify-between gap-2">
          <h1 class="text-2xl font-semibold tracking-tight text-foreground">{st("nav.desk")}</h1>
          <div class="flex items-center gap-2">
            <Show when={editing()}>
              <Button variant="outline" size="sm" onClick={startNewFolder}>
                <span aria-hidden="true">+</span>
                {t("desk.desktop.new_folder")}
              </Button>
            </Show>
            <button
              type="button"
              data-name="DesktopEditToggle"
              aria-pressed={ariaBool(editing())}
              disabled={!canArrange()}
              class={["inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50", { "ring-2 ring-ring": editing() }]}
              onClick={() => {
                if (!editing()) {
                  setOver(null);
                  setDragging(null);
                } else {
                  setSelectedId(null);
                }
                setEditing((current) => !current);
              }}
            >
              <span aria-hidden="true">{editing() ? "✓" : "✎"}</span>
              {editing() ? t("desk.desktop.done") : t("desk.desktop.edit")}
            </button>
          </div>
        </header>

        <Show when={failure()}>
          {(message) => (
            <div
              class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              <span class="min-w-0 break-words">{message()}</span>
              <Button variant="outline" size="sm" onClick={() => void load()}>
                {t("views.common.reload")}
              </Button>
            </div>
          )}
        </Show>
        <Show when={notice()}>
          {(message) => (
            <div
              class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              role="alert"
            >
              <span class="min-w-0 break-words">{message()}</span>
              <Button variant="outline" size="sm" onClick={() => setNotice(null)}>
                {t("common.close")}
              </Button>
            </div>
          )}
        </Show>

        <Show when={state() === "loading"}>
          <div class="flex flex-col gap-3" role="status" aria-live="polite">
            <span class="sr-only">{t("common.loading")}</span>
            <Skeleton class="h-20 w-64" />
            <Skeleton class="h-20 w-64" />
          </div>
        </Show>

        <Show when={state() === "ready"}>
          <Show
            when={shown().length > 0 || hidden().length > 0}
            fallback={
              <Empty>
                <EmptyTitle>{t("desk.desktop.empty")}</EmptyTitle>
                <EmptyDescription>
                  {tOr(
                    "desk.desktop.empty_body",
                    "Apps that declare a workspace will appear here.",
                  )}
                </EmptyDescription>
              </Empty>
            }
          >
            <div class="flex flex-col gap-6">
              <DesktopIconGrid
                icons={shown()}
                editing={editing}
                over={over}
                selectedId={selectedId}
                folders={folders()}
                onOpen={openWorkspace}
                onFile={(id, folder) =>
                  save(moveToFolder(icons(), id, folder === "" ? null : folder))
                }
              />
              <Show when={editing() && hidden().length > 0}>
                <div class="flex flex-col gap-3">
                  <p class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {t("desk.desktop.hidden")}
                  </p>
                  <DesktopIconGrid
                    icons={hidden()}
                    editing={editing}
                    over={() => null}
                    selectedId={selectedId}
                    folders={folders()}
                    onOpen={openWorkspace}
                    onFile={(id, folder) =>
                      save(moveToFolder(icons(), id, folder === "" ? null : folder))
                    }
                  />
                </div>
              </Show>
            </div>
          </Show>
        </Show>
      </div>

      <Dialog
        open={folderOpen()}
        title={folderLabel()}
        onClose={() => setFolderOpen(false)}
        class="w-[30rem] max-w-[calc(100vw-2rem)]"
      >
        <div
          data-folder-scope={folderId() ?? ""}
          class="max-h-[22rem] overflow-y-auto overscroll-contain"
        >
          <Show
            when={folderMembers().length > 0}
            fallback={
              <p class="text-sm text-muted-foreground">{t("desk.folder.empty_caption", [
                ["label", folderLabel()],
              ])}</p>
            }
          >
            <DesktopIconGrid
              icons={folderMembers()}
              editing={editing}
              over={over}
              selectedId={selectedId}
              folders={folders()}
              onOpen={openWorkspace}
              onFile={(id, folder) =>
                save(moveToFolder(icons(), id, folder === "" ? null : folder))
              }
            />
          </Show>
        </div>
      </Dialog>

      <Dialog
        open={formOpen()}
        title={t("desk.folder.title")}
        onClose={() => setFormOpen(false)}
        footer={
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setFormOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={formLabel().trim() === ""}
              onClick={commitFolder}
            >
              {t("common.save")}
            </Button>
          </div>
        }
      >
        <div data-folder-form class="flex flex-col gap-4">
          <div class="flex flex-col gap-1.5">
            <Label for="desk-folder-label">{t("desk.folder.name")}</Label>
            <Input
              id="desk-folder-label"
              value={formLabel()}
              placeholder={t("desk.folder.name_placeholder")}
              onInput={(event) => setFormLabel(event.currentTarget.value)}
            />
          </div>
          <div class="flex flex-col gap-1.5">
            <span class="text-sm font-medium">{t("desk.folder.icon")}</span>
            <div class="flex flex-wrap gap-1">
              <For each={FOLDER_ICONS}>
                {([value, glyph]) => (
                  <button
                    type="button"
                    aria-label={folderIconLabel(value)}
                    aria-pressed={ariaBool(formIcon() === value)}
                    class={["flex size-9 items-center justify-center rounded-md border transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", { "border-primary": formIcon() === value }]}
                    onClick={() => setFormIcon(value)}
                  >
                    <Icon name={glyph} class="size-4" />
                  </button>
                )}
              </For>
            </div>
          </div>
          <div class="flex flex-col gap-1.5">
            <span class="text-sm font-medium">{t("desk.folder.color")}</span>
            <div class="flex flex-wrap gap-1">
              <For each={FOLDER_COLORS}>
                {([value, classes]) => (
                  <button
                    type="button"
                    aria-label={folderColorLabel(value)}
                    aria-pressed={ariaBool(formColor() === value)}
                    class={[`flex size-9 items-center justify-center rounded-md border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${classes}`, { "ring-2 ring-ring": formColor() === value }]}
                    onClick={() => setFormColor(value)}
                  >
                    <Show when={formColor() === value}>
                      <Icon name="check" class="size-4 text-foreground" />
                    </Show>
                  </button>
                )}
              </For>
            </div>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={deleteOpen()}
        title={t("desk.folder.delete_title")}
        description={t("desk.folder.delete_body")}
        onClose={() => setDeleteOpen(false)}
        footer={
          <div class="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setDeleteOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                const id = deleteId();
                if (id !== null) {
                  save(deleteFolder(icons(), id));
                }
                setDeleteOpen(false);
              }}
            >
              {t("desk.folder.delete")}
            </Button>
          </div>
        }
      >
        <p class="text-sm text-muted-foreground">{t("desk.folder.delete_body")}</p>
      </Dialog>
    </div>
  );
}
