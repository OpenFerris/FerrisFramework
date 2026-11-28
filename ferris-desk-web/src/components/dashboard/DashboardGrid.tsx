/**
 * The dashboard engine: load the effective layout, draw the board, and own the
 * builder (edit mode, undo/cancel, palette, per-instance settings and board
 * appearance).
 *
 * This is the Solid counterpart of `views/dashboard/view.rs` and it is mounted
 * by both the home page (`/`) and a document dashboard
 * (`/desk/:module/:doctype/:name`), so there is one grid, one save path and one
 * normalizer — never a second dashboard renderer.
 *
 * Saving is a `PUT` of the complete state (widgets + configuration); the
 * server's answer is what gets drawn, because it re-runs the same
 * `contract::layout::normalize` and clamps the style numbers. What is seen is
 * therefore what the next load reproduces.
 */

import { on } from "@/lib/solid-compat";

import { createTrackedEffect, createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { t, tOr } from "@/app/text";
import { useFormBar, type FormBarButton } from "@/components/form/form-bar";
import {
  boardGap,
  boardStyle,
  boardVars,
  catalogByCategory,
  newInstance,
  normalizeForCatalog,
  type AppUi,
  type DashboardConfig,
  type DashboardStyle,
  type Placement,
  type WidgetDef,
  type WidgetInstance,
} from "@/lib/dashboard";
import {
  fetchLayout,
  fetchSettings,
  restoreLayout,
  saveLayout,
  saveSettings,
  type LayoutTarget,
} from "./data";
import { DashboardBoard } from "./DashboardBoard";
import { WidgetPalette } from "./WidgetPalette";
import { WidgetSettings } from "./WidgetSettings";
import { BoardSettings } from "./BoardSettings";

export interface DashboardGridProps {
  apps: AppUi[];
  owner: string;
  dashboardId: string;
  label: string;
  seed: WidgetInstance[];
  /** Set when the document itself is the dashboard (`document` binding). */
  document?: { doctype: string; name: string } | null;
  declaredStyle?: DashboardStyle | null;
}

interface Snapshot {
  widgets: WidgetInstance[];
  config: DashboardConfig;
}

function cloneWidgets(widgets: WidgetInstance[]): WidgetInstance[] {
  return widgets.map((widget) => ({
    ...widget,
    params: widget.params.map(([name, value]) => [name, value] as [string, string]),
    style: widget.style === undefined ? undefined : { ...widget.style },
  }));
}

function cloneConfig(config: DashboardConfig): DashboardConfig {
  return { dashboard_id: config.dashboard_id, style: { ...config.style } };
}

function emptyConfig(): DashboardConfig {
  return { style: {} };
}

export function DashboardGrid(props: DashboardGridProps) {
  const documentTarget = (): boolean =>
    props.document !== undefined && props.document !== null;
  const target = (): LayoutTarget => {
    const document = props.document;
    return document === undefined || document === null
      ? { kind: "app", owner: props.owner, id: props.dashboardId }
      : { kind: "document", doctype: document.doctype, name: document.name };
  };

  const [instances, setInstances] = createSignal<WidgetInstance[]>(
    normalizeForCatalog(props.apps, props.owner, props.seed),
  );
  const [snapshot, setSnapshot] = createSignal<WidgetInstance[]>(instances());
  const [config, setConfig] = createSignal<DashboardConfig>(emptyConfig());
  const [snapshotConfig, setSnapshotConfig] = createSignal<DashboardConfig>(emptyConfig());
  const [globalStyle, setGlobalStyle] = createSignal<DashboardStyle>({});
  const [globalEditable, setGlobalEditable] = createSignal(false);
  const [editable, setEditable] = createSignal(false);
  const [customized, setCustomized] = createSignal(false);
  const [editing, setEditing] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [styleDraft, setStyleDraft] = createSignal<DashboardStyle>({});
  const [globalDraft, setGlobalDraft] = createSignal<DashboardStyle>({});
  const [scope, setScope] = createSignal<"board" | "global">("board");
  const [history, setHistory] = createSignal<Snapshot[]>([]);
  const [refresh, setRefresh] = createSignal(0);
  // Full screen is a mode of this visit, not part of the board's style
  // (`views/dashboard/view.rs:152-158`): leaving the page drops it.
  const [fullscreen, setFullscreen] = createSignal(false);
  const bar = useFormBar();

  let loadToken = 0;
  let disposed = false;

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
  const selectedInstance = createMemo(() => {
    const id = selected();
    return id === null ? undefined : instances().find((widget) => widget.id === id);
  });

  createTrackedEffect(() => {
    const id = selected();
    if (id !== null && !instances().some((widget) => widget.id === id)) {
      setSelected(null);
    }
  });

  const load = async (): Promise<void> => {
    const token = ++loadToken;
    setLoading(true);
    setFailure(null);
    const [layout, settings] = await Promise.all([fetchLayout(target()), fetchSettings()]);
    if (disposed || token !== loadToken) {
      return;
    }
    // An app-declared dashboard may have no stored layout before `ferris
    // migrate` seeds it, or after the operator restored the defaults. The
    // declaration is the source of truth in that case: an empty, uncustomized
    // board uses `seed` instead of claiming to be empty. A genuine fetch
    // failure on an app dashboard also falls back to the declaration; a host
    // board keeps its error because it has no seed to show.
    const seeded =
      props.seed.length > 0 &&
      (!layout.ok ||
        (layout.value.widgets.length === 0 && !layout.value.customized));
    if (layout.ok) {
      const widgets = normalizeForCatalog(
        props.apps,
        props.owner,
        seeded ? props.seed : layout.value.widgets,
      );
      setInstances(widgets);
      setSnapshot(widgets);
      setConfig(layout.value.config);
      setSnapshotConfig(cloneConfig(layout.value.config));
      setEditable(layout.value.editable);
      setCustomized(seeded ? false : layout.value.customized);
    } else if (seeded) {
      const widgets = normalizeForCatalog(props.apps, props.owner, props.seed);
      setInstances(widgets);
      setSnapshot(widgets);
      setConfig(emptyConfig());
      setSnapshotConfig(emptyConfig());
      setEditable(false);
      setCustomized(false);
    } else {
      setFailure(layout.message);
    }
    if (settings.ok) {
      setGlobalStyle(settings.value.style);
      setGlobalEditable(settings.value.editable);
      // A drawer opened before the answer arrived seeded its global draft from
      // the previous value; refresh it unless the user is editing that scope.
      if (!settingsOpen() || scope() !== "global") {
        setGlobalDraft(settings.value.style);
      }
    }
    setLoading(false);
  };

  createTrackedEffect(
    on(
      () => [props.owner, props.dashboardId, props.document?.doctype, props.document?.name] as const,
      () => {
        void load();
      },
    ),
  );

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

  onCleanup(() => {
    disposed = true;
  });

  const pushHistory = (): void => {
    setHistory((current) =>
      [...current, { widgets: cloneWidgets(instances()), config: cloneConfig(config()) }].slice(-25),
    );
  };

  const mutate = (widgets: WidgetInstance[], nextConfig?: DashboardConfig): void => {
    pushHistory();
    setInstances(normalizeForCatalog(props.apps, props.owner, widgets));
    if (nextConfig !== undefined) {
      setConfig(nextConfig);
    }
  };

  const startEdit = (): void => {
    setInstances((current) => normalizeForCatalog(props.apps, props.owner, current));
    setSnapshot(cloneWidgets(instances()));
    setSnapshotConfig(cloneConfig(config()));
    setHistory([]);
    setEditing(true);
    setNotice(null);
  };

  const cancelEdit = (): void => {
    setInstances(cloneWidgets(snapshot()));
    setConfig(cloneConfig(snapshotConfig()));
    setEditing(false);
    setSelected(null);
    setPaletteOpen(false);
    setSettingsOpen(false);
    setHistory([]);
    setNotice(null);
  };

  const undo = (): void => {
    const current = history();
    const previous = current[current.length - 1];
    if (previous === undefined) {
      return;
    }
    setHistory(current.slice(0, -1));
    setInstances(previous.widgets);
    setConfig(previous.config);
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setNotice(null);
    const result = await saveLayout(target(), instances(), config());
    if (disposed) {
      return;
    }
    setSaving(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    const widgets = normalizeForCatalog(props.apps, props.owner, result.value.widgets);
    setInstances(widgets);
    setSnapshot(cloneWidgets(widgets));
    setConfig(result.value.config);
    setSnapshotConfig(cloneConfig(result.value.config));
    setCustomized(result.value.customized);
    setEditing(false);
    setSelected(null);
    setPaletteOpen(false);
    setSettingsOpen(false);
    setHistory([]);
    setNotice(null);
  };

  const restore = async (): Promise<void> => {
    // A document dashboard has no app seed to restore: `restoreLayout` only
    // deletes an app override, so the action is not offered for one below.
    if (documentTarget()) {
      return;
    }
    setSaving(true);
    const result = await restoreLayout(target());
    if (disposed) {
      return;
    }
    setSaving(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    const widgets = normalizeForCatalog(props.apps, props.owner, result.value.widgets);
    setInstances(widgets);
    setSnapshot(cloneWidgets(widgets));
    setConfig(result.value.config);
    setSnapshotConfig(cloneConfig(result.value.config));
    setCustomized(false);
    setEditing(false);
    setSelected(null);
    setSettingsOpen(false);
    setHistory([]);
    setNotice(null);
  };

  const addWidget = (owner: string, def: WidgetDef): void => {
    const instance = newInstance(instances(), owner, def);
    mutate([...instances(), instance]);
    setPaletteOpen(false);
    setSelected(instance.id);
  };

  const removeWidget = (id: string): void => {
    mutate(instances().filter((widget) => widget.id !== id));
    setSelected(null);
    setSettingsOpen(false);
  };

  const applyWidget = (next: WidgetInstance): void => {
    mutate(instances().map((widget) => (widget.id === next.id ? next : widget)));
    setSelected(null);
    setSettingsOpen(false);
  };

  const placeWidget = (id: string, placement: Placement): void => {
    const next = instances().map((widget) =>
      widget.id === id
        ? {
            ...widget,
            col: placement.col,
            row: placement.row,
            span: placement.span,
            rows: placement.rows,
          }
        : widget,
    );
    // The moved widget goes first: `normalize` places in order, so the box the
    // user chose keeps its cell and the ones it overlapped move aside.
    const moved = next.find((widget) => widget.id === id);
    const ordered =
      moved === undefined ? next : [moved, ...next.filter((widget) => widget.id !== id)];
    mutate(ordered);
  };

  const openSettings = (): void => {
    setSelected(null);
    setStyleDraft({ ...config().style });
    setGlobalDraft({ ...globalStyle() });
    setScope("board");
    setSettingsOpen(true);
  };

  const closeSettings = (): void => {
    setSettingsOpen(false);
    setScope("board");
  };

  const applyStyle = (): void => {
    mutate(instances(), { ...config(), style: { ...styleDraft() } });
    closeSettings();
  };

  const saveGlobal = async (): Promise<void> => {
    setSaving(true);
    const result = await saveSettings(globalDraft());
    if (disposed) {
      return;
    }
    setSaving(false);
    if (!result.ok) {
      setNotice(result.message);
      return;
    }
    setGlobalStyle(result.value.style);
    setGlobalEditable(result.value.editable);
    setGlobalDraft(result.value.style);
    setNotice(null);
    closeSettings();
  };

  const restoreScope = (scope: "board" | "global"): void => {
    if (scope === "global") {
      setGlobalDraft({});
    } else {
      setStyleDraft({});
    }
  };

  const paletteGroups = createMemo(() => catalogByCategory(props.apps));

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
          <div
            class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            <span class="min-w-0 break-words">{message()}</span>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              {t("views.common.retry")}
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
