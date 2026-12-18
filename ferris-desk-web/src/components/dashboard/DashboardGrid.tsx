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

import {
  createEffect,
  createMemo,
  createTrackedEffect,
  createSignal,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";
import { useBeforeLeave, type BeforeLeaveEventArgs } from "@solidjs/router";
import { withViewTransition } from "@/app/view-transition";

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
import { localizedWidgetLabel } from "./WidgetHost";
import { useFormBar, type FormBarButton, type FormBarPrimary } from "@/components/form/form-bar";
import { CONTAINER_WIDGET, boardStyle, boardVars, DESKTOP_STAGE, MOBILE_STAGE, resolveRefIn, type DashboardStyle, type Stage } from "@/lib/dashboard";
import { useIsMobile } from "@/hooks/use-mobile";
import { DashboardBoard } from "./DashboardBoard";
import { LeaveDialog } from "@/components/form/FormDialogs";
import { WidgetPalette } from "./WidgetPalette";
import { WidgetSettings } from "./WidgetSettings";
import { BoardSettings } from "./BoardSettings";
import { useDashboardLayout, type DashboardLayoutProps } from "./use-layout";

export interface DashboardGridProps extends DashboardLayoutProps {
  label: string;
  declaredStyle?: DashboardStyle | null;
  /** Fields of the current dashboard document, when the route has one. */
  documentData?: Record<string, unknown> | null;
}

export function DashboardGrid(props: DashboardGridProps) {
  const mobile = useIsMobile();
  const [stage, setStage] = createSignal<Stage>(mobile() ? MOBILE_STAGE : DESKTOP_STAGE);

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
    updateWidget,
    updateBoardStyle,
    placeWidget,
    openSettings,
    restoreBoardStyle,
  } = useDashboardLayout(props, stage);

  // The viewport owns the stage outside edit mode; the editor switch is only
  // authoritative while the board is being edited.
  createTrackedEffect(() => {
    if (!editing()) {
      setStage(mobile() ? MOBILE_STAGE : DESKTOP_STAGE);
    }
  });

  // Switching stage changes the unit every open draft is expressed in: close
  // the drawers so a widget edited on one stage cannot be applied to the other.
  const switchStage = (next: Stage): void => {
    setPaletteOpen(false);
    setStage(next);
    openSettings();
  };

  // Entering edit on desktop is a full-screen task: the full-screen toggle
  // disappears and the only ways out are Save and Cancel, which also restore
  // the visit's chrome.
  const beginEdit = (): void => {
    setSelected(null);
    openSettings();
    const enter = (): void => {
      startEdit();
      if (!mobile()) {
        setFullscreen(true);
      }
    };
    if (mobile()) {
      enter();
    } else {
      // The sidebar leaves and the inspector slides in as one transition.
      withViewTransition(enter, "dashboard-edit");
    }
  };

  const cancelAndExit = (): void => {
    withViewTransition(() => {
      cancelEdit();
      setSelected(null);
      setFullscreen(false);
    }, "dashboard-edit");
  };

  const saveAndExit = async (): Promise<void> => {
    // The transition awaits the save, so the panel leaves and the sidebar
    // returns together once the server accepted the layout.
    withViewTransition(async () => {
      await save();
      if (!editing()) {
        setFullscreen(false);
      }
    }, "dashboard-edit");
  };

  const restoreAndExit = async (): Promise<void> => {
    withViewTransition(async () => {
      await restore();
      if (!editing()) {
        setFullscreen(false);
      }
    }, "dashboard-edit");
  };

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
   * The resolved appearance every consumer reads. The install-wide base comes
   * from Settings → General; a board can only edit its own live override.
   */
  const effective = () => {
    return boardStyle(globalStyle(), declaredStyle() ?? undefined, {
      dashboard_id: dashboardId(),
      style: config().style,
    });
  };
  const variables = () => boardVars(effective());

  // A board that is not expandable never stays in full screen once the visit
  // is not editing (editing uses the viewport on desktop to make room for the
  // inspector). This also covers a live change of the setting.
  createEffect(
    () =>
      [
        editing(),
        effective().expandable,
        fullscreen(),
      ] as const,
    ([isEditing, expandable, isFullscreen]) => {
      if (!isEditing && expandable === false && isFullscreen) {
        setFullscreen(false);
      }
    },
  );

  const title = () => (label().trim() === "" ? dashboardId() : label());
  // The palette joins the selected container when there is one; otherwise it
  // adds to the outer board.
  const paletteContainer = createMemo(() => {
    const current = selectedInstance();
    if (current === undefined || current.widget !== CONTAINER_WIDGET) {
      return "";
    }
    const def = resolveRefIn(props.apps, props.owner, current.widget)?.def;
    const raw = (current.label ?? "").trim() || (def?.label ?? "").trim() || current.widget;
    return localizedWidgetLabel(raw, current.params) || raw;
  });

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
  // toolbar. Save/Cancel/Add/Configuration/Edit keep the reference order.
  // Entering edit on desktop is full screen: the edit buttons are marked
  // `keepInFullscreen` and the toggle is not published until Cancel or Save.
  createTrackedEffect(() => {
    if (bar === null) {
      return;
    }
    const buttons: FormBarButton[] = [];
    let primary: FormBarPrimary | null = null;
    if (editable() && !mobile()) {
      if (editing()) {
        buttons.push({
          label: t("common.cancel"),
          icon: "x",
          variant: "ghost",
          keepInFullscreen: true,
          run: cancelAndExit,
        });
        buttons.push({
          label: t("views.dashboard.add_widget"),
          icon: "plus",
          variant: "outline",
          keepInFullscreen: true,
          run: () => setPaletteOpen(true),
        });
        // One stage toggle: the label/icon names the other stage, and a click
        // swaps the canvas without a second button.
        buttons.push({
          label:
            stage() === DESKTOP_STAGE
              ? tOr("views.dashboard.stage_mobile", "Mobile")
              : tOr("views.dashboard.stage_desktop", "Desktop"),
          icon: stage() === DESKTOP_STAGE ? "smartphone" : "monitor",
          variant: "outline",
          iconOnly: true,
          keepInFullscreen: true,
          run: () => switchStage(stage() === DESKTOP_STAGE ? MOBILE_STAGE : DESKTOP_STAGE),
        });
        if (customized() && !documentTarget()) {
          buttons.push({
            label: t("views.dashboard.restore_app"),
            icon: "rotate",
            variant: "outline",
            disabled: saving(),
            keepInFullscreen: true,
            run: () => void restoreAndExit(),
          });
        }
        // Save is the last button, not the primary: the full-screen bar hides
        // the primary, and Save/Cancel are the only exits from edit mode.
        buttons.push({
          label: t("common.save"),
          icon: "check",
          variant: "default",
          disabled: saving(),
          keepInFullscreen: true,
          run: () => void saveAndExit(),
        });
      } else {
        primary = {
          label: t("views.dashboard.edit"),
          icon: "pencil",
          variant: "outline",
          disabled: false,
          run: beginEdit,
        } as FormBarPrimary;
      }
    }
    const showTitle = effective().title_full_screen ?? true;
    const expandable = effective().expandable !== false;
    if (!editing() && expandable) {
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
    }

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

      <div class="flex min-h-0 flex-1 gap-3">
        <div class="flex min-w-0 flex-1 flex-col">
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
                stage={stage()}
                instances={instances}
                editing={editing}
                boardVars={variables}
                selectedId={selected}
                refresh={refresh}
                documentData={props.documentData ?? null}
                onSelect={(id) => {
                  if (id === null) {
                    openSettings();
                  } else {
                    setSelected(id);
                  }
                }}
                onRemove={removeWidget}
                onPlace={placeWidget}
              />
            </Show>
          </Show>
        </div>

        {/* The inspector is the edit surface: it is always docked, showing the
            selected widget or, with nothing selected, the board settings. */}
        <Show when={editing()}>
          <aside class="ferris-inspector w-[min(24rem,100vw)] shrink-0">
            <Show
              when={selected() !== null}
              fallback={
                <BoardSettings
                  stage={stage()}
                  open
                  inline
                  boardStyle={config().style}
                  apps={props.apps}
                  owner={props.owner}
                  instances={instances()}
                  onBoardChange={updateBoardStyle}
                  onRestore={restoreBoardStyle}
                  onClose={openSettings}
                />
              }
            >
              <WidgetSettings
                stage={stage()}
                open
                inline
                instance={selectedInstance()}
                apps={props.apps}
                owner={props.owner}
                onClose={openSettings}
                onChange={updateWidget}
                onRemove={(id) => {
                  removeWidget(id);
                  openSettings();
                }}
              />
            </Show>
          </aside>
        </Show>
      </div>

      <WidgetPalette
        open={paletteOpen() && editing()}
        groups={paletteGroups()}
        containerTarget={paletteContainer()}
        onClose={() => setPaletteOpen(false)}
        onAdd={addWidget}
      />

      <LeaveDialog open={leaveOpen()} onStay={stay} onLeave={confirmLeave} />
    </section>
  );

}
