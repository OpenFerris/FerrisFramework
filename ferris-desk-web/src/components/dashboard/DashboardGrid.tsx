/**
 * The dashboard surface: draw the board, publish its route actions and host
 * the builder panels.
 *
 * This is the Solid counterpart of `views/dashboard/view.rs` and it is mounted
 * by both the home page (`/`) and a document dashboard
 * (`/desk/:module/:doctype/:name`), so there is one grid, one save path and one
 * normalizer — never a second dashboard renderer.
 *
 * The state and every mutation live in `use-layout.ts`; what stays here is the
 * effective appearance, the top bar, the full-screen mode and the panels
 * (`DashboardBoard`, `WidgetPalette`, `WidgetSettings`, `BoardSettings`).
 */

import { createMemo, createTrackedEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";
import { useBeforeLeave, type BeforeLeaveEventArgs } from "@solidjs/router";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Notice } from "@/components/ui/page";
import { Skeleton } from "@/components/ui/skeleton";
import { Icon } from "@/app/icons";
import { t, tOr } from "@/app/text";
import { useFormBar, type FormBarButton, type FormBarPrimary } from "@/components/form/form-bar";
import { boardStyle, boardVars, type DashboardStyle } from "@/lib/dashboard";
import { DashboardBoard } from "./DashboardBoard";
import { LeaveDialog } from "@/components/form/FormDialogs";
import { WidgetPalette } from "./WidgetPalette";
import { WidgetSettings } from "./WidgetSettings";
import { BoardSettings } from "./BoardSettings";
import { useDashboardLayout, type DashboardLayoutProps } from "./use-layout";

export interface DashboardGridProps extends DashboardLayoutProps {
  label: string;
  declaredStyle?: DashboardStyle | null;
}

export function DashboardGrid(props: DashboardGridProps) {
  const {
    instances,
    config,
    globalStyle,
    editable,
    customized,
    editing,
    loading,
    saving,
    failure,
    notice,
    setNotice,
    selected,
    setSelected,
    paletteOpen,
    setPaletteOpen,
    settingsOpen,
    setSettingsOpen,
    styleDraft,
    setStyleDraft,
    globalDraft,
    setGlobalDraft,
    globalEditable,
    scope,
    setScope,
    selectedInstance,
    paletteGroups,
    documentTarget,
    load,
    save,
    restore,
    startEdit,
    cancelEdit,
    addWidget,
    removeWidget,
    applyWidget,
    placeWidget,
    openSettings,
    closeSettings,
    applyStyle,
    saveGlobal,
    restoreScope,
  } = useDashboardLayout(props);

  // Solid 2 props are lazy memos: a getter read inside a tracked effect
  // creates a reactive primitive in a forbidden scope. Read the props this
  // surface observes here, while the component is being set up, and expose
  // them as memos the effects below can safely track.
  const label = createMemo(() => props.label);
  const dashboardId = createMemo(() => props.dashboardId);
  const declaredStyle = createMemo(() => props.declaredStyle);

  const [refresh, setRefresh] = createSignal(0);
  // Full screen is a mode of this visit, not part of the board's style
  // (`views/dashboard/view.rs:152-158`): leaving the page drops it.
  const [fullscreen, setFullscreen] = createSignal(false);
  const bar = useFormBar();

  /**
   * The resolved appearance every consumer reads. While the configuration
   * drawer is open the board previews the draft of the active scope: the
   * board's own override, or the global base under it — exactly the rule
   * `views/dashboard/view.rs` applies, so the drawer previews what the active
   * scope is about to change.
   */
  const effective = () => {
    const open = settingsOpen();
    const board =
      open && scope() === "board" ? styleDraft() : config().style;
    const base = open && scope() === "global" ? globalDraft() : globalStyle();
    return boardStyle(base, declaredStyle() ?? undefined, {
      dashboard_id: dashboardId(),
      style: board,
    });
  };
  const variables = () => boardVars(effective());

  const title = () => (label().trim() === "" ? dashboardId() : label());

  // Native widgets follow a slow heartbeat outside edit mode, like the Leptos
  // board: editing does not repaint data under the user's hands.
  onSettled(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handle = window.setInterval(() => {
      // A hidden tab has no viewer to update and should not keep the server
      // busy with one request per widget.
      if (!editing() && !document.hidden) {
        setRefresh((current) => current + 1);
      }
    }, 15_000);

    return () => window.clearInterval(handle);
  });

  // The board publishes its title, badge and actions into the shared bar
  // (`views/dashboard/view.rs:419-509`): one bar for the route, no in-page
  // toolbar. Save/Cancel/Add/Configuration/Edit keep the reference order; the
  // full-screen toggle is the only action that survives full screen.
  createTrackedEffect(() => {
    if (bar === null) {
      return;
    }
    const buttons: FormBarButton[] = [];
    let primary: FormBarPrimary | null = null;
    if (editable()) {
      if (editing()) {
        primary = {
          label: t("common.save"),
          icon: "check",
          variant: "default",
          disabled: saving(),
          run: () => void save(),
        } as FormBarPrimary;
        buttons.push({
          label: t("common.cancel"),
          icon: "x",
          variant: "ghost",
          run: cancelEdit,
        });
        buttons.push({
          label: t("views.dashboard.add_widget"),
          icon: "plus",
          variant: "outline",
          run: () => setPaletteOpen(true),
        });
        buttons.push({
          label: t("views.dashboard.configuration"),
          icon: "settings",
          variant: "outline",
          run: openSettings,
        });
        if (customized() && !documentTarget()) {
          buttons.push({
            label: t("views.dashboard.restore_app"),
            icon: "rotate",
            variant: "outline",
            disabled: saving(),
            run: () => void restore(),
          });
        }
      } else {
        primary = {
          label: t("views.dashboard.edit"),
          icon: "pencil",
          variant: "outline",
          disabled: false,
          run: startEdit,
        } as FormBarPrimary;
      }
    }
    const showTitle = effective().title_full_screen ?? true;
    buttons.push({
      label: fullscreen()
        ? tOr("desk.header.exit_fullscreen", "Exit full screen")
        : t("desk.header.fullscreen"),
      icon: fullscreen() ? "minimize" : "maximize",
      variant: "ghost",
      iconOnly: true,
      keepInFullscreen: true,
      run: () => setFullscreen((on) => !on),
    });

    bar.publish({
      status: customized()
        ? { label: t("views.dashboard.customized_badge"), variant: "muted" }
        : null,
      title: title(),
      saving: saving(),
      primary,
      groups: [],
      buttons,
      chrome: {
        fullscreen: fullscreen(),
        title: fullscreen() && showTitle ? title() : null,
      },
    });
  });

  // Unsaved-changes guard: warn before leaving while editing.
  let bypassLeave = false;
  let pendingLeave: BeforeLeaveEventArgs | null = null;
  const [leaveOpen, setLeaveOpen] = createSignal(false);

  const onUnload = (event: BeforeUnloadEvent) => {
    if (editing()) {
      event.preventDefault();
      event.returnValue = "";
    }
  };

  onSettled(() => {
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  });

  useBeforeLeave((event) => {
    if (bypassLeave || event.defaultPrevented) {
      return;
    }
    if (!editing()) {
      return;
    }
    event.preventDefault();
    pendingLeave = event;
    setLeaveOpen(true);
  });

  const confirmLeave = () => {
    setLeaveOpen(false);
    const event = pendingLeave;
    pendingLeave = null;
    if (event !== null) {
      event.retry(true);
    }
  };

  const stay = () => {
    pendingLeave = null;
    setLeaveOpen(false);
  };

  onCleanup(() => {
    bar?.publish(null);
  });

  return (
    <section class="flex h-full min-h-0 flex-col gap-3">
      <Show when={failure()}>
        {(message) => (
          <Notice
            message={message()}
            actionLabel={t("views.common.retry")}
            onAction={() => void load()}
          />
        )}
      </Show>
      <Show when={notice()}>
        {(message) => (
          <Notice
            message={message()}
            actionLabel={t("common.close")}
            onAction={() => setNotice(null)}
          />
        )}
      </Show>

      <Show
        when={!loading()}
        fallback={
          <div class="flex flex-1 flex-col gap-3" role="status" aria-live="polite">
            <span class="sr-only">{t("common.loading")}</span>
            <Skeleton class="h-48 w-full" />
            <Skeleton class="h-24 w-2/3" />
          </div>
        }
      >
        <Show
          when={instances().length > 0}
          fallback={
            <Empty class="flex-1" role="status">
              <EmptyMedia variant="icon">
                <Icon name="dashboard" class="size-5" />
              </EmptyMedia>
              <EmptyTitle>
                {tOr("views.dashboard.empty_title", "No widgets on this board")}
              </EmptyTitle>
              <EmptyDescription>
                {editable()
                  ? tOr(
                      "views.dashboard.empty_body",
                      "Add one from the widget catalogue while the board is in edit mode.",
                    )
                  : tOr(
                      "views.dashboard.empty_body_readonly",
                      "This board has no widgets yet.",
                    )}
              </EmptyDescription>
              <Show when={editable() && editing()}>
                <EmptyContent>
                  <Button variant="outline" size="sm" onClick={() => setPaletteOpen(true)}>
                    {t("views.dashboard.add_widget")}
                  </Button>
                </EmptyContent>
              </Show>
            </Empty>
          }
        >
          <DashboardBoard
            apps={props.apps}
            owner={props.owner}
            instances={instances}
            editing={editing}
            boardVars={variables}
            selectedId={selected}
            refresh={refresh}
            onSelect={(id) => {
              setSettingsOpen(false);
              setSelected(id);
            }}
            onRemove={removeWidget}
            onPlace={placeWidget}
          />
        </Show>
      </Show>

      <WidgetPalette
        open={paletteOpen() && editing()}
        groups={paletteGroups()}
        onClose={() => setPaletteOpen(false)}
        onAdd={addWidget}
      />

      <WidgetSettings
        open={selected() !== null}
        instance={selectedInstance()}
        apps={props.apps}
        owner={props.owner}
        onClose={() => setSelected(null)}
        onApply={applyWidget}
        onRemove={removeWidget}
      />

      <LeaveDialog open={leaveOpen()} onStay={stay} onLeave={confirmLeave} />

      <BoardSettings
        open={settingsOpen()}
        scope={scope()}
        boardDraft={styleDraft()}
        globalDraft={globalDraft()}
        globalEditable={globalEditable()}
        apps={props.apps}
        owner={props.owner}
        instances={instances()}
        onScopeChange={setScope}
        onBoardChange={(patch) => setStyleDraft((current) => ({ ...current, ...patch }))}
        onGlobalChange={(patch) => setGlobalDraft((current) => ({ ...current, ...patch }))}
        onApply={applyStyle}
        onSaveGlobal={() => void saveGlobal()}
        onRestore={restoreScope}
        onClose={closeSettings}
      />
    </section>
  );
}
