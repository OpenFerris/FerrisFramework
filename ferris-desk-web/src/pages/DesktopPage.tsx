/**
 * `/desk`: the signed-in user's workspace grid.
 *
 * Workspaces come from `/api/modules`; the arrangement comes from
 * `/api/desk-layout` (order, folders, hidden icons) and every edit is saved
 * there. Folders hold workspaces only, so opening one ends in a dialog.
 *
 * Arrange mode is a real mode, not a hover state: a workspace opens on
 * double-click (or Enter) while resting, and only in arrange mode does dragging
 * pick it up. The same moves are available as buttons — ← / →, a menu with
 * hide/unhide and filing, and rename/delete for folders — so a keyboard user
 * never needs a drag to arrange the desk.
 */

import { useNavigate } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";

import {
  useTopBar,
  type FormBarButton,
  type FormBarState,
} from "@/components/form/form-bar";
import { AppDialog as Dialog } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Icon } from "@/app/icons";
import { st, t, tOr } from "@/app/text";
import type { DeskIcon } from "@/app/types";
import { firstRoute, fetchNavigation, type Workspace } from "@/lib/modules";
import { pushToast } from "@/lib/effects";
import { DesktopIconGrid, type Seam } from "@/components/dashboard/DesktopTiles";
import { DeleteFolderDialog, FolderFormDialog } from "@/components/desktop/FolderDialogs";
import {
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

  /** Enter or leave arrange mode; a half-finished drag is abandoned. */
  const toggleEdit = (): void => {
    if (!editing()) {
      setOver(null);
      setDragging(null);
    } else {
      setSelectedId(null);
    }
    setEditing((current) => !current);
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

  const runAction = (action: string, id: string): void => {
    switch (action) {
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

  // The desk's arrange controls live in the shell's single top bar, like every
  // other route's actions. `/desk` publishes no DocType: the bar renders the
  // labelled buttons even on the bare home bar.
  const bar = useTopBar();
  createEffect(
    () => {
      if (bar === null || state() !== "ready") {
        return null;
      }
      const arranging = canArrange();
      const editingNow = editing();
      // A disabled control says why: the saved layout is the arrangement's
      // source, and it did not load.
      const reported = notice();
      const unavailable =
        reported !== null && reported.trim() !== ""
          ? reported
          : t("desk.desktop.load_failed");
      const buttons: FormBarButton[] = [];
      if (editingNow) {
        buttons.push({
          label: t("desk.desktop.new_folder"),
          icon: "plus",
          variant: "outline",
          disabled: !arranging,
          title: arranging ? undefined : unavailable,
          run: startNewFolder,
        });
      }
      buttons.push({
        label: editingNow ? t("desk.desktop.done") : t("desk.desktop.edit"),
        icon: editingNow ? "check" : "pencil",
        variant: editingNow ? "secondary" : "outline",
        disabled: !arranging,
        title: arranging ? undefined : unavailable,
        run: toggleEdit,
      });
      const published: FormBarState = {
        status: null,
        saving: false,
        primary: null,
        groups: [],
        buttons,
      };
      return published;
    },
    (published) => {
      bar?.publish(published);
    },
  );
  onCleanup(() => bar?.publish(null));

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
        <header class="flex flex-wrap items-center justify-between gap-2">
          <h1 class="text-2xl font-semibold tracking-tight text-foreground">{st("nav.desk")}</h1>
        </header>

        <Show when={failure()}>
          {(message) => (
            <Empty
              role="alert"
              class="border border-destructive/40 bg-destructive/5 p-6"
            >
              <EmptyMedia variant="icon" class="bg-destructive/10 text-destructive">
                <Icon name="info" class="size-5" />
              </EmptyMedia>
              <EmptyTitle class="text-base text-destructive">{message()}</EmptyTitle>
              <EmptyContent>
                <Button variant="outline" size="sm" onClick={() => void load()}>
                  {t("views.common.reload")}
                </Button>
              </EmptyContent>
            </Empty>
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
          <div class="flex flex-col gap-4" role="status" aria-live="polite">
            <span class="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner class="size-4" />
              {t("common.loading")}
            </span>
            <div class="grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-4 sm:gap-x-3 sm:gap-y-4 lg:grid-cols-6">
              <For each={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]}>
                {() => <Skeleton class="mx-auto aspect-square w-full max-w-14 rounded-2xl sm:max-w-16" />}
              </For>
            </div>
          </div>
        </Show>

        <Show when={state() === "ready"}>
          <Show
            when={shown().length > 0 || hidden().length > 0}
            fallback={
              <Empty>
                <EmptyMedia variant="icon">
                  <Icon name="grid" class="size-5" />
                </EmptyMedia>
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
                onAction={runAction}
              />
              <Show when={editing() && hidden().length > 0}>
                <section class="flex flex-col gap-3">
                  <div class="flex items-center gap-2">
                    <h2 class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {t("desk.desktop.hidden")}
                    </h2>
                    <Badge variant="muted" size="sm">
                      {hidden().length}
                    </Badge>
                  </div>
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
                    onAction={runAction}
                  />
                </section>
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
              <Empty class="border-0 p-6">
                <EmptyMedia variant="icon">
                  <Icon name="folder" class="size-5" />
                </EmptyMedia>
                <EmptyTitle class="text-base">
                  {t("desk.folder.empty_caption", [["label", folderLabel()]])}
                </EmptyTitle>
              </Empty>
            }
          >
            <DesktopIconGrid
              icons={folderMembers()}
              editing={editing}
              over={over}
              selectedId={selectedId}
              folders={folders()}
              compact
              onOpen={openWorkspace}
              onFile={(id, folder) =>
                save(moveToFolder(icons(), id, folder === "" ? null : folder))
              }
              onAction={runAction}
            />
          </Show>
        </div>
      </Dialog>

      <FolderFormDialog
        open={formOpen()}
        label={formLabel()}
        icon={formIcon()}
        color={formColor()}
        onLabel={setFormLabel}
        onIcon={setFormIcon}
        onColor={setFormColor}
        onClose={() => setFormOpen(false)}
        onSave={commitFolder}
      />

      <DeleteFolderDialog
        open={deleteOpen()}
        onClose={() => setDeleteOpen(false)}
        onConfirm={() => {
          const id = deleteId();
          if (id !== null) {
            save(deleteFolder(icons(), id));
          }
          setDeleteOpen(false);
        }}
      />
    </div>
  );
}

