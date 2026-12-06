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

import { createTrackedEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";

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
import { useFormBar, type FormBarButton } from "@/components/form/form-bar";
import { boardGap, boardStyle, boardVars, type DashboardStyle } from "@/lib/dashboard";
import { DashboardBoard } from "./DashboardBoard";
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
    return boardStyle(base, props.declaredStyle ?? undefined, {
      dashboard_id: props.dashboardId,
      style: board,
    });
  };
  const gap = () => boardGap(effective());
  const variables = () => boardVars(effective());

  const title = () => (props.label.trim() === "" ? props.dashboardId : props.label);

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
    if (editable()) {
      if (editing()) {
        buttons.push({
          label: t("common.save"),
          icon: "check",
          variant: "default",
          disabled: saving(),
          run: () => void save(),
        });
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
        buttons.push({
          label: t("views.dashboard.edit"),
          icon: "pencil",
          variant: "outline",
          run: startEdit,
        });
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
      primary: null,
      groups: [],
      buttons,
      chrome: {
        fullscreen: fullscreen(),
        title: fullscreen() && showTitle ? title() : null,
      },
    });
  });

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
        when={!loading() || instances().length > 0}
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
            gap={gap}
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

      {/* Live preview panel, shown when settings are open */}
      <Show when={settingsOpen()}>
        <div class="fixed left-4 top-1/2 z-[9999] -translate-y-1/2 rounded-lg border-2 border-primary bg-popover p-4 shadow-2xl">
          <svg
            viewBox="0 0 300 180"
            class="h-40 w-64"
            role="img"
            aria-label={t("views.dashboard.configuration")}
          >
            <rect
              x="0"
              y="0"
              width="300"
              height="180"
              rx={effective().border_radius ?? 0}
              fill={effective().background_custom ?? "var(--background)"}
              stroke="var(--border)"
              stroke-width="1"
            />
            {/* Grid lines */}
            <g stroke="var(--border)" stroke-width="0.5" opacity="0.4">
              {Array.from({ length: 4 }, (_, i) => {
                const gap = (effective().gap_px ?? 8) / 2;
                const pad = (effective().padding_px ?? 8) / 2;
                const cellW = (300 - pad * 2 - gap * 3) / 4;
                const x = pad + i * (cellW + gap);
                return <line x1={x} y1={pad} x2={x} y2={180 - pad} />;
              })}
              {Array.from({ length: 3 }, (_, i) => {
                const gap = (effective().gap_px ?? 8) / 2;
                const pad = (effective().padding_px ?? 8) / 2;
                const cellH = (180 - pad * 2 - gap * 2) / 3;
                const y = pad + i * (cellH + gap);
                return <line x1={pad} y1={y} x2={300 - pad} y2={y} />;
              })}
            </g>
            {/* Sample tiles */}
            <rect
              x={(effective().padding_px ?? 8) / 2}
              y={(effective().padding_px ?? 8) / 2}
              width={(300 - (effective().padding_px ?? 8)) / 2 - (effective().gap_px ?? 8) / 2}
              height={(180 - (effective().padding_px ?? 8)) / 3 - (effective().gap_px ?? 8) / 2}
              rx={effective().border_radius ?? 0}
              fill="var(--card)"
              stroke="var(--border)"
              stroke-width="0.5"
            />
            <rect
              x={(300 - (effective().padding_px ?? 8)) / 2 + (effective().gap_px ?? 8) / 2}
              y={(effective().padding_px ?? 8) / 2}
              width={(300 - (effective().padding_px ?? 8)) / 2 - (effective().gap_px ?? 8) / 2}
              height={(180 - (effective().padding_px ?? 8)) / 3 - (effective().gap_px ?? 8) / 2}
              rx={effective().border_radius ?? 0}
              fill="var(--card)"
              stroke="var(--border)"
              stroke-width="0.5"
            />
          </svg>
        </div>
      </Show>

      <BoardSettings
        open={settingsOpen()}
        scope={scope()}
        boardDraft={styleDraft()}
        globalDraft={globalDraft()}
        globalEditable={globalEditable()}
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
